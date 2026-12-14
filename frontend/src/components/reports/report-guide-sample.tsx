import { useEffect, useState } from 'react';
import { apiClient } from '../../lib/api/client';
import MemberReportViewV2 from '../member-report-v2/MemberReportViewV2';
import { extractMemberReport, isMemberReportV2 } from '../../lib/api/member-report';
import example from '../../lib/member-report/__fixtures__/v2/bodycare.json';

// 배포 환경에서는 인증 API로만 읽고 실패해도 합성 자료로 바꾸지 않는다.
const usesSampleApi = ['dev', 'production', 'prod'].includes(import.meta.env.MODE);
const measured = import.meta.env.MODE === 'local-sample';
const sample = measured
  ? Object.values(import.meta.glob('../../lib/member-report/bodycare-sample.json', { eager: true, import: 'default' }))[0]
  : example;

export default function ReportGuideSample() {
  const [remote, setRemote] = useState<unknown>();
  useEffect(() => {
    if (!usesSampleApi) return;
    const controller = new AbortController();
    apiClient.get<unknown>('/me/reports/samples/bodycare', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRemote(data); })
      .catch(() => { if (!controller.signal.aborted) setRemote(null); });
    return () => controller.abort();
  }, []);

  if (usesSampleApi && remote === undefined) return <p role="status">실측 샘플을 여는 중…</p>;
  if (usesSampleApi && !remote) return <p role="alert">실측 샘플을 열 수 없어요. {import.meta.env.MODE === 'dev' ? '시연 계정으로 로그인했는지 확인해 주세요.' : '회원 또는 코치로 로그인한 뒤 다시 시도해 주세요.'}</p>;
  const report = extractMemberReport({ member_report: usesSampleApi ? remote : sample });
  if (!report || !isMemberReportV2(report)) return <p>샘플을 표시할 수 없어요.</p>;

  const metrics = { ...report.metrics };
  delete metrics.aperiodic;

  return <>
    {(measured || usesSampleApi) && (
      <section className="mx-auto max-w-3xl px-4 py-5 text-sm leading-6" aria-label="몸돌봄 샘플 요약">
        <h3 className="font-semibold">몸돌봄 · 실측 샘플</h3>
        <p>참여자 한 명의 {report.meta.last_minute}분 기록과 같은 수업의 다른 참여자 {report.meta.group_n}명의 통계입니다.</p>
        <p>그래프와 수치는 실제 리포트에서 가져왔으며, 설명은 시연용으로 새로 작성했습니다.</p>
      </section>
    )}
    <MemberReportViewV2 report={{ ...report, metrics }} />
  </>;
}
