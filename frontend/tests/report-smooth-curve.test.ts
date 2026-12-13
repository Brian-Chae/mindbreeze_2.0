import { describe, expect, it } from 'vitest';
import settings from '../../backend/app/services/report-curve-settings.json';
import { REPORT_CURVE_STRENGTH, curveSegments, reportCurve, smoothBandPath, smoothFineSeries, smoothPath, smoothRunsPath, type CurvePoint } from '../src/lib/report/smooth-curve';

const bez = (a: number, b: number, c: number, d: number, t: number): number =>
  (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d;

function checkNoOvershoot(pts: CurvePoint[], strength: number): void {
  const segs = curveSegments(pts, strength);
  segs.forEach((s, i) => {
    const p = pts[i];
    const lo = Math.min(p.y, s.to.y) - 1e-9;
    const hi = Math.max(p.y, s.to.y) + 1e-9;
    for (let k = 0; k <= 50; k += 1) {
      const y = bez(p.y, s.c1.y, s.c2.y, s.to.y, k / 50);
      expect(y).toBeGreaterThanOrEqual(lo);
      expect(y).toBeLessThanOrEqual(hi);
    }
  });
}

describe('smoothPath', () => {
  it('빈 배열·단점·두 점', () => {
    expect(smoothPath([])).toBe('');
    expect(smoothPath([{ x: 1, y: 2 }])).toBe('M1.0,2.0');
    expect(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }])).toBe('M0.0,0.0L10.0,10.0'); // 2점 직선
  });
  it('끝점을 정확히 지나고 구간 수만큼 C 를 가진다', () => {
    const pts = [0, 1, 2, 3].map((x) => ({ x, y: [5, 1, 8, 3][x] }));
    const d = smoothPath(pts);
    expect(d.startsWith('M0.0,5.0')).toBe(true);
    expect(d.endsWith('3.0,3.0')).toBe(true);
    expect((d.match(/C/g) ?? []).length).toBe(3);
  });
  it('들쑥날쑥·계단·평탄 데이터에서도 오버슈트 없음(강도 0/0.5/1)', () => {
    const sets = [
      [5, 1, 8, 3, 9, 0, 0, 0, 7], [0, 0, 100, 100, 0], [1, 2, 3, 4, 100], [3, 3, 3, 3], [10, 0, 10, 0, 10],
    ];
    for (const ys of sets) for (const s of [0, 0.5, 1]) checkNoOvershoot(ys.map((y, i) => ({ x: i * 1.5, y })), s);
  });
  it('단조 입력은 곡선도 단조(역행 없음)', () => {
    const pts = [0, 1, 2, 3, 4].map((x) => ({ x, y: [0, 1, 1.2, 9, 10][x] }));
    curveSegments(pts).forEach((s, i) => {
      const ys = Array.from({ length: 21 }, (_, k) => bez(pts[i].y, s.c1.y, s.c2.y, s.to.y, k / 20));
      ys.slice(1).forEach((y, k) => expect(y).toBeGreaterThanOrEqual(ys[k] - 1e-9));
    });
  });
  it('강도 0 은 직선과 같다', () => {
    const [s] = curveSegments([{ x: 0, y: 0 }, { x: 3, y: 6 }], 0);
    expect(s.c1).toEqual({ x: 1, y: 2 });
    expect(s.c2).toEqual({ x: 2, y: 4 });
  });
});

const PARITY_PTS: CurvePoint[] = [[0, 50], [10, 20], [25, 80], [30, 82], [50, 10]].map(([x, y]) => ({ x, y }));
// backend/tests/test_report_chart_curve.py 의 PARITY_PATH_* 와 같은 값(Python 구현이 출력한 제어점)
const PARITY_PATH_1 = 'M0.00,50.00 C3.33,35.00 6.67,20.00 10.00,20.00 C15.00,20.00 20.00,76.80 25.00,80.00 '
  + 'C26.67,81.07 28.33,82.00 30.00,82.00 C36.67,82.00 43.33,46.00 50.00,10.00';
const PARITY_PATH_HALF = 'M0.00,50.00 C3.33,37.50 6.67,25.00 10.00,20.00 C15.00,30.00 20.00,68.40 25.00,80.00 '
  + 'C26.67,80.87 28.33,81.67 30.00,82.00 C36.67,70.00 43.33,40.00 50.00,10.00';
const nums = (d: string): number[] => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);

