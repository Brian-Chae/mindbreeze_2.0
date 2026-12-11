import { isIosWeb, openIosPdf } from './ios-pdf';
import { apiClient, BASE_URL } from '../api/client';
import { savePdfBlob } from '../native/save-pdf';

/** 서버에서 생성한 PDF를 저장한다. 토큰 열람에는 로그인 토큰을 보내지 않는다. */
export async function downloadReportPdf(source: { reportId: string; pdfUrl?: string | null } | { token: string }): Promise<void> {
  const byToken = 'token' in source;
  const path = byToken
    ? `/reports/view/pdf?token=${encodeURIComponent(source.token)}`
    : `/reports/${encodeURIComponent(source.reportId)}/pdf`;
  const load = () => apiClient.getBlob(path, { skipAuth: byToken });
  if (isIosWeb()) {
    const directUrl = byToken ? `${BASE_URL}${path}`
      : source.pdfUrl && /^https:\/\//i.test(source.pdfUrl) ? source.pdfUrl : undefined;
    return openIosPdf(load, 'mind-breeze-report.pdf', directUrl);
  }
  const blob = await load();
  await savePdfBlob(blob, 'mind-breeze-report.pdf', '리포트 PDF 저장');
}
