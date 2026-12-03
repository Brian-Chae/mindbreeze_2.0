"""SDD-338 — AI 대화형 맞춤 명상 서버 테스트 (외부 호출 전부 모킹). 테스트 ID: QA338-NN (verify.md)."""

from __future__ import annotations

import io
import json
import logging
import wave
from unittest.mock import MagicMock, patch

import pytest

from app.config import settings
from app.services import ai_meditation_service as svc
from app.services.agent_llm import LLMUnavailableError
from tests import agent_helpers as H

BASE = "/api/v1/ai-meditation"
FAKE_KEY = "AIzaSyFAKE-KEY-SHOULD-NEVER-LEAK-0123456789"


@pytest.fixture(autouse=True)
def _flag_on(monkeypatch):
    monkeypatch.setattr(settings, "ai_meditation_enabled", True)
    monkeypatch.setattr(settings, "ai_meditation_free_sessions", 3)
    monkeypatch.setattr(settings, "gemini_api_key", FAKE_KEY)


def _member(client, email: str) -> dict:
    return H.register_client(client, email)


def _consent(client, h: dict) -> None:
    res = client.post(f"{BASE}/consent", json={"agree": True}, headers=h)
    assert res.status_code == 200, res.text


def _new_session(client, h: dict, mode: str = "text") -> dict:
    res = client.post(f"{BASE}/sessions", json={"mode": mode}, headers=h)
    assert res.status_code == 201, res.text
    return res.json()


def _ready_member(client, email: str, mode: str = "text") -> tuple[dict, dict]:
    m = _member(client, email)
    _consent(client, m["h"])
    return m, _new_session(client, m["h"], mode)


def _wav(seconds: float = 0.5, rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))
    return buf.getvalue()


# ── 플래그 · 동의 · 무료 횟수 · 권한 ────────────────────────────────


def test_QA338_01_플래그_off면_모든_엔드포인트_404(client, monkeypatch):
    m = _member(client, "aim-flag@test.com")
    monkeypatch.setattr(settings, "ai_meditation_enabled", False)
    sid = "00000000-0000-0000-0000-000000000001"
    calls = [
        ("get", "/status", None),
        ("post", "/consent", {"agree": True}),
        ("post", "/sessions", {"mode": "text"}),
        ("post", f"/sessions/{sid}/live-token", None),
        ("post", f"/sessions/{sid}/utterances", {"items": [{"role": "user", "text": "안녕"}]}),
        ("post", f"/sessions/{sid}/messages", {"text": "안녕"}),
        ("post", f"/sessions/{sid}/plan", {}),
        ("get", f"/sessions/{sid}", None),
        ("post", f"/sessions/{sid}/finish", {}),
    ]
    for method, path, body in calls:
        kwargs = {"headers": m["h"]}
        if body is not None:
            kwargs["json"] = body
        res = getattr(client, method)(f"{BASE}{path}", **kwargs)
        assert res.status_code == 404, (path, res.text)
        assert res.json()["detail"]["code"] == "AI_MEDITATION_DISABLED"


def test_QA338_02_동의_전_세션_생성은_403(client):
    m = _member(client, "aim-c1@test.com")
    res = client.post(f"{BASE}/sessions", json={"mode": "text"}, headers=m["h"])
    assert res.status_code == 403
    assert res.json()["detail"]["code"] == "AI_MED_CONSENT_REQUIRED"


def test_QA338_03_동의_후_상태(client):
    m = _member(client, "aim-c2@test.com")
    before = client.get(f"{BASE}/status", headers=m["h"]).json()
    assert before["consented"] is False
    _consent(client, m["h"])
    _consent(client, m["h"])  # 멱등
    st = client.get(f"{BASE}/status", headers=m["h"]).json()
    assert st == {"consented": True, "free_total": 3, "free_used": 0, "free_left": 3}