describe('Python(PDF)과 알고리즘·강도 일치', () => {
  it('강도는 공용 JSON 한 곳에서 온다', () => {
    expect(REPORT_CURVE_STRENGTH).toBe(settings.curveStrength);
  });
  it.each([[1, PARITY_PATH_1], [0.5, PARITY_PATH_HALF]])('강도 %s 제어점이 Python 과 같다', (s, py) => {
    const a = nums(smoothPath(PARITY_PTS, s));
    const b = nums(py);
    expect(a).toHaveLength(b.length);
    a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThanOrEqual(0.06)); // 표기 자릿수 차(1자리/2자리)
  });
});

describe('그룹 띠', () => {
  it('직선 경계 — 곡선(C) 없이 닫히고, 위·아래 경계가 구간 안에서 교차하지 않는다', () => {
    const x = [0, 10, 20, 30];
    const lo = [10, 40, 38, 5];
    const hi = [12, 90, 40, 95];
    const d = smoothBandPath(x, lo, hi, (v) => v);
    expect(d).not.toContain('C');
    expect(d).toBe('M0.0,12.0L10.0,90.0L20.0,40.0L30.0,95.0L30.0,5.0L20.0,38.0L10.0,40.0L0.0,10.0Z');
    for (let t = 0; t <= 1; t += 0.05) {
      for (let i = 0; i < 3; i += 1) expect(lo[i] + (lo[i + 1] - lo[i]) * t).toBeLessThanOrEqual(hi[i] + (hi[i + 1] - hi[i]) * t);
    }
  });
});

describe('결측 처리', () => {
  const x = [0, 10, 20, 30, 40];
  it('null 에서 구간을 끊어 M 이 둘이다', () => {
    const d = smoothRunsPath(x, [1, 2, null, 4, 5], (v) => v);
    expect((d.match(/M/g) ?? []).length).toBe(2);
    expect(d).not.toContain('20.0');
  });
  it('전부 결측이면 빈 문자열', () => {
    expect(smoothRunsPath(x, [null, null, null, null, null], (v) => v)).toBe('');
    expect(smoothRunsPath([], [], (v) => v)).toBe('');
  });
  it('띠는 결측에서 끊고 Z 로 닫는다', () => {
    const d = smoothBandPath(x, [0, 1, null, 3, 4], [2, 3, null, 5, 6], (v) => v);
    expect((d.match(/Z/g) ?? []).length).toBe(2);
  });
});

describe('reportCurve(recharts)', () => {
  it('같은 알고리즘의 베지어 호출을 만든다', () => {
    const calls: string[] = [];
    const ctx = {
      moveTo: (a: number, b: number) => calls.push(`M${a},${b}`),
      lineTo: () => undefined,
      bezierCurveTo: () => calls.push('C'),
    };
    const c = reportCurve(ctx);
    c.lineStart(); c.point(0, 0); c.point(1, 5); c.point(2, 1); c.lineEnd();
    expect(calls).toEqual(['M0,0', 'C', 'C']);
  });
  it('2점은 직선(lineTo)', () => {
    const calls: string[] = [];
    const c = reportCurve({ moveTo: () => calls.push('M'), lineTo: () => calls.push('L'), bezierCurveTo: () => calls.push('C') });
    c.lineStart(); c.point(0, 0); c.point(1, 5); c.lineEnd();
    expect(calls).toEqual(['M', 'L']);
  });
});

describe('표시 전용 극점 완화', () => {
  it('고점·저점만 작은 이웃 차이×0.25 이동, 나머지·길이·입력 불변', async () => {
    const { relaxPeaks, DISPLAY_PEAK_WEIGHT } = await import('../src/lib/report/smooth-curve');
    expect(DISPLAY_PEAK_WEIGHT).toBe(settings.displayPeakWeight);
    const ys = [0, 10, 4, 8, 8, 9];
    const pts: CurvePoint[] = ys.map((y, i) => ({ x: i, y }));
    const snap = JSON.stringify(pts);
    const out = relaxPeaks(pts);
    expect(JSON.stringify(pts)).toBe(snap);
    expect(out).toHaveLength(pts.length);
    expect(out.map((p) => p.y)).toEqual([0, 10 - 0.25 * 6, 4 + 0.25 * 4, 8, 8, 9]);
    for (let i = 0; i < out.length - 1; i += 1) expect((out[i + 1].y - out[i].y) * (ys[i + 1] - ys[i])).toBeGreaterThan(0 - (ys[i + 1] === ys[i] ? 1 : 0));
    expect(relaxPeaks([])).toEqual([]);
    expect(relaxPeaks([{ x: 0, y: 3 }])).toEqual([{ x: 0, y: 3 }]);
    const mono = [0, 1, 4, 9].map((y, i) => ({ x: i, y }));
    expect(relaxPeaks(mono)).toEqual(mono);
  });
  it('smoothRunsPath relax 는 옵션일 때만 적용', () => {
    const xs = [0, 1, 2]; const v = [0, 10, 0];
    expect(smoothRunsPath(xs, v, (y) => y)).not.toBe(smoothRunsPath(xs, v, (y) => y, 1, true));
    expect(smoothRunsPath(xs, v, (y) => y)).toBe(smoothRunsPath(xs, v, (y) => y, 1, false));
  });
});

