"""fix-aim-situation-content: 상황별 명상 문장 규칙·후처리 검증."""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.services import agent_guard, ai_meditation_prompts as prompts
from app.services import ai_meditation_situation as sit
from app.services.agent_llm import LLMUnavailableError
from app.tasks import ai_meditation_task as task

EYES_OPEN = ("driving", "walking", "standing", "transit", "working")
TRANSCRIPT = [{"role": "user", "text": "피곤해요"}]
SUMMARY = {"tags": ["피곤"], "technique": "breath"}


def _segs(*texts: str) -> list[dict]:
    return [{"index": i, "text": t, "pause_after_s": 5.0} for i, t in enumerate(texts)]


def test_all_situations_defined():
    assert set(sit.SITUATIONS) == {"sitting", "standing", "walking", "driving", "transit", "working", "lying"}


@pytest.mark.parametrize("value", [None, "", "flying", 3, ["driving"]])
def test_unknown_situation_is_none(value):
    assert sit.normalize_situation(value) is None


def test_normalize_trims_and_lowercases():
    assert sit.normalize_situation(" Driving ") == "driving"


@pytest.mark.parametrize("situation", EYES_OPEN)
@pytest.mark.parametrize(
    "text",
    [
        "눈을 감아도 좋습니다.",
        "편안하게 눈을 감고 숨을 느껴 봅니다.",
        "두 눈을 살며시 감아 보셔도 좋아요.",
        "눈 감은 채로 머물러요.",
        "감은 눈 위로 빛을 느껴요.",
        "준비되면 천천히 눈을 뜹니다.",
        "언제든 눈을 뜨거나 멈춰도 돼요.",
        "눈꺼풀의 무게를 느껴 봅니다.",
        "눈이 스르르 감겨도 괜찮아요.",
        "자리에 누워 보셔도 좋아요.",
    ],
)
def test_eyes_open_situations_block(situation, text):
    assert sit.find_conflicts(text, situation)


@pytest.mark.parametrize(
    "situation,text",
    [
        ("driving", "그대로 잠으로 이어 가도 괜찮아요."),
        ("driving", "손을 무릎 위에 내려놓아요."),
        ("driving", "발가락을 조금씩 움직여 봅니다."),
        ("driving", "시선을 아래로 떨어뜨려 봅니다."),
        ("walking", "의자에 앉은 느낌을 살펴요."),
        ("standing", "편하게 앉아 보셔도 좋아요."),
        ("sitting", "바닥에 누워 보셔도 좋아요."),
        ("lying", "천천히 걸음을 옮겨 봅니다."),
        ("lying", "의자에 닿은 느낌을 살펴요."),
    ],
)
def test_situation_specific_blocks(situation, text):
    assert sit.find_conflicts(text, situation)


@pytest.mark.parametrize("situation", list(sit.SITUATIONS))
@pytest.mark.parametrize(
    "text",
    [
        "눈은 뜬 채 앞을 바라봅니다.",
        "눈은 그대로 두고 손의 감각을 느껴요.",
        "마음이 천천히 가라앉아도, 아니어도 괜찮아요.",
        "숨이 드나드는 것을 알아차려 봅니다.",
    ],
)
def test_no_false_positive(situation, text):
    assert sit.find_conflicts(text, situation) == []


def test_no_situation_never_conflicts():
    segments = _segs("눈을 감아도 좋습니다.")
    assert sit.find_conflicts(segments[0]["text"], None) == []
    assert sit.repair_segments(segments, None) == segments


@pytest.mark.parametrize("situation", list(sit.SITUATIONS))
def test_fallback_lines_are_safe(situation):
    rule = sit.SITUATIONS[situation]
    for line in (*rule.fallbacks, rule.safety_line):
        if not line:
            continue
        assert sit.find_conflicts(line, situation) == [], line
        assert agent_guard.sanitize(line, fallback="") == line, line
        assert not any(w in line for w in prompts.FORBIDDEN_WORDS), line
    assert any(sit.has_anchor(line, situation) for line in rule.fallbacks)