def test_QA338_04_무료_3회_뒤_4번째는_402(client):
    m = _member(client, "aim-free@test.com")
    _consent(client, m["h"])
    for _ in range(3):
        _new_session(client, m["h"])
    res = client.post(f"{BASE}/sessions", json={"mode": "text"}, headers=m["h"])
    assert res.status_code == 402
    assert res.json()["detail"]["code"] == "AI_MED_FREE_LIMIT"
    st = client.get(f"{BASE}/status", headers=m["h"]).json()
    assert st["free_left"] == 0 and st["free_used"] == 3


def test_QA338_05_상담사_역할은_403(client):
    c = H.register_counselor("aim-counselor@test.com")
    assert client.get(f"{BASE}/status", headers=c["h"]).status_code == 403
    assert client.post(f"{BASE}/sessions", json={"mode": "text"}, headers=c["h"]).status_code == 403


def test_QA338_06_다른_회원_세션은_404(client):
    _, sess = _ready_member(client, "aim-own@test.com", "voice")
    other = _member(client, "aim-other@test.com")
    sid = sess["id"]
    with patch.object(svc, "_post_json", return_value={"name": "auth_tokens/x"}):
        checks = [
            client.get(f"{BASE}/sessions/{sid}", headers=other["h"]),
            client.post(f"{BASE}/sessions/{sid}/plan", json={}, headers=other["h"]),
            client.post(
                f"{BASE}/sessions/{sid}/utterances",
                json={"items": [{"role": "user", "text": "안녕"}]},
                headers=other["h"],
            ),
            client.post(f"{BASE}/sessions/{sid}/live-token", headers=other["h"]),
            client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "안녕"}, headers=other["h"]),
            client.post(f"{BASE}/sessions/{sid}/finish", json={}, headers=other["h"]),
        ]
    assert [r.status_code for r in checks] == [404] * 6


# ── 임시 토큰 ──────────────────────────────────────────────────────


def test_QA338_07_live_token_요청_바디와_키_미노출(client):
    owner = H.register_client(client, "aim-tok3@test.com")
    _consent(client, owner["h"])
    sess = _new_session(client, owner["h"], "voice")

    captured: dict = {}
    fake_res = MagicMock()
    fake_res.json.return_value = {"name": "auth_tokens/abc123"}
    fake_res.raise_for_status.return_value = None

    def fake_post(url, headers=None, json=None, timeout=None):
        captured.update(url=url, headers=headers, body=json)
        return fake_res

    with patch("httpx.post", side_effect=fake_post):
        res = client.post(f"{BASE}/sessions/{sess['id']}/live-token", headers=owner["h"])
    assert res.status_code == 200, res.text
    body = captured["body"]
    assert captured["url"].endswith("/v1alpha/auth_tokens")
    assert captured["headers"]["x-goog-api-key"] == FAKE_KEY
    assert FAKE_KEY not in captured["url"]
    assert body["uses"] == 1
    setup = body["bidiGenerateContentSetup"]
    assert setup["model"] == "models/gemini-3.8-live"
    voice = setup["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"]
    assert voice == "Achird"
    system = setup["systemInstruction"]["parts"][0]["text"]
    assert "AI" in system and "109" in system
    assert body["expireTime"].endswith("Z") and body["newSessionExpireTime"].endswith("Z")
    out = res.json()
    assert out["token"] == "auth_tokens/abc123"
    assert out["model"] == "gemini-3.8-live" and out["voice"] == "Achird"
    assert out["ws_url"].startswith("wss://") and "access_token" not in out["ws_url"]
    assert FAKE_KEY not in json.dumps(out)


def test_QA338_08_live_token_4번째는_429(client):
    owner = _member(client, "aim-tok4@test.com")
    _consent(client, owner["h"])
    sess = _new_session(client, owner["h"], "voice")
    with patch.object(svc, "_post_json", return_value={"name": "auth_tokens/x"}):
        for _ in range(3):
            assert client.post(f"{BASE}/sessions/{sess['id']}/live-token", headers=owner["h"]).status_code == 200
        res = client.post(f"{BASE}/sessions/{sess['id']}/live-token", headers=owner["h"])
    assert res.status_code == 429
    assert res.json()["detail"]["code"] == "AI_MED_TOKEN_LIMIT"


