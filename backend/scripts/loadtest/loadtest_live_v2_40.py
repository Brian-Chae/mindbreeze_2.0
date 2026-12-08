"""MB 2.0 dev 서버 — 40명 클래스 live v2 저장 부하 시험 (dev 한정, LT40- 접두사 데이터).

프런트 실제 순서를 흉내 낸다:
  [게스트 가입 → 회차 녹음동의 → guest-entry(entry_credential) → EEG 수집동의]  (setup)
  소켓 연결 → live:hello → live:join → live:snapshot/sync_complete → live:applied(READY)
  → entry.enter → (착용자) capture.start → live:device(connected) → live:clock_probe + capture.reanchor
  → 1초마다 live:metric(1창) / 10초마다 capture.renew / 5초마다 live:presence
  → 10초마다 raw 3종(eeg/ppg/acc) 청크: biosignal-raw/presign → S3 PUT → biosignal-raw/ack
  → capture.close → 연결 종료

사용:
  python loadtest_live_v2_40.py setup  --members 39            # 게스트 N명 생성(상태 파일 저장)
  python loadtest_live_v2_40.py run --wearers 30 --seconds 600 # 본 시험
"""
import argparse
import asyncio
import hashlib
import json
import os
import random
import statistics
import struct
import sys
import time
import uuid

import httpx
import socketio

API = "https://dev-api.mindbreeze.looxidlabs.com"
B = API + "/api/v1"
NS = "/session-live"
STATE_FILE = os.path.expanduser("~/.hermes/share/loadtest-40/state.json")
RESULT_FILE = os.path.expanduser("~/.hermes/share/loadtest-40/client-result.json")

EEG_SCALE = 4.033 / 12 / (2 ** 23 - 1) * 1e6
ACC_SCALE = 2 / 32768
RATES = {"eeg": 250, "ppg": 50, "acc": 30}
STRIDE = {"eeg": 17, "ppg": 8, "acc": 18}
ENC = {"eeg": "eeg-i32-i32-u8-f32-f32-le", "ppg": "ppg-u32-u32-le", "acc": "acc-i16-i16-i16-f32-f32-f32-le"}
CH = {"eeg": (["fp1", "fp2"], ["uV", "uV"], [EEG_SCALE] * 2), "ppg": (["red", "ir"], ["ADC_count"] * 2, [1.0, 1.0]),
      "acc": (["x", "y", "z"], ["g"] * 3, [ACC_SCALE] * 3)}
PKT_SAMPLES = {"eeg": 25, "ppg": 5, "acc": 3}   # 패킷당 샘플 수(근사)
PKT_ROW = {"eeg": 7, "ppg": 6, "acc": 6}

UNITS = {
    "focus_raw": "index_raw", "focus_display": "score_0_100", "relaxation_raw": "index_raw", "relaxation_display": "score_0_100",
    "emotion_raw": "index_raw", "emotion_display": "score_0_100", "bpm": "beats_per_min", "respiration": "breaths_per_min", "sdnn": "ms",
    "tna_raw": "index_raw", "delta_power": "power_raw", "theta_power": "power_raw", "alpha_power": "power_raw", "beta_power": "power_raw",
    "gamma_power": "power_raw", "total_power": "power_raw", "stress_index": "index_raw", "cognitive_load": "index_raw", "faa": "index_raw",
    "hemispheric_balance": "index_raw", "rmssd": "ms", "lf_power": "power_raw", "hf_power": "power_raw", "lf_hf_ratio": "index_raw",
    "motion": "ratio_0_1",
}


def now_ms():
    return int(time.time() * 1000)


def now_us():
    return int(time.time() * 1_000_000)


class Stats:
    def __init__(self):
        self.lat = {}      # kind -> [sec]
        self.err = {}      # kind -> {code: n}
        self.ok = {}       # kind -> n
        self.events = []   # (t, text)

    def rec(self, kind, dt, ok=True, code=None):
        self.lat.setdefault(kind, []).append(dt)
        if ok:
            self.ok[kind] = self.ok.get(kind, 0) + 1
        else:
            d = self.err.setdefault(kind, {})
            d[code or "unknown"] = d.get(code or "unknown", 0) + 1

    def ev(self, text):
        self.events.append((round(time.time(), 1), text))

    def summary(self):
        out = {}
        for k, v in self.lat.items():
            s = sorted(v)
            n = len(s)
            q = lambda p: round(s[min(n - 1, int(n * p))] * 1000, 1)
            out[k] = {"n": n, "ok": self.ok.get(k, 0), "err": self.err.get(k, {}), "p50_ms": q(.5), "p95_ms": q(.95), "p99_ms": q(.99), "max_ms": round(s[-1] * 1000, 1)}
        return out


