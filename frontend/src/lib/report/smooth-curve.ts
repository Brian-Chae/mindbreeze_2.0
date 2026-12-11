// 리포트 그래프 공용 곡선 — 값은 그대로 두고 점 사이 "모양"만 부드럽게 잇는다(오버슈트 없음).
// 단조 3차 에르미트(Fritsch–Carlson/Butland): 각 구간 곡선은 양 끝 값 사이를 벗어나지 않는다.
// 모양 강도는 backend/app/services/report-curve-settings.json 의 curveStrength 한 곳에서만 정한다
// (PDF 를 그리는 Python 도 같은 파일을 읽는다. 0=직선, 1=완전 곡선). 접선 계산도 Python 과 동일하다.
import settings from '../../../../backend/app/services/report-curve-settings.json';

export const REPORT_CURVE_STRENGTH: number = Math.min(1, Math.max(0, Number(settings.curveStrength)));

/** 표시 전용 국소 극점 완화 가중치(회원 개인 분 단위 실선만). 0.25 초과는 증감 부호 보존이 깨져 상한 */
export const DISPLAY_PEAK_WEIGHT: number = Math.min(0.25, Math.max(0, Number(settings.displayPeakWeight ?? 0)));

export interface CurvePoint { x: number; y: number }

type Num = number | null | undefined;

/** 점별 접선(기울기). 극값·평탄 점은 0, 끝점은 3|d| 이내로 제한 → 구간 단조 보장 */
function tangents(pts: CurvePoint[]): number[] {
  const n = pts.length;
  const h: number[] = [];
  const d: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    h.push(pts[i + 1].x - pts[i].x);
    d.push(h[i] === 0 ? 0 : (pts[i + 1].y - pts[i].y) / h[i]);
  }
  const m: number[] = new Array<number>(n).fill(0);
  for (let i = 1; i < n - 1; i += 1) {
    if (d[i - 1] * d[i] > 0) {
      m[i] = (3 * (h[i - 1] + h[i])) / ((2 * h[i] + h[i - 1]) / d[i - 1] + (h[i] + 2 * h[i - 1]) / d[i]);
    }
  }
  const end = (dEnd: number, mNeighbor: number): number => {
    const t = (3 * dEnd - mNeighbor) / 2;
    if (t * dEnd <= 0) return 0;
    return Math.abs(t) > 3 * Math.abs(dEnd) ? 3 * dEnd : t;
  };
  m[0] = end(d[0], m[1]);
  m[n - 1] = end(d[n - 2], m[n - 2]);
  return m;
}

/** 한 구간의 베지어 제어점 — 접선과 직선 기울기를 strength 비율로 섞는다(볼록 조합이라 단조 유지) */
export function curveSegments(
  pts: CurvePoint[], strength: number = REPORT_CURVE_STRENGTH,
): Array<{ c1: CurvePoint; c2: CurvePoint; to: CurvePoint }> {
  if (pts.length < 2) return [];
  const s = Math.min(1, Math.max(0, strength));
  const m = tangents(pts);
  return pts.slice(0, -1).map((p, i) => {
    const q = pts[i + 1];
    const h = q.x - p.x;
    const secant = h === 0 ? 0 : (q.y - p.y) / h;
    const t0 = s * m[i] + (1 - s) * secant;
    const t1 = s * m[i + 1] + (1 - s) * secant;
    return { c1: { x: p.x + h / 3, y: p.y + (t0 * h) / 3 }, c2: { x: q.x - h / 3, y: q.y - (t1 * h) / 3 }, to: q };
  });
}

/** 엄격한 내부 고점/저점을 양쪽 이웃 차이 중 작은 쪽×weight 만큼 이웃 방향으로 이동(새 배열). 첫·끝·평탄·단조 불변 */
export function relaxPeaks(pts: CurvePoint[], weight: number = DISPLAY_PEAK_WEIGHT): CurvePoint[] {
  const w = Math.min(0.25, Math.max(0, weight));
  return pts.map((p, i) => {
    if (w === 0 || i === 0 || i === pts.length - 1) return { ...p };
    const a = pts[i - 1].y;
    const c = pts[i + 1].y;
    if ((p.y - a) * (p.y - c) <= 0) return { ...p };
    const m = Math.min(Math.abs(p.y - a), Math.abs(p.y - c));
    return { x: p.x, y: p.y > a ? p.y - w * m : p.y + w * m };
  });
}

