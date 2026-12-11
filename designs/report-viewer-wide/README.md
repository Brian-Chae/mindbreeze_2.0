# SDD-348 리포트 보기 화면 비교

[index.html](index.html)을 브라우저에서 열어 **코치 / 회원**, **현재 / A / B**를 전환한다. 모든 시안은 같은 가상 명상 기록과 호흡 변화 그래프, 가상 코치 코멘트를 사용한다. 코치의 메뉴와 작업 영역은 배치와 열고 닫는 동작만 시연한다.

## 현재 폭 측정

이 브랜치의 원본 CSS와 해당 컴포넌트의 폭에 관여하는 DOM 구조를 Chrome에서 재현하고 `getBoundingClientRect()` 및 계산된 스타일로 측정했다. Tailwind 기본 유틸리티의 관련 폭과 패딩을 재현에 포함했다. 로그인된 앱이나 실제 리포트를 렌더링한 값은 아니며, 스크롤바를 숨긴 CSS 뷰포트 기준이다. 아래 표의 본문은 **읽기 열 외곽 / 해당 섹션 내부 가용 폭**이다. 그래프 축·테두리·여백을 추가하면 실제 플롯은 더 좁아진다.

| 경로와 데이터 분기 | 1194px | 1440px |
| --- | ---: | ---: |
| 코치 상세 · 회원 책 본문 v2 및 v11 | 109.59 / 29.59 | 257.19 / 177.19 |
| 코치 상세 · 구형 UI v2 서사 본문 | 401.59 / 393.59 | 549.19 / 541.19 |
| 회원 UI v2 시트 · 책 본문 v2 및 v11 | 300 / 220 | 300 / 220 |
| 회원 UI v2 시트 · 구형 UI v2 서사 본문 | 866 / 786 | 892 / 812 |
| 레거시 회원 상세 · 책 본문 v2 | 572 / 492 | 572 / 492 |
| 레거시 회원 상세 · 모바일 프레임 | 430 / 396 | 430 / 396 |
| 토큰 열람 · 책 본문 v2 | 564 / 484 | 564 / 484 |

### 폭을 줄이는 규칙