ST = Stats()


# ------------------------------------------------------------------ setup (REST)
async def setup(members: int):
    st = json.load(open(STATE_FILE)) if os.path.exists(STATE_FILE) else {}
    cid, sid, code = st["class_id"], st["session_id"], st["code"]
    st.setdefault("members", [])
    async with httpx.AsyncClient(timeout=60) as c:
        start = len(st["members"])
        for i in range(start, members):
            name = f"LT40-게스트-{i + 1:03d}"
            for attempt in range(5):
                r = await c.post(f"{B}/classes/{cid}/guest-memberships", json={
                    "code": code, "operation_key": str(uuid.uuid4()), "guest_name": name, "gender": "other", "birth_year_month": "1990-01",
                    "report_email": f"lt40-{i + 1:03d}@example.com", "report_included": False, "research_consented": False, "join_mode": "active"})
                if r.status_code == 201:
                    break
                print("join", i, r.status_code, r.text[:160])
                await asyncio.sleep(2 + attempt * 3)
            else:
                raise SystemExit(f"가입 실패 {i}")
            j = r.json()
            cred, rev = j["credential_bundle"]["activity_credential"], j["revision"]
            h = {"X-Class-Member-Credential": cred}
            r = await c.put(f"{B}/classes/{cid}/sessions/{sid}/me/recording-consent", headers=h, json={"consented": True, "notice_version": "v1"})
            assert r.status_code == 200, r.text[:200]
            r = await c.post(f"{B}/classes/{cid}/sessions/{sid}/guest-entry", headers=h, json={"operation_key": str(uuid.uuid4()), "expected_revision": rev})
            if r.status_code == 409:  # revision 경합 → 최신 revision 으로 재시도
                rev = r.json().get("detail", {}).get("revision", rev + 1)
                r = await c.post(f"{B}/classes/{cid}/sessions/{sid}/guest-entry", headers=h, json={"operation_key": str(uuid.uuid4()), "expected_revision": rev})
            assert r.status_code == 200, (r.status_code, r.text[:200])
            e = r.json()
            r = await c.put(f"{B}/sessions/{sid}/entry/eeg-consent", headers={"X-Entry-Credential": e["entry_credential"]}, json={"consented": True, "notice_version": "v1"})
            assert r.status_code == 200, r.text[:200]
            st["members"].append({"name": name, "participant_id": e["participant_id"], "entry_credential": e["entry_credential"]})
            json.dump(st, open(STATE_FILE, "w"))
            print("ok", name, len(st["members"]))
            await asyncio.sleep(0.4)


