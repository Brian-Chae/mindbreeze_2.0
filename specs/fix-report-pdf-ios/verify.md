# 리포트 PDF — 구현 전 점검

| 화면 | 기존 저장 경로 |
|---|---|
| 코치 v2 상세 / 기존 상세·모달 | handlePdf / handleGeneratePDF → downloadReportPdf → 인증 PDF → savePdfBlob |
| 메일·공유 토큰 열람 | ReportViewPage → downloadReportPdf → /reports/view/pdf (로그인 인증 생략) |
| 내 리포트 v1/v2 책 받기 | MemberReportBookView → getMyBookPdf → /me/reports/{id}/book.pdf → savePdfBlob |
| 회원 보내기 시트 | buildNativeShareHandler는 앱에서만 노출 → shareBookPdf → 캐시·공유. 웹 호출 시 파일 공유 → saveBlobAsFile |
| 회원 상세·모달 하단 | ClientReportViewer → pdf_url 새 탭 링크. URL 없으면 준비 중 안내이지 다운로드가 아님 |

기존 Blob 경로는 비동기 요청 후 합성 클릭, 객체 URL을 1초 뒤 해제한다. 파일 공유도 요청 후 호출한다. 사용자 활성 만료·WebView 다운로드 처리·빠른 URL 해제는 후보이며 장애 원인 확정 아님. 기존 다운로드는 window.open을 호출하지 않으며 모든 iOS가 download를 미지원한다는 근거는 없다. 서버 코드는 PDF 응답과 attachment를 지정하고 클라이언트가 MIME을 검사한다. 실응답 미확인.

- iPhone Safari/CriOS·iPad 데스크톱 UA·비네이티브 WebView에서 요청 전에 탭 확보, 실패 시 새 탭 정리.
- 팝업 차단 시 받기 완료 후 실제 탭으로 공유, 취소는 종료. 미지원·실패 시 직접 링크 또는 팝업 허용 안내. 인증 전용 경로를 직접 열거나 토큰을 로그에 남기지 않는다.
- Android·데스크톱·Capacitor 기존 테스트, vitest/tsc. 실기기 저장은 별도 확인.
