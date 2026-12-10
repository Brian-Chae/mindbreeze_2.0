"""SDD-339 루프3 BE — 낱말 단위 동의, last_turn_id 완화, mmdb 재오픈, 해외 IP, 날씨 비동기, 도움 요청 승격, 제안 문장 회전. ID: QA339L3-NN."""

from __future__ import annotations

import json
from datetime import datetime
import os
import threading
import time
from pathlib import Path
from unittest.mock import patch

import pytest

from app.services import ai_meditation_context as ctx
from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from tests.test_ai_meditation_338 import BASE, _flag_on, _get_row  # noqa: F401
from tests.test_ai_meditation_339 import ENQ, PLAN_OUT
from tests.test_ai_meditation_339_context import (
    FRI_EVENING,
    GANGNAM_REC,
    OFFER,
    SEOUL_IP,
    _create,
    _fake_http,
    _member_consented,
    _say,
    _with_reader,
)

_TABLE = json.loads((Path(__file__).resolve().parents[2] / "specs" / "sdd-339-ai-meditation-v2" / "consent-cases.json").read_text(encoding="utf-8"))
_NOT = [c["text"] for c in _TABLE["consent_cases"] if c["expect"] != "consent"]
_YES = [c["text"] for c in _TABLE["consent_cases"] if c["expect"] == "consent"]
_OFFER_ITEM = [{"role": "ai", "text": OFFER, "offer": True}]


@pytest.fixture(autouse=True)
def _clean():
    ctx.clear_cache()
    ctx.reset_reader()
    yield
    ctx.clear_cache()
    ctx.reset_reader()


@pytest.mark.parametrize("text", _NOT)
def test_QA339L3_01_표의_거절_잡담은_어느_경로로도_동의가_아님(text):
    assert svc.is_consent_to_pending_offer(text) is False
    assert svc.explicit_start_after_offer(_OFFER_ITEM, text) is False


