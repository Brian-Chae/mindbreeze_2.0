// SDD-328 F1 — v2 차트: 시간 그래프(안착 회색·평균±SD 띠·평균 점선) / 분포(막대+KDE+평균선)
import type { DistributionV2, SeriesV2 } from '../../lib/member-report/types-v2';
import { scaleLinear, type ChartBox } from '../member-report/format';
import { smoothBandPath, smoothFineSeries, smoothRunsPath } from '../../lib/report/smooth-curve';

const WIDE: ChartBox = { w: 640, h: 220, l: 43, r: 10, t: 14, b: 28 };
const NARROW: ChartBox = { w: 330, h: 220, l: 43, r: 10, t: 14, b: 28 };

function tickText(v: number, span: number): string {
  const d = span < 1 ? 3 : span < 10 ? 1 : span < 100 ? 1 : 0;
  return v.toFixed(d);
}

interface TimeProps { series: SeriesV2; title: string; narrow?: boolean; settleMinutes: number }

export function TimeChartV2({ series, title, narrow = false, settleMinutes }: TimeProps) {
  const box = narrow ? NARROW : WIDE;
  const mins = series.minutes;
  const fine = series.series_fine;
  const useNorm = series.values === null;
  const mine = fine ? smoothFineSeries(fine.values, fine.step_seconds) : ((useNorm ? series.norm : series.values) ?? []);
  const x0 = mins[0] ?? 1;
  const x1 = mins[mins.length - 1] ?? x0 + 1;
  const xAt = (m: number): number => scaleLinear(m, x0 - 0.5, x1 + 0.5, box.l, box.w - box.r);
  const xs = fine ? fine.values.map((_, i) => xAt(x0 - 0.5 + (i + 0.5) * fine.step_seconds / 60)) : mins.map(xAt);
  const spanMinutes = x1 - x0 + 1; // 측정 분 범위 — 개인선 완화 강도 기준(PDF 와 동일)
  const d0 = useNorm ? 0 : (fine?.axis_min ?? series.axis_min ?? 0);
  const d1 = useNorm ? 1 : (fine?.axis_max ?? series.axis_max ?? 1);
  const baseY = box.h - box.b;
  const clampY = (v: number): number => Math.min(baseY, Math.max(box.t, scaleLinear(v, d0, d1, baseY, box.t)));
  const band = fine ? (fine.group_band ?? null) : series.group_band;
  const mean = band && fine ? smoothFineSeries(band.mean, fine.step_seconds) : (band?.mean ?? []);
  const sd = band && fine ? smoothFineSeries(band.sd, fine.step_seconds) : (band?.sd ?? []);
  const lo = mean.map((m, i) => (m === null || sd[i] === null ? null : m - (sd[i] as number)));
  const hi = mean.map((m, i) => (m === null || sd[i] === null ? null : m + (sd[i] as number)));
  const ticks = useNorm ? [] : [d0, (d0 + d1) / 2, d1];
  const xTicks = mins.filter((m) => m === x0 || m % 10 === 0 || m === x1);
  const shadeEnd = xAt(x0 - 0.5 + settleMinutes);
  return (
    <svg className={fine ? 'mr2-chart mr2-chart-fine' : 'mr2-chart'} viewBox={`0 0 ${box.w} ${box.h}`} role="img" aria-label={`${title} 시간 그래프`}>
      {series.settle_shade && (
        <rect className="mr2-settle" x={box.l} y={box.t} width={Math.max(shadeEnd - box.l, 0)} height={baseY - box.t} />
      )}
      {ticks.map((t) => (
        <g key={t}>
          <path className="mr2-grid" d={`M${box.l},${clampY(t).toFixed(1)}H${box.w - box.r}`} />
          <text className="mr2-axis" x={box.l - 5} y={clampY(t) + 4} textAnchor="end">{tickText(t, d1 - d0)}</text>
        </g>
      ))}
      {useNorm && <path className="mr2-grid" d={`M${box.l},${baseY}H${box.w - box.r}`} />}
      {band && <path className="mr2-band" d={smoothBandPath(xs, lo, hi, clampY)} />}
      {band && <path className="mr2-gmean" d={smoothRunsPath(xs, mean, clampY)} />}
      <path className="mr2-line" d={smoothRunsPath(xs, mine, clampY, undefined, fine ? false : spanMinutes)} />
      {fine && mine.map((v, i) => (
        v != null && mine[i - 1] == null && mine[i + 1] == null
          ? <circle key={i} className="mr2-point" cx={xs[i]} cy={clampY(v)} r={1.8} />
          : null
      ))}
      {xTicks.map((m) => (
        <text key={m} className="mr2-axis" x={xAt(m)} y={box.h - 8} textAnchor="middle">{m}분</text>
      ))}
    </svg>
  );
}

const DBOX: ChartBox = { w: 330, h: 170, l: 20, r: 10, t: 18, b: 30 };

export function DistributionChartV2({ dist, title, unit }: { dist: DistributionV2; title: string; unit: string }) {
  const { lo, hi } = dist;
  const x = (v: number): number => scaleLinear(v, lo, hi, DBOX.l, DBOX.w - DBOX.r);
  const baseY = DBOX.h - DBOX.b;
  const plotH = baseY - DBOX.t;
  const nb = Math.max(dist.my_bars.length, 1);
  const barW = (DBOX.w - DBOX.l - DBOX.r) / nb;
  const curve = dist.density.map((d, i) => {
    const xv = DBOX.l + (i / Math.max(dist.density.length - 1, 1)) * (DBOX.w - DBOX.l - DBOX.r);
    return `${xv.toFixed(1)},${(baseY - Math.min(Math.max(d, 0), 1) * plotH).toFixed(1)}`;
  });
  const bandL = Math.max(x(dist.mean_group - dist.sd_group), DBOX.l);
  const bandR = Math.min(x(dist.mean_group + dist.sd_group), DBOX.w - DBOX.r);
  const span = hi - lo;
  return (
    <svg className="mr2-chart" viewBox={`0 0 ${DBOX.w} ${DBOX.h}`} role="img" aria-label={`${title} 전체 시간 분포`}>
      <rect className="mr2-sd" x={bandL} y={DBOX.t} width={Math.max(bandR - bandL, 0)} height={plotH} />
      {dist.my_bars.map((b, i) => {
        const h = Math.min(Math.max(b, 0), 1) * plotH;
        return <rect key={i} className="mr2-bar" x={DBOX.l + i * barW + 1} y={baseY - h} width={Math.max(barW - 2, 1)} height={h} />;
      })}
      <path className="mr2-density" d={`M${curve.join('L')}`} />
      <line className="mr2-gmean-v" x1={x(dist.mean_group)} x2={x(dist.mean_group)} y1={DBOX.t} y2={baseY} />
      <line className="mr2-me-v" x1={x(dist.mean_me)} x2={x(dist.mean_me)} y1={DBOX.t} y2={baseY} />
      <path className="mr2-grid" d={`M${DBOX.l},${baseY}H${DBOX.w - DBOX.r}`} />
      {dist.axis_ticks.map((t) => (
        <text key={t} className="mr2-axis" x={x(t)} y={DBOX.h - 12} textAnchor="middle">{tickText(t, span)}</text>
      ))}
      <text className="mr2-axis" x={DBOX.w - DBOX.r} y={DBOX.h - 1} textAnchor="end">{unit}</text>
    </svg>
  );
}
