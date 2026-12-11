"""서버 렌더러 시계열 단조 곡선 — 값·방향 유지, 오버슈트 없음."""
import json
import random
from pathlib import Path
import re

from app.services import report_chart_curve as rcc
from app.services.report_chart_curve import monotone_path

NUM = r"(-?\d+\.\d+)"


def _segments(d):
    start = tuple(map(float, re.match(rf"M{NUM},{NUM}", d).groups()))
    segs, prev = [], start
    for m in re.finditer(rf"C{NUM},{NUM} {NUM},{NUM} {NUM},{NUM}", d):
        v = list(map(float, m.groups()))
        segs.append((prev, (v[0], v[1]), (v[2], v[3]), (v[4], v[5])))
        prev = (v[4], v[5])
    return start, segs


def _bez(p0, c1, c2, p1, t):
    u = 1 - t
    return tuple(u**3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t**3 * e for a, b, c, e in zip(p0, c1, c2, p1))


def test_빈값_단점_두점은_직선():
    assert monotone_path([]) == ""
    assert monotone_path([(1.0, 2.0)]) == "M1.00,2.00"
    assert monotone_path([(0.0, 0.0), (5.0, 3.0)]) == "M0.00,0.00 L5.00,3.00"


def test_원본_좌표를_모두_통과하고_구간_밖으로_넘지_않는다():
    rnd = random.Random(7)
    for _ in range(200):
        n = rnd.randint(3, 30)
        pts = [(i * 10.0, round(rnd.uniform(0, 100), 2)) for i in range(n)]
        d = monotone_path(pts)
        start, segs = _segments(d)
        assert len(segs) == n - 1 and start == pts[0]
        for i, (p0, c1, c2, p1) in enumerate(segs):
            assert p1 == pts[i + 1]
            lo, hi = sorted((p0[1], p1[1]))
            ys = [_bez(p0, c1, c2, p1, k / 20)[1] for k in range(21)]
            assert all(lo - 0.02 <= y <= hi + 0.02 for y in ys)  # 오버슈트 없음(표기 반올림 허용)
            xs = [_bez(p0, c1, c2, p1, k / 20)[0] for k in range(21)]
            assert xs == sorted(xs)
            # 구간 방향 유지(단조)
            if p1[1] > p0[1]:
                assert ys == sorted(ys) or all(b >= a - 0.02 for a, b in zip(ys, ys[1:]))
            elif p1[1] < p0[1]:
                assert all(b <= a + 0.02 for a, b in zip(ys, ys[1:]))


def test_극값은_부풀지_않는다_평탄구간은_평탄():
    d = monotone_path([(0.0, 10.0), (10.0, 50.0), (20.0, 10.0)])
    _, segs = _segments(d)
    assert all(min(p[1] for p in s) >= 10.0 and max(p[1] for p in s) <= 50.0 for s in segs)
    d = monotone_path([(0.0, 5.0), (10.0, 5.0), (20.0, 5.0)])
    assert set(re.findall(r",(\d+\.\d+)", d)) == {"5.00"}


PARITY_PTS = [(0.0, 50.0), (10.0, 20.0), (25.0, 80.0), (30.0, 82.0), (50.0, 10.0)]
# 프런트 tests/report-smooth-curve.test.ts 의 PARITY_* 와 같은 값이어야 한다(두 구현의 접선 일치 보증)
PARITY_PATH_1 = (
    "M0.00,50.00 C3.33,35.00 6.67,20.00 10.00,20.00 C15.00,20.00 20.00,76.80 25.00,80.00 "
    "C26.67,81.07 28.33,82.00 30.00,82.00 C36.67,82.00 43.33,46.00 50.00,10.00"
)
PARITY_PATH_HALF = (
    "M0.00,50.00 C3.33,37.50 6.67,25.00 10.00,20.00 C15.00,30.00 20.00,68.40 25.00,80.00 "
    "C26.67,80.87 28.33,81.67 30.00,82.00 C36.67,70.00 43.33,40.00 50.00,10.00"
)


