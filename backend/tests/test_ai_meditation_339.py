"""SDD-339 — 서버 계약·프롬프트·생성 안정화 테스트 (외부 호출 전부 모킹). 테스트 ID: QA339-NN (verify.md V4~V7)."""

from __future__ import annotations

import json
from unittest.mock import MagicMock, patch

import pytest

from app.config import settings
from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from app.services.agent_llm import LLMUnavailableError
from tests import agent_helpers as H
from tests.test_ai_meditation_338 import (
    BASE,
    _consent,
    _flag_on,  # noqa: F401  (autouse fixture 재사용)
    _get_row,
    _new_session,
    _prepare_session_in_db,
    _ready_member,
    _script,
)

ENQ = "app.tasks.ai_meditation_task.generate_ai_meditation.apply_async"
PLAN_OUT = {"tags": ["피곤"], "line": "한 줄", "technique": "breath", "minutes": 5, "title": "호흡"}


def _talk_until_offer(client, owner, sid, turns: int = 3) -> dict:
    """회원 답 turns 번 — 마지막 AI 답만 명상 제안 문장(제안 판정은 모델 응답 기준)."""
    last: dict = {}
    for n in range(turns):
        reply = "그럼 이제 간단히 명상 한번 해볼까요?" if n == turns - 1 else "아 그랬구나. 몸은 어때요?"
        with patch.object(svc, "_generate_text", return_value=reply):
            last = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": f"이야기 {n}"}, headers=owner["h"]).json()
    return last


# ── 프롬프트·토큰 ───────────────────────────────────────────────────


def test_QA339_01_전환_문장_상수와_프롬프트_규칙():
    assert prompts.TRANSITION_LINE == "좋아요, 지금 이야기로 명상을 만들어 볼게요"
    assert prompts.TRANSITION_LINE in prompts.CHAT_SYSTEM
    assert "start_meditation" in prompts.CHAT_SYSTEM
    assert "직접 안내하지 않는다" in prompts.CHAT_SYSTEM
    for bad in ("점수", "등급", "스트레스", "우울", "진단", "치료", "위험", "보장", "완치"):
        assert bad not in prompts.TRANSITION_LINE


def test_QA339_02_live_token_setup_에_start_meditation_도구_잠금(client):
    owner, sess = _ready_member(client, "aim339-tok@test.com", "voice")
    captured: dict = {}
    fake_res = MagicMock()
    fake_res.json.return_value = {"name": "auth_tokens/t1"}
    fake_res.raise_for_status.return_value = None

    def fake_post(url, headers=None, json=None, timeout=None):
        captured["body"] = json
        return fake_res

    with patch("httpx.post", side_effect=fake_post):
        res = client.post(f"{BASE}/sessions/{sess['id']}/live-token", headers=owner["h"])
    assert res.status_code == 200
    setup = captured["body"]["bidiGenerateContentSetup"]
    decl = setup["tools"][0]["functionDeclarations"][0]
    assert decl["name"] == "start_meditation"
    assert decl["parameters"] == {"type": "OBJECT", "properties": {}}
    assert prompts.TRANSITION_LINE in setup["systemInstruction"]["parts"][0]["text"]


# ── 글 대화: 동의 → action ──────────────────────────────────────────


@pytest.mark.parametrize("text", ["좋아", "응", "시작하자", "그래", "좋아요!", "응응.", "네 좋아요", "해볼래"])
def test_QA339_03_제안_뒤_완결_동의는_고정_문구와_action(client, text):
    owner, sess = _ready_member(client, f"aim339-yes-{abs(hash(text))}@test.com", "text")
    last = _talk_until_offer(client, owner, sess["id"])
    assert last["suggest_meditation"] is True and last["action"] is None
    with patch.object(svc, "_generate_text", side_effect=AssertionError("LLM 호출 금지")):
        res = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": text}, headers=owner["h"])
    body = res.json()
    assert res.status_code == 200
    assert body["action"] == "start_meditation"
    assert body["reply"] == prompts.TRANSITION_LINE
    row = _get_row(sess["id"])
    assert row.transcript[-1]["text"] == prompts.TRANSITION_LINE and row.transcript[-2]["text"] == text


@pytest.mark.parametrize("text", ["아니 더 얘기할래", "응… 아니 더 얘기할래", "싫어", "나중에 할래", "글쎄", "좋은데 오늘은 말고"])
def test_QA339_04_거절_애매는_action_없음(client, text):
    owner, sess = _ready_member(client, f"aim339-no-{abs(hash(text))}@test.com", "text")
    _talk_until_offer(client, owner, sess["id"])
    with patch.object(svc, "_generate_text", return_value="네, 더 얘기해요."):
        body = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": text}, headers=owner["h"]).json()
    assert body["action"] is None and body["reply"] != prompts.TRANSITION_LINE


