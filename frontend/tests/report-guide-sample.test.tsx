import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import MemberReportViewV2 from '../src/components/member-report-v2/MemberReportViewV2';
import ReportGuideSample from '../src/components/reports/report-guide-sample';
import bodycare from '../src/lib/member-report/__fixtures__/v2/bodycare.json';

vi.mock('../src/components/member-report-v2/MemberReportViewV2', () => ({ default: vi.fn(() => null) }));

it('샘플은 지표 8개와 그룹 비교가 담긴 몸돌봄 합성 자료를 전달한다', () => {
  renderToStaticMarkup(<ReportGuideSample />);

  const report = vi.mocked(MemberReportViewV2).mock.calls[0]?.[0].report;
  expect(report?.meta.program_label).toBe('몸돌봄 2회차');
  expect(report).toStrictEqual(bodycare);
  expect(report?.chart_scale_version).toBe('fixed_v1');
  expect(report?.metrics.rmssd?.body?.series).toMatchObject({ axis_min: 0, axis_max: 200, axis_unit: 'ms' });

  const metrics = Object.values(report!.metrics);
  expect(metrics).toHaveLength(8);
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
