"""SDD-304 — 계정(sim01~sim40) 기반 40명 가상 클라이언트 단계 부하 (dev 한정).

실제 앱 요청 패턴: 로그인 → 클래스 join → 세션 enter → 소켓 연결(live-v2) → capture.start
→ 1초 metric(소켓) / 5초마다 features/batch(REST 5창) / 3초마다 GET /sessions/:id /
10초마다 biosignal-raw presign→PUT→ack(3종) / 10초마다 capture.renew / 5초마다 presence.
상담사(host)는 소켓 + GET /sessions/:id 폴링, 마지막 구간에 동시 새로고침 폭주.

환경변수: SIM_PW(sim 계정), SIM_COUNSELOR_PW(상담사). 출력 금지.
사용: python sim_load_40.py create                # 클래스 1개 생성(상태 파일)
      python sim_load_40.py run --members 5 --seconds 180 --label A [--burst 120]
"""
import argparse, asyncio, datetime, json, os, sys, time, uuid
sys.path.insert(0, os.path.dirname(__file__))
import httpx
import loadtest_live_v2_40 as L
from loadtest_live_v2_40 import B, API, build_chunk, metric_window, now_us, Client

DIR = os.path.expanduser("~/.hermes/share/loadtest-40/sim")
STATE = os.path.join(DIR, "state.json")
HTTPST = L.Stats()  # REST 전용


def rest_rec(kind, dt, status):
    ok = 200 <= status < 300
    HTTPST.rec(kind, dt, ok, None if ok else f"http_{status}")


async def timed(http, kind, method, url, **kw):
    t0 = time.perf_counter()
    try:
        r = await http.request(method, url, **kw)
    except Exception as e:  # noqa: BLE001
        HTTPST.rec(kind, time.perf_counter() - t0, False, type(e).__name__)
        return None
    rest_rec(kind, time.perf_counter() - t0, r.status_code)
    return r


def state_path(label):
    label = os.environ.get("SIM_STATE_LABEL", label)
    return os.path.join(DIR, f"state-{label}.json") if label else STATE


def create(label="", capacity=40):
    r = httpx.post(B + "/auth/login", json={"email": "counselor@test.com", "password": os.environ["SIM_COUNSELOR_PW"], "role": "counselor"}, timeout=20)
    tok, hid = r.json()["access_token"], r.json()["user"]["id"]
    kst = datetime.datetime.utcnow() + datetime.timedelta(hours=9)
    sched = {"title": f"SIM-부하시험 {label or 40}", "location_type": "offline" if capacity > 50 else "online", **({"location_address": "대전 유성구 시험장소"} if capacity > 50 else {}), "capacity": capacity, "duration_min": 60, "linkband_mode": "optional",
             "record_audio": True, "record_video": False, "schedule_mode": "fixed", "planned_session_count": 1,
             "recurrence_rule": {"start_now": True, "start_date": kst.strftime("%Y-%m-%d"), "weekdays": [kst.isoweekday()], "time": "%02d:00" % max(7, min(22, kst.hour))},
             "assignment_rule": {"mode": "all_one", "host_ids": [hid]}, "member_ids": [], "reminder_offsets": []}
    H = {"Authorization": "Bearer " + tok}
    r = httpx.post(B + "/classes", headers=H, json={"operation_key": str(uuid.uuid4()), "schedule": sched}, timeout=30)
    j = r.json()
    cid, sid = j["class_id"], j["session_ids"][0]
    d = httpx.get(f"{B}/classes/{cid}", headers=H, timeout=20).json()
    code = d.get("access_code") or (d.get("host_view") or {}).get("access_code")
    json.dump({"class_id": cid, "session_id": sid, "code": str(code)}, open(state_path(label), "w"))
    print("created", cid, sid)


async def onboard(http, i, st):
    """로그인 → join → enter (계정 기반). 실패 시 None."""
    email = f"sim{i:02d}@test.com"
    r = await timed(http, "login", "POST", f"{B}/auth/login", json={"email": email, "password": os.environ["SIM_PW"], "role": "client"})
    if not r or r.status_code != 200:
        return None
    mtok = r.json()["access_token"]
    M = {"Authorization": "Bearer " + mtok}
    r = await timed(http, "join", "POST", f"{B}/classes/{st['class_id']}/join", headers=M, json={"code": st["code"]})
    if not r or r.status_code != 200:
        return None
    r = await timed(http, "enter", "POST", f"{B}/sessions/{st['session_id']}/enter", headers=M,
                    json={"recording_consent": True, "recording_notice_version": "v1", "eeg_collection_consent": True, "eeg_notice_version": "v1"})
    if not r or r.status_code != 200:
        return None
    j = r.json()
    return {"email": email, "cred": j["entry_credential"], "pid": j["participant_id"], "tok": mtok}