@pytest.mark.parametrize("text", ["그래서 오늘은 일찍 자려고요", "응급실 다녀왔어요", "시작이 반이죠 뭐", "운동 시작할게", "주말에 등산 해볼래", "회사에서 프로젝트 시작해서 바빠"])
def test_QA339L3_02_접두_일치_오전환_없음_글_경로(client, text):
    m = _member_consented(client, f"l3-{abs(hash(text)) % 99999}@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    for n in range(2):
        _say(client, m["h"], sid, f"이야기 {n}", "아 그랬구나.")
    _say(client, m["h"], sid, "피곤해요", f"그렇죠. {OFFER}")
    out, g = _say(client, m["h"], sid, text, "그렇군요 말고, 그랬어요?")
    assert out["action"] is None and g.call_count >= 1  # LLM 으로 이어짐(전환 없음)


def test_QA339L3_03_explicit_start_는_명상_또는_지시어와_행동_낱말이_있어야_함():
    for ok in ("그럼 명상 해볼래", "명상 해볼래", "그거 해줘", "한번 해보자", "그럼 한번 해볼게요"):
        assert svc.explicit_start_after_offer(_OFFER_ITEM, ok), ok
    for bad in ("시작해서 바빠", "해볼래", "그거 뭐예요", "그럼 안녕", "명상 어려워요"):
        assert not svc.explicit_start_after_offer(_OFFER_ITEM, bad), bad
    assert not svc.explicit_start_after_offer([{"role": "ai", "text": "x"}], "그럼 명상 해볼래")  # 권한 적 없음


def _setup_two_turns(client, email):
    m = _member_consented(client, email)
    sid = _create(client, m["h"], {"mode": "voice"}).json()["id"]
    return m, sid


def test_QA339L3_04_last_turn_id_는_AI_단독_턴도_통과(client):
    m, sid = _setup_two_turns(client, "l3-turn@test.com")
    url = f"{BASE}/sessions/{sid}/utterances"
    client.post(url, json={"items": [{"role": "user", "text": "피곤해요"}], "turn_id": "u1"}, headers=m["h"])
    client.post(url, json={"items": [{"role": "ai", "text": "아이고 고단했겠어요."}], "turn_id": "a1"}, headers=m["h"])
    with patch.object(svc, "generate_json", return_value=PLAN_OUT), patch(ENQ) as enq:
        pending = client.post(f"{BASE}/sessions/{sid}/plan", json={"last_turn_id": "zz"}, headers=m["h"])
        assert pending.status_code == 409 and pending.json()["detail"]["code"] == "AI_MED_TURN_PENDING"
        ok = client.post(f"{BASE}/sessions/{sid}/plan", json={"last_turn_id": "a1"}, headers=m["h"])
    assert ok.status_code == 200 and enq.call_count == 1


def test_QA339L3_05_mmdb_mtime_이_바뀌면_리더를_다시_연다(tmp_path):
    f = tmp_path / "db.mmdb"
    f.write_bytes(b"a")
    opened: list[object] = []

    class _Mod:
        @staticmethod
        def open_database(path):
            r = object()
            opened.append(r)
            return r

    with patch.object(ctx, "_geoip_path", return_value=str(f)), patch.dict("sys.modules", {"maxminddb": _Mod}):
        r1 = ctx._get_reader()
        assert ctx._get_reader() is r1 and len(opened) == 1  # 그대로면 재사용
        os.utime(f, (time.time() + 100, time.time() + 100))
        r2 = ctx._get_reader()
        assert r2 is not r1 and len(opened) == 2  # 교체 감지
        f.unlink()
        assert ctx._get_reader() is None  # 파일이 사라지면 조용히 폴백


def test_QA339L3_06_해외_IP면_지명_날씨_모두_생략하고_시간만():
    us = {"country": {"iso_code": "US"}, "subdivisions": [{"names": {"en": "California"}}], "location": {"latitude": 37.4, "longitude": -122.1}}
    _, p1, p2 = _with_reader(us)
    with p1, p2, patch.object(ctx, "_http_get_json", side_effect=AssertionError("해외 IP 는 날씨 조회 금지")), patch.object(ctx, "_fetch_in_background", side_effect=AssertionError("백그라운드 조회 금지")):
        out = ctx.build_context({"local_time": FRI_EVENING.isoformat()}, now=FRI_EVENING, client_ip=SEOUL_IP, session_key="s")
    assert out["context_line"] == "금요일 저녁 7시"
    assert "비" not in out["opening_line"]


def test_QA339L3_07_캐시_미스여도_즉시_반환하고_날씨는_나중에_반영():
    gate = threading.Event()

    def slow(url, timeout=1.5):
        gate.wait(5)
        return _fake_http(url)

    _, p1, p2 = _with_reader(GANGNAM_REC)
    with p1, p2, patch.object(ctx, "_http_get_json", side_effect=slow):
        t0 = time.perf_counter()
        out = ctx.build_context({"local_time": FRI_EVENING.isoformat()}, now=FRI_EVENING, client_ip=SEOUL_IP, session_key="sess-1")
        elapsed = time.perf_counter() - t0
        assert elapsed < 0.3 and out["context_line"] == "금요일 저녁 7시 · 서울"  # 외부 호출을 기다리지 않는다
        assert ctx.take_pending_weather("sess-1") is None
        gate.set()
        for _ in range(100):
            w = ctx.take_pending_weather("sess-1")
            if w:
                break
            time.sleep(0.02)
    assert w and w["sky"] == "맑음"
    assert ctx.context_line_with_weather(out["context_line"], w) == "금요일 저녁 7시 · 서울 · 맑음, 영하 2도 · 바람 조금"
    assert ctx.take_pending_weather("sess-1") is None  # 한 번만


def test_QA339L3_08_채워진_날씨는_다음_메시지의_context_line_에_반영(client):
    m = _member_consented(client, "l3-weather@test.com")
    # 서버는 실제 현재 시각과 26시간 넘게 어긋난 local_time 을 버린다 → 고정 날짜(FRI_EVENING)는 시간이 지나면 실패한다
    now_local = datetime.now(FRI_EVENING.tzinfo).isoformat()
    sid = _create(client, m["h"], {"mode": "text", "context": {"local_time": now_local}}).json()["id"]
    ctx._pending[sid] = (time.monotonic(), {"sky": "비", "temp": "8도", "wind": None})
    _, g = _say(client, m["h"], sid, "피곤해요", "아이고, 고단했겠어요.")
    assert "비, 8도" in g.call_args.args[0]
    assert ctx.take_pending_weather(sid) is None


def test_QA339L3_09_세션_생성_지연_측정(client):
    """캐시 미스 + 외부 날씨 3초 지연이어도 세션 생성 응답이 빠르다(p95 200ms 목표). 결과는 -s 로 출력."""
    gate = threading.Event()

    def slow(url, timeout=1.5):
        gate.wait(3)
        return _fake_http(url)

    m = _member_consented(client, "l3-latency@test.com")
    _, p1, p2 = _with_reader(GANGNAM_REC)
    times = []
    with p1, p2, patch.object(ctx, "_http_get_json", side_effect=slow):
        for _ in range(30):
            t0 = time.perf_counter()
            body = {"mode": "text", "context": {"local_time": FRI_EVENING.isoformat()}}
            with patch.object(svc, "_used_count", return_value=0):
                r = _create(client, m["h"], body)
            times.append((time.perf_counter() - t0) * 1000)
            assert r.status_code == 201 and r.json()["opening_line"].endswith("오늘 하루 어땠어요?")
        gate.set()
    times.sort()
    p95 = times[int(len(times) * 0.95) - 1]
    print(f"\n[QA339L3-09] create_session n=30 p50={times[15]:.1f}ms p95={p95:.1f}ms max={times[-1]:.1f}ms")
    assert p95 < 200


@pytest.mark.parametrize("ask", ["이 피로를 한 방에 날려버릴 방법 없을까? 너 뭐 아는 거 있어?", "어떻게 하면 좀 편해질까요", "나 좀 도와줘", "방법 좀 알려줘"])
def test_QA339L3_10_도움_요청은_선요청_제안으로_받고_좋아면_전환(client, ask):
    m = _member_consented(client, f"l3-help{abs(hash(ask)) % 99999}@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    out, g = _say(client, m["h"], sid, ask, "아이고, 많이 고단했겠어요.")  # 모델이 안 권해도
    assert out["suggest_meditation"] is True and any(out["reply"].endswith(l) for l in prompts.NUDGE_LINES)
    with patch.object(svc, "_generate_text", side_effect=AssertionError("LLM 호출 금지")):
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "좋아"}, headers=m["h"]).json()
    assert r["action"] == "start_meditation"