const f = (v: number): string => v.toFixed(1);

/** 점열 → SVG path(M…C…). 1점이면 M 만, 0점이면 빈 문자열. x 는 오름차순이어야 한다 */
export function smoothPath(pts: CurvePoint[], strength: number = REPORT_CURVE_STRENGTH, moveOnly = true): string {
  if (pts.length === 0) return '';
  const head = `${moveOnly ? 'M' : 'L'}${f(pts[0].x)},${f(pts[0].y)}`;
  if (pts.length < 3) return head + pts.slice(1).map((p) => `L${f(p.x)},${f(p.y)}`).join(''); // 2점 이하는 직선
  return head + curveSegments(pts, strength).map(({ c1, c2, to }) => `C${f(c1.x)},${f(c1.y)} ${f(c2.x)},${f(c2.y)} ${f(to.x)},${f(to.y)}`).join('');
}

/** 결측(null)에서 끊어 구간별 곡선으로 잇는다 — 결측은 연결하지 않는다 */
export function smoothRunsPath(
  xs: number[], vals: Num[], y: (v: number) => number, strength: number = REPORT_CURVE_STRENGTH, relax = false,
): string {
  const parts: string[] = [];
  let run: CurvePoint[] = [];
  const flush = (): void => { if (run.length) parts.push(smoothPath(relax ? relaxPeaks(run) : run, strength)); run = []; };
  vals.forEach((v, i) => {
    if (v === null || v === undefined || !Number.isFinite(v)) flush();
    else run.push({ x: xs[i], y: y(v) });
  });
  flush();
  return parts.join('');
}

/** 위·아래 경계를 직선으로 이은 띠. 경계를 각각 곡선화하면 접선이 달라 구간 안에서 교차(순서 역전)할 수 있어
 *  직선 유지(lo<=hi 가 구간 전체에서 보존). PDF 의 띠 다각형과 같은 방식. strength 인자는 호환용으로 무시한다. */
export function smoothBandPath(
  xs: number[], lo: Num[], hi: Num[], y: (v: number) => number, _strength: number = REPORT_CURVE_STRENGTH,
): string {
  const parts: string[] = [];
  let top: CurvePoint[] = [];
  let bottom: CurvePoint[] = [];
  const flush = (): void => {
    if (top.length) {
      const pts = [...top, ...bottom.slice().reverse()];
      parts.push(`M${pts.map((p) => `${f(p.x)},${f(p.y)}`).join('L')}Z`);
    }
    top = []; bottom = [];
  };
  hi.forEach((h, i) => {
    const l = lo[i];
    const ok = h !== null && h !== undefined && l !== null && l !== undefined && Number.isFinite(h) && Number.isFinite(l);
    if (!ok) flush();
    else { top.push({ x: xs[i], y: y(h as number) }); bottom.push({ x: xs[i], y: y(l as number) }); }
  });
  flush();
  return parts.join('');
}

/** recharts <Line type={reportCurve}> 용 d3 CurveFactory — 같은 알고리즘·같은 강도 상수 */
interface CurveContext {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(a: number, b: number, c: number, d: number, e: number, f: number): void;
}
export const reportCurve = (context: CurveContext) => {
  let pts: CurvePoint[] = [];
  return {
    areaStart(): void { /* 선 전용 */ },
    areaEnd(): void { /* 선 전용 */ },
    lineStart(): void { pts = []; },
    lineEnd(): void {
      if (pts.length === 1) context.moveTo(pts[0].x, pts[0].y);
      else if (pts.length > 1) {
        context.moveTo(pts[0].x, pts[0].y);
        if (pts.length < 3) pts.slice(1).forEach((p) => context.lineTo(p.x, p.y));
        else curveSegments(pts).forEach(({ c1, c2, to }) => context.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, to.x, to.y));
      }
      pts = [];
    },
    point(x: number, y: number): void { pts.push({ x, y }); },
  };
};