class Member:
    def __init__(self, acct, sid):
        self.acct, self.sid = acct, sid
        self.cl = Client(acct["email"], sid, entry_credential=acct["cred"], participant_id=acct["pid"], wearer=True)
        self.feat_sent = self.feat_acc = self.feat_rej = 0
        self.last_feat_t = None

    async def run(self, http, seconds, start_at, label):
        c = self.cl
        if not c.connected_ok:
            return
        await c.command("entry.enter", {})
        r = await c.command("capture.start", {"device_profile": "linkband-2.0", "algorithm_version": "sim-1", "model_version": "sim-1"})
        res = (r or {}).get("result") or {}
        if not res.get("stream_id"):
            L.ST.ev(f"capture.start 실패 {c.label} {str(r)[:100]}")
            return
        stream_id, gen = res["stream_id"], res.get("owner_generation") or res.get("generation")
        c.stream = stream_id
        await c.call("live:device", {"protocol_version": 2, "schema_version": 1, "session_id": self.sid, "stream_id": stream_id, "device_seq": "1",
                                     "band_state": "connected", "contact": {"fp1": "contact", "fp2": "contact"}, "sqi": 0.9, "battery_pct": 80, "state_reason": None}, "device")
        await asyncio.sleep(max(0, start_at - time.time()))
        anchor_id, t0_us = str(uuid.uuid4()), now_us()
        probe = str(uuid.uuid4())
        await c.call("live:clock_probe", {"protocol_version": 2, "schema_version": 1, "probe_id": probe, "client_monotonic_us": str(t0_us)}, "clock_probe")
        await c.command("capture.reanchor", {"stream_id": stream_id, "clock_probe_id": probe, "device_ticks": "1", "monotonic_us": str(t0_us)})
        seg = {s: str(uuid.uuid4()) for s in L.RATES}
        raw_stream = str(uuid.uuid4())
        bg = [asyncio.create_task(c._renew(stream_id, gen, anchor_id)), asyncio.create_task(c._presence()), asyncio.create_task(self._poll(http))]
        H = {"X-Entry-Credential": c.cred}
        t_start, pend, chunk_idx, up = time.time(), [], 0, []
        for n in range(seconds):
            await asyncio.sleep(max(0, t_start + n + 1 - time.time()))
            w = metric_window(n, c.pid, self.sid, stream_id, gen, anchor_id, t0_us)
            c.sent_windows += 1
            pend.append(w)
            await c.call("live:metric", {"protocol_version": 2, "schema_version": 1, "windows": [w]}, "metric")
            if (n + 1) % 5 == 0:
                batch, pend = pend, []
                up.append(asyncio.create_task(self._features(http, H, batch)))
            if (n + 1) % 10 == 0:
                up.append(asyncio.create_task(c._upload_raw(http, stream_id, raw_stream, seg, chunk_idx, t0_us)))
                chunk_idx += 1
        if pend:
            up.append(asyncio.create_task(self._features(http, H, pend)))
        await asyncio.gather(*up, return_exceptions=True)
        for t in bg:
            t.cancel()
        await c.command("capture.close", {"stream_id": stream_id, "reason": "user_stopped", "final_sequences": {
            "eeg": str(chunk_idx * 2500), "ppg": str(chunk_idx * 500), "acc": str(chunk_idx * 300), "metric": str(seconds)}})

    async def _features(self, http, H, batch):
        self.feat_sent += len(batch)
        r = await timed(http, "features_batch", "POST", f"{B}/sessions/{self.sid}/features/batch", headers=H,
                        json={"participant_id": self.cl.pid, "windows": batch})
        if r is not None and r.status_code == 200:
            cn = r.json().get("counts", {})
            self.feat_acc += cn.get("accepted", 0) + cn.get("duplicate", 0)
            self.feat_rej += cn.get("rejected", 0)
            self.last_feat_t = time.time()

    async def _poll(self, http):
        H = {"Authorization": "Bearer " + self.acct["tok"]}
        while True:
            await asyncio.sleep(3)
            await timed(http, "get_session", "GET", f"{B}/sessions/{self.sid}", headers=H)


async def host_poll(http, tok, sid, stop):
    H = {"Authorization": "Bearer " + tok}
    while not stop.is_set():
        await timed(http, "host_get_session", "GET", f"{B}/sessions/{sid}", headers=H)
        await asyncio.sleep(2)


async def burst(http, tok, st, n):
    """상담사 화면 동시 새로고침: 세션·참여자·클래스 조회를 1초에 n건 동시에."""
    H = {"Authorization": "Bearer " + tok}
    urls = [f"{B}/sessions/{st['session_id']}", f"{B}/classes/{st['class_id']}", f"{B}/classes/{st['class_id']}/members"]
    await asyncio.gather(*(timed(http, "burst_" + ("session" if k % 3 == 0 else "class" if k % 3 == 1 else "members"), "GET", urls[k % 3], headers=H) for k in range(n)))


