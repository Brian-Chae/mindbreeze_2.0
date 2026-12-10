# verify — 구현 전 QA 체크리스트 (FIX)

| # | 시나리오 | 기대 | 방법 |
|---|---|---|---|
| V1 | 동의 꺼짐+밴드 연결 | native start 0회, 배너 없음 | vitest `sdd347-consent-flip` A |
| V2 | 위 상태에서 동의 | start 1회, running | 동 A |
| V3 | 재시도 한도 도달 후 동의 철회 | `manualRetryNeeded=false` | 동 B |
| V4 | 서버 consent_missing(BLOCKED) | 재시작 ≤1, 배너 없음, `consentBlocked=true` | 동 C |
| V5 | 기존 수동 재시도(첫 패킷 없음 3회→배너→[다시 시도]) 불변 | 통과 | `sdd347-native-start-flow` |
| V6 | EegReconfirmModal | 흰 배경 아님·다크 글래스·버튼 2개 문구 불변 | vitest(클래스/문구) + Playwright 스크린샷 |
| V7 | PermissionGuide | 흰 배경 아님, 네이티브일 때만 `설정 열기`, 누르면 `openAppSettings` 호출 | vitest + 스크린샷 |
| V8 | 웹·구버전 앱(플러그인 없음) | `설정 열기` 미노출 / 호출 실패 시 안내 유지 | vitest |
| V9 | 배너 | 클래스 톤 클래스 적용 | vitest + 스크린샷 |
| V10 | 빌드 산출물에 `mb-dialog` 규칙 생성 | CSS 에 존재 | `npm run build` 후 grep |
| V11 | tsc·관련 vitest 전체 | 통과 | CI 동등 |
미검증: 실기기 동작, 서버 `native-stage` 로그 확인.