def test_강도는_공용_JSON_한곳에서만_읽는다():
    f = Path(rcc.__file__).with_name("report-curve-settings.json")
    assert rcc.REPORT_CURVE_STRENGTH == json.loads(f.read_text(encoding="utf-8"))["curveStrength"]
    assert monotone_path(PARITY_PTS) == monotone_path(PARITY_PTS, rcc.REPORT_CURVE_STRENGTH)


def test_프런트와_같은_접선_알고리즘_고정값():
    assert monotone_path(PARITY_PTS, 1.0) == PARITY_PATH_1
    assert monotone_path(PARITY_PTS, 0.5) == PARITY_PATH_HALF


def test_강도_0은_직선과_같은_제어점():
    (c1, c2, to), = rcc.curve_segments([(0.0, 0.0), (3.0, 6.0)], 0.0)
    assert c1 == (1.0, 2.0) and c2 == (2.0, 4.0) and to == (3.0, 6.0)
    for (a, b, t), p in zip(rcc.curve_segments(PARITY_PTS, 0.0), PARITY_PTS):
        slope = (t[1] - p[1]) / (t[0] - p[0])  # 모든 구간이 직선(제어점이 현 위에 있다)
        assert abs(a[1] - (p[1] + slope * (a[0] - p[0]))) < 1e-9


def test_강도_0_5도_오버슈트_없음():
    rnd = random.Random(3)
    for _ in range(100):
        pts = [(i * 7.0, rnd.uniform(0, 100)) for i in range(rnd.randint(3, 20))]
        for i, (c1, c2, to) in enumerate(rcc.curve_segments(pts, 0.5)):
            p0 = pts[i]
            lo, hi = sorted((p0[1], to[1]))
            ys = [_bez(p0, c1, c2, to, k / 20)[1] for k in range(21)]
            assert all(lo - 1e-9 <= y <= hi + 1e-9 for y in ys)


def test_표시전용_극점완화():
    from app.services.report_chart_curve import relax_peaks, DISPLAY_PEAK_WEIGHT
    assert DISPLAY_PEAK_WEIGHT == 0.25
    pts = [(0.0, 0.0), (1.0, 10.0), (2.0, 4.0), (3.0, 8.0), (4.0, 8.0), (5.0, 9.0)]
    before = list(pts)
    out = relax_peaks(pts)
    assert pts == before and out is not pts  # 입력 불변
    assert [p[0] for p in out] == [p[0] for p in pts]  # x(길이) 불변
    assert out[0] == pts[0] and out[-1] == pts[-1]  # 첫끝 불변
    assert out[1][1] == 10.0 - 0.25 * 6 and out[2][1] == 4.0 + 0.25 * 4  # 고점↓ 저점↑(작은 차)
    assert out[3] == pts[3] and out[4] == pts[4]  # 평탄/단조 불변
    for a, b in zip(out, out[1:]):  # 증감 부호 보존
        pa, pb = pts[out.index(a)], pts[out.index(b)]
        assert (b[1] - a[1]) * (pb[1] - pa[1]) >= 0
    lo, hi = min(p[1] for p in pts), max(p[1] for p in pts)
    assert all(lo <= y <= hi for _, y in out)  # 범위 불변
    assert relax_peaks([]) == [] and relax_peaks([(0.0, 1.0)]) == [(0.0, 1.0)]
    mono = [(float(i), float(i * i)) for i in range(6)]
    assert relax_peaks(mono) == mono
    rnd = random.Random(5)
    for _ in range(200):
        p2 = [(float(i), rnd.uniform(0, 100)) for i in range(rnd.randint(1, 25))]
        o2 = relax_peaks(p2)
        assert len(o2) == len(p2)
        for i in range(len(p2) - 1):
            assert (o2[i + 1][1] - o2[i][1]) * (p2[i + 1][1] - p2[i][1]) > 0