async def end_session(label):
    st = json.load(open(state_path(label)))
    tok = httpx.post(B + "/auth/login", json={"email": "counselor@test.com", "password": os.environ["SIM_COUNSELOR_PW"], "role": "counselor"}, timeout=20).json()["access_token"]
    h = Client("host", st["session_id"], token=tok)
    print("host join", await h.connect_join())
    r = await h.command("session.end", {"reason": "completed"})
    print("session.end", str(r)[:200])
    await h.sio.disconnect()


async def run(members, seconds, label, burst_n, first=1, is_host=True, start_epoch=0.0):
    st = json.load(open(state_path(label)))
    sid = st["session_id"]
    limits = httpx.Limits(max_connections=400, max_keepalive_connections=200)
    async with httpx.AsyncClient(timeout=60, limits=limits) as http:
        r = await timed(http, "host_login", "POST", f"{B}/auth/login", json={"email": "counselor@test.com", "password": os.environ["SIM_COUNSELOR_PW"], "role": "counselor"})
        tok = r.json()["access_token"]
        t_on = time.time()
        accts = await asyncio.gather(*(onboard(http, i, st) for i in range(first, first + members)))
        ok_acc = [a for a in accts if a]
        print("onboard", len(ok_acc), "/", members, f"{time.time() - t_on:.1f}s", flush=True)
        host = Client("host", sid, token=tok)
        if is_host:
            await host.connect_join()
        ms = [Member(a, sid) for a in ok_acc]
        res = await asyncio.gather(*(m.cl.connect_join() for m in ms))
        print("socket 입장", sum(res), "/", len(ms), flush=True)
        # 이미 in_progress 인 회차에는 session.start 를 보내지 않는다(invalid_state 방지)
        sres = await timed(http, "host_session_status", "GET", f"{B}/sessions/{sid}", headers={"Authorization": "Bearer " + tok})
        cur = (sres.json().get("status") if sres is not None and sres.status_code == 200 else None)
        print("session status", cur, flush=True)
        if is_host and host.connected_ok and cur != "in_progress":
            await host.command("session.start", {})
        start_at = start_epoch or (time.time() + 5)
        t_run0 = time.time()
        stop = asyncio.Event()
        hp = asyncio.create_task(host_poll(http, tok, sid, stop)) if is_host else asyncio.create_task(asyncio.sleep(0))
        jobs = [m.run(http, seconds, start_at, label) for m in ms]
        if burst_n and is_host:
            async def burst_later():
                await asyncio.sleep(max(0, start_at + seconds * 0.6 - time.time()))
                for _ in range(3):
                    await burst(http, tok, st, burst_n)
                    await asyncio.sleep(4)
            jobs.append(burst_later())
        rs = await asyncio.gather(*jobs, return_exceptions=True)
        for e in rs:
            if isinstance(e, Exception):
                print("job 예외", repr(e)[:200], flush=True)
        t_run1 = time.time()
        stop.set(); hp.cancel()
        await asyncio.gather(*(m.cl.sio.disconnect() for m in ms), (host.sio.disconnect() if is_host else asyncio.sleep(0)), return_exceptions=True)
    out = {"label": label, "members": members, "onboarded": len(ok_acc), "socket_ok": sum(res), "seconds": seconds, "started_at": t_run0, "ended_at": t_run1,
           "socket_stats": L.ST.summary(), "rest_stats": HTTPST.summary(), "events": L.ST.events[:80],
           "participants": [{"email": m.acct["email"], "pid": m.acct["pid"], "stream": m.cl.stream, "sent_windows": m.cl.sent_windows,
                             "feat_sent": m.feat_sent, "feat_acc": m.feat_acc, "feat_rej": m.feat_rej, "chunks": m.cl.chunks,
                             "disconnected": m.cl.disconnected} for m in ms]}
    json.dump(out, open(os.path.join(DIR, f"client-{label}.json"), "w"), ensure_ascii=False, indent=1)
    print(json.dumps({"socket": out["socket_stats"], "rest": out["rest_stats"]}, ensure_ascii=False)[:6000])


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["create", "run", "end"])
    ap.add_argument("--members", type=int, default=5)
    ap.add_argument("--seconds", type=int, default=180)
    ap.add_argument("--label", default="A")
    ap.add_argument("--burst", type=int, default=0)
    ap.add_argument("--capacity", type=int, default=40)
    ap.add_argument("--first", type=int, default=1)
    ap.add_argument("--no-host", action="store_true")
    ap.add_argument("--start-epoch", type=float, default=0.0)
    a = ap.parse_args()
    create(a.label if a.label != "A" else "", a.capacity) if a.cmd == "create" else asyncio.run(end_session(a.label if a.label != "A" else "")) if a.cmd == "end" else asyncio.run(run(a.members, a.seconds, a.label, a.burst, a.first, not a.no_host, a.start_epoch))
