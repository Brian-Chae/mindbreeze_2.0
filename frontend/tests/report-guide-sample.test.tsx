/// <reference types="vite/client" />
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import MemberReportViewV2 from '../src/components/member-report-v2/MemberReportViewV2';
import ReportGuideSample from '../src/components/reports/report-guide-sample';
import bodycare from '../src/lib/member-report/__fixtures__/v2/bodycare.json';

vi.mock('../src/components/member-report-v2/MemberReportViewV2', () => ({ default: vi.fn(() => null) }));

it.skipIf(['local-sample', 'dev', 'prod', 'production'].includes(import.meta.env.MODE))('샘플은 뇌파 1/f 기울기만 빼고 나머지 지표와 그룹 비교를 유지한다', () => {
  renderToStaticMarkup(<ReportGuideSample />);

  const report = vi.mocked(MemberReportViewV2).mock.calls[0]?.[0].report;
  expect(report?.meta.program_label).toBe('몸돌봄 2회차');
  expect(report?.metrics).not.toHaveProperty('aperiodic');
  expect({ ...report, metrics: { ...report?.metrics, aperiodic: bodycare.metrics.aperiodic } }).toStrictEqual(bodycare);
  expect(report?.chart_scale_version).toBe('fixed_v1');
  expect(report?.metrics.rmssd?.body?.series).toMatchObject({ axis_min: 0, axis_max: 200, axis_unit: 'ms' });

  const metrics = Object.values(report!.metrics);
  expect(metrics).toHaveLength(7);
  for (const metric of metrics) {
    expect(metric.state, metric.key).toBe('ok');
    expect(metric.body, metric.key).not.toBeNull();
  }

  const grouped = metrics.filter(({ body }) => (
    body?.group?.distribution.density.length && body.series.group_band?.mean.some((mean) => mean !== null)
  ));
  expect(grouped.map(({ key }) => key)).toEqual([
    'motion', 'heart_rate', 'rmssd', 'focus', 'relaxation', 'emotional_balance',
  ]);
});

it.runIf(import.meta.env.MODE === 'local-sample')('로컬 실측 샘플은 결측과 원래의 변화율 축을 보존한다', () => {
  const html = renderToStaticMarkup(<ReportGuideSample />);
  expect(html).toContain('몸돌봄 · 실측 샘플');
  const report = vi.mocked(MemberReportViewV2).mock.calls.at(-1)?.[0].report;
  expect(report?.meta).toMatchObject({ last_minute: 72, group_n: 30 });
  expect(report?.metrics).not.toHaveProperty('aperiodic');
  for (const key of ['heart_rate', 'rmssd', 'relaxation'] as const) {
    const series = report?.metrics[key]?.body?.series;
    expect(series?.minutes).toHaveLength(72);
    expect(series?.values?.slice(0, 2)).toEqual([null, null]);
    expect(series?.values?.filter(Number.isFinite)).toHaveLength(70);
    expect(series?.group_band?.mean).toHaveLength(72);
  }
  expect(report?.metrics.rmssd?.body?.series.value_transform).toBe('pct_vs_first5');
});

it.runIf(['dev', 'prod', 'production'].includes(import.meta.env.MODE))('서버 응답 전에 가상 샘플을 표시하지 않는다', () => {
  expect(renderToStaticMarkup(<ReportGuideSample />)).toContain('실측 샘플을 여는 중');
});
