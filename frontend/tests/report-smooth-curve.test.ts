import { describe, expect, it } from 'vitest';
import settings from '../../backend/app/services/report-curve-settings.json';
import { REPORT_CURVE_STRENGTH, curveSegments, reportCurve, smoothBandPath, smoothPath, smoothRunsPath, type CurvePoint } from '../src/lib/report/smooth-curve';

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
