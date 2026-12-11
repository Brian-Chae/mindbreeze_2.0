import MemberReportViewV2 from '../member-report-v2/MemberReportViewV2';
import { extractMemberReport, isMemberReportV2 } from '../../lib/api/member-report';
import sample from '../../lib/member-report/__fixtures__/v2/mindcare.json';

export default function ReportGuideSample() {
  const report = extractMemberReport({ member_report: sample });
  return report && isMemberReportV2(report) ? <MemberReportViewV2 report={report} /> : <p>샘플을 표시할 수 없어요.</p>;
}
