// SDD-328 F1 — v2 차트: 시간 그래프(안착 회색·평균±SD 띠·평균 점선) / 분포(막대+KDE+평균선)
import { useState } from 'react';
import type { ChartScaleVersion, DistributionV2, SeriesV2 } from '../../lib/member-report/types-v2';
import { scaleLinear, type ChartBox } from '../member-report/format';
import { FIXED_FINE_SMOOTHING_SECONDS, smoothBandPath, smoothFineSeries, smoothRunsPath } from '../../lib/report/smooth-curve';

const WIDE: ChartBox = { w: 640, h: 220, l: 43, r: 10, t: 14, b: 28 };
const NARROW: ChartBox = { w: 330, h: 220, l: 43, r: 10, t: 14, b: 28 };
const RANGE_MARK_INSET = { mine: 0, group: 7, band: 14 };

function tickText(v: number, span: number): string {
  const d = span < 1 ? 3 : span < 10 ? 1 : span < 100 ? 1 : 0;
  return v.toFixed(d);
}

function fixedTickText(value: number, unit: string): string {
  return unit === '가속도 크기' ? value.toFixed(2) : String(value);
}

type OutsideSide = 'above' | 'below';
type OutsideSource = 'mine' | 'group' | 'band';
interface OutsideRun { index: number; value: number; side: OutsideSide; source: OutsideSource }

function outsideRuns(values: (number | null)[], limit: number, side: OutsideSide, source: OutsideSource): OutsideRun[] {
  const runs: OutsideRun[] = [];
  let wasOutside = false;
  values.forEach((value, index) => {
    const outside = value != null && (side === 'above' ? value > limit : value < limit);
    if (outside && !wasOutside) runs.push({ index, value, side, source });
    wasOutside = outside;
  });
  return runs;
}

interface TimeProps {
  series: SeriesV2;
  title: string;
  narrow?: boolean;
  settleMinutes: number;
  chartScaleVersion?: ChartScaleVersion | null;
  groupOnly?: boolean;
}