def test_QA338_09_text_세션_live_token은_409(client):
    owner, sess = _ready_member(client, "aim-mm@test.com", "text")
    res = client.post(f"{BASE}/sessions/{sess['id']}/live-token", headers=owner["h"])
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "AI_MED_MODE_MISMATCH"


# ── 전사 · 위기 · 글 대화 ───────────────────────────────────────────


def test_QA338_10_위기_문장은_종료하고_이후_409(client):
    owner, sess = _ready_member(client, "aim-crisis@test.com", "voice")
    url = f"{BASE}/sessions/{sess['id']}/utterances"
    res = client.post(url, json={"items": [{"role": "user", "text": "다 끝내고 싶어요. 죽고 싶어요."}]}, headers=owner["h"])
    assert res.status_code == 200
    assert res.json() == {"stop": True, "crisis": True}
    assert client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()["status"] == "stopped_safety"
    after_msg = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "안녕"}, headers=owner["h"])
    after_plan = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
    for r in (after_msg, after_plan):
        assert r.status_code == 409
        assert r.json()["detail"]["code"] == "AI_MED_SESSION_CLOSED"


def test_QA338_10b_글_대화_위기_문장도_LLM_없이_종료(client):
    owner, sess = _ready_member(client, "aim-crisis2@test.com", "text")
    with patch.object(svc, "_generate_text", side_effect=AssertionError("LLM 호출 금지")):
        res = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "죽고 싶어요"}, headers=owner["h"])
    assert res.status_code == 200
    body = res.json()
    assert body["stop"] and body["crisis"] and "109" in body["reply"]


def test_QA338_11_utterances_일반은_누적되고_ai_발화는_감지_제외(client):
    owner, sess = _ready_member(client, "aim-utt@test.com", "voice")
    url = f"{BASE}/sessions/{sess['id']}/utterances"
    r1 = client.post(
        url,
        json={"items": [{"role": "ai", "text": "죽고 싶다는 말은 하지 마세요"}, {"role": "user", "text": "오늘 좀 피곤해요"}]},
        headers=owner["h"],
    )
    assert r1.json() == {"stop": False, "crisis": False}
    r2 = client.post(url, json={"items": [{"role": "user", "text": "어깨가 뻐근해요"}]}, headers=owner["h"])
    assert r2.json()["stop"] is False
    row = client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()
    assert row["turn_count"] == 2 and row["status"] == "talking"
    conn = H.db()
    try:
        from app.models.ai_meditation import AiMeditationSession

        db_row = conn.query(AiMeditationSession).filter(AiMeditationSession.id == sess["id"]).first()
        assert [t["role"] for t in db_row.transcript] == ["ai", "user", "user"]
    finally:
        conn.close()


def test_QA338_12_messages_일반_응답_금지어_제거_3턴_후_권유(client):
    owner, sess = _ready_member(client, "aim-msg@test.com", "text")
    url = f"{BASE}/sessions/{sess['id']}/messages"
    replies = iter(
        [
            "아이고, 길었겠어요. 어디가 제일 뻐근해요?",
            "그랬군요. 진단 결과 우울증이에요. 그래도 좀 쉬어요.",
            "맞아요, 그럴 때 있죠. 오늘 이야기로 짧은 명상 해 볼까요?",
            "아 그랬구나. 잠은 잘 잤어요?",
        ]
    )
    with patch.object(svc, "_generate_text", side_effect=lambda *a, **k: next(replies)):
        outs = [client.post(url, json={"text": f"이야기 {i}"}, headers=owner["h"]).json() for i in range(4)]
    # 3턴 전(2번째 답)에 모델이 권해도 서버가 제안으로 인정하지 않는 규칙은 339 테스트에서 따로 본다.
    assert all(o["reply"] for o in outs)
    assert "우울" not in outs[1]["reply"] and "진단" not in outs[1]["reply"]
    assert [o["suggest_meditation"] for o in outs] == [False, False, True, False]
    conn = H.db()
    try:
        from app.models.ai_meditation import AiMeditationSession

        db_row = conn.query(AiMeditationSession).filter(AiMeditationSession.id == sess["id"]).first()
        assert len(db_row.transcript) == 8
        assert db_row.transcript[0]["role"] == "user" and db_row.transcript[1]["role"] == "ai"
    finally:
        conn.close()