def test_QA339_05_제안_노출_전_응은_일반_대화(client):
    owner, sess = _ready_member(client, "aim339-early@test.com", "text")
    with patch.object(svc, "_generate_text", return_value="네, 말씀해 주세요.") as gen:
        body = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "응"}, headers=owner["h"]).json()
    assert gen.called and body["action"] is None


def test_QA339_06_거절_뒤_옛_제안은_부활하지_않음(client):
    owner, sess = _ready_member(client, "aim339-revive@test.com", "text")
    _talk_until_offer(client, owner, sess["id"], turns=3)  # 4번째 응답에서 제안 노출
    with patch.object(svc, "_generate_text", return_value="네."):
        client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "오늘은 힘들었어"}, headers=owner["h"])
    # 제안이 노출된 마지막 AI 턴 뒤에 일반 AI 턴(제안 없음)이 끼면 '응' 은 동의가 아니다 — 여기서는 직접 transcript 로 재현
    from app.core.database import SessionLocal
    from app.models.ai_meditation import AiMeditationSession
    import uuid as _uuid

    with SessionLocal() as db:
        r = db.get(AiMeditationSession, _uuid.UUID(sess["id"]))
        r.transcript = [*r.transcript, {"role": "user", "text": "아니", "at": "x"}, {"role": "ai", "text": "그래요 더 얘기해요", "at": "x"}]
        db.commit()
    with patch.object(svc, "_generate_text", return_value="네."):
        body = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "응"}, headers=owner["h"]).json()
    assert body["action"] is None


def test_QA339_07_동의처럼_보이는_위기_문장도_안전_우선(client):
    owner, sess = _ready_member(client, "aim339-safe@test.com", "text")
    _talk_until_offer(client, owner, sess["id"])
    with patch.object(svc, "_generate_text", side_effect=AssertionError("LLM 호출 금지")):
        body = client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "응 죽고 싶어요"}, headers=owner["h"]).json()
    assert body["crisis"] is True and body["stop"] is True and body["action"] is None


# ── utterances: turn_id 멱등 · P0 안전 ──────────────────────────────


def test_QA339_08_turn_id_재전송은_한_번만_저장(client):
    owner, sess = _ready_member(client, "aim339-turn@test.com", "voice")
    url = f"{BASE}/sessions/{sess['id']}/utterances"
    payload = {"items": [{"role": "user", "text": "어깨가 뻐근해요"}], "turn_id": "t-1"}
    r1 = client.post(url, json=payload, headers=owner["h"])
    r2 = client.post(url, json=payload, headers=owner["h"])
    assert r1.json() == r2.json() == {"stop": False, "crisis": False}
    row = _get_row(sess["id"])
    assert [i["text"] for i in row.transcript] == ["어깨가 뻐근해요"] and row.turn_count == 1
    # 항목별 turn_id 도 허용
    r3 = client.post(url, json={"items": [{"role": "user", "text": "피곤해요", "turn_id": "t-2"}]}, headers=owner["h"])
    assert r3.status_code == 200 and len(_get_row(sess["id"]).transcript) == 2


def test_QA339_09_turn_id_없는_구형_요청도_동작(client):
    owner, sess = _ready_member(client, "aim339-legacy@test.com", "voice")
    url = f"{BASE}/sessions/{sess['id']}/utterances"
    for _ in range(2):
        assert client.post(url, json={"items": [{"role": "user", "text": "안녕"}]}, headers=owner["h"]).status_code == 200
    assert len(_get_row(sess["id"]).transcript) == 2


def test_QA339_10_위기_턴_재전송은_stop_유지(client):
    owner, sess = _ready_member(client, "aim339-crisis-retry@test.com", "voice")
    url = f"{BASE}/sessions/{sess['id']}/utterances"
    p = {"items": [{"role": "user", "text": "죽고 싶어요"}], "turn_id": "c-1"}
    assert client.post(url, json=p, headers=owner["h"]).json() == {"stop": True, "crisis": True}
    again = client.post(url, json=p, headers=owner["h"])
    assert again.status_code == 200 and again.json() == {"stop": True, "crisis": True}