- 코치 상세의 두 열은 [ui-v2-coach-report-detail-page.tsx:149–159](../../frontend/src/pages/coach/ui-v2/ui-v2-coach-report-detail-page.tsx#L149-L159)에 있다. [AppShell.tsx:41,88,169](../../frontend/src/components/layout/AppShell.tsx#L88)의 기본 메뉴 폭 240px와 셸 여백은 코치 스코프의 [ui-v2-pc.css:3–6,87–90](../../frontend/src/styles/ui-v2-pc.css#L3-L6)에서 **메뉴 216px, 셸 좌우 각각 24px**로 바뀐다. [ui-v2-mid.css:6–13](../../frontend/src/styles/ui-v2-mid.css#L6-L13)는 768–1023px에서 이 메뉴를 숨긴다.
- [ui-v2-coach-pc.css:31–34,50–53](../../frontend/src/styles/ui-v2-coach-pc.css#L31-L34)는 바깥 래퍼 최대 **1600px**, 좌우 안쪽 여백 **각 48px**, 읽기/작업 열 **60:40**, 간격 **28px**, 읽기 카드 안쪽 **각 40px**를 적용한다. 읽기 카드 자체의 max-width는 **none**이다. [ui-v2-elevation.css:11–30](../../frontend/src/styles/ui-v2-elevation.css#L11-L30)의 카드 테두리는 좌우 각 1px다. 읽기 카드 외곽 폭은 1194/1440에서 **483.59/631.19px**, 코치 작업 열은 **322.39/420.80px**다.
- [ui-v2-report-body.tsx:18–26](../../frontend/src/components/ui-v2/ui-v2-report-body.tsx#L18-L26)에서 책 데이터가 있으면 회원 뷰어로 바로 분기한다. [MemberReportViewer.tsx:59–64](../../frontend/src/components/reports/MemberReportViewer.tsx#L59-L64)와 [MemberReportBookView.tsx:44–48](../../frontend/src/components/reports/MemberReportBookView.tsx#L44-L48)가 데이터 버전별 책 화면을 선택한다. [member-report-v2.css:5–10,74–82](../../frontend/src/components/member-report-v2/member-report-v2.css#L74-L82) 및 [member-report.css:6–10,79–86](../../frontend/src/components/member-report/member-report.css#L79-L86)의 책 상한 **1240px**는 현재 측정에서 걸리지 않는다. 대신 뷰포트가 701px 이상이면 부모 폭과 무관하게 **목차 220px + 간격 24px + 좌우 여백 각 24px**을 빼고, 섹션에 좌우 40px씩을 더 뺀다.
- 회원 UI v2는 [ui-v2-reports-page.tsx:157](../../frontend/src/pages/client/ui-v2/ui-v2-reports-page.tsx#L157)에서 [ui-v2-report-sheet.tsx:53–80](../../frontend/src/components/ui-v2/ui-v2-report-sheet.tsx#L53-L80)를 연다. 다이얼로그는 뷰포트 전체 폭이며, [ui-v2.css:135–140](../../frontend/src/styles/ui-v2.css#L135-L140)의 스크롤 영역이 **640px**에서 멈춘다. 스크롤 영역 좌우 20px은 카드 음수 마진으로 상쇄되고, 카드 좌우 24px을 제외하면 책 부모는 **592px**이다. 구형 서사 경로는 `showRail`로 `.u2r3--rail`을 만들고 [ui-v2-report-v3.css:84–98](../../frontend/src/styles/ui-v2-report-v3.css#L84-L98)의 **1220px** 상한과 **180px** 목차를 적용한다. 책 분기에는 이 클래스가 없어 넓은 규칙이 적용되지 않는다.
- 레거시 [ClientReportDetailModal.tsx:73–101](../../frontend/src/pages/client/ClientReportDetailModal.tsx#L73-L101)는 [narrative-sections.css:13,21](../../frontend/src/components/reports/narrative-sections.css#L13-L21)의 최대 1240px 다이얼로그를 사용한다. [ClientReportViewer.tsx:124–125](../../frontend/src/components/reports/ClientReportViewer.tsx#L124-L125)는 내부를 **896px**, 안쪽 여백을 좌우 16px로 제한한다. 책 데이터가 없는 경로는 [MemberReportViewer.tsx:74–88](../../frontend/src/components/reports/MemberReportViewer.tsx#L74-L88)와 [member-report-frame.css:4–9](../../frontend/src/components/reports/member-report-frame.css#L4-L9)의 **430px** 프레임을 사용하며, 데스크톱 보기 버튼으로 별도 **896px** 래퍼를 연다([MemberReportViewer.tsx:39–48](../../frontend/src/components/reports/MemberReportViewer.tsx#L39-L48)). 토큰 열람은 [ReportViewPage.tsx:150–160](../../frontend/src/pages/reports/ReportViewPage.tsx#L150-L160)의 **896px**, 좌우 20px 래퍼를 거친다.

## 비교안

| 안 | 동작 | 장점 | 비용 및 단점 |
| --- | --- | --- | --- |
| **A · 넓게 읽기** | 코치는 1024px 이상에서 메뉴를 68px로 접고 상단 버튼으로 전체 메뉴와 ‘코치의 기록’을 연다. 회원·코치 본문 최대 1040px. 768/390은 메뉴 열 없이 읽는다. | 네 폭에서 일관된 한 열 읽기. 1194 코치에서 1040px 본문, 그래프 카드 약 968px. | **중간.** 코치 승인·편집 상태를 작업 창에서 유지해야 하고 열려면 한 번 더 눌러야 한다. |
| **B · 목차와 읽기** | 전역 메뉴는 코치 상단 버튼으로 이동. 1024px 이상에서 목차 200px와 본문, 작은 화면에서는 본문 위 섹션 링크. | 긴 문서를 건너뛰기 쉽다. 1194에서 약 898px 본문, 그래프 카드 약 827px. | **중간~높음.** 공통 탐색과 리포트별 동적 섹션 연결이 필요하고, 넓은 화면에서 본문 폭 일부를 목차에 쓴다. |

**추천은 A.** 신고된 승인 완료 리포트에서 읽기 폭을 가장 많이 확보한다. 긴 문서에서 섹션 이동이 중요한 경우 B를 선택할 수 있다. 본문 문장은 최대 42em으로 읽을 줄 길이를 관리하고 그래프 영역을 더 넓게 쓴다.

결정 질문은 두 가지다.

1. 읽기 폭을 우선하는 A와 섹션 이동을 우선하는 B 중 어느 안을 기본으로 할까요?
2. 승인 대기 리포트도 코치 작업 창을 버튼으로 열도록 할까요, 아니면 승인 대기에서는 작업 영역을 처음부터 보여줄까요?

## 캡처와 검증

| 화면 | 현재 | A | B |
| --- | --- | --- | --- |
| 코치 1440 | [PNG](captures/coach-current-1440.png) | [PNG](captures/coach-a-1440.png) | [PNG](captures/coach-b-1440.png) |
| 코치 1194 | [PNG](captures/coach-current-1194.png) | [PNG](captures/coach-a-1194.png) | [PNG](captures/coach-b-1194.png) |
| 코치 768 | [PNG](captures/coach-current-768.png) | [PNG](captures/coach-a-768.png) | [PNG](captures/coach-b-768.png) |
| 코치 390 | [PNG](captures/coach-current-390.png) | [PNG](captures/coach-a-390.png) | [PNG](captures/coach-b-390.png) |
| 회원 1440 | [PNG](captures/member-current-1440.png) | [PNG](captures/member-a-1440.png) | [PNG](captures/member-b-1440.png) |
| 회원 1194 | [PNG](captures/member-current-1194.png) | [PNG](captures/member-a-1194.png) | [PNG](captures/member-b-1194.png) |
| 회원 768 | [PNG](captures/member-current-768.png) | [PNG](captures/member-a-768.png) | [PNG](captures/member-b-768.png) |
| 회원 390 | [PNG](captures/member-current-390.png) | [PNG](captures/member-a-390.png) | [PNG](captures/member-b-390.png) |

`node designs/report-viewer-wide/capture.mjs`로 재생성한다. Chrome 기본 설치 경로가 다르면 `CHROME_PATH`로 지정한다. 1440×1000, 1194×834, 768×1024, 390×844에서 캡처하고 내용이 길면 세로 전체를 저장한다. 스크립트는 가로 스크롤·섹션 누락, 작업 창 열기, 권한 및 시안 전환, 목차 링크를 확인한다. [measurements.json](measurements.json)에 원본 CSS 재현 값과 목업 폭을 기록했다. PNG의 현재 화면은 책 v2 분기를 같은 가상 내용으로 그린 비교용 목업이다.

### 구현 후 dev 확인

- 코치 승인 완료 상세를 1194·1440에서 열고 본문과 그래프 폭, 기록 창 접근 및 돌아온 뒤 읽던 위치를 확인한다.
- 승인 대기에서 코멘트 초안을 입력하고 화면 전환 후 상태가 유지되는지 확인한다.
- 회원 상세에서 신·구 리포트를 768·390으로 열고 가로 넘침, 키보드 포커스, 닫기 후 목록 복귀를 확인한다.