def test_QA338_12b_음성_세션도_글로_이어가고_음성_전사를_맥락으로_씀(client):
    owner, sess = _ready_member(client, "aim-v2t@test.com", "voice")
    client.post(
        f"{BASE}/sessions/{sess['id']}/utterances",
        json={"items": [{"role": "user", "text": "어깨가 뻐근해요"}, {"role": "ai", "text": "그랬군요."}]},
        headers=owner["h"],
    )
    seen: list = []

    def _fake(system, contents, **kw):
        seen.append(contents)
        return "그랬군요. 지금은 어때요?"

    with patch.object(svc, "_generate_text", side_effect=_fake):
        r = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "글로 할게요"}, headers=owner["h"])
    assert r.status_code == 200 and r.json()["reply"]
    assert "어깨가 뻐근해요" in str(seen[0])
    st = client.get(f"{BASE}/status", headers=owner["h"]).json()
    assert st["free_used"] == 1


def test_QA338_13_messages_LLM_실패는_503이고_전사_안_남음(client):
    owner, sess = _ready_member(client, "aim-llmfail@test.com", "text")
    with patch.object(svc, "_generate_text", side_effect=LLMUnavailableError("HTTPStatusError(500)")):
        res = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "안녕하세요"}, headers=owner["h"])
    assert res.status_code == 503
    assert res.json()["detail"]["code"] == "AI_MED_LLM_UNAVAILABLE"
    conn = H.db()
    try:
        from app.models.ai_meditation import AiMeditationSession

        db_row = conn.query(AiMeditationSession).filter(AiMeditationSession.id == sess["id"]).first()
        assert (db_row.transcript or []) == [] and db_row.turn_count == 0
    finally:
        conn.close()


def test_QA338_messages_길이_검증(client):
    owner, sess = _ready_member(client, "aim-len@test.com", "text")
    url = f"{BASE}/sessions/{sess['id']}/messages"
    assert client.post(url, json={"text": ""}, headers=owner["h"]).status_code == 422
    assert client.post(url, json={"text": "가" * 501}, headers=owner["h"]).status_code == 422


# ── 계획 ───────────────────────────────────────────────────────────


def test_QA338_14_plan_사용자_발화_0건은_422(client):
    owner, sess = _ready_member(client, "aim-empty@test.com", "text")
    res = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "AI_MED_EMPTY_TALK"


def test_QA338_15_plan_정상은_preparing_이고_태스크_1회(client):
    owner, sess = _ready_member(client, "aim-plan@test.com", "voice")
    client.post(
        f"{BASE}/sessions/{sess['id']}/utterances",
        json={"items": [{"role": "user", "text": "어깨가 뻐근하고 피곤해요"}]},
        headers=owner["h"],
    )
    llm_out = {
        "tags": ["피곤한 하루", "어깨 긴장", "쉬고 싶은 마음", "넷째 태그"],
        "line": "오늘 이야기로 만든 명상",
        "technique": "body_scan",
        "minutes": 10,
        "title": "어깨를 내려놓는 바디스캔",
    }
    with patch.object(svc, "generate_json", return_value=llm_out), patch(
        "app.tasks.ai_meditation_task.generate_ai_meditation.apply_async"
    ) as enqueue:
        res = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={"minutes": 5}, headers=owner["h"])
        again = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={"minutes": 5}, headers=owner["h"])
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "preparing"
    assert 1 <= len(body["summary"]["tags"]) <= 3
    assert body["plan"]["minutes"] == 5  # 요청 minutes 우선
    assert body["summary"]["technique"] == "body_scan"
    assert enqueue.call_count == 1  # 같은 요청 재호출은 멱등
    assert again.status_code == 200 and again.json()["status"] == "preparing"