def test_QA339_11_plan_은_마지막_발화_미저장이면_거부(client):
    owner, sess = _ready_member(client, "aim339-pending@test.com", "voice")
    url = f"{BASE}/sessions/{sess['id']}/utterances"
    client.post(url, json={"items": [{"role": "user", "text": "피곤해요"}], "turn_id": "a"}, headers=owner["h"])
    with patch.object(svc, "generate_json", return_value=PLAN_OUT), patch(ENQ) as enqueue:
        pending = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={"last_turn_id": "b"}, headers=owner["h"])
        assert pending.status_code == 409 and pending.json()["detail"]["code"] == "AI_MED_TURN_PENDING"
        assert enqueue.call_count == 0
        client.post(url, json={"items": [{"role": "user", "text": "어깨도요"}], "turn_id": "b"}, headers=owner["h"])
        ok = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={"last_turn_id": "b"}, headers=owner["h"])
    assert ok.status_code == 200 and enqueue.call_count == 1


def test_QA339_12_plan_은_위기_발화가_저장돼_있으면_생성_거부(client):
    owner, sess = _ready_member(client, "aim339-p0@test.com", "voice")
    from app.core.database import SessionLocal
    from app.models.ai_meditation import AiMeditationSession
    import uuid as _uuid

    with SessionLocal() as db:  # 검사를 거치지 않고 들어간 위기 발화(경쟁 상황) 재현
        r = db.get(AiMeditationSession, _uuid.UUID(sess["id"]))
        r.transcript = [{"role": "user", "text": "죽고 싶어요", "at": "x"}]
        db.commit()
    with patch.object(svc, "generate_json", side_effect=AssertionError("호출 금지")), patch(ENQ) as enqueue:
        res = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
    assert res.status_code == 409 and enqueue.call_count == 0
    assert client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()["status"] == "stopped_safety"


# ── plan 단일 enqueue · 세대 ───────────────────────────────────────


def test_QA339_13_generation_필드와_세대_증가(client):
    owner, sess = _ready_member(client, "aim339-gen@test.com", "text")
    assert sess["generation"] == 0
    with patch.object(svc, "_generate_text", return_value="네."):
        client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "피곤해요"}, headers=owner["h"])
    with patch.object(svc, "generate_json", return_value=PLAN_OUT), patch(ENQ):
        a = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"]).json()
        b = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={"minutes": 10}, headers=owner["h"]).json()
    assert a["generation"] == 1 and b["generation"] == 2
    assert client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()["generation"] == 2


def test_QA339_14_동시_요청_패자는_enqueue_안_함(client):
    """LLM 호출 중 다른 요청이 먼저 상태를 바꾸면(패자) 최신 상태만 돌려준다."""
    owner, sess = _ready_member(client, "aim339-race@test.com", "text")
    with patch.object(svc, "_generate_text", return_value="네."):
        client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "피곤해요"}, headers=owner["h"])
    from app.core.database import SessionLocal

    def racing_llm(*a, **k):  # 승자가 먼저 plan 을 확정하는 상황
        with SessionLocal() as db:
            from app.models.ai_meditation import AiMeditationSession
            import uuid as _uuid

            r = db.get(AiMeditationSession, _uuid.UUID(sess["id"]))
            r.status = "preparing"
            r.plan = {"minutes": 5, "title": "승자", "gen": 1}
            db.commit()
        return PLAN_OUT

    with patch.object(svc, "generate_json", side_effect=racing_llm), patch(ENQ) as enqueue:
        res = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
    assert res.status_code == 200 and enqueue.call_count == 0
    assert res.json()["generation"] == 1 and res.json()["plan"]["title"] == "승자"


def test_QA339_15_발행_실패는_failed_로_복구_가능하고_재시도는_새_세대(client):
    owner, sess = _ready_member(client, "aim339-enqfail@test.com", "text")
    with patch.object(svc, "_generate_text", return_value="네."):
        client.post(f"{BASE}/sessions/{sess['id']}/messages", json={"text": "피곤해요"}, headers=owner["h"])
    with patch.object(svc, "generate_json", return_value=PLAN_OUT), patch(ENQ, side_effect=RuntimeError("broker down")):
        res = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
    assert res.status_code == 200 and res.json()["status"] == "failed"
    with patch.object(svc, "generate_json", return_value=PLAN_OUT), patch(ENQ) as enqueue:
        retry = client.post(f"{BASE}/sessions/{sess['id']}/plan", json={}, headers=owner["h"])
    assert retry.json()["status"] == "preparing" and retry.json()["generation"] == 2
    assert enqueue.call_count == 1


# ── 워커: 세대 획득 · prefix ───────────────────────────────────────


