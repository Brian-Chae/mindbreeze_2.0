"""리포트 서버 렌더러 공용 단조 곡선 경로 — 프런트 `smooth-curve.ts` 와 같은 알고리즘.

- 좌표(x 증가)를 그대로 통과하는 단조 3차 에르미트(Fritsch–Carlson/Butland 조화평균 접선).
- 끝점 접선·극값 0 처리·강도 혼합식까지 프런트와 동일하다(`tests/test_report_chart_curve.py` 가 값으로 대조).
- 강도(curveStrength)는 `report-curve-settings.json` 한 곳에만 있고 프런트도 같은 파일을 import 한다.
  0=직선, 1=완전 곡선. 접선과 직선 기울기를 볼록 조합하므로 어느 강도에서도 오버슈트가 없다.
- 점 2개 이하는 직선(L).
- 그룹 띠(p25~p75 등)는 서버·프런트 모두 직선 경계 다각형으로 둔다: 위·아래 경계를 따로 곡선화하면
  접선이 달라 구간 안에서 교차(순서 역전)할 수 있다. 직선 경계는 노드 순서(lo<=hi)가 구간 전체에서 보존된다.
"""
from __future__ import annotations

import json
from itertools import groupby
from pathlib import Path
from typing import Sequence

_SETTINGS = Path(__file__).with_name("report-curve-settings.json")


def load_curve_strength() -> float:
    raw = json.loads(_SETTINGS.read_text(encoding="utf-8"))["curveStrength"]
    return min(1.0, max(0.0, float(raw)))


REPORT_CURVE_STRENGTH = load_curve_strength()


# 가중치 상한: 한 구간의 양 끝이 각각 최대 w×구간차 이동 → 합 2w×차 < 차 ⇔ w < 0.5 면 증감 부호 보존.
MAX_PEAK_WEIGHT = 0.45


def load_display_peak_weight() -> float:
    raw = json.loads(_SETTINGS.read_text(encoding="utf-8")).get("displayPeakWeight", 0)
    return min(MAX_PEAK_WEIGHT, max(0.0, float(raw)))


DISPLAY_PEAK_WEIGHT = load_display_peak_weight()
_FINE_SETTINGS = json.loads(_SETTINGS.read_text(encoding="utf-8"))
FINE_SMOOTHING_WINDOW_SECONDS = int(_FINE_SETTINGS["fineSmoothingWindowSeconds"])
LEGACY_FINE_SMOOTHING_WINDOW_SECONDS = int(_FINE_SETTINGS["legacyFineSmoothingWindowSeconds"])


def smooth_fine_series(
    values: Sequence[float | None], step_seconds: int,
    window_seconds: int = LEGACY_FINE_SMOOTHING_WINDOW_SECONDS,
) -> list[float | None]:
    """표시 전용 중심 이동평균. 결측을 건너지 않고 양 끝에서 창을 대칭으로 줄인다."""
    radius = window_seconds // (2 * step_seconds)
    out: list[float | None] = []
    for missing, group in groupby(values, key=lambda value: value is None):
        if missing:
            out.extend(group)
            continue
        run = [v for v in group if v is not None]
        for i in range(len(run)):
            r = min(radius, i, len(run) - 1 - i)
            out.append(sum(run[i - r:i + r + 1]) / (2 * r + 1))
    return out


def relax_peaks(pts: Sequence[tuple[float, float]], weight: float | None = None) -> list[tuple[float, float]]:
    """표시 전용 국소 극점 완화(회원 개인 분 단위 실선만). 원본 값·입력은 바꾸지 않고 새 리스트를 돌려준다.

    내부 점이 엄격한 고점/저점이면 양쪽 이웃과의 차이 중 작은 쪽 × weight 만큼 이웃 방향으로 이동한다.
    한 구간의 양 끝이 각각 최대 weight(≤0.45)×구간차 이동 → 합 <구간차 라 증감 부호 보존.
    첫·끝점, 평탄, 단조 구간은 그대로. 이동량은 항상 원본 기준(순차 누적 없음).
    """
    w = DISPLAY_PEAK_WEIGHT if weight is None else min(MAX_PEAK_WEIGHT, max(0.0, weight))
    out = [(x, y) for x, y in pts]
    if w == 0:
        return out
    for i in range(1, len(pts) - 1):
        a, b, c = pts[i - 1][1], pts[i][1], pts[i + 1][1]
        if (b - a) * (b - c) > 0:  # 두 이웃보다 모두 높거나 모두 낮은 엄격 극점
            m = min(abs(b - a), abs(b - c))
            out[i] = (pts[i][0], b - w * m if b > a else b + w * m)
    return out