def test_QA338_15b_plan_길이를_바꾸면_재생성(client):
    owner, sess = _ready_member(client, "aim-replan@test.com", "text")
    with patch.object(svc, "_generate_text", return_value="네, 말씀해 주세요."):
        client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "피곤해요"}, headers=owner["h"])
    out = {"tags": ["피곤"], "line": "한 줄", "technique": "breath", "minutes": 5, "title": "호흡"}
    with patch.object(svc, "generate_json", return_value=out), patch(
        "app.tasks.ai_meditation_task.generate_ai_meditation.apply_async"
    ) as enqueue:
        client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
        res = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={"minutes": 10}, headers=owner["h"])
    assert res.json()["plan"]["minutes"] == 10
    assert enqueue.call_count == 2
    assert [c.kwargs["args"][1] for c in enqueue.call_args_list] == [1, 2]


def test_QA338_plan_LLM_실패해도_기본_계획으로_진행(client):
    owner, sess = _ready_member(client, "aim-planfb@test.com", "text")
    with patch.object(svc, "_generate_text", return_value="네."):
        client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "피곤해요"}, headers=owner["h"])
    with patch.object(svc, "generate_json", side_effect=LLMUnavailableError("x")), patch(
        "app.tasks.ai_meditation_task.generate_ai_meditation.apply_async"
    ):
        res = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
    assert res.status_code == 200
    assert res.json()["summary"]["tags"] and res.json()["plan"]["minutes"] in (5, 10)


# ── 태스크 ─────────────────────────────────────────────────────────


def _prepare_session_in_db(email: str, *, minutes: int = 5) -> tuple[str, str]:
    """preparing 상태 세션을 DB 에 직접 만든다 — (session_id, user_id)."""
    import uuid

    from app.models.ai_meditation import AiMeditationSession
    from app.models.user import User

    conn = H.db()
    try:
        user = User(
            id=uuid.uuid4(), email=email, name="태스크", role="client", password_hash="x"
        )
        conn.add(user)
        conn.flush()
        row = AiMeditationSession(
            id=uuid.uuid4(),
            user_id=user.id,
            mode="text",
            status="preparing",
            turn_count=4,
            transcript=[{"role": "user", "text": "어깨가 뻐근해요", "at": "x"}],
            summary={"tags": ["어깨 긴장"], "line": "한 줄", "technique": "body_scan"},
            plan={"minutes": minutes, "title": "바디스캔", "gen": 1},
            segments=[],
        )
        conn.add(row)
        conn.commit()
        return str(row.id), str(user.id)
    finally:
        conn.close()


def _script(n: int = 4) -> dict:
    return {
        "title": "어깨를 내려놓는 바디스캔",
        "segments": [{"text": f"어깨의 무게를 느껴 봅니다 {i}.", "pause_after_s": 6} for i in range(n)],
    }


def _get_row(sid: str):
    from app.models.ai_meditation import AiMeditationSession

    conn = H.db()
    try:
        row = conn.query(AiMeditationSession).filter(AiMeditationSession.id == sid).first()
        conn.expunge(row)
        return row
    finally:
        conn.close()


def test_QA338_16_태스크는_구간을_저장하고_ready(client):
    from app.tasks import ai_meditation_task as task

    sid, uid = _prepare_session_in_db("aim-task1@test.com")
    uploads: dict[str, str] = {}

    def fake_upload(key, content, *, content_type="x"):
        uploads[key] = content_type
        return True

    with patch.object(svc, "generate_json", return_value=_script(4)), patch.object(
        task, "call_tts", return_value=_wav(1.0)
    ), patch.object(task, "wav_to_mp3", return_value=b"MP3DATA"), patch(
        "app.services.storage_service.upload_bytes", side_effect=fake_upload
    ):
        out = task.run_generation(sid, 1)
    assert out["status"] == "ready"
    row = _get_row(sid)
    assert row.status == "ready" and len(row.segments) == 4
    assert all(s["s3_key"].startswith(f"ai-meditation/{uid}/{sid}/") and s["s3_key"].endswith(".mp3") for s in row.segments)
    assert all(s["duration_s"] == 1.0 for s in row.segments)
    assert len(uploads) == 4 and set(uploads.values()) == {"audio/mpeg"}


