# [FIX] 모바일 리포트 바텀시트 — 맨 위에서 끌어내려 닫기 — plan (원인분석)

## 원인분석 (develop ae8f4be9 기준, 코드로 확인)
- 대상: `frontend/src/components/ui-v2/ui-v2-report-sheet.tsx` (`UiV2ReportSheet`). 사용처는 `pages/client/ui-v2/ui-v2-reports-page.tsx:157` 한 곳.
- 구조: `<dialog class="ui-v2 u2-sheet-dialog">`(`showModal`, 하단 고정·높이 `100dvh-24px`, `overflow:hidden`) 안에 `.u2-handle`(장식, `aria-hidden`) → `.u2-toolbar`(‹ 닫기 버튼) → `.u2-sheet-scroll`(`overflow-y:auto`, 실제 스크롤 컨테이너).
- 현재 닫는 방법: 닫기 버튼, Esc(`onCancel`), 배경(dialog 바깥) 탭. **드래그/스와이프 닫기 없음.** 핸들은 보이기만 하고 제스처가 연결돼 있지 않다.
- 원인: 터치 제스처 핸들러가 전혀 없고, `.u2-sheet-scroll`에 `overscroll-behavior`도 없어 맨 위에서 더 끌면 iOS 고무줄만 늘어났다 돌아온다(닫히지 않음).
- 시트 높이가 거의 전체 화면이라 배경 탭 영역이 상단 24px뿐 → 모바일에서 사실상 버튼 외 닫기 수단이 없다.
- 데스크톱(≥768px)은 같은 시트가 가운데 정렬 폭(`u2-sheet-scroll max-width`)으로 열린다. 변경 대상 아님.

## 수정 방침
1. 순수 로직 `frontend/src/lib/pull-to-dismiss.ts` (DOM 무의존): 시작 자격(scrollTop·모멘텀 경과), 방향 판정(슬롭 후 세로·아래만), 이동량, 해제 판정(거리/플릭), 복귀.
2. 공용 훅 `frontend/src/hooks/use-pull-to-dismiss.ts`: 시트 요소에 네이티브 touch 리스너(touchmove는 `passive:false`)를 달고 `transform: translateY`를 직접 갱신(React 리렌더 없음). 모바일 폭(<768px)에서만 동작.
3. `ui-v2-report-sheet.tsx`에만 적용. CSS는 `.u2-sheet-scroll{overscroll-behavior-y:contain}`을 모바일 폭에서만 추가.
4. 닫힘은 기존 `onClose` 경로 그대로 → 언마운트 시 기존 포커스 복원·`dialog.close()`·body overflow 복원 유지.

## 임계값
| 항목 | 값 |
|---|---|
| 드래그 인식 슬롭 | 8px |
| 닫힘 거리 | 시트 높이의 22% |
| 플릭 닫힘 | 속도 ≥ 0.6px/ms 이면서 이동 ≥ 48px |
| 모멘텀 가드 | 터치 시작 전 120ms 안에 스크롤 이벤트가 있었으면 자격 없음 |
| 복귀 | 220ms ease-out 트랜지션 |
| 닫힘 애니메이션 | 시트 높이만큼 내려간 뒤 `onClose` (reduced-motion은 즉시) |
| 모바일 폭 | `max-width:767px` (기존 `useIsDesktop`의 반대 기준) |

## 충돌 방지
- 시작 시점 `scrollTop<=0` 이어야만 자격. 중간에 위로 올라가 0이 되는 경우는 해당 터치에서 인정하지 않는다(그 터치는 일반 스크롤).
- 가로 스크롤 영역(`overflow-x:auto|scroll` 이고 `scrollWidth>clientWidth`)·`[data-pull-dismiss-ignore]` 안에서 시작한 터치는 제외. 첫 이동이 가로 우세이면 해당 터치 포기.
- 위로 끄는 이동은 개입하지 않는다(일반 스크롤).
- 닫기 버튼 등 `button/a/input` 위 시작은 탭 동작을 막지 않도록, 드래그가 슬롭을 넘길 때만 개입한다.
- 한 번 개입하면 `preventDefault`로 iOS 고무줄·페이지 스크롤을 막는다.