@pytest.mark.parametrize("situation", list(sit.SITUATIONS))
def test_repair_removes_conflicts_keeps_shape_and_adds_anchor(situation):
    segments = _segs(
        "함께 시작해요. 눈을 감고 자리에 누워 보세요.",
        "눈을 감고 누워서 천천히 걸음을 옮겨요.",
        "오늘 이 시간을 함께해 주셔서 고마워요.",
    )
    out = sit.repair_segments(segments, situation)
    assert [s["index"] for s in out] == [0, 1, 2]
    assert [s["pause_after_s"] for s in out] == [5.0, 5.0, 5.0]
    assert all(s["text"].strip() for s in out)
    if situation != "lying":
        assert all(sit.find_conflicts(s["text"], situation) == [] for s in out)
    assert any(sit.has_anchor(s["text"], situation) for s in out)
    assert segments[0]["text"].endswith("누워 보세요.")  # 원본 불변


def test_driving_safety_line_added_once():
    out = sit.repair_segments(_segs("운전대를 잡은 손을 느껴요.", "고마워요."), "driving")
    joined = " ".join(s["text"] for s in out)
    assert joined.count("세워") == 1
    again = sit.repair_segments(out, "driving")
    assert again == out


# ── 프롬프트 ──


@pytest.mark.parametrize("situation", [None, "flying"])
def test_prompts_unchanged_without_situation(situation):
    plan = {"minutes": 5, "title": "t", **({"situation": situation} if situation else {})}
    assert prompts.build_script_system(situation) == prompts.SCRIPT_SYSTEM
    assert prompts.script_user_prompt(TRANSCRIPT, SUMMARY, plan) == (
        "대화:\n사용자: 피곤해요\n\n오늘의 키워드: 피곤\n"
        f"본 기법: {prompts.TECHNIQUE_LABELS['breath']}\n목표 길이: 5분 (구간 14~18개)\n제목 후보: t\n\n명상 안내문 JSON:"
    )


@pytest.mark.parametrize("situation", list(sit.SITUATIONS))
def test_prompts_include_situation_rules(situation):
    rule = sit.SITUATIONS[situation]
    system = prompts.build_script_system(situation)
    assert rule.guide in system
    assert "앉아 있는 자리의 감각 → 준비되면 천천히 눈을 뜸" not in system
    if situation != "lying":
        assert "눈을 뜨지 않고 그대로 잠으로" not in system
    if situation in EYES_OPEN:
        assert "언제든 눈을 뜨거나" not in system
    user = prompts.script_user_prompt(TRANSCRIPT, SUMMARY, {"minutes": 10, "situation": situation})
    assert rule.label in user


# ── 태스크 파이프라인 ──

BAD = {"segments": [{"text": "눈을 감아도 좋습니다.", "pause_after_s": 5}, {"text": "고마워요.", "pause_after_s": 5}]}
GOOD = {"segments": [{"text": "시선은 도로에 두고 운전대를 느껴요. 힘들면 안전한 곳에 세워도 돼요.", "pause_after_s": 5}]}


def _run(situation, *results):
    with patch("app.services.ai_meditation_service.generate_json", side_effect=list(results)) as gen:
        segments = task.generate_segments(TRANSCRIPT, SUMMARY, {"minutes": 5, "situation": situation})
    return gen.call_count, segments


def test_pipeline_without_situation_single_call_untouched():
    calls, segments = _run(None, BAD)
    assert calls == 1 and segments[0]["text"] == "눈을 감아도 좋습니다."


def test_pipeline_clean_first_try():
    calls, segments = _run("driving", GOOD)
    assert calls == 1 and segments[0]["text"] == GOOD["segments"][0]["text"]


def test_pipeline_retries_once_then_uses_retry():
    calls, segments = _run("driving", BAD, GOOD)
    assert calls == 2 and segments[0]["text"] == GOOD["segments"][0]["text"]


@pytest.mark.parametrize("second", [BAD, LLMUnavailableError("x"), {"segments": []}])
def test_pipeline_repairs_when_retry_does_not_help(second):
    calls, segments = _run("driving", BAD, second)
    assert calls == 2 and len(segments) == 2
    assert all(sit.find_conflicts(s["text"], "driving") == [] for s in segments)
