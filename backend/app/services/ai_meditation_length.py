"""SDD-345: 명상 길이 규칙(순수 함수) — 5~60분, 긴 명상의 구간·합성 수·쉼 상한.

11분 이상은 새 문장을 길이에 비례해 늘리지 않는다. 짧은 호흡 안내(앵커)를 한 번만 합성해
여러 자리에 되풀이하고, 쉼을 늘려 길이를 채운다.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

MIN_MINUTES = 5
MAX_MINUTES = 60
LONG_FROM_MINUTES = 11
BUNDLE_SECONDS = 180.0  # 긴 명상은 이어진 준비분이 이만큼이면 재생을 시작한다
BODY_SPEECH_S = 12.0  # 아직 쓰지 않은 본문 한 구간의 낭독 추정
CLOSING_SEGMENTS = 5
ANCHOR_SEGMENTS = 8

# (분, 재생 구간, 새로 합성하는 문장)
_TABLE = ((10, 30, 30), (20, 36, 30), (30, 46, 34), (45, 58, 38), (60, 70, 42))
# 눈을 뜨고 무언가를 하는 중 — 긴 침묵과 낮은 목소리는 졸음을 부를 수 있어 쉼을 짧게 둔다.
_ACTIVE = frozenset({"driving", "walking", "standing", "transit", "working", "eyes_open"})


@dataclass(frozen=True)
class Shape:
    slots: int
    unique: int
    intro: int
    anchors: int
    closing: int
    body: int


def clamp_minutes(minutes: int) -> int:
    return min(MAX_MINUTES, max(MIN_MINUTES, int(minutes)))


def is_long(minutes: int) -> bool:
    return int(minutes) >= LONG_FROM_MINUTES


def pause_cap(rule_key: str | None) -> float:
    return 45.0 if rule_key in _ACTIVE else 90.0


def _interpolate(minutes: int) -> tuple[int, int]:
    for (m0, s0, u0), (m1, s1, u1) in zip(_TABLE, _TABLE[1:]):
        if minutes <= m1:
            ratio = (minutes - m0) / (m1 - m0)
            return round(s0 + (s1 - s0) * ratio), round(u0 + (u1 - u0) * ratio)
    return _TABLE[-1][1], _TABLE[-1][2]


def shape(minutes: int) -> Shape:
    slots, unique = _interpolate(clamp_minutes(minutes))
    intro = max(4, min(8, math.ceil(240 / (minutes * 60 / slots))))
    body = unique - intro - CLOSING_SEGMENTS - ANCHOR_SEGMENTS
    return Shape(slots, unique, intro, ANCHOR_SEGMENTS, CLOSING_SEGMENTS, body)


def short_segment_range(minutes: int) -> str:
    """10분 이하 대본의 구간 수 범위 — 5분 14~18, 10분 26~34 사이를 비례."""
    ratio = (clamp_minutes(minutes) - 5) / 5
    return f"{round(14 + 12 * ratio)}~{round(18 + 16 * ratio)}"
