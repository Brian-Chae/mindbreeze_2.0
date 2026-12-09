"""fix-aim-integration-1209: 상황 값 계약 단일화와 plan.situation 의 끝까지 전달."""

import uuid
from unittest.mock import patch

import pytest

from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from app.services import ai_meditation_situation as sit
from app.services.agent_llm import LLMUnavailableError
from app.tasks import ai_meditation_task as task
from tests.test_ai_meditation_338 import BASE, _flag_on  # noqa: F401
from tests.test_ai_meditation_339_context import _create, _member_consented

ENQUEUE = "app.tasks.ai_meditation_task.generate_ai_meditation.apply_async"
SCRIPT = {"segments": [{"text": "눈을 감아도 좋습니다.", "pause_after_s": 5}, {"text": "고마워요.", "pause_after_s": 5}]}


def test_허용값과_콘텐츠_규칙은_한_정의():
    assert prompts.SITUATIONS is sit.SITUATION_VALUES
    assert set(prompts.SITUATIONS) - {prompts.DEFAULT_SITUATION} == set(sit.SITUATIONS)
    assert "sitting" in sit.SITUATIONS and "seated" not in prompts.SITUATIONS
    assert "|".join(prompts.SITUATIONS) in prompts.PLAN_SYSTEM


def test_sitting_계획은_앉음_규칙으로_생성():
    _, plan = svc.build_plan({"situation": "sitting"}, 5)
    assert sit.SITUATIONS["sitting"].guide in prompts.build_script_system(plan["situation"])


@pytest.mark.parametrize("plan", [{"minutes": 5}, {"minutes": 5, "situation": "unknown"}])
def test_unknown_은_기존_프롬프트와_무보정(plan):
    with patch.object(svc, "generate_json", return_value=SCRIPT) as gen:
        segments = task.generate_segments([{"role": "user", "text": "피곤해요"}], {}, plan)
    assert gen.call_count == 1 and gen.call_args.args[0] == prompts.SCRIPT_SYSTEM
    assert segments[0]["text"] == SCRIPT["segments"][0]["text"]


def _talk(client, email: str) -> tuple[dict, str]:
    m = _member_consented(client, email)
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    with patch.object(svc, "_generate_text", return_value="좋아요, 눈은 뜬 채로 해 볼까요?"):
        client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "운전하면서 명상 하고 싶어"}, headers=m["h"])
    return m["h"], sid


def _plan(client, headers: dict, sid: str, llm, minutes: int) -> int:
    """계획 API 호출 — 발행된 생성 세대(gen)를 돌려준다."""
    with patch.object(svc, "generate_json", side_effect=[llm]), patch(ENQUEUE) as enqueue:
        res = client.post(f"{BASE}/sessions/{sid}/plan", json={"minutes": minutes}, headers=headers)
    assert res.status_code == 200, res.text
    return enqueue.call_args.kwargs["args"][1]


def _row(sid: str):
    from app.core.database import SessionLocal
    from app.models.ai_meditation import AiMeditationSession

    with SessionLocal() as db:
        return db.get(AiMeditationSession, uuid.UUID(sid))


def _generate(sid: str, gen: int) -> str:
    """생성 태스크 실행 — 첫 LLM 호출의 시스템 프롬프트를 돌려준다. TTS·S3 는 대체."""

    def _audio(index, text, prefix):
        return task.SegmentAudio(index=index, s3_key=f"{prefix}/{index}.mp3", duration_s=2.0)

    with patch.object(svc, "generate_json", return_value=SCRIPT) as llm, patch.object(
        task, "synthesize_and_upload", side_effect=_audio
    ):
        assert task.run_generation(sid, gen)["status"] == "ready"
    return llm.call_args_list[0].args[0]


def _assert_driving_output(sid: str, system: str) -> None:
    assert sit.SITUATIONS["driving"].guide in system
    texts = [s["text"] for s in _row(sid).segments]
    assert texts and not any("눈을 감" in t for t in texts)


@pytest.mark.parametrize(
    "replan_llm",
    [{}, {"situation": "unknown"}, {"situation": "sitting"}, LLMUnavailableError("x")],
    ids=["누락", "unknown", "다른값", "실패"],
)
def test_driving_은_생성과_길이_변경_재생성까지_유지(client, replan_llm):
    headers, sid = _talk(client, f"aimint-{uuid.uuid4().hex[:8]}@test.com")
    gen = _plan(client, headers, sid, {"situation": "driving"}, 5)
    _assert_driving_output(sid, _generate(sid, gen))

    again = _plan(client, headers, sid, replan_llm, 10)
    assert again == gen + 1
    plan = _row(sid).plan
    assert (plan["situation"], plan["minutes"]) == ("driving", 10)
    _assert_driving_output(sid, _generate(sid, again))


def test_첫_계획이_unknown_이면_재계획에서_알게_된_값을_쓴다(client):
    headers, sid = _talk(client, "aimint-late@test.com")
    _plan(client, headers, sid, LLMUnavailableError("x"), 5)
    assert _row(sid).plan["situation"] == "unknown"
    _plan(client, headers, sid, {"situation": "driving"}, 10)
    assert _row(sid).plan["situation"] == "driving"


@pytest.mark.parametrize("voice", ["Achird", "Gacrux", "없는목소리"])
def test_낭독_스타일은_톤만_담는다(voice):
    style = prompts.tts_style(voice).lower()
    for word in ("eye", "sit", "lie", "lying", "driv", "walk", "posture", "sleep"):
        assert word not in style.split() and f" {word}" not in style
    assert not any("가" <= c <= "힣" for c in style)


# ── 12/9 추가 결정: 초반 두 질문(눈 감기 가능 · 원하는 길이) ──


@pytest.mark.parametrize("live", [True, False])
def test_초반_두_질문_지시(live):
    system = prompts.build_chat_system(live=live)
    assert prompts.EYES_ASK_EXAMPLE in system and prompts.LENGTH_ASK_EXAMPLE in system
    for must in (
        "눈을 감고 편안하게 혼자 있을 수 있는",  # ①
        "몇 분",  # ②
        "어떤 상황인지 한 번만",  # 아니요 → 후속 1회 (Q3)
        "후속 질문 없이",  # 예 → 그대로 진행 (Q1·Q2)
        "다시 묻지 않는다",  # 이미 말함 (Q2·Q4·Q5)
        "지금은 5분이나 10분으로",  # Q6
        "길이는 한 번에 5분 또는 10분이다",  # SDD-345 전까지 유지
    ):
        assert must in system, must
    assert "어디서 무엇을 하는 중인지" not in system


def test_계획_프롬프트의_눈_감기_답_해석():
    assert "눈을 감고 편안하게 있을 수 있다고" in prompts.PLAN_SYSTEM


@pytest.mark.parametrize("question", ["EYES_ASK_EXAMPLE", "LENGTH_ASK_EXAMPLE"])
def test_초반_질문은_제안으로_판정되지_않고_그대로_전달(client, question):
    line = getattr(prompts, question)
    assert "명상" not in line and not svc._looks_like_offer(line)
    m = _member_consented(client, f"aimint-q-{uuid.uuid4().hex[:8]}@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    with patch.object(svc, "_generate_text", return_value=line):
        said = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "오늘 좀 피곤해"}, headers=m["h"]).json()
    assert said["reply"] == line
