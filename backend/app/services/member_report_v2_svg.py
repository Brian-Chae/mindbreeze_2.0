"""SDD-328 B4 — v2 책(PDF)용 SVG. 안착 2분 회색 배경, 그룹 평균 ±1SD 띠 + 평균 점선, 나의 매분 선, 분포(히스토그램+KDE).

JS 없음·서버 렌더. 좌표계는 v1(`member_report_svg.py`)과 같은 viewBox 620x242 를 쓴다.
"""

from __future__ import annotations

from html import escape
from typing import Optional, Sequence

from app.schemas.member_report_v2 import SETTLE_MINUTES, DistributionV2, SeriesV2
from app.services.report_chart_curve import (
    FINE_SMOOTHING_WINDOW_SECONDS,
    LEGACY_FINE_SMOOTHING_WINDOW_SECONDS,
    monotone_path,
    relax_peaks_for_minutes,
    smooth_fine_series,
)

COLOR_ME = "#24564F"
COLOR_GROUP = "#817286"
COLOR_TEXT = "#4D5F57"
COLOR_GRID = "#D7DED5"
COLOR_SETTLE = "#E4E4E4"
FONT_SIZE = 12
FONT_FAMILY = "BookSans, BookSerif"
X0, X1 = 46.0, 586.0
TOP, BASE = 44.0, 200.0
H = BASE - TOP


def _n(v: float) -> str:
    return f"{v:.2f}"


def _txt(x: float, y: float, text: str, anchor: str = "middle", fill: str = COLOR_TEXT, extra: str = "") -> str:
    return (f'<text fill="{fill}" font-size="{FONT_SIZE}" text-anchor="{anchor}" x="{_n(x)}" y="{_n(y)}"{extra}>'
            f'{escape(text)}</text>')


def _runs(points: Sequence[Optional[tuple[float, float]]]) -> list[list[tuple[float, float]]]:
    out: list[list[tuple[float, float]]] = []
    cur: list[tuple[float, float]] = []
    for p in points:
        if p is None:
            if cur:
                out.append(cur)
            cur = []
        else:
            cur.append(p)
    if cur:
        out.append(cur)
    return out


def _path(pts: Sequence[tuple[float, float]]) -> str:
    """시계열 연속 구간을 좌표 그대로 지나는 단조 곡선 path 로 만든다."""
    return monotone_path(pts)


def _overflow_direction(value: Optional[float], lo: float, hi: float) -> str:
    if value is None:
        return ""
    return "below" if value < lo else "above" if value > hi else ""


def _overflow_mark(
    x: float, y: float, label: str, direction: str, *, horizontal: bool = False,
) -> str:
    rotation = {("below", True): -90, ("above", True): 90, ("below", False): 180, ("above", False): 0}
    angle = rotation[direction, horizontal]
    return (f'<path d="M-3 0 L0 -5 L3 0 Z" fill="{COLOR_TEXT}" '
            f'transform="translate({_n(x)} {_n(y)}) rotate({angle})" '
            f'data-overflow="{escape(label)}" data-direction="{direction}"/>')


def _tick_text(value: float, span: float) -> str:
    return f"{value:.2f}" if span < 1 else f"{value:.0f}"


