# SDD-349 — 결과

코치·회원 목록에 설명과 접이식 해석 안내, 회원용 샘플을 제공한다. 상세에서는 같은 안내만 표시한다. 승인·발송·읽음·PDF 동작은 변경하지 않았다.

| 변경 지점 | 결과 |
|---|---|
| `components/reports/report-guide.tsx`, `lib/member-report/types-v2.ts` | 역할별 설명, 지표 9개와 결측 안내. RMSSD·SDNN 표시는 지표 키별 `hrvLabel` 사용 |
| `components/reports/report-guide-sample.tsx`, `pages/reports/ReportSamplePage.tsx` | 모달에서 기존 합성 mindcare.json을 지연 로드해 실제 MemberReportViewV2로 표시. 공유·발송 슬롯 없음 |
| `pages/reports/{ReportListPage,ReportsDesktopPage,ReportDetailModal}.tsx` | 모바일·PC 코치 목록 및 모바일 상세 모달. 분할 상세에서도 목록 상단 안내 유지 |
| `pages/coach/ui-v2/ui-v2-coach-report-detail-page.tsx`, `pages/client/ui-v2/ui-v2-reports-page.tsx`, `components/ui-v2/ui-v2-report-sheet.tsx` | 직접 진입 코치 상세·회원 목록·검토 완료 상세. 검토 중 본문 가드는 그대로 유지 |

## 검증
- 재연결 후 관련 Vitest 14파일 168/168, `tsc -b`, UI V2 빌드, 양 역할·4개 폭 브라우저 검증 통과. 안내·샘플에서 두 지표명을 확인하고 캡처를 갱신했다.
- 사전 검증 문서 커밋: `174760cb`. 관련 Vitest 9파일 97/97. 요청한 tsc, 실제 앱 tsconfig 검사, UI V2 빌드 통과.
- 로컬 배포 번들 + 합성 API로 실제 `/reports`, `/app/reports`와 역할별 상세를 열었다. 양 역할에서 샘플 열기/Escape/포커스 복귀, 샘플 추가 리포트 요청 0건·가로 넘침 0px·페이지 예외 0건. `captures/{client,counselor}-{guide,sample,detail}-{390,768,1194,1440}.png` 24장.
- 브라우저 검사 중 코치 진입점은 독립 V2 목록이 아닌 App.tsx:127–128의 반응형 분기임을 확인해 실제 목록에 연결했다. 단위 테스트의 ‘첫 dialog 버튼’ 선택자는 실제 기록 제목으로 좁혔다.
- dev/prod 서버·DB·실메일 미사용. dev 반영 후: ① 두 역할의 빈 목록에서 샘플 열기 ② 실리포트 승인 전후 회원 상세 안내 확인 ③ 태블릿 분할 화면·모바일에서 닫기 후 원화면 확인.
- 용어 카드 `3ebe64d5`와 통합했다. 목차는 저장된 제목을 보존하고 없으면 지표 키로 복원한다. 샘플은 해당 카드가 갱신한 fixture를 재사용한다. 기본값은 양 역할에 회원용 예시 1종이다.