def test_QA339L3_11_방법이_없어요_같은_푸념은_선요청이_아님():
    assert not svc.user_asks_meditation("이젠 방법이 없어요")
    assert not svc.user_asks_meditation("싫어 도와주지 마")
    assert svc.user_asks_meditation("방법이 있을까요")


def test_QA339L3_12_제안_금지_턴에_모델이_명상을_말하면_삭제_대신_제안으로_승격(client):
    m = _member_consented(client, "l3-promote@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    for n in range(2):
        _say(client, m["h"], sid, f"이야기 {n}", "아 그랬구나.")
    # 3번째 답: 마무리 신호는 없지만(길고 구체적) 모델이 명상을 권했다 → 승격
    long_t = "오늘 회사에서 중요한 발표가 있었는데 생각보다 잘 안 풀려서 계속 마음에 남아요"
    out, g = _say(client, m["h"], sid, long_t, f"그랬어요. {OFFER}")
    assert g.call_count == 1 and out["suggest_meditation"] is True and OFFER in out["reply"]
    with patch.object(svc, "_generate_text", side_effect=AssertionError("LLM 호출 금지")):
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "좋아"}, headers=m["h"]).json()
    assert r["action"] == "start_meditation"


def test_QA339L3_13_3턴_미만_제안은_재생성_1회_뒤에도_권하면_삭제(client):
    m = _member_consented(client, "l3-regen@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    with patch.object(svc, "_generate_text", side_effect=[f"피곤하겠어요. {OFFER}", "아이고, 고단했겠어요."]) as g:
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "피곤해요"}, headers=m["h"]).json()
    assert g.call_count == 2 and r["suggest_meditation"] is False and "명상" not in r["reply"] and r["reply"] == "아이고, 고단했겠어요."
    with patch.object(svc, "_generate_text", side_effect=[OFFER, OFFER]) as g:
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "네 좀요"}, headers=m["h"]).json()
    assert g.call_count == 2 and r["reply"] == svc.CHAT_FALLBACK and "군요" not in r["reply"]


def test_QA339L3_14_제안_문장_변형은_모두_제안_판정이고_회전한다():
    assert len(prompts.NUDGE_LINES) >= 4
    for line in prompts.NUDGE_LINES:
        assert svc._looks_like_offer(line), line
    seen = {svc.nudge_line([{"role": "user", "text": "x"}] * n) for n in range(4)}
    assert seen == set(prompts.NUDGE_LINES)
    assert "군요" not in svc.CHAT_FALLBACK


def test_QA339L3_15_회원이_명상_같이_해볼까요_라고_청해도_선요청():
    assert svc.user_asks_meditation("마음을 가라앉히는 명상을 같이 해볼까요?")
    assert not svc.user_asks_meditation("명상은 좀 어려워요")