def time_series_svg_v2(series: SeriesV2, decimals: int, start_clock: str,
                       aria_label: str = "시간에 따른 나의 흐름", *, fixed_scale: bool = False,
                       line_label: str = "개인선", height: Optional[int] = None) -> str:
    """시간 그래프. 세부 창이 있으면 같은 시각으로 개인선과 그룹 띠를 맞춘다."""
    minutes = series.minutes
    n = len(minutes)
    fine = series.series_fine
    first_m, last_m = (minutes[0], minutes[-1]) if minutes else (1, 1)
    x_start = first_m - 0.5 if fine else first_m
    span = max(last_m - first_m + int(fine is not None), 1)
    span_min = (last_m - first_m + 1) if minutes else 0  # 측정 분 범위 — 개인선 완화 강도 기준
    use_norm = series.values is None
    lo = fine.axis_min if fine else (series.axis_min if not use_norm and series.axis_min is not None else 0.0)
    hi = fine.axis_max if fine else (series.axis_max if not use_norm and series.axis_max is not None else 1.0)
    rng = (hi - lo) or 1.0
    fixed_ticks = series.axis_ticks
    window = FINE_SMOOTHING_WINDOW_SECONDS if fixed_scale else LEGACY_FINE_SMOOTHING_WINDOW_SECONDS
    # 분은 표기(1부터) 이므로 첫 분의 중심 = X0, 마지막 분 = X1.

    def x(m: float) -> float:
        return X0 + (m - x_start) / span * (X1 - X0)

    def y(v: float) -> float:
        h = (v - lo) / rng if not use_norm else v
        return max(TOP, min(BASE, BASE - h * H))

    height_attr = f' style="height:{height}px"' if height is not None else ""
    parts = [f'<svg aria-label="{escape(aria_label)}" role="img" viewBox="0 0 620 242"{height_attr} font-family="{FONT_FAMILY}" '
             f'xmlns="http://www.w3.org/2000/svg">']
    if series.settle_shade and n:
        w = x(x_start + SETTLE_MINUTES) - X0
        parts.append(f'<rect fill="{COLOR_SETTLE}" x="{_n(X0)}" y="{_n(TOP)}" width="{_n(w)}" height="{_n(H)}" '
                     f'data-settle="true"/>')
    chart_points = [x_start + (i + 0.5) * fine.step_seconds / 60 for i in range(len(fine.values))] if fine else minutes
    gb = fine.group_band if fine else series.group_band
    overflow_series = []
    if gb is not None:
        mean = smooth_fine_series(gb.mean, fine.step_seconds, window) if fine else gb.mean
        sd = smooth_fine_series(gb.sd, fine.step_seconds, window) if fine else gb.sd
        fill, opacity = ("#bcb1c5", ".75") if fine else ("#CBC7D2", ".6")
        upper = [None if m is None or s is None else m + s for m, s in zip(mean, sd)]
        lower = [None if m is None or s is None else m - s for m, s in zip(mean, sd)]
        top = [None if v is None else (x(m), y(v)) for m, v in zip(chart_points, upper)]
        bot = [None if v is None else (x(m), y(v)) for m, v in zip(chart_points, lower)]
        if fixed_ticks:
            overflow_series = [("그룹 평균", mean, lo, hi, 6),
                               ("그룹 띠", upper, -float("inf"), hi, 12),
                               ("그룹 띠", lower, lo, float("inf"), 12)]
        i = 0
        while i < len(chart_points):
            if top[i] is None:
                i += 1
                continue
            j = i
            while j < len(chart_points) and top[j] is not None:
                j += 1
            run_t = [p for p in top[i:j] if p]
            run_b = [p for p in bot[i:j] if p]
            if len(run_t) >= 2:
                pts = [f"{_n(px)},{_n(py)}" for px, py in run_t] + [f"{_n(px)},{_n(py)}" for px, py in reversed(run_b)]
                parts.append(f'<polygon fill="{fill}" opacity="{opacity}" points="{" ".join(pts)}"/>')
            i = j
    grid_ticks = fixed_ticks or [lo + k * rng / 3 for k in range(4)]
    for k, tick in enumerate(grid_ticks):
        gy = y(tick) if fixed_ticks else BASE - k * H / 3
        parts.append(f'<line stroke="{COLOR_GRID}" stroke-width="0.7" x1="{_n(X0)}" x2="{_n(X1)}" y1="{_n(gy)}" y2="{_n(gy)}"/>')
        if fine or (not use_norm and series.axis_min is not None and series.axis_max is not None):
            parts.append(_txt(40, gy + 4, _tick_text(tick, rng) if fixed_ticks else f"{tick:.{decimals}f}", "end"))
    if gb is not None:
        color, dash, width = ("#67556f", "5 3", "2") if fine else (COLOR_GROUP, "5 4", "1.8")
        for run in _runs([None if v is None else (x(m), y(v)) for m, v in zip(chart_points, mean)]):
            if len(run) >= 2:
                parts.append(f'<path d="{_path(run)}" fill="none" stroke="{color}" stroke-dasharray="{dash}" '
                             f'stroke-linejoin="round" stroke-width="{width}"/>')
    mine = smooth_fine_series(fine.values, fine.step_seconds, window) if fine else (series.norm if use_norm else series.values)
    if mine is not None:
        for run in _runs([None if v is None else (x(m), y(v)) for m, v in zip(chart_points, mine)]):
            if len(run) >= 2:
                relaxed = run if fine or fixed_ticks else relax_peaks_for_minutes(run, span_min)
                parts.append(f'<path d="{_path(relaxed)}" fill="none" stroke="{COLOR_ME}" stroke-linejoin="round" stroke-width="2.3"/>')
            else:
                parts.append(f'<circle cx="{_n(run[0][0])}" cy="{_n(run[0][1])}" r="1.8" fill="{COLOR_ME}"/>')
    if fixed_ticks and mine is not None:
        marks = []
        for label, values, low, high, offset in [(line_label, mine, lo, hi, 0), *overflow_series]:
            previous = ""
            for m, value in zip(chart_points, values):
                direction = _overflow_direction(value, low, high)
                if direction and direction != previous:
                    my = TOP - offset if direction == "above" else BASE + offset
                    marks.append(_overflow_mark(x(m), my, label, direction))
                previous = direction
        if marks:
            parts.extend(marks)
            parts.append(_txt(X0, 16, f"위·아래 화살표: 표시 범위 밖 {len(marks)}구간", "start"))
    ticks = sorted({first_m, minutes[n // 4] if n else first_m, minutes[n // 2] if n else first_m,
                    minutes[(3 * n) // 4] if n else first_m, last_m})
    for m in ticks:
        parts.append(_txt(x(m), 218, f"{m}분"))
    unit = series.axis_unit + (" · 세로축 log(1+값)" if series.value_transform == "log1p" else "")
    time_label = f"{start_clock}부터 경과 시간" if start_clock else "경과 시간"
    parts.append(_txt(310, 239, f"{time_label} · {unit}"))
    parts.append("</svg>")
    return "".join(parts)


def distribution_svg_v2(dist: DistributionV2, decimals: int, axis_unit: str,
                        aria_label: str = "같은 수업 분포와 나의 매분 히스토그램") -> str:
    """나의 매분 히스토그램(막대) + 그룹 매분 KDE 곡선 + 평균선(나 실선/그룹 점선) + 그룹 ±1SD 음영."""
    lo, hi = dist.lo, dist.hi
    rng = (hi - lo) or 1.0

    def x(v: float) -> float:
        return max(X0, min(X1, X0 + (v - lo) / rng * (X1 - X0)))

    xg, xm = x(dist.mean_group), x(dist.mean_me)
    parts = [f'<svg aria-label="{escape(aria_label)}" role="img" viewBox="0 0 620 242" font-family="{FONT_FAMILY}" '
             f'xmlns="http://www.w3.org/2000/svg">']
    for xv, yy, label, color in ((xg, 13, f"그룹 평균 {dist.mean_group:.{decimals}f}", COLOR_GROUP),
                                 (xm, 36, f"나의 평균 {dist.mean_me:.{decimals}f}", COLOR_ME)):
        parts.append(_txt(xv, yy, label, "end" if xv > 500 else "start", color, ' data-mean-label="true"'))
    s0, s1 = x(dist.mean_group - dist.sd_group), x(dist.mean_group + dist.sd_group)
    parts.append(f'<rect fill="#E1DEDF" x="{_n(s0)}" y="48" width="{_n(s1 - s0)}" height="150" data-sd-band="true"/>')
    bars = list(dist.my_bars)
    if bars:
        bw = (X1 - X0) / len(bars)
        for j, b in enumerate(bars):
            h = max(0.0, min(1.0, b)) * 150
            if h > 0:
                parts.append(f'<rect fill="{COLOR_ME}" fill-opacity=".4" x="{_n(X0 + j * bw)}" y="{_n(198 - h)}" '
                             f'width="{_n(bw - 1)}" height="{_n(h)}"/>')
    d = list(dist.density)
    if d:
        pts = " ".join(f"{_n(X0 + i * (X1 - X0) / max(len(d) - 1, 1))},{_n(198 - max(0.0, min(1.0, v)) * 150)}"
                       for i, v in enumerate(d))
        parts.append(f'<polyline fill="none" stroke="{COLOR_GROUP}" stroke-width="1.6" points="{pts}"/>')
    parts.append(f'<line stroke="{COLOR_GROUP}" stroke-dasharray="5 3" stroke-width="1.5" x1="{_n(xg)}" x2="{_n(xg)}" y1="43" y2="198"/>')
    parts.append(f'<line stroke="{COLOR_ME}" stroke-width="2" x1="{_n(xm)}" x2="{_n(xm)}" y1="43" y2="198"/>')
    parts.append('<line stroke="#A9B4A8" stroke-width="1" x1="46" x2="586" y1="198" y2="198"/>')
    outside = dist.outside
    for k, tv in enumerate(dist.axis_ticks):
        tx = x(tv) if outside is not None else X0 + k * (X1 - X0) / max(len(dist.axis_ticks) - 1, 1)
        parts.append(_txt(tx, 216, _tick_text(tv, rng) if outside is not None else f"{tv:.{decimals}f}"))
    if outside is not None:
        marks = []
        for label, value, yy in (("개인 평균", dist.mean_me, 64), ("그룹 평균", dist.mean_group, 81),
                                 ("그룹 띠", dist.mean_group - dist.sd_group, 122),
                                 ("그룹 띠", dist.mean_group + dist.sd_group, 122)):
            direction = _overflow_direction(value, lo, hi)
            mark = _overflow_mark(x(value), yy, label, direction, horizontal=True) if direction else ""
            # 띠 전체가 같은 변을 벗어나면 표식은 하나만 그린다.
            if mark and mark not in marks:
                marks.append(mark)
        parts.extend(marks)
        if any((outside.my_below, outside.my_above, outside.group_below, outside.group_above)):
            my_total = max(dist.my_minutes, 1)
            group_total = max(dist.n_person_minutes, 1)
            personal = f"나 {outside.my_below}/{outside.my_above}분 ({outside.my_below / my_total:.1%}/{outside.my_above / my_total:.1%})"
            group = f"그룹 {outside.group_below}/{outside.group_above}분 ({outside.group_below / group_total:.1%}/{outside.group_above / group_total:.1%})"
            parts.append(_txt(X0, 237, f"표시 범위 밖 (미만/초과) · {personal} · {group}", "start"))
        elif marks:
            parts.append(_txt(X0, 237, "좌·우 화살표: 평균선 또는 띠의 표시 범위 밖", "start"))
        parts.append(_txt(X1, 237, axis_unit, "end"))
    else:
        parts.append(_txt(310, 237, axis_unit))
    parts.append("</svg>")
    return "".join(parts)
