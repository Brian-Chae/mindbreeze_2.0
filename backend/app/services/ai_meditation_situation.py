"""AI 명상 상황별 규칙 — 프롬프트 지침과 생성 문장 후처리 검증(순수 함수).

`plan["situation"]` 값이 없거나 모르는 값이면 아무것도 바꾸지 않는다(기존 동작).
프롬프트 지시만으로는 출력을 보장할 수 없어, 상황과 충돌하는 문장은 저장·음성 합성 전에 한 번 더 걸러낸다.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

# ── 금지 표현 ──
_EYE_ADVERBS = r"(?:(?:살며시|살짝|가만히|지그시|천천히|부드럽게|편안히|편안하게|편하게|스르르|잠시|모두|반쯤|꼭|다시)\s*)*"
# '눈은 뜬 채'·'눈을 뜨고'·'감각' 은 걸리지 않아야 한다.
_EYES = (
    rf"눈(?:을|도|은)?\s*{_EYE_ADVERBS}감(?!각)",
    r"감은\s*(?:두\s*)?눈",
    rf"눈이\s*{_EYE_ADVERBS}감(?!각)",
    rf"눈(?:을|도)?\s*{_EYE_ADVERBS}(?:뜹|떠|뜨거나|뜨며|뜨면|뜨셔|뜨시|뜨지|뜨는|뜨도록|뜰)",
    r"눈꺼풀",
    r"눈을\s*내려",
)
_LIE = (r"눕|누워|누운|누우|누울",)
_SIT = (r"(?<!가라)(?<!내려)앉", r"의자|방석")
_STAND = (r"일어서|(?<![가-힣])서\s*있|선\s*채",)
_WALK = (r"걸음|걸으|걸어\s*(?:보|가)|걷(?!어)",)
_DRIVE = (r"운전|핸들|신호\s*대기",)
_SLEEP = (r"잠으로|잠에\s*(?:들|드|빠)|잠이\s*들|잠들어도|잠\s*속으로|스르르\s*잠",)
_GAZE_DOWN = (r"시선을\s*(?:\S+\s)?(?:아래|내려|떨)",)
_DRIVING_BODY = (
    r"손(?:을|은)?\s*(?:\S+\s)?(?:무릎|가슴|배\s|배에|배\s*위|허벅지)",
    r"(?:손을|운전대를)\s*(?:\S+\s)?(?:떼|놓|내려)",
    r"(?:손|온몸)(?:의|에)?\s*힘을\s*(?:모두\s*|완전히\s*)?(?:빼|풀|내려)",
    r"발가락",
)


@dataclass(frozen=True)
class SituationRule:
    label: str
    intro: str  # 도입 지시(기본 지시의 자세 가정을 대체)
    outro: str  # 일상 복귀 동작 순서
    guide: str  # 상황 규칙(프롬프트에 덧붙임)
    forbidden: tuple[str, ...]
    anchors: str  # 권장 감각 앵커(정규식)
    fallbacks: tuple[str, ...]  # 걸러져 빈 구간을 채우는 안전 문장. 첫 문장은 앵커를 담는다.
    safety_line: str = ""
    safety_pattern: str = ""


SITUATIONS: dict[str, SituationRule] = {
    "driving": SituationRule(
        label="운전 중",
        intro="시간을 알리고, 눈은 평소처럼 도로에 둔 채 듣고 운전이 늘 먼저이며 언제든 흘려들어도 된다고 알림",
        outro="자연스러운 숨 한 번 → 운전대를 잡은 손의 감각 → 도로와 주변 소리를 또렷하게 알아차리며 운전을 이어 감",
        guide=(
            "- 듣는 사람은 지금 운전하고 있다. 눈을 감거나 뜨라는 말, 눈꺼풀·시선을 내리라는 말을 절대 쓰지 않는다. 시선은 평소처럼 도로에 둔다.\n"
            "- 쓸 수 있는 감각: 운전대를 잡은 손, 시트에 닿은 등과 엉덩이, 호흡, 엔진·타이어 소리, 신호를 기다리는 순간의 숨 한 번.\n"
            "- 손을 떼거나 자세를 바꾸거나 발을 움직이게 하지 않는다. 몸의 힘을 모두 빼거나 졸음·잠으로 이끄는 표현을 쓰지 않는다. 또렷하고 편안한 상태를 돕는다.\n"
            "- 도입에 한 번만 부드럽게: 졸리거나 주의가 흐려지면 안전한 곳에 잠시 세워도 좋다고 알린다."
        ),
        forbidden=_EYES + _LIE + _SLEEP + _GAZE_DOWN + _DRIVING_BODY,
        anchors=r"운전대|핸들|도로|시트|신호|타이어|엔진",
        fallbacks=(
            "시선은 도로에 둔 채, 운전대에 닿은 손의 감각을 알아차려 봅니다.",
            "시트에 닿은 등의 느낌을 가볍게 알아차려 봅니다.",
            "자연스럽게 드나드는 숨을 느껴 봅니다.",
        ),
        safety_line="졸리거나 주의가 흐려지면 안전한 곳에 잠시 세워도 좋아요.",
        safety_pattern=r"세워|세우|정차",
    ),
    "walking": SituationRule(
        label="걷는 중",
        intro="시간을 알리고, 눈은 뜬 채 걸으며 듣고 언제든 멈춰도 된다고 알림",
        outro="자연스러운 숨 한 번 → 발바닥이 땅에 닿는 느낌 → 주변의 풍경과 소리를 알아차리며 걸음을 이어 감",
        guide=(
            "- 듣는 사람은 지금 걷고 있다. 눈을 감거나 뜨라는 말, 앉거나 누우라는 말을 쓰지 않는다. 눈은 뜬 채 앞을 본다.\n"
            "- 쓸 수 있는 감각: 발바닥이 땅에 닿고 떨어지는 느낌, 걸음과 호흡이 함께 가는 리듬, 팔의 흔들림, 바람과 주변 소리.\n"
            "- 걷는 속도를 억지로 바꾸게 하지 않고, 졸음·잠으로 이끌지 않는다. 길과 주변을 살피는 것이 먼저다."
        ),
        forbidden=_EYES + _LIE + _SIT + _SLEEP + _GAZE_DOWN + _DRIVE,
        anchors=r"발바닥|걸음",
        fallbacks=(
            "발바닥이 땅에 닿는 느낌을 걸음마다 알아차려 봅니다.",
            "걸음과 숨이 함께 가는 것을 가볍게 느껴 봅니다.",
            "앞을 바라보며 주변의 소리를 들어 봅니다.",
        ),
    ),
    "standing": SituationRule(
        label="서 있는 중",
        intro="시간을 알리고, 눈은 뜬 채 서서 듣고 언제든 멈춰도 된다고 알림",
        outro="자연스러운 숨 한 번 → 두 발에 실린 무게를 느끼며 어깨를 가볍게 움직임 → 주변의 모습과 소리를 알아차림",
        guide=(
            "- 듣는 사람은 지금 서 있다. 눈을 감거나 뜨라는 말, 앉거나 누우라는 말을 쓰지 않는다.\n"
            "- 쓸 수 있는 감각: 두 발바닥에 실린 무게, 살짝 풀어 둔 무릎, 좌우로 잡히는 균형, 호흡, 주변 소리."
        ),
        forbidden=_EYES + _LIE + _SIT + _SLEEP + _DRIVE,
        anchors=r"발바닥|발의 무게|두 발|무릎|균형",
        fallbacks=(
            "두 발에 실린 몸의 무게를 알아차려 봅니다.",
            "무릎을 살짝 풀고 균형을 느껴 봅니다.",
            "자연스럽게 드나드는 숨을 느껴 봅니다.",
        ),
    ),
    "sitting": SituationRule(
        label="앉아 있는 중",
        intro="시간·자세를 알리고 언제든 눈을 뜨거나 멈춰도 된다고 알림",
        outro="자연스러운 숨 한 번 → 손가락·발가락을 조금씩 움직임 → 주변 소리와 앉은 자리의 감각 → 감았던 눈이 있다면 천천히 뜸",
        guide=(
            "- 듣는 사람은 앉아 있다. 눕거나 걷게 하지 않는다.\n"
            "- 쓸 수 있는 감각: 의자나 바닥에 닿은 엉덩이와 허벅지, 등의 자세, 손이 놓인 느낌, 호흡."
        ),
        forbidden=_LIE + _WALK + _DRIVE,
        anchors=r"의자|앉|자세|엉덩이",
        fallbacks=(
            "의자에 닿은 몸의 느낌을 알아차려 봅니다.",
            "편안한 자세에서 자연스러운 숨을 느껴 봅니다.",
        ),
    ),
    "transit": SituationRule(
        label="대중교통 이동 중",
        intro="시간을 알리고, 눈은 뜬 채 지금 자세 그대로 듣고 내릴 곳을 챙기며 언제든 멈춰도 된다고 알림",
        outro="자연스러운 숨 한 번 → 어깨를 가볍게 움직임 → 안내 방송과 주변을 알아차리며 내릴 곳을 확인함",
        guide=(
            "- 듣는 사람은 버스나 지하철 같은 대중교통에 타고 있다. 서 있을 수도 있다. 눈을 감거나 뜨라는 말, 누우라는 말, 졸음·잠으로 이끄는 말을 쓰지 않는다.\n"
            "- 쓸 수 있는 감각: 좌석이나 손잡이에 닿은 느낌, 바닥의 진동, 몸의 흔들림, 호흡, 주변 소리. 큰 동작은 시키지 않는다."
        ),
        forbidden=_EYES + _LIE + _SLEEP + _DRIVE,
        anchors=r"좌석|시트|손잡이|흔들|진동",
        fallbacks=(
            "몸이 살며시 흔들리는 느낌을 알아차려 봅니다.",
            "바닥에서 전해지는 진동을 느껴 봅니다.",
            "자연스럽게 드나드는 숨을 느껴 봅니다.",
        ),
    ),
    "working": SituationRule(
        label="업무 중",
        intro="시간을 알리고, 눈은 뜬 채 하던 자리에서 듣고 언제든 멈춰도 된다고 알림",
        outro="자연스러운 숨 한 번 → 손가락과 어깨를 조금씩 움직임 → 주변을 둘러보고 하던 일로 돌아감",
        guide=(
            "- 듣는 사람은 일하는 중이다. 눈을 감거나 뜨라는 말, 누우라는 말, 졸음·잠으로 이끄는 말을 쓰지 않는다.\n"
            "- 쓸 수 있는 감각: 책상에 닿은 손끝, 의자와 바닥의 접촉, 어깨의 무게, 호흡. 주위에 티 나지 않는 작은 동작만 안내한다."
        ),
        forbidden=_EYES + _LIE + _SLEEP + _DRIVE,
        anchors=r"책상|의자|손끝|키보드|화면",
        fallbacks=(
            "손끝이 닿아 있는 곳의 감각을 알아차려 봅니다.",
            "어깨의 무게를 느끼며 자연스럽게 숨 쉬어 봅니다.",
        ),
    ),
    "lying": SituationRule(
        label="누워 있는 중",
        intro="시간·자세를 알리고 언제든 눈을 뜨거나 멈춰도 된다고 알림",
        outro="자연스러운 숨 한 번 → 손가락·발가락을 조금씩 움직임 → 몸이 닿은 바닥의 감각 → 준비되면 눈을 뜸(잠들 시간이면 그대로 쉼)",
        guide=(
            "- 듣는 사람은 누워 있다. 앉거나 서거나 걷게 하지 않는다.\n"
            "- 몸의 무게가 바닥에 실리는 느낌을 바탕으로, 발끝에서 머리까지 차례로 살피는 바디스캔을 중심에 둔다."
        ),
        forbidden=_SIT + _STAND + _WALK + _DRIVE,
        anchors=r"누워|누운|몸의 무게|등이|바닥에 닿",
        fallbacks=(
            "몸의 무게가 바닥에 실리는 느낌을 알아차려 봅니다.",
            "자연스럽게 드나드는 숨을 느껴 봅니다.",
        ),
    ),
}

# 상황은 모르지만 눈을 감을 수 없다고 한 경우 — plan["situation"] 값이 아니라 plan["eyes_open"] 으로 고른다.
EYES_OPEN = "eyes_open"
RULES: dict[str, SituationRule] = {
    **SITUATIONS,
    EYES_OPEN: SituationRule(
        label="눈을 감을 수 없는 상황",
        intro="시간을 알리고, 눈은 뜬 채 지금 자세 그대로 듣고 언제든 멈춰도 된다고 알림",
        outro="자연스러운 숨 한 번 → 손가락과 어깨를 조금씩 움직임 → 주변의 모습과 소리를 알아차리며 하던 일로 돌아감",
        guide=(
            "- 듣는 사람은 눈을 감을 수 없다. 무엇을 하는 중인지는 모른다. 눈을 감거나 뜨라는 말, 눕거나 자세를 바꾸라는 말, 졸음·잠으로 이끄는 말을 쓰지 않는다.\n"
            "- 쓸 수 있는 감각: 호흡, 발바닥이나 몸이 닿은 느낌, 손의 감각, 주변 소리와 눈에 보이는 것."
        ),
        forbidden=_EYES + _LIE + _SLEEP + _DRIVE,
        anchors=r"발바닥|손|소리|보이는",
        fallbacks=("눈은 편하게 둔 채, 손에 닿는 느낌을 알아차려 봅니다.", "자연스럽게 드나드는 숨을 느껴 봅니다."),
    ),
}


def rule_key(plan: dict) -> str | None:
    """계획에 적용할 규칙 — 알려진 상황이 먼저, 없으면 눈 뜬 명상."""
    return normalize_situation(plan.get("situation")) or (EYES_OPEN if plan.get("eyes_open") else None)


# 허용값의 단일 정의 — 규칙이 있는 상황 + 모름. 대화·계획 프롬프트와 plan["situation"] 검증이 이 값을 쓴다.
DEFAULT_SITUATION = "unknown"
SITUATION_VALUES: tuple[str, ...] = (*SITUATIONS, DEFAULT_SITUATION)

_COMPILED = {key: tuple(re.compile(p) for p in rule.forbidden) for key, rule in RULES.items()}
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?。…])\s+|\n+")


def normalize_situation(value: object) -> str | None:
    """알려진 상황 값만 돌려준다 — 그 외는 None(기존 동작)."""
    if not isinstance(value, str):
        return None
    key = value.strip().lower()
    return key if key in SITUATIONS else None


def find_conflicts(text: str, situation: str | None) -> list[str]:
    """상황과 충돌하는 표현(걸린 부분 문자열) 목록."""
    return [m.group(0) for p in _COMPILED.get(situation or "", ()) for m in p.finditer(text)]


def script_conflicts(segments: list[dict], situation: str | None) -> list[str]:
    return [hit for s in segments for hit in find_conflicts(s["text"], situation)]


def has_anchor(text: str, situation: str) -> bool:
    return bool(re.search(RULES[situation].anchors, text))


def _append(segments: list[dict], index: int, line: str) -> list[dict]:
    return [{**s, "text": f"{s['text']} {line}"} if i == index else s for i, s in enumerate(segments)]


def repair_segments(segments: list[dict], situation: str | None, *, additions: bool = True) -> list[dict]:
    """충돌 문장을 덜어 낸 새 목록. 구간 수·쉼은 유지해 길이가 줄지 않게 한다.

    문장이 모두 걸린 구간은 안전 문장으로 채우고, 앵커·안전 안내가 빠졌으면 덧붙인다.
    """
    if situation not in RULES or not segments:
        return [dict(s) for s in segments]
    rule = RULES[situation]
    out: list[dict] = []
    used = 0
    for segment in segments:
        text = segment["text"]
        if find_conflicts(text, situation):
            kept = [x for x in _SENTENCE_SPLIT.split(text) if x and not find_conflicts(x, situation)]
            if not kept:
                kept = [rule.fallbacks[used % len(rule.fallbacks)]]
                used += 1
            text = " ".join(kept)
        out.append({**segment, "text": text})
    if not additions:
        return out
    if rule.safety_line and not any(re.search(rule.safety_pattern, s["text"]) for s in out):
        out = _append(out, 0, rule.safety_line)
    if not any(has_anchor(s["text"], situation) for s in out):
        out = _append(out, min(1, len(out) - 1), rule.fallbacks[0])
    return out
