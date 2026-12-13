# SDD-348 — Plan (Stage ②)

- 결정(대표님): **B안 목차와 읽기**. A안은 구현하지 않는다.
- 범위: 프런트 CSS·레이아웃 한정. 데이터·API·백엔드·PDF 변경 없음. 점수·등급·종합점수 표현 추가 금지.
- 시안 기준: `designs/report-viewer-wide/index.html` 의 `data-variant=b`, 폭 목표 = 1194에서 읽기 열 약 898px(목차 200 + 간격 24).

## 원인(시안 측정치 요약)

| 경로 | 1194 읽기 열 | 원인 |
| --- | ---: | --- |
| 코치 상세 책 v2/v11 | 110 | 메뉴 216 + 셸 여백 + 60:40 작업 열 + 카드 안쪽 40 + 책 내부 목차 220 + 섹션 40 |
| 회원 UI v2 시트 책 | 300 | 스크롤 영역 640 고정 + 책 내부 목차 220 |
| 레거시 상세/토큰 열람 책 | 572 / 564 | `max-w-4xl`(896) 래퍼 + 책 내부 목차 220 |

## 설계(B안)

1. **책 본문 목차(`mr2-*`, `mr-*`)**: 목차 열은 **≥1024px 에서만** 옆(200px)에 둔다. 1023px 이하는 본문 위 섹션 바로가기(링크 줄)로 바꾼다(시안 `.jump`). 마크업·데이터 변경 없이 CSS 만.
2. **코치 상세(`ui-v2-coach-report-detail-page.tsx`)**
   - 전역 메뉴: `AppShell` 에 선택 prop `navMode="drawer"` 추가(기본값 동작 불변). 코치 상세에서는 ≥1024px 에도 모바일식 상단 바(햄버거 → 기존 `MobileDrawer`)를 쓰고 216px 사이드바를 숨긴다.
   - 읽기 열: 본문 래퍼 최대 1200px, 책 카드의 안쪽 여백·배경 제거(`u2f-sheet--book`), 책 내부 좌우 여백 0 → 1194 에서 목차 200 + 본문 약 898.
   - 코치 작업 영역(`코치의 기록`)은 항상 마운트하고 CSS 로만 보이기/숨기기(입력 유실 방지). 상태 3종: `inline`(옆/아래에 펼침) · `closed`(숨김) · `drawer`(오른쪽 서랍, Esc·바깥 클릭 닫기, 포커스 복귀).
   - **기본값: 승인 대기(`pending_review`) = `inline`(처음부터 열림), 그 외 = `closed`.** 시안에 승인 대기 정의가 없어 대표님 지시대로 정함. 열림 상태 폭이 좁을 때(컨테이너 ≤ 900px)는 목차를 링크 줄로 바꾸고 섹션 여백·그리드를 모바일 값으로 되돌린다.
3. **회원 UI v2 시트(`ui-v2.css`)**: 책 본문이 있을 때만(`:has`) 스크롤 영역 최대 폭 640 → 1200, 좌우 `clamp(16px,3vw,40px)`, 시트 카드 안쪽 여백·배경 제거. 구형 서사 경로(`u2r3--rail`)는 변경 없음.
4. **레거시 회원 상세·토큰 열람**: 책 본문일 때만 `max-w-4xl`(896) → 1200 으로 확장(`ClientReportViewer`, `ReportViewPage`). 구형 430 프레임 경로는 변경 없음.
5. 코치 구형 서사 본문(`책 데이터 없음`)은 작업 열 `inline` 폭 그대로. 이번 범위에서 폭을 바꾸지 않는다(시안 B 대상 아님).

## Task

| # | 작업 | 파일 |
| --- | --- | --- |
| T1 | 책 본문 목차 ≥1024 옆 / 이하 링크 줄 | `member-report-v2.css`, `member-report.css` |
| T2 | AppShell `navMode` + 드로어 모드 CSS | `AppShell.tsx`, `ui-v2-coach-pc.css` |
| T3 | 코치 상세 작업 영역 3상태·툴바·B 폭 | `ui-v2-coach-report-detail-page.tsx`, `ui-v2-coach-pc.css` |
| T4 | 회원 시트 B 폭 | `ui-v2.css` |
| T5 | 레거시·토큰 열람 폭 | `ClientReportViewer.tsx`, `ReportViewPage.tsx` |
| T6 | 시험(vitest) + 실화면 캡처 | `tests/sdd348-report-viewer-wide.test.ts`, `captures/` |

## 충돌 가능 파일(다른 카드와 겹칠 수 있음)

`AppShell.tsx`(공유 셸, prop 1개만 추가) · `ui-v2.css` · `ui-v2-coach-pc.css` · `member-report-v2.css`·`member-report.css`(SDD-349 안내·샘플, RMSSD 용어, 그래프 스무딩 카드가 같은 책 컴포넌트를 건드릴 수 있음 → CSS 는 레이아웃 규칙 블록만 수정, 파일 끝에 새 블록은 추가하지 않고 기존 `@media (min-width:701px)` 의 목차 규칙만 이동).