def test_QA339_16_같은_세대_중복_배달은_한_번만_실행(client):
    from app.tasks import ai_meditation_task as task

    sid, _ = _prepare_session_in_db("aim339-claim@test.com")
    with patch.object(svc, "generate_json", return_value=_script(1)), patch.object(
        task, "synthesize_and_upload"
    ) as synth:
        synth.side_effect = lambda i, t, prefix: task.SegmentAudio(index=i, s3_key=f"{prefix}/{i}.mp3", duration_s=1.0)
        first = task.run_generation(sid, 1)
        second = task.run_generation(sid, 1)
    assert first["status"] == "ready"
    assert second["status"] == "skipped"  # ready 이후 중복 배달
    assert synth.call_count == 1


def test_QA339_17_claimed_gen_이면_preparing_이어도_건너뜀(client):
    from app.core.database import SessionLocal
    from app.models.ai_meditation import AiMeditationSession
    from app.tasks import ai_meditation_task as task
    import uuid as _uuid

    sid, _ = _prepare_session_in_db("aim339-claim2@test.com")
    with SessionLocal() as db:
        r = db.get(AiMeditationSession, _uuid.UUID(sid))
        r.plan = {**r.plan, "claimed_gen": 1}
        db.commit()
    with patch.object(svc, "generate_json", side_effect=AssertionError("호출 금지")):
        assert task.run_generation(sid, 1)["status"] == "skipped"


def test_QA339_18_S3_prefix_에_gen_이_들어감(client):
    from app.tasks import ai_meditation_task as task

    sid, uid = _prepare_session_in_db("aim339-prefix@test.com")
    seen: list[str] = []

    def fake(i, t, prefix):
        seen.append(prefix)
        return task.SegmentAudio(index=i, s3_key=f"{prefix}/{i}.mp3", duration_s=1.0)

    with patch.object(svc, "generate_json", return_value=_script(2)), patch.object(task, "synthesize_and_upload", side_effect=fake):
        task.run_generation(sid, 1)
    assert set(seen) == {f"ai-meditation/{uid}/{sid}/g1"}


def test_QA339_19_기존_s3_key_도_그대로_읽힘(client):
    from app.core.database import SessionLocal
    from app.models.ai_meditation import AiMeditationSession
    import uuid as _uuid

    owner, sess = _ready_member(client, "aim339-legacykey@test.com", "text")
    with SessionLocal() as db:
        r = db.get(AiMeditationSession, _uuid.UUID(sess["id"]))
        r.status = "ready"
        r.segments = [{"index": 0, "text": "숨", "pause_after_s": 3, "s3_key": "ai-meditation/u/s/0.mp3", "duration_s": 2.0}]
        db.commit()
    body = client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()
    assert body["segments"][0]["audio_url"] and body["segments_ready"] == 1


def test_QA339_20_GET_마다_새로_서명(client):
    from app.core.database import SessionLocal
    from app.models.ai_meditation import AiMeditationSession
    import uuid as _uuid

    owner, sess = _ready_member(client, "aim339-sign@test.com", "text")
    with SessionLocal() as db:
        r = db.get(AiMeditationSession, _uuid.UUID(sess["id"]))
        r.segments = [{"index": 0, "text": "숨", "pause_after_s": 3, "s3_key": "ai-meditation/u/s/0.mp3", "duration_s": 2.0}]
        db.commit()
    calls: list[str] = []

    def fake_presign(key):
        calls.append(key)
        return f"https://s3.example/{key}?sig={len(calls)}"

    with patch.object(svc, "presign_audio", side_effect=fake_presign):
        a = client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()
        b = client.get(f"{BASE}/sessions/{sess['id']}", headers=owner["h"]).json()
    assert a["segments"][0]["audio_url"] != b["segments"][0]["audio_url"] and len(calls) == 2
    assert svc.AUDIO_URL_TTL_SEC == 600


def test_QA339_21_생성_계측_로그에_발화_본문_없음(client, caplog):
    import logging

    from app.tasks import ai_meditation_task as task

    sid, _ = _prepare_session_in_db("aim339-log@test.com")
    with caplog.at_level(logging.INFO), patch.object(svc, "generate_json", return_value=_script(1)), patch.object(
        task, "synthesize_and_upload", side_effect=lambda i, t, p: task.SegmentAudio(index=i, s3_key=f"{p}/{i}.mp3", duration_s=1.0)
    ):
        task.run_generation(sid, 1)
    assert "생성 완료" in caplog.text
    assert "어깨가 뻐근해요" not in caplog.text
    assert json.dumps(caplog.text)  # 직렬화 가능