def load_duration_steps() -> tuple[int, list[tuple[float, float, float]]]:
    """(baseMinutes, [(minutes, peakWeight, passes)…]) — 길이순. base 는 (baseMinutes, displayPeakWeight, 1)."""
    cfg = json.loads(_SETTINGS.read_text(encoding="utf-8")).get("durationSmoothing") or {}
    base = int(cfg.get("baseMinutes", 10))
    steps = sorted(
        (float(s["minutes"]), min(MAX_PEAK_WEIGHT, max(0.0, float(s["peakWeight"]))), max(1.0, float(s["passes"])))
        for s in cfg.get("steps", [])
        if float(s["minutes"]) > base
    )
    return base, steps


DURATION_BASE_MINUTES, DURATION_STEPS = load_duration_steps()


def smoothing_for_minutes(minutes: float) -> tuple[float, float]:
    """측정 분 범위 → (peakWeight, passes). base 이하는 기준(displayPeakWeight, 1회), 마지막 단계 이상은 그 값(클램프),
    사이는 선형 보간. 설정은 `report-curve-settings.json` 의 durationSmoothing 한 곳."""
    knots = [(float(DURATION_BASE_MINUTES), DISPLAY_PEAK_WEIGHT, 1.0), *DURATION_STEPS]
    if minutes <= knots[0][0]:
        return knots[0][1], knots[0][2]
    for (m0, w0, p0), (m1, w1, p1) in zip(knots, knots[1:]):
        if minutes <= m1:
            t = (minutes - m0) / (m1 - m0)
            return w0 + (w1 - w0) * t, p0 + (p1 - p0) * t
    return knots[-1][1], knots[-1][2]


def relax_peaks_for_minutes(pts: Sequence[tuple[float, float]], minutes: float) -> list[tuple[float, float]]:
    """측정 길이별 극점 완화. base(10분) 이하는 기존 `relax_peaks` 와 동일(바이트 동일).
    그 이상은 완화를 passes 번 반복(각 패스는 직전 결과 기준, 마지막 소수 패스는 가중치를 소수부만큼 줄임).
    패스마다 첫·끝·평탄·단조·범위·증감 부호가 보존되므로 반복해도 유지된다."""
    w, passes = smoothing_for_minutes(minutes)
    if passes <= 1.0 and w == DISPLAY_PEAK_WEIGHT:
        return relax_peaks(pts)
    out = [(x, y) for x, y in pts]
    full = int(passes + 1e-9)
    for _ in range(full):
        out = relax_peaks(out, w)
    frac = passes - full
    if frac > 1e-9:
        out = relax_peaks(out, w * frac)
    return out


def _n(v: float) -> str:
    return f"{v:.2f}"


def tangents(pts: Sequence[tuple[float, float]]) -> list[float]:
    n = len(pts)
    h = [pts[i + 1][0] - pts[i][0] for i in range(n - 1)]
    d = [((pts[i + 1][1] - pts[i][1]) / h[i]) if h[i] != 0 else 0.0 for i in range(n - 1)]
    m = [0.0] * n
    for i in range(1, n - 1):
        if d[i - 1] * d[i] > 0:
            m[i] = 3 * (h[i - 1] + h[i]) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i])

    def end(d_end: float, m_neighbor: float) -> float:
        t = (3 * d_end - m_neighbor) / 2
        if t * d_end <= 0:
            return 0.0
        return 3 * d_end if abs(t) > 3 * abs(d_end) else t

    m[0] = end(d[0], m[1])
    m[n - 1] = end(d[n - 2], m[n - 2])
    return m


def curve_segments(pts: Sequence[tuple[float, float]], strength: float | None = None):
    """구간별 (c1, c2, to) 제어점. 프런트 curveSegments 와 동일."""
    if len(pts) < 2:
        return []
    s = min(1.0, max(0.0, REPORT_CURVE_STRENGTH if strength is None else strength))
    m = tangents(pts)
    out = []
    for i in range(len(pts) - 1):
        (x0, y0), (x1, y1) = pts[i], pts[i + 1]
        h = x1 - x0
        secant = 0.0 if h == 0 else (y1 - y0) / h
        t0 = s * m[i] + (1 - s) * secant
        t1 = s * m[i + 1] + (1 - s) * secant
        out.append(((x0 + h / 3, y0 + t0 * h / 3), (x1 - h / 3, y1 - t1 * h / 3), (x1, y1)))
    return out


def monotone_path(pts: Sequence[tuple[float, float]], strength: float | None = None) -> str:
    """연속 구간의 단조 곡선 SVG path d. 2점 이하·x 비증가 입력은 직선."""
    if not pts:
        return ""
    head = f"M{_n(pts[0][0])},{_n(pts[0][1])}"
    if len(pts) < 3 or any(pts[i + 1][0] <= pts[i][0] for i in range(len(pts) - 1)):
        return " ".join([head] + [f"L{_n(x)},{_n(y)}" for x, y in pts[1:]])
    segs = curve_segments(pts, strength)
    return " ".join([head] + [f"C{_n(a[0])},{_n(a[1])} {_n(b[0])},{_n(b[1])} {_n(t[0])},{_n(t[1])}" for a, b, t in segs])