describe('측정 길이별 스무딩 차등', () => {
  const cfg = (settings as { durationSmoothing: { baseMinutes: number; steps: Array<{ minutes: number; peakWeight: number; passes: number }> } }).durationSmoothing;
  const zig = (n: number, seed = 11): CurvePoint[] => {
    let s = seed;
    const rnd = (): number => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
    return Array.from({ length: n }, (_, i) => ({ x: i, y: 50 + 20 * (rnd() * 2 - 1) + i * 0.1 }));
  };
  const rough = (pts: CurvePoint[]): number => {
    const ys = pts.map((p) => p.y);
    return ys.slice(1).reduce((a, y, i) => a + Math.abs(y - ys[i]), 0) / ((Math.max(...ys) - Math.min(...ys)) || 1);
  };

  it('강도표: 10분 이하=기준, 30·60=설정값(JSON 한 곳), 사이 보간, 상한 클램프', async () => {
    const { smoothingForMinutes, DISPLAY_PEAK_WEIGHT } = await import('../src/lib/report/smooth-curve');
    const s30 = cfg.steps.find((s) => s.minutes === 30)!;
    const s60 = cfg.steps.find((s) => s.minutes === 60)!;
    expect(cfg.baseMinutes).toBe(10);
    expect(smoothingForMinutes(10)).toEqual({ peakWeight: DISPLAY_PEAK_WEIGHT, passes: 1 });
    expect(smoothingForMinutes(0)).toEqual(smoothingForMinutes(10));
    expect(smoothingForMinutes(30)).toEqual({ peakWeight: s30.peakWeight, passes: s30.passes });
    expect(smoothingForMinutes(60)).toEqual({ peakWeight: s60.peakWeight, passes: s60.passes });
    expect(smoothingForMinutes(180)).toEqual(smoothingForMinutes(60));
    expect(smoothingForMinutes(20).passes).toBeCloseTo((1 + s30.passes) / 2, 9);
    let prev = smoothingForMinutes(0);
    for (let m = 1; m <= 120; m += 1) {
      const cur = smoothingForMinutes(m);
      expect(cur.peakWeight).toBeGreaterThanOrEqual(prev.peakWeight - 1e-12);
      expect(cur.passes).toBeGreaterThanOrEqual(prev.passes - 1e-12);
      expect(cur.peakWeight - prev.peakWeight).toBeLessThan(0.05);
      expect(cur.passes - prev.passes).toBeLessThan(0.5);
      prev = cur;
    }
  });

  it('길수록 더 부드럽다(60 < 30 < 10 거칠기)', async () => {
    const { relaxPeaksForMinutes } = await import('../src/lib/report/smooth-curve');
    const pts = zig(60);
    const [r10, r30, r60] = [10, 30, 60].map((m) => rough(relaxPeaksForMinutes(pts, m)));
    expect(r60).toBeLessThan(r30);
    expect(r30).toBeLessThan(r10);
  });

  it('10분 이하는 기존 출력과 동일(path 문자열 동일)', async () => {
    const { relaxPeaks, relaxPeaksForMinutes } = await import('../src/lib/report/smooth-curve');
    for (const n of [1, 2, 3, 5, 10]) {
      const pts = zig(n, n);
      expect(relaxPeaksForMinutes(pts, n)).toEqual(relaxPeaks(pts));
      const v = pts.map((p) => p.y);
      const xs = pts.map((p) => p.x);
      expect(smoothRunsPath(xs, v, (y) => y, 1, n)).toBe(smoothRunsPath(xs, v, (y) => y, 1, true));
    }
  });

  it('30·60분: 첫끝·범위·단조·평탄·증감 부호 보존, 입력 불변, 결측 run 분리', async () => {
    const { relaxPeaksForMinutes } = await import('../src/lib/report/smooth-curve');
    for (const minutes of [10, 20, 30, 45, 60, 90, 200]) {
      for (let seed = 1; seed <= 60; seed += 1) {
        const pts = zig(1 + (seed * 7) % 70, seed);
        const snap = JSON.stringify(pts);
        const out = relaxPeaksForMinutes(pts, minutes);
        expect(JSON.stringify(pts)).toBe(snap);
        expect(out).toHaveLength(pts.length);
        expect(out.map((p) => p.x)).toEqual(pts.map((p) => p.x));
        expect(out[0]).toEqual(pts[0]);
        expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
        const lo = Math.min(...pts.map((p) => p.y)); const hi = Math.max(...pts.map((p) => p.y));
        out.forEach((p) => { expect(p.y).toBeGreaterThanOrEqual(lo); expect(p.y).toBeLessThanOrEqual(hi); });
        for (let i = 0; i < out.length - 1; i += 1) expect((out[i + 1].y - out[i].y) * (pts[i + 1].y - pts[i].y)).toBeGreaterThan(0);
      }
    }
    const mono = Array.from({ length: 40 }, (_, i) => ({ x: i, y: i * i }));
    expect(relaxPeaksForMinutes(mono, 60)).toEqual(mono);
    const flat = Array.from({ length: 40 }, (_, i) => ({ x: i, y: 5 }));
    expect(relaxPeaksForMinutes(flat, 60)).toEqual(flat);
    // 결측(null)은 run 을 끊는다 — 길이 숫자 relax 도 동일
    const d = smoothRunsPath([0, 1, 2, 3, 4, 5], [0, 9, 1, null, 2, 7], (y) => y, 1, 30);
    expect(d.match(/M/g)).toHaveLength(2);
  });

  it('가중치 상한 0.45·하한 0', async () => {
    const { relaxPeaks } = await import('../src/lib/report/smooth-curve');
    const pts = [{ x: 0, y: 0 }, { x: 1, y: 10 }, { x: 2, y: 0 }];
    expect(relaxPeaks(pts, 0.9)[1].y).toBeCloseTo(10 - 4.5, 9);
    expect(relaxPeaks(pts, -1)).toEqual(pts);
  });

  it('연속 보간: 인접 길이 출력 점프 없음', async () => {
    const { relaxPeaksForMinutes } = await import('../src/lib/report/smooth-curve');
    const pts = zig(60, 4);
    let prev = relaxPeaksForMinutes(pts, 10);
    for (let m = 11; m <= 70; m += 1) {
      const cur = relaxPeaksForMinutes(pts, m);
      expect(Math.max(...cur.map((p, i) => Math.abs(p.y - prev[i].y)))).toBeLessThan(8);
      prev = cur;
    }
  });

  it('Python(report_chart_curve.relax_peaks_for_minutes)와 같은 값 — 웹·PDF 동일 적용', async () => {
    const { relaxPeaksForMinutes } = await import('../src/lib/report/smooth-curve');
    const ys = [3, 9, 2, 8, 1, 7, 4, 10, 0, 6, 5, 12, 2, 9, 3];
    const pts = ys.map((y, i) => ({ x: i, y }));
    // 값은 backend 에서 같은 입력·같은 report-curve-settings.json 으로 계산한 것(소수 6자리)
    const expected: Record<number, number[]> = {
      10: [3.0, 7.5, 3.5, 6.5, 2.5, 6.25, 4.75, 8.5, 1.5, 5.75, 5.25, 10.25, 3.75, 7.5, 3.0],
      30: [3.0, 5.3055, 4.997, 5.003, 4.6945, 5.5015, 5.4985, 6.000625, 4.667625, 5.5005, 5.4995, 6.576375, 5.71925, 5.73075, 3.0],
      45: [3.0, 5.070934, 4.999983, 5.000017, 4.929066, 5.500008, 5.499992, 5.617022, 5.304975, 5.500003, 5.499997, 5.923278, 5.724968, 5.725032, 3.0],
      60: [3.0, 5.015224, 5.0, 5.0, 4.984776, 5.5, 5.5, 5.52512, 5.458133, 5.5, 5.5, 5.767559, 5.725, 5.725, 3.0],
    };
    Object.entries(expected).forEach(([m, want]) => {
      relaxPeaksForMinutes(pts, Number(m)).forEach((p, i) => expect(p.y).toBeCloseTo(want[i], 5));
    });
  });
});

it('세부 이동평균은 결측을 넘지 않고 원본과 양끝을 유지한다', () => {
  const values = [0, 9, 0, 18, 0, null, 100, 1, 100, null, 7];
  const before = [...values];
  expect(smoothFineSeries(values, 10)).toEqual([0, 3, 5.4, 6, 0, null, 100, 67, 100, null, 7]);
  expect(values).toEqual(before);
});