def test_QA338_16b_ffmpeg_실패시_WAV로_올림(client):
    from app.tasks import ai_meditation_task as task

    sid, _ = _prepare_session_in_db("aim-task2@test.com")
    keys: list[str] = []
    with patch.object(svc, "generate_json", return_value=_script(2)), patch.object(
        task, "call_tts", return_value=_wav(0.5)
    ), patch.object(task, "wav_to_mp3", return_value=None), patch(
        "app.services.storage_service.upload_bytes", side_effect=lambda k, c, **kw: keys.append(k) or True
    ):
        assert task.run_generation(sid, 1)["status"] == "ready"
    assert keys and all(k.endswith(".wav") for k in keys)


def test_QA338_17_TTS_1회_실패는_재시도로_성공(client):
    from app.tasks import ai_meditation_task as task

    sid, _ = _prepare_session_in_db("aim-task3@test.com")
    calls = {"n": 0}

    def flaky(text):
        calls["n"] += 1
        if calls["n"] == 1:
            raise LLMUnavailableError("HTTPStatusError(503)")
        return _wav(0.3)

    with patch.object(svc, "generate_json", return_value=_script(1)), patch.object(
        task, "call_tts", side_effect=flaky
    ), patch.object(task, "wav_to_mp3", return_value=b"x"), patch(
        "app.services.storage_service.upload_bytes", return_value=True
    ):
        out = task.run_generation(sid, 1)
    assert out["status"] == "ready" and calls["n"] == 2


def test_QA338_17b_TTS_2회_실패는_failed_TTS_FAILED(client):
    from app.tasks import ai_meditation_task as task

    sid, _ = _prepare_session_in_db("aim-task4@test.com")
    with patch.object(svc, "generate_json", return_value=_script(3)), patch.object(
        task, "call_tts", side_effect=LLMUnavailableError("HTTPStatusError(500)")
    ), patch("app.services.storage_service.upload_bytes", return_value=True):
        out = task.run_generation(sid, 1)
    assert out == {"status": "failed", "error": "TTS_FAILED"}
    row = _get_row(sid)
    assert row.status == "failed" and row.error == "TTS_FAILED"


def test_QA338_17c_문장_생성_실패는_SCRIPT_FAILED(client):
    from app.tasks import ai_meditation_task as task

    sid, _ = _prepare_session_in_db("aim-task5@test.com")
    with patch.object(svc, "generate_json", side_effect=LLMUnavailableError("bad_json")):
        out = task.run_generation(sid, 1)
    assert out["status"] == "failed"
    assert _get_row(sid).error == "SCRIPT_FAILED"


def test_QA338_태스크는_다른_세대_gen이면_건너뜀(client):
    from app.tasks import ai_meditation_task as task

    sid, _ = _prepare_session_in_db("aim-task6@test.com")
    with patch.object(svc, "generate_json", side_effect=AssertionError("호출되면 안 됨")):
        assert task.run_generation(sid, 99)["status"] == "skipped"


def test_QA338_길이_보정_쉼을_비례_조정():
    from app.tasks import ai_meditation_task as task

    segs = [{"index": i, "text": "어깨의 무게를 느껴 봅니다.", "pause_after_s": 1.0} for i in range(15)]
    fitted = task.fit_pauses(segs, 5)
    total = task.total_estimated_s(fitted)
    assert abs(total - 300) <= 300 * 0.15 + 15  # 쉼 상한(30s)·반올림 여유
    # 이미 범위 안이면 그대로
    ok = [{"index": 0, "text": "가" * 40, "pause_after_s": 290.0 - 10}]
    assert task.fit_pauses([{**ok[0], "pause_after_s": 30.0}], 1)[0]["pause_after_s"] <= 30.0