export function TimeChartV2({ series, title, narrow = false, settleMinutes, chartScaleVersion, groupOnly = false }: TimeProps) {
  const [detail, setDetail] = useState<string | null>(null);
  const box = narrow ? NARROW : WIDE;
  const mins = series.minutes;
  const fine = series.series_fine;
  const useNorm = series.values === null;
  const windowSeconds = chartScaleVersion === 'fixed_v1' ? FIXED_FINE_SMOOTHING_SECONDS : undefined;
  const mine = fine ? smoothFineSeries(fine.values, fine.step_seconds, windowSeconds) : ((useNorm ? series.norm : series.values) ?? []);
  const x0 = mins[0] ?? 1;
  const x1 = mins[mins.length - 1] ?? x0 + 1;
  const xAt = (m: number): number => scaleLinear(m, x0 - 0.5, x1 + 0.5, box.l, box.w - box.r);
  const xs = fine ? fine.values.map((_, i) => xAt(x0 - 0.5 + (i + 0.5) * fine.step_seconds / 60)) : mins.map(xAt);
  const spanMinutes = x1 - x0 + 1; // 측정 분 범위 — 개인선 완화 강도 기준(PDF 와 동일)
  const d0 = useNorm ? 0 : (fine?.axis_min ?? series.axis_min ?? 0);
  const d1 = useNorm ? 1 : (fine?.axis_max ?? series.axis_max ?? 1);
  const fixedTicks = useNorm ? null : series.axis_ticks;
  const baseY = box.h - box.b;
  const clampY = (v: number): number => Math.min(baseY, Math.max(box.t, scaleLinear(v, d0, d1, baseY, box.t)));
  const band = fine ? (fine.group_band ?? null) : series.group_band;
  const mean = band && fine ? smoothFineSeries(band.mean, fine.step_seconds, windowSeconds) : (band?.mean ?? []);
  const sd = band && fine ? smoothFineSeries(band.sd, fine.step_seconds, windowSeconds) : (band?.sd ?? []);
  const lo = mean.map((m, i) => (m == null || sd[i] == null ? null : m - sd[i]!));
  const hi = mean.map((m, i) => (m == null || sd[i] == null ? null : m + sd[i]!));
  const ticks = useNorm ? [] : fixedTicks ?? [d0, (d0 + d1) / 2, d1];
  const xTicks = mins.filter((m) => m === x0 || m === x1 ||
    (m % 10 === 0 && (!fixedTicks || Math.min(xAt(m) - xAt(x0), xAt(x1) - xAt(m)) >= 25)));
  const shadeEnd = xAt(x0 - 0.5 + settleMinutes);
  const source = groupOnly ? 'group' : 'mine';
  const outside = fixedTicks ? [
    ...outsideRuns(mine, d1, 'above', source), ...outsideRuns(mine, d0, 'below', source),
    ...outsideRuns(mean, d1, 'above', 'group'), ...outsideRuns(mean, d0, 'below', 'group'),
    ...outsideRuns(hi, d1, 'above', 'band'), ...outsideRuns(lo, d0, 'below', 'band'),
  ] : [];
  const chart = (
    <svg className={fine ? 'mr2-chart mr2-chart-fine' : 'mr2-chart'} viewBox={`0 0 ${box.w} ${box.h}`}
      role={outside.length ? 'group' : 'img'} aria-label={`${title} 시간 그래프`}>
      {fixedTicks && <text className="mr2-range-note" x={box.l + 3} y={box.t - 4}>{series.axis_unit}</text>}
      {series.settle_shade && (
        <rect className="mr2-settle" x={box.l} y={box.t} width={Math.max(shadeEnd - box.l, 0)} height={baseY - box.t} />
      )}
      {ticks.map((t) => (
        <g key={t}>
          <path className="mr2-grid" d={`M${box.l},${clampY(t).toFixed(1)}H${box.w - box.r}`} />
          <text className="mr2-axis" x={box.l - 5} y={clampY(t) + 4} textAnchor="end">
            {fixedTicks ? fixedTickText(t, series.axis_unit) : tickText(t, d1 - d0)}
          </text>
        </g>
      ))}
      {useNorm && <path className="mr2-grid" d={`M${box.l},${baseY}H${box.w - box.r}`} />}
      {band && <path className="mr2-band" d={smoothBandPath(xs, lo, hi, clampY)} />}
      {band && <path className="mr2-gmean" d={smoothRunsPath(xs, mean, clampY)} />}
      <path className="mr2-line" d={smoothRunsPath(xs, mine, clampY, undefined, fine || fixedTicks ? false : spanMinutes)} />
      {(fine || fixedTicks) && mine.map((v, i) => (
        v != null && mine[i - 1] == null && mine[i + 1] == null
          ? <circle key={i} className="mr2-point" cx={xs[i]} cy={clampY(v)} r={1.8} />
          : null
      ))}
      {outside.map(({ index, value, side, source: markSource }) => {
        const above = side === 'above';
        const minute = fine ? x0 + Math.floor(index * fine.step_seconds / 60) : mins[index];
        const seconds = fine ? (index * fine.step_seconds) % 60 : 0;
        const when = `${minute}분${seconds ? ` ${seconds}초` : ''}`;
        const label = markSource === 'mine' ? '나' : markSource === 'band' ? '그룹 띠' : groupOnly ? '그룹 가운데 값' : '그룹 평균';
        const detail = `${label} · ${when} · 범위 밖 ${above ? '상한 초과' : '하한 미만'} · ${value.toFixed(series.axis_unit === '가속도 크기' ? 3 : 1)} ${series.axis_unit}`;
        const inset = groupOnly ? 0 : RANGE_MARK_INSET[markSource];
        return (
          <OutsideMark key={`${markSource}-${side}-${index}`} source={markSource} x={xs[index]}
            y={above ? box.t + inset : baseY - inset} angle={above ? 0 : 180} label={detail} onDetail={setDetail} />
        );
      })}
      {outside.length > 0 && (
        <text className="mr2-range-note" x={box.w - box.r} y={box.t - 4} textAnchor="end">△ ▽ 범위 밖</text>
      )}
      {xTicks.map((m) => (
        <text key={m} className="mr2-axis" x={xAt(m)} y={box.h - 8} textAnchor="middle">{m}분</text>
      ))}
    </svg>
  );
  return outside.length ? <>{chart}{detail && <p className="mr2-legend" role="status">{detail}</p>}</> : chart;
}

