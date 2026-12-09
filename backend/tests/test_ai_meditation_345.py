"""SDD-345 — AI 명상 최대 60분·점진 생성 (외부 호출 전부 모킹). 테스트 ID 는 verify.md 의 V 번호."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest

from app.config import settings
from app.services import ai_meditation_length as length
from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from app.services import ai_meditation_situation as situations
from app.services.agent_llm import LLMUnavailableError
from app.tasks import ai_meditation_task as task
from tests import agent_helpers as H
from tests.test_ai_meditation_338 import BASE, FAKE_KEY, _get_row, _prepare_session_in_db, _ready_member, _wav


@pytest.fixture(autouse=True)
def _flag_on(monkeypatch):
    monkeypatch.setattr(settings, "ai_meditation_enabled", True)
    monkeypatch.setattr(settings, "ai_meditation_free_sessions", 3)
    monkeypatch.setattr(settings, "gemini_api_key", FAKE_KEY)


def _line(tag: str, i: int) -> dict:
    return {"text": f"{tag} {i}번째로 어깨의 무게와 드나드는 숨을 가만히 느껴 봅니다 천천히 머물러도 괜찮아요", "pause_after_s": 6}


def _head(intro: int = 8, anchors: int = 8, closing: int = 5) -> dict:
    return {
        "title": "긴 쉼",
        "intro": [_line("도입", i) for i in range(intro)],
        "anchors": [{"text": f"숨 {i}번, 드나드는 숨을 느껴 봅니다."} for i in range(anchors)],
        "closing": [_line("마무리", i) for i in range(closing)],
    }


def _llm(head=None, middle: int = 40, middle_error: bool = False):
    def fake(system, user, **kwargs):
        if '"anchors"' in system:
            return head or _head()
        if middle_error:
            raise LLMUnavailableError("bad_json")
        return {"segments": [_line("본문", i) for i in range(middle)]}

    return fake


def _run(sid: str, *, llm=None, tts=None, fill: bool = True):
    calls: list[str] = []

    def fake_tts(text):
        calls.append(text)
        if tts:
            tts(text)
        return _wav(0.2)

    with patch.object(svc, "generate_json", side_effect=llm or _llm()), patch.object(
        task, "call_tts", side_effect=fake_tts
    ), patch.object(task, "wav_to_mp3", return_value=b"MP3"), patch.object(
        task, "wav_duration_s", return_value=12.0
    ), patch("app.services.storage_service.upload_bytes", return_value=True), patch.object(
        task.fill_ai_meditation, "apply_async"
    ) as enqueue:
        first = task.run_generation(sid, 1)
        mid = _get_row(sid)
        second = task.run_fill(sid, 1) if fill and enqueue.called else None
    return first, second, mid, calls, enqueue


def _patch_row(sid: str, **changes):
    from app.models.ai_meditation import AiMeditationSession

    conn = H.db()
    try:
        row = conn.query(AiMeditationSession).filter(AiMeditationSession.id == sid).first()
        for key, value in changes.items():
            setattr(row, key, value)
        conn.commit()
    finally:
        conn.close()


# ── 길이 규칙 ──


@pytest.mark.parametrize("minutes,slots,unique", [(20, 36, 30), (30, 46, 34), (45, 58, 38), (60, 70, 42)])
def test_V3_길이표(minutes, slots, unique):
    s = length.shape(minutes)
    assert (s.slots, s.unique) == (slots, unique)
    assert s.intro + s.closing + s.anchors + s.body == unique


def test_V3_클램프와_긴_명상_경계():
    assert [length.clamp_minutes(m) for m in (3, 5, 25, 60, 90)] == [5, 5, 25, 60, 60]
    assert not length.is_long(10) and length.is_long(11)
    assert length.pause_cap("driving") == 45 and length.pause_cap("lying") == 90


@pytest.mark.parametrize(
    "texts,expected",
    [
        (["30분이요"], 30), (["삼십 분 정도"], 30), (["반 시간만 해줘"], 30), (["한 시간 해줘"], 60), (["1시간"], 60),
        (["25분만 쉴래"], 25), (["3분만"], 3), (["90분 해줘"], 90), (["1시간 30분 명상"], 90), (["두 시간짜리"], 120),
        (["운전하면서 30분 명상 해줘"], 30),
        (["회의가 30분 걸렸어"], None), (["버스를 40분 기다렸어"], None), (["집까지 30분 거리야"], None),
        (["30분 뒤에 나가"], None), (["15분은 길어요"], None), (["하나는 두 시간이나 했어"], None),
        (["30분이요", "아니 45분으로 할래요"], 45),
    ],
)
def test_V13_대화_길이_해석(texts, expected):
    assert svc.extract_minutes(texts) == expected


def test_V14_계획은_60으로_맞추고_원래_값을_남긴다():
    _, plan = svc.build_plan({}, 90)
    assert plan["minutes"] == 60 and plan["requested_minutes"] == 90
    assert svc.build_plan({"minutes": 25}, None)[1]["minutes"] == 25
    assert "requested_minutes" not in svc.build_plan({}, 30)[1]


def test_V18_5분_10분_고정_문구_없음():
    texts = [prompts.CHAT_SYSTEM, prompts.PLAN_SYSTEM, prompts.SHAPE_ASK_EXAMPLE,
             svc._phase_note({"ask_shape": True, "allowed": False, "n": 3})]
    for t in texts:
        for banned in ("5분 또는 10분", "5분이나 10분", "5 또는 10", "조금 길게 10분", "10분보다 긴"):
            assert banned not in t
    assert "60분" in prompts.CHAT_SYSTEM


def test_V12_API_길이_범위_세대_상한(client):
    m, sess = _ready_member(client, "aim345-api@test.com")
    url = f"{BASE}/sessions/{sess['id']}"
    client.post(f"{url}/utterances", json={"items": [{"role": "user", "text": "쉬고 싶어요"}]}, headers=m["h"])
    for bad in (4, 61):
        assert client.post(f"{url}/plan", json={"minutes": bad}, headers=m["h"]).status_code == 422
    with patch.object(svc, "generate_json", return_value={}), patch(
        "app.tasks.ai_meditation_task.generate_ai_meditation.apply_async"
    ) as enqueue:
        for minutes in (30, 60, 20, 45):
            res = client.post(f"{url}/plan", json={"minutes": minutes}, headers=m["h"])
            assert res.status_code == 200 and res.json()["plan"]["minutes"] == minutes
        again = client.post(f"{url}/plan", json={"minutes": 45}, headers=m["h"])
        over = client.post(f"{url}/plan", json={"minutes": 10}, headers=m["h"])
    assert again.status_code == 200 and enqueue.call_count == 4
    assert over.status_code == 409 and over.json()["detail"]["code"] == "AI_MED_REGEN_LIMIT"
    assert client.get(f"{BASE}/status", headers=m["h"]).json()["free_used"] == 1  # V36


# ── 눈 뜬 명상 ──


def _talk(*pairs):
    return [{"role": r, "text": t} for r, t in pairs]


@pytest.mark.parametrize(
    "transcript,expected",
    [
        (_talk(("ai", prompts.EYES_ASK_EXAMPLE), ("user", "아니요")), True),
        (_talk(("user", "지금 눈은 못 감아요")), True),
        (_talk(("ai", prompts.EYES_ASK_EXAMPLE), ("user", "네 괜찮아요")), False),
        (_talk(("user", "아니 그건 아니고")), False),
    ],
)
def test_V76_눈_감을_수_없음_판정(transcript, expected):
    assert svc.cannot_close_eyes(transcript) is expected


def test_V76_눈_뜬_명상_규칙():
    plan = {"situation": "unknown", "eyes_open": True}
    assert situations.rule_key(plan) == "eyes_open"
    assert situations.rule_key({"situation": "driving", "eyes_open": True}) == "driving"
    assert situations.find_conflicts("눈을 감고 누워 봅니다.", "eyes_open")
    assert length.pause_cap("eyes_open") == 45
    assert "눈" in prompts.build_script_system("eyes_open")
    assert "eyes_open" not in situations.SITUATION_VALUES


# ── 점진 생성 ──


@pytest.mark.parametrize("minutes", [20, 30, 45, 60])
def test_V60_긴_명상은_도입만으로_재생_가능하고_나머지를_채운다(client, minutes):
    sid, _ = _prepare_session_in_db(f"aim345-p{minutes}@test.com", minutes=minutes)
    first, second, mid, calls, enqueue = _run(sid)
    assert first["status"] == "partial" and enqueue.call_count == 1
    mid_view = svc.serialize_session(mid)
    assert mid_view["progress"]["playable"] and mid_view["progress"]["ready"] < mid_view["progress"]["total"]
    assert second["status"] == "ready"
    row = _get_row(sid)
    shape = length.shape(minutes)
    assert row.status == "ready" and len(row.segments) == len(mid.segments) >= shape.slots
    assert [s["index"] for s in row.segments] == list(range(len(row.segments)))
    assert all(s.get("s3_key") for s in row.segments)
    assert len(calls) == len(set(calls)) <= shape.unique
    total = sum(task.estimate_speech_s(s["text"]) + s["pause_after_s"] for s in row.segments)
    assert abs(total - minutes * 60) <= minutes * 60 * 0.05
    assert max(s["pause_after_s"] for s in row.segments) <= 90
    assert row.segments[-1]["section"] == "closing" and 6 <= row.segments[-1]["pause_after_s"] <= 8


def test_V19_운전_60분은_쉼_45초_이하와_안전_안내(client):
    sid, _ = _prepare_session_in_db("aim345-drive@test.com", minutes=60)
    row = _get_row(sid)
    _patch_row(sid, plan={**row.plan, "situation": "driving"})
    _run(sid)
    segments = _get_row(sid).segments
    assert max(s["pause_after_s"] for s in segments) <= 45
    assert not situations.script_conflicts(segments, "driving")
    assert sum("세워" in s["text"] for s in segments) >= 2


def test_V61_준비분이_180초_미만이면_재생_불가():
    def seg(i, ready):
        return {"index": i, "text": "숨", "pause_after_s": 48, **({"s3_key": "k", "duration_s": 12} if ready else {})}

    p = task.progress_of([seg(0, True), seg(1, True), seg(2, False), seg(3, True)], minutes=30, status="preparing")
    assert (p["ready"], p["ready_prefix"], p["ready_prefix_s"], p["playable"]) == (3, 2, 120, False)
    assert task.progress_of([seg(i, i < 3) for i in range(5)], minutes=30, status="preparing")["playable"]


def test_V26_도입_실패는_failed(client):
    sid, _ = _prepare_session_in_db("aim345-f1@test.com", minutes=30)

    def boom(text):
        if text.startswith("도입 1번"):
            raise LLMUnavailableError("500")

    first, _, _, _, enqueue = _run(sid, tts=boom)
    assert first["status"] == "failed" and not enqueue.called
    assert _get_row(sid).status == "failed"


def test_V25_본문_실패는_앵커로_대체(client):
    sid, _ = _prepare_session_in_db("aim345-f2@test.com", minutes=30)

    def boom(text):
        if text.startswith("본문 1번"):
            raise LLMUnavailableError("500")

    _, second, _, calls, _ = _run(sid, tts=boom)
    row = _get_row(sid)
    assert second["status"] == "ready" and all(s.get("s3_key") for s in row.segments)
    assert not any(s["text"].startswith("본문 1번") for s in row.segments)
    assert sum(c.startswith("본문 1번") for c in calls) == 4  # 즉시 1회 + 2차 1회, 각각 재시도 포함
    assert not row.plan.get("degraded")


def test_V27_앵커도_없으면_침묵_대체하고_degraded(client):
    sid, _ = _prepare_session_in_db("aim345-f3@test.com", minutes=60)

    def boom(text):
        if not text.startswith(("도입", "마무리")):
            raise LLMUnavailableError("500")

    _, second, _, _, _ = _run(sid, tts=boom)
    row = _get_row(sid)
    silent = [s for s in row.segments if s.get("state") == "silent"]
    assert second["status"] == "ready" and silent and row.plan["degraded"]
    assert all(s["text"] == "" and s["pause_after_s"] > 0 for s in silent)
    assert svc._is_history_row(row)  # V72
    view = svc.serialize_session(row)
    assert view["progress"]["ready"] == view["segments_total"]


def test_V9_2차_대본_실패는_앵커로_채워_ready(client):
    sid, _ = _prepare_session_in_db("aim345-f4@test.com", minutes=30)
    _, second, _, _, _ = _run(sid, llm=_llm(middle_error=True))
    assert second["status"] == "ready" and all(s.get("s3_key") for s in _get_row(sid).segments)


def test_V9_1차_대본_부족은_SCRIPT_FAILED(client):
    sid, _ = _prepare_session_in_db("aim345-f5@test.com", minutes=30)
    first, _, _, _, _ = _run(sid, llm=_llm(head=_head(intro=1)))
    assert first == {"status": "failed", "error": "SCRIPT_FAILED"}


def test_V27_짧은_명상은_뒤쪽_실패를_침묵_대체(client):
    sid, _ = _prepare_session_in_db("aim345-f6@test.com", minutes=5)

    def boom(text):
        if "5번째" in text:
            raise LLMUnavailableError("500")

    llm = lambda *a, **k: {"title": "t", "segments": [_line("짧은", i) for i in range(14)]}  # noqa: E731
    first, _, _, _, enqueue = _run(sid, llm=llm, tts=boom)
    row = _get_row(sid)
    assert first["status"] == "ready" and not enqueue.called
    assert row.segments[5]["state"] == "silent"


def test_V65_fill_중복_배달은_한_번만(client):
    sid, _ = _prepare_session_in_db("aim345-dup@test.com", minutes=30)
    _, second, _, _, _ = _run(sid)
    assert second["status"] == "ready" and task.run_fill(sid, 1)["status"] == "skipped"


def test_V71_생성_중_마치면_끝까지_만들고_done(client):
    sid, uid = _prepare_session_in_db("aim345-fin@test.com", minutes=30)
    _run(sid, fill=False)
    conn = H.db()
    try:
        assert svc.finish(conn, uid, sid, "그대로예요").status == "preparing"
    finally:
        conn.close()
    with patch.object(svc, "generate_json", side_effect=_llm()), patch.object(
        task, "call_tts", return_value=_wav(0.2)
    ), patch.object(task, "wav_to_mp3", return_value=b"x"), patch(
        "app.services.storage_service.upload_bytes", return_value=True
    ):
        task.run_fill(sid, 1)
    row = _get_row(sid)
    assert row.status == "done" and row.feeling == "그대로예요"


def test_V29_끊긴_생성은_한_번_재발행_뒤_채워서_ready(client):
    sid, uid = _prepare_session_in_db("aim345-stall@test.com", minutes=30)
    _run(sid, fill=False)
    old = (datetime.now(timezone.utc) - timedelta(seconds=400)).isoformat()

    def get():
        conn = H.db()
        try:
            return svc.recover_stalled(conn, svc.get_owned_session(conn, uid, sid)).status
        finally:
            conn.close()

    with patch.object(task.fill_ai_meditation, "apply_async") as enqueue:
        assert get() == "preparing" and not enqueue.called  # 대기 중(heartbeat 없음)
        _patch_row(sid, plan={**_get_row(sid).plan, "heartbeat": old})
        assert get() == "preparing" and enqueue.call_count == 1
        assert get() == "preparing" and enqueue.call_count == 1
        _patch_row(sid, plan={**_get_row(sid).plan, "heartbeat": old})
        assert get() == "ready"
    assert all(s.get("s3_key") or s.get("state") == "silent" for s in _get_row(sid).segments)


def test_V28_시간_제한은_도입이_있으면_ready(client):
    from celery.exceptions import SoftTimeLimitExceeded

    sid, _ = _prepare_session_in_db("aim345-limit@test.com", minutes=30)
    _run(sid, fill=False)
    with patch.object(task, "run_fill", side_effect=SoftTimeLimitExceeded()):
        task.fill_ai_meditation(sid, 1)
    assert _get_row(sid).status == "ready"
    assert task.fill_ai_meditation.soft_time_limit == 900 and task.generate_ai_meditation.time_limit == 960
