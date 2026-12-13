# 리포트 PDF iOS 웹 수정 결과

진입점별 기존 호출표와 원인 후보는 `verify.md` 참조. 디자인 페이지 `UserAppPage`의 PDF 예시는 핸들러 없는 목업이고, 보내기 시트의 ‘PDF 첨부’는 서버 메일 옵션이라 기기 저장이 아니다.

- iOS 웹에서는 첫 탭에서 미리보기 창을 확보하고 요청 성공 후 이동한다. 실패한 요청은 창을 닫고 오류를 표시한다. 팝업 차단 시 파일이 준비된 다음 별도의 사용자 탭으로 공유한다. 공유 불가 시 기존 HTTPS PDF URL 또는 열람 토큰 URL, 둘 다 없는 본인 책·코치 리포트는 받아 둔 PDF를 현재 탭에서 연다. 본인·코치 인증 API를 헤더 없이 열지 않는다. PDF 미리보기용 객체 URL은 창이 닫힐 때 해제한다.
- `ClientReportViewer`의 기존 URL은 iOS 웹에서 현재 탭으로 연다. URL이 없는 구 화면 ‘준비 중’은 동작 변경 없음. Android·데스크톱·Capacitor는 기존 분기로 유지했다. 백엔드, 실데이터, 배포 변경 없음.
- `npm exec --offline -- tsc -b` 통과. `vitest run tests/{ios-report-pdf.test.ts,member-report-page.test.tsx,save-pdf-native.test.ts,report-server-pdf.test.cjs}` 로컬 모의 API 포함 24/24. 기존 브라우저 검증의 공유 캐시 해시가 오래되어 504가 나는 문제는 현재 서버의 라우터 import에서 해시를 읽어 해결. 별도 Chromium 폴백 점검: 390·768·1194·1440px에서 대화상자 표시, 화면 안 배치, 파일 링크와 닫기 통과. 전체 프런트 테스트 실행은 아님.
- 실기기 미검증: iPhone/iPad Safari·Chrome iOS·PWA·앱 내 WebView의 실제 파일 저장, Android 일부 사용자 실패 원인. 기기·OS·화면별 재확인 필요. 충돌 가능 파일: `ClientReportViewer.tsx`, `ReportDetailView.tsx`, `MemberReportBookView.tsx`, `ui-v2-coach-report-detail-page.tsx`.
