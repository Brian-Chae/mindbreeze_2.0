"""SDD-328 B4 — v2 책(PDF)용 SVG. 안착 2분 회색 배경, 그룹 평균 ±1SD 띠 + 평균 점선, 나의 매분 선, 분포(히스토그램+KDE).

JS 없음·서버 렌더. 좌표계는 v1(`member_report_svg.py`)과 같은 viewBox 620x242 를 쓴다.
"""

from __future__ import annotations

from html import escape
from typing import Optional, Sequence

from app.schemas.member_report_v2 import SETTLE_MINUTES, DistributionV2, SeriesV2
from app.services.report_chart_curve import monotone_path, relax_peaks_for_minutes, smooth_fine_series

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


def time_series_svg_v2(series: SeriesV2, decimals: int, start_clock: str,
                       aria_label: str = "시간에 따른 나의 흐름") -> str:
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
    # 분은 표기(1부터) 이므로 첫 분의 중심 = X0, 마지막 분 = X1.

    def x(m: float) -> float:
        return X0 + (m - x_start) / span * (X1 - X0)

    def y(v: float) -> float:
        h = (v - lo) / rng if not use_norm else v
        return max(TOP, min(BASE, BASE - h * H))

    parts = [f'<svg aria-label="{escape(aria_label)}" role="img" viewBox="0 0 620 242" font-family="{FONT_FAMILY}" '
             f'xmlns="http://www.w3.org/2000/svg">']
    if series.settle_shade and n:
        w = x(x_start + SETTLE_MINUTES) - X0
        parts.append(f'<rect fill="{COLOR_SETTLE}" x="{_n(X0)}" y="{_n(TOP)}" width="{_n(w)}" height="{_n(H)}" '
                     f'data-settle="true"/>')
    chart_points = [x_start + (i + 0.5) * fine.step_seconds / 60 for i in range(len(fine.values))] if fine else minutes
    gb = fine.group_band if fine else series.group_band
    if gb is not None:
        mean = smooth_fine_series(gb.mean, fine.step_seconds) if fine else gb.mean
        sd = smooth_fine_series(gb.sd, fine.step_seconds) if fine else gb.sd
        fill, opacity = ("#bcb1c5", ".75") if fine else ("#CBC7D2", ".6")
        top = [None if (m is None or s is None) else (x(mn), y(m + s)) for mn, m, s in zip(chart_points, mean, sd)]
        bot = [None if (m is None or s is None) else (x(mn), y(m - s)) for mn, m, s in zip(chart_points, mean, sd)]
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
    for k in range(4):
        gy = BASE - k * H / 3
        parts.append(f'<line stroke="{COLOR_GRID}" stroke-width="0.7" x1="{_n(X0)}" x2="{_n(X1)}" y1="{_n(gy)}" y2="{_n(gy)}"/>')
        if fine or (not use_norm and series.axis_min is not None and series.axis_max is not None):
            parts.append(_txt(40, gy + 4, f"{lo + k * rng / 3:.{decimals}f}", "end"))
    if gb is not None:
        color, dash, width = ("#67556f", "5 3", "2") if fine else (COLOR_GROUP, "5 4", "1.8")
        for run in _runs([None if v is None else (x(m), y(v)) for m, v in zip(chart_points, mean)]):
            if len(run) >= 2:
                parts.append(f'<path d="{_path(run)}" fill="none" stroke="{color}" stroke-dasharray="{dash}" '
                             f'stroke-linejoin="round" stroke-width="{width}"/>')
    mine = smooth_fine_series(fine.values, fine.step_seconds) if fine else (series.norm if use_norm else series.values)
    if mine is not None:
        for run in _runs([None if v is None else (x(m), y(v)) for m, v in zip(chart_points, mine)]):
            if len(run) >= 2:
                relaxed = run if fine else relax_peaks_for_minutes(run, span_min)
                parts.append(f'<path d="{_path(relaxed)}" fill="none" stroke="{COLOR_ME}" stroke-linejoin="round" stroke-width="2.3"/>')
            else:
                parts.append(f'<circle cx="{_n(run[0][0])}" cy="{_n(run[0][1])}" r="1.8" fill="{COLOR_ME}"/>')
    ticks = sorted({first_m, minutes[n // 4] if n else first_m, minutes[n // 2] if n else first_m,
                    minutes[(3 * n) // 4] if n else first_m, last_m})
    for m in ticks:
        parts.append(_txt(x(m), 218, f"{m}분"))
    unit = series.axis_unit + (" · 세로축 log(1+값)" if series.value_transform == "log1p" else "")
    parts.append(_txt(310, 239, f"{start_clock}부터 경과 시간 · {unit}"))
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
    ticks = dist.axis_ticks
    for k, tv in enumerate(ticks):
        parts.append(_txt(X0 + k * (X1 - X0) / max(len(ticks) - 1, 1), 216, f"{tv:.{decimals}f}"))
    parts.append(_txt(310, 237, axis_unit))
    parts.append("</svg>")
    return "".join(parts)