def test_QA338_parse_script_금지문장_제거와_빈구간_버림():
    from app.tasks import ai_meditation_task as task

    title, segs = task.parse_script(
        {"title": "제목", "segments": [{"text": "", "pause_after_s": 3}, {"text": "숨이 자연스럽게 오가는 걸 느껴 봅니다.", "pause_after_s": "abc"}, "x"]}
    )
    assert len(segs) == 1 and segs[0]["index"] == 0 and segs[0]["pause_after_s"] == 5.0


def test_QA338_pcm_mime이면_WAV_헤더를_씌움():
    from app.tasks import ai_meditation_task as task

    wav = task.normalize_audio_to_wav(b"\x00\x00" * 24000, "audio/pcm;rate=24000")
    assert wav[:4] == b"RIFF" and task.wav_duration_s(wav) == 1.0
    already = _wav(0.2)
    assert task.normalize_audio_to_wav(already, "audio/wav") == already


def test_QA338_TTS_요청_바디와_키는_헤더로만():
    from app.tasks import ai_meditation_task as task

    captured: dict = {}
    res = MagicMock()
    res.raise_for_status.return_value = None
    import base64

    res.json.return_value = {
        "steps": [{"type": "model_output", "content": [
            {"type": "audio", "mime_type": "audio/wav", "data": base64.b64encode(_wav(0.1)).decode()}]}]
    }

    def fake_post(url, headers=None, json=None, timeout=None):
        captured.update(url=url, headers=headers, body=json)
        return res

    with patch("httpx.post", side_effect=fake_post):
        wav = task.call_tts("안녕하세요")
    assert wav[:4] == b"RIFF"
    assert captured["url"].endswith("/v1beta/interactions")
    assert FAKE_KEY not in captured["url"] and captured["headers"]["x-goog-api-key"] == FAKE_KEY
    body = captured["body"]
    assert body["model"] == "gemini-3.8-flash-tts"
    assert body["generation_config"]["speech_config"][0]["voice"] == "Achird"
    part = body["input"][0]["content"][0]
    # 본문은 문장만 — 스타일 지시는 annotations 로 분리(지시문 낭독 방지)
    assert part["text"] == "안녕하세요"
    assert part["annotations"][0]["type"] == "speech_metadata"


# ── 조회 · 마침 ─────────────────────────────────────────────────────


def test_QA338_18_GET은_준비된_구간만_audio_url(client):
    owner, sess = _ready_member(client, "aim-get@test.com", "text")
    from app.models.ai_meditation import AiMeditationSession

    conn = H.db()
    try:
        row = conn.query(AiMeditationSession).filter(AiMeditationSession.id == sess["id"]).first()
        row.status = "preparing"
        row.plan = {"minutes": 5, "title": "t", "gen": 1}
        row.segments = [
            {"index": 0, "text": "a", "pause_after_s": 3.0, "s3_key": "ai-meditation/u/s/0.mp3", "duration_s": 4.2},
            {"index": 1, "text": "b", "pause_after_s": 3.0},
        ]
        conn.commit()
    finally:
        conn.close()
    body = client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()
    assert body["segments_total"] == 2 and body["segments_ready"] == 1
    assert body["segments"][0]["audio_url"] and body["segments"][0]["duration_s"] == 4.2
    assert body["segments"][1]["audio_url"] is None and body["segments"][1]["duration_s"] is None
    assert "s3_key" not in json.dumps(body)
    assert "gen" not in body["plan"]


def test_QA338_19_finish_feeling_41자는_422_40자는_done(client):
    owner, sess = _ready_member(client, "aim-fin@test.com", "text")
    url = f"{BASE}/sessions/{sess['id']}/finish"
    assert client.post(url, json={"feeling": "가" * 41}, headers=owner["h"]).status_code == 422
    res = client.post(url, json={"feeling": "가" * 40}, headers=owner["h"])
    assert res.status_code == 200
    assert res.json()["status"] == "done" and res.json()["feeling"] == "가" * 40


# ── 로그 · 키 ───────────────────────────────────────────────────────