# ------------------------------------------------------------------ raw 청크 생성
def build_chunk(signal, stream_id, segment_id, index, anchor_us, secs=10):
    n = RATES[signal] * secs
    first = index * n
    stride = STRIDE[signal]
    samples = os.urandom(n * stride)
    pk_n = max(1, n // PKT_SAMPLES[signal])
    packets, pmap, off = bytearray(), [], 0
    for p in range(pk_n):
        ln = 4 + PKT_ROW[signal] * PKT_SAMPLES[signal]
        packets += os.urandom(ln)
        pmap.append(json.dumps({"packet_seq": index * pk_n + p, "byte_offset": off, "byte_length": ln, "first_sample_index": first + p * PKT_SAMPLES[signal],
                                "sample_count": PKT_SAMPLES[signal], "tick_raw": str(random.randrange(2 ** 32)), "tick_unwrapped": str(random.randrange(2 ** 40)),
                                "received_utc_us": str(anchor_us + p * 100000), "received_monotonic_us": str(anchor_us + p * 100000),
                                "header_anchor": "last_sample", "clock_segment_id": segment_id, "malformed_reason": None}) + "\n")
        off += ln
    pmap_b = "".join(pmap).encode()
    ch, un, sc = CH[signal]
    sections = [{"name": "samples", "offset": 0, "length": len(samples), "row_stride": stride, "encoding": ENC[signal]},
                {"name": "packets", "offset": len(samples), "length": len(packets), "row_stride": 0, "encoding": "bytes"},
                {"name": "packet_map", "offset": len(samples) + len(packets), "length": len(pmap_b), "row_stride": 0, "encoding": "utf8-jsonl"}]
    header = {
        "schema_version": "mb-biosignal-raw-v2", "signal_type": signal, "stream_id": stream_id, "segment_id": segment_id, "chunk_index": index,
        "parser_profile": {"firmware": "unknown", "device_model": "LINK-BAND-2.0", "profile_id": "mb-web-clock-v1", "version": "1",
                           "parameters_hash": "0" * 63 + "1", "platform": "mb-web", "verification": "unverified", "packet_endian": "mixed",
                           "tick_hz": 32768, "tick_bits": 32, "header_anchor": "last_sample"},
        "rate": {"numerator": RATES[signal], "denominator": 1}, "observed_rate": None, "observed_rate_window_us": None, "observed_rate_reason": "not_measured",
        "channels": ch, "units": un, "scale": sc, "sample_count": n, "packet_count": pk_n, "first_sample_index": first, "end_sample_index_exclusive": first + n,
        "time_basis": "host_estimated",
        "anchor": {"sample_index": 0, "utc_us": str(anchor_us), "monotonic_us": str(anchor_us), "relative_us": "0", "device_tick_raw": "1", "device_tick_unwrapped": "1",
                   "clock_segment_id": segment_id, "uncertainty_us": None, "rule": "anchor_plus_index_delta_over_rate"},
        "sections": sections,
    }
    hb = json.dumps(header).encode()
    payload = b"MBRAW002" + struct.pack("<I", len(hb)) + hb + samples + bytes(packets) + pmap_b
    sha = hashlib.sha256(payload).hexdigest()
    alias = "R" + hashlib.sha256(f"{signal}{stream_id}{segment_id}{index}".encode()).hexdigest()[:30]
    return {"chunk_alias": alias, "header": header, "checksum": sha, "size_bytes": len(payload), "content_type": "application/octet-stream"}, payload


def metric_window(seq, pid, sid, stream_id, gen, anchor_id, t0_us):
    ms = {}
    for k, u in UNITS.items():
        v = round(random.uniform(0, 100), 3) if k.endswith("_display") else round(random.uniform(0.1, 3.0), 4)
        if k == "bpm":
            v = round(random.uniform(60, 90), 1)
        elif k == "motion":
            v = round(random.uniform(0, 1), 4)
        ms[k] = {"value": v, "unit": u, "validity": "valid", "reason": None, "last_valid_sequence": None, "last_valid_observed_at_ms": None}
    start = t0_us + seq * 1_000_000
    base = {"session_id": sid, "participant_id": pid, "stream_id": stream_id, "stream_generation": gen, "sequence": str(seq),
            "window_start_us": str(start), "window_end_us": str(start + 1_000_000), "observed_at_ms": now_ms(), "clock_anchor_id": anchor_id,
            "clock_uncertainty_ms": 50, "device_profile_version": "linkband-2.0", "algorithm_version": "lt40-1", "model_version": "lt40-1",
            "contact": {"fp1": "contact", "fp2": "contact"}, "sqi": 0.9, "metrics": ms}
    base["feature_hash"] = hashlib.sha256(json.dumps([pid, stream_id, seq, ms["focus_raw"]["value"]]).encode()).hexdigest()
    return base


# ------------------------------------------------------------------ 소켓 클라이언트
class Client:
    def __init__(self, label, session_id, entry_credential=None, token=None, participant_id=None, wearer=False):
        self.label, self.sid, self.cred, self.token = label, session_id, entry_credential, token
        self.pid, self.wearer = participant_id, wearer
        self.sio = socketio.AsyncClient(reconnection=False, logger=False, engineio_logger=False)
        self.epoch, self.gen, self.ready = "0", 1, asyncio.Event()
        self.snap_id, self.connected_ok, self.disconnected = None, False, False
        self.instance = str(uuid.uuid4())
        self.sent_windows = 0
        self.acks = {"accepted": 0, "duplicate": 0, "rejected": 0, "other": 0, "no_ack": 0}
        self.reject_codes = {}
        self.chunks = {"presigned": 0, "put_ok": 0, "put_fail": 0, "acked": 0, "ack_failed": 0}
        self.stream = None
        self.stop = asyncio.Event()
        s = self.sio

        @s.on("live:snapshot", namespace=NS)
        async def _snap(m):
            self.snap_id = m.get("snapshot_id")
            self.epoch = str(m.get("epoch", "0"))

        @s.on("live:sync_complete", namespace=NS)
        async def _sync(m):
            await s.emit("live:applied", {"protocol_version": 2, "schema_version": 1, "session_id": self.sid, "snapshot_id": m["snapshot_id"], "cursors": []}, namespace=NS)
            self.ready.set()

        @s.event(namespace=NS)
        async def disconnect():
            if not self.stop.is_set():
                self.disconnected = True
                ST.ev(f"disconnect {self.label}")

    async def call(self, ev, data, kind):
        t0 = time.perf_counter()
        try:
            res = await self.sio.call(ev, data, namespace=NS, timeout=15)
        except Exception as e:  # noqa: BLE001
            ST.rec(kind, time.perf_counter() - t0, False, type(e).__name__)
            return None
        dt = time.perf_counter() - t0
        bad = isinstance(res, dict) and (res.get("ok") is False or res.get("status") in ("rejected", "retryable"))
        ST.rec(kind, dt, not bad, (res.get("code") if isinstance(res, dict) else "none") if bad else None)
        return res

    async def connect_join(self):
        t0 = time.perf_counter()
        try:
            await self.sio.connect(API, namespaces=[NS], auth={"token": self.token} if self.token else {}, transports=["websocket"], wait_timeout=30)
        except Exception as e:  # noqa: BLE001
            ST.rec("connect", time.perf_counter() - t0, False, type(e).__name__)
            return False
        ST.rec("connect", time.perf_counter() - t0)
        r = await self.call("live:hello", {"protocol_version": 2, "schema_version": 1, "supported_protocol_versions": [2], "app_build": "lt40",
                                           "client_instance_id": self.instance, "capabilities": ["http_fallback", "paint_ack"], "core_version": None}, "hello")
        if not (isinstance(r, dict) and r.get("ok")):
            return False
        t0 = time.perf_counter()
        r = await self.call("live:join", {"protocol_version": 2, "schema_version": 1, "session_id": self.sid, "request_id": str(uuid.uuid4()),
                                          "generation": "1", "last_cursors": [], "entry_credential": self.cred}, "join")
        if not (isinstance(r, dict) and r.get("ok")):
            return False
        try:
            await asyncio.wait_for(self.ready.wait(), 20)
        except asyncio.TimeoutError:
            ST.rec("ready", time.perf_counter() - t0, False, "timeout")
            return False
        ST.rec("ready", time.perf_counter() - t0)
        self.connected_ok = True
        return True

    async def command(self, kind, payload, tag=None):
        cmd = {"protocol_version": 2, "schema_version": 1, "command_id": str(uuid.uuid4()), "session_id": self.sid, "expected_epoch": self.epoch,
               "kind": kind, "client_generation": str(self.gen), "payload": payload}
        return await self.call("live:command", cmd, tag or "cmd:" + kind)

    # ---- 착용자 흐름
    async def run_wearer(self, seconds, http, start_at):
        r = await self.command("capture.start", {"device_profile": "linkband-2.0", "algorithm_version": "lt40-1", "model_version": "lt40-1"})
        res = (r or {}).get("result") or {}
        print("capture.start", self.label, str(r)[:200], flush=True)
        if not res.get("stream_id"):
            ST.ev(f"capture.start 실패 {self.label} {str(r)[:120]}")
            return
        stream_id, gen = res["stream_id"], res.get("owner_generation") or res.get("generation")
        self.stream = stream_id
        await self.call("live:device", {"protocol_version": 2, "schema_version": 1, "session_id": self.sid, "stream_id": stream_id, "device_seq": "1",
                                        "band_state": "connected", "contact": {"fp1": "contact", "fp2": "contact"}, "sqi": 0.9, "battery_pct": 80, "state_reason": None}, "device")
        # 모두 준비되면 같은 시각에 시작(40명 동시)
        await asyncio.sleep(max(0, start_at - time.time()))
        print("wearer 시작", self.label, flush=True)
        anchor_id = str(uuid.uuid4())
        t0_us = now_us()
        probe = str(uuid.uuid4())
        await self.call("live:clock_probe", {"protocol_version": 2, "schema_version": 1, "probe_id": probe, "client_monotonic_us": str(t0_us)}, "clock_probe")
        await self.command("capture.reanchor", {"stream_id": stream_id, "clock_probe_id": probe, "device_ticks": "1", "monotonic_us": str(t0_us)})
        seg = {s: str(uuid.uuid4()) for s in RATES}
        raw_stream = str(uuid.uuid4())
        tasks = [asyncio.create_task(self._renew(stream_id, gen, anchor_id)), asyncio.create_task(self._presence())]
        t_start = time.time()
        chunk_idx = 0
        for n in range(seconds):
            await asyncio.sleep(max(0, t_start + n + 1 - time.time()))
            w = metric_window(n, self.pid, self.sid, stream_id, gen, anchor_id, t0_us)
            self.sent_windows += 1
            r = await self.call("live:metric", {"protocol_version": 2, "schema_version": 1, "windows": [w]}, "metric")
            acks = (r or {}).get("acks") if isinstance(r, dict) else None
            if not acks:
                self.acks["no_ack"] += 1
            else:
                a = acks[0]
                st = a.get("status")
                self.acks[st if st in self.acks else "other"] += 1
                if st == "rejected":
                    self.reject_codes[a.get("code")] = self.reject_codes.get(a.get("code"), 0) + 1
            if (n + 1) % 10 == 0:
                tasks.append(asyncio.create_task(self._upload_raw(http, stream_id, raw_stream, seg, chunk_idx, t0_us)))
                chunk_idx += 1
        print("loop 끝", self.label, flush=True)
        await asyncio.gather(*tasks[2:], return_exceptions=True)
        print("업로드 끝", self.label, flush=True)
        for t in tasks[:2]:
            t.cancel()
        await self.command("capture.close", {"stream_id": stream_id, "reason": "user_stopped", "final_sequences": {"eeg": str(chunk_idx * 2500), "ppg": str(chunk_idx * 500), "acc": str(chunk_idx * 300), "metric": str(seconds)}})

    async def _renew(self, stream_id, gen, anchor_id):
        while True:
            await asyncio.sleep(10)
            await self.command("capture.renew", {"stream_id": stream_id, "owner_generation": gen, "clock_anchor_id": anchor_id})

    async def _presence(self):
        while True:
            await asyncio.sleep(5)
            await self.call("live:presence", {"protocol_version": 2, "schema_version": 1, "session_id": self.sid, "instance_id": self.instance,
                                              "lease_generation": "1", "visibility": "foreground"}, "presence")

    async def _upload_raw(self, http, stream_id, raw_stream, seg, idx, t0_us):
        H = {"X-Entry-Credential": self.cred}
        built = [build_chunk(s, raw_stream, seg[s], idx, t0_us) for s in ("eeg", "ppg", "acc")]
        t0 = time.perf_counter()
        try:
            r = await http.post(f"{B}/sessions/{self.sid}/biosignal-raw/presign", headers=H, json={
                "participant_id": self.pid, "capture_stream_id": stream_id, "chunks": [m for m, _ in built]})
        except Exception as e:  # noqa: BLE001
            ST.rec("presign", time.perf_counter() - t0, False, type(e).__name__)
            return
        ok = r.status_code == 200
        ST.rec("presign", time.perf_counter() - t0, ok, None if ok else f"http_{r.status_code}:{r.text[:80]}")
        if not ok:
            return
        items = r.json()["chunks"]
        self.chunks["presigned"] += len(items)
        by_alias = {m["chunk_alias"]: p for m, p in built}
        ack_items = []
        for it in items:
            payload = by_alias[it["chunk_alias"]]
            if not it.get("upload_url"):
                continue
            t1 = time.perf_counter()
            try:
                pr = await http.put(it["upload_url"], content=payload, headers=it["upload_headers"])
                good = pr.status_code in (200, 201)
            except Exception:  # noqa: BLE001
                good, pr = False, None
            ST.rec("s3_put", time.perf_counter() - t1, good, None if good else f"http_{getattr(pr, 'status_code', 'exc')}")
            self.chunks["put_ok" if good else "put_fail"] += 1
            if good:
                ack_items.append({"chunk_id": it["chunk_id"], "checksum": it["checksum"], "size_bytes": it["size_bytes"]})
        if not ack_items:
            return
        t2 = time.perf_counter()
        try:
            ar = await http.post(f"{B}/sessions/{self.sid}/biosignal-raw/ack", headers=H, json={"participant_id": self.pid, "chunks": ack_items})
        except Exception as e:  # noqa: BLE001
            ST.rec("ack", time.perf_counter() - t2, False, type(e).__name__)
            return
        ok = ar.status_code == 200
        ST.rec("ack", time.perf_counter() - t2, ok, None if ok else f"http_{ar.status_code}")
        if ok:
            j = ar.json()
            self.chunks["acked"] += j.get("acked", 0)
            self.chunks["ack_failed"] += j.get("failed", 0)

    async def run_idle(self, seconds):
        t_start = time.time()
        while time.time() - t_start < seconds:
            await asyncio.sleep(5)
            await self.call("live:presence", {"protocol_version": 2, "schema_version": 1, "session_id": self.sid, "instance_id": self.instance,
                                              "lease_generation": "1", "visibility": "foreground"}, "presence")


async def run(wearers, seconds, members):
    st = json.load(open(STATE_FILE))
    sid = st["session_id"]
    mem = st["members"][:members]
    assert len(mem) >= wearers, "멤버 수 부족"
    r = httpx.post(f"{B}/auth/login", json={"email": "counselor@test.com", "password": os.environ["LT40_COUNSELOR_PW"], "role": "counselor"}, timeout=20)
    token = r.json()["access_token"]
    host = Client("host", sid, token=token)
    clients = [Client(m["name"], sid, entry_credential=m["entry_credential"], participant_id=m["participant_id"], wearer=i < wearers) for i, m in enumerate(mem)]
    limits = httpx.Limits(max_connections=200, max_keepalive_connections=100)
    async with httpx.AsyncClient(timeout=60, limits=limits) as http:
        t_join0 = time.time()
        ok_host = await host.connect_join()
        res = await asyncio.gather(*(c.connect_join() for c in clients))
        join_ok = sum(1 for x in res if x) + (1 if ok_host else 0)
        total = len(clients) + 1
        ST.ev(f"입장 {join_ok}/{total} ({time.time() - t_join0:.1f}s)")
        print("입장", join_ok, "/", total, flush=True)
        live = [c for c, ok in zip(clients, res) if ok]
        await asyncio.gather(*(c.command("entry.enter", {}) for c in live))
        print("entry.enter 완료", flush=True)
        if ok_host:
            r = await host.command("session.start", {})
            ST.ev("session.start " + str((r or {}).get("status")) + " " + str((r or {}).get("code")))
        print("session.start 완료", flush=True)
        start_at = time.time() + 5
        t_run0 = time.time()
        jobs = []
        for c in live:
            jobs.append(c.run_wearer(seconds, http, start_at) if c.wearer else c.run_idle(seconds + 6))
        rs = await asyncio.gather(*jobs, return_exceptions=True)
        for e in rs:
            if isinstance(e, Exception):
                print("job 예외", repr(e)[:200], flush=True)
        t_run1 = time.time()
        print("시험 종료, 정리", flush=True)
        for c in live + [host]:
            c.stop.set()
        await asyncio.gather(*(c.sio.disconnect() for c in live + [host]), return_exceptions=True)
    out = {
        "started_at": t_run0, "ended_at": t_run1, "join": {"total": total, "ok": join_ok, "rate": round(join_ok / total, 4)},
        "disconnects": sum(1 for c in clients if c.disconnected), "stats": ST.summary(), "events": ST.events[:60],
        "participants": [{"name": c.label, "participant_id": c.pid, "wearer": c.wearer, "stream_id": c.stream, "sent_windows": c.sent_windows,
                          "acks": c.acks, "reject_codes": c.reject_codes, "chunks": c.chunks} for c in clients],
    }
    json.dump(out, open(RESULT_FILE, "w"), ensure_ascii=False, indent=1)
    print(json.dumps({k: out[k] for k in ("join", "disconnects", "stats")}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["setup", "run"])
    ap.add_argument("--members", type=int, default=39)
    ap.add_argument("--wearers", type=int, default=30)
    ap.add_argument("--seconds", type=int, default=600)
    a = ap.parse_args()
    if a.cmd == "setup":
        asyncio.run(setup(a.members))
    else:
        asyncio.run(run(a.wearers, a.seconds, a.members))