function OutsideMark({ source, x, y, angle, label, onDetail }: {
  source: OutsideSource; x: number; y: number; angle: number; label: string;
  onDetail: (label: string | null) => void;
}) {
  return (
    <g className="mr2-range-mark" data-outside-source={source} tabIndex={0} role="img"
      aria-label={label} transform={`translate(${x} ${y}) rotate(${angle})`}
      onFocus={() => onDetail(label)} onBlur={() => onDetail(null)} onClick={() => onDetail(label)}>
      <title>{label}</title>
      <path d="M0,-4 L4,3 H-4 Z" />
    </g>
  );
}

const DBOX: ChartBox = { w: 330, h: 170, l: 20, r: 10, t: 18, b: 30 };
const formatOutsideCount = (count: number, total: number): string => `${count}분 (${(100 * count / total).toFixed(1)}%)`;

export function DistributionChartV2({ dist, title, unit }: { dist: DistributionV2; title: string; unit: string }) {
  const [detail, setDetail] = useState<string | null>(null);
  const { lo, hi, outside } = dist;
  const x = (v: number): number => scaleLinear(outside ? Math.min(Math.max(v, lo), hi) : v, lo, hi, DBOX.l, DBOX.w - DBOX.r);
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
  const candidates = [
    { value: dist.mean_me, source: 'mine', name: '나의 평균', top: DBOX.t + 4 },
    { value: dist.mean_group, source: 'group', name: '그룹 평균', top: DBOX.t + 16 },
  ] as const;
  const bandLow = dist.mean_group - dist.sd_group;
  const bandHigh = dist.mean_group + dist.sd_group;
  const marks = outside ? [
    ...candidates.filter(({ value }) => value < lo || value > hi),
    ...(bandLow < lo ? [{ value: bandLow, source: 'band', name: '그룹 띠 하단', top: DBOX.t + 28 }] as const : []),
    ...(bandHigh > hi ? [{ value: bandHigh, source: 'band', name: '그룹 띠 상단', top: DBOX.t + 28 }] as const : []),
  ] : [];
  return (
    <>
    <svg className="mr2-chart" viewBox={`0 0 ${DBOX.w} ${DBOX.h}`}
      role={outside ? 'group' : 'img'} aria-label={`${title} 전체 시간 분포`}>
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
        <text key={t} className="mr2-axis" x={x(t)} y={DBOX.h - 12} textAnchor="middle">
          {outside ? fixedTickText(t, unit) : tickText(t, span)}
        </text>
      ))}
      {marks.map(({ value, source, name, top }) => (
        <OutsideMark key={name} source={source} x={x(value)} y={top} angle={value < lo ? -90 : 90}
          label={`${name} · 범위 밖 ${value < lo ? '하한 미만' : '상한 초과'} · ${value.toFixed(unit === '가속도 크기' ? 3 : 1)} ${unit}`}
          onDetail={setDetail} />
      ))}
      <text className="mr2-axis" x={DBOX.w - DBOX.r} y={DBOX.h - 1} textAnchor="end">{unit}</text>
    </svg>
    {outside && Object.values(outside).some((count) => count > 0) && (
      <p className="mr2-legend">
        범위 밖 · 나 하한 미만 {formatOutsideCount(outside.my_below, dist.my_minutes)}
        {' / '}상한 초과 {formatOutsideCount(outside.my_above, dist.my_minutes)}
        {' · '}그룹 하한 미만 {formatOutsideCount(outside.group_below, dist.n_person_minutes)}
        {' / '}상한 초과 {formatOutsideCount(outside.group_above, dist.n_person_minutes)}
      </p>
    )}
    {detail && <p className="mr2-legend" role="status">{detail}</p>}
    </>
  );
}