def test_QA338_20_로그에_키와_토큰_없음(client, caplog):
    import httpx

    owner, sess = _ready_member(client, "aim-log@test.com", "voice")

    def boom(url, headers=None, json=None, timeout=None):
        req = httpx.Request("POST", f"{url}?key={FAKE_KEY}")
        raise httpx.HTTPStatusError(f"boom {url}?key={FAKE_KEY}", request=req, response=httpx.Response(500, request=req))

    with caplog.at_level(logging.DEBUG), patch("httpx.post", side_effect=boom):
        res = client.post(f"{BASE}/sessions/{sess['id']}/live-token", headers=owner["h"])
        text_owner = _member(client, "aim-log2@test.com")
        _consent(client, text_owner["h"])
        ts = _new_session(client, text_owner["h"], "text")
        res2 = client.post(f"{BASE}/sessions/{ts['id']}/messages", json={"text": "안녕"}, headers=text_owner["h"])
    assert res.status_code == 503 and res2.status_code == 503
    assert FAKE_KEY not in caplog.text
    assert FAKE_KEY not in res.text and FAKE_KEY not in res2.text


def test_QA338_토큰_성공_로그에도_토큰값_없음(client, caplog):
    owner, sess = _ready_member(client, "aim-log3@test.com", "voice")
    with caplog.at_level(logging.DEBUG), patch.object(svc, "_post_json", return_value={"name": "auth_tokens/SECRET-TOKEN-VALUE"}):
        res = client.post(f"{BASE}/sessions/{sess['id']}/live-token", headers=owner["h"])
    assert res.status_code == 200
    assert "SECRET-TOKEN-VALUE" not in caplog.text


# ── 프롬프트 금지어 ──────────────────────────────────────────────────


def test_QA338_프롬프트에_출력_허용_문구_금지어_없음():
    from app.services import ai_meditation_prompts as p

    # 예시·권유 문구(AI 가 그대로 말할 수 있는 문장)에는 금지어가 없어야 한다.
    for text in (p.OPENING_LINE, svc.CRISIS_NOTICE, svc.CHAT_FALLBACK):
        for bad in ("점수", "등급", "스트레스", "우울", "진단", "치료", "위험", "보장", "완치", "HRV", "RMSSD"):
            assert bad not in text
    assert "109" in p.CHAT_SYSTEM and "AI" in p.CHAT_SYSTEM


def test_QA338_탈퇴_정리_시_명상_행과_낭독_음성_키를_모은다(client):
    """SDD-220 탈퇴 스위프가 AI 명상 기록을 본인 소유로 지우고 segments 안 S3 키를 원장에 올린다."""
    from app.services import account_deletion_sweep_service as sweep
    from app.models.ai_meditation import AiMeditationSession

    owner, sess = _ready_member(client, "aim-del@test.com", "text")
    assert "ai_meditation_sessions" in sweep.USER_OWNED
    assert "ai_meditation_sessions" not in sweep.uncovered_user_references()
    from app.core.database import SessionLocal
    import uuid as _uuid
    with SessionLocal() as db:
        row = db.get(AiMeditationSession, _uuid.UUID(sess["id"]))
        row.segments = [{"index": 0, "text": "숨", "pause_after_s": 3, "s3_key": "ai-meditation/x/0.mp3"}]
        db.commit()
        keys = sweep.collect_objects(db, row.user_id)
    assert ("s3", "ai-meditation/x/0.mp3") in keys


def test_QA338_대화_모델은_루시_모델로_넘어가지_않는다(monkeypatch):
    """dev 의 AGENT_LLM_MODEL=pro 계열은 thinkingBudget=0 을 거부(400) — 명상 대화는 flash 고정."""
    from app.services import ai_meditation_service as svc

    monkeypatch.setattr(settings, "agent_llm_model", "gemini-3.1-pro-preview")
    monkeypatch.setattr(settings, "ai_meditation_text_model", "")
    assert svc.text_model() == "gemini-2.5-flash"
    monkeypatch.setattr(settings, "ai_meditation_text_model", "gemini-3.5-flash")
    assert svc.text_model() == "gemini-3.5-flash"
