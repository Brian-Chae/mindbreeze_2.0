# [FIX] 모바일 리포트 바텀시트 pull-to-dismiss — verify (구현 전)

원인분석: `plan.md` 참조.

## 체크리스트
| ID | 확인 내용 | 방법 |
|---|---|---|
| V1 | 시작 자격: scrollTop≤0 이고 직전 120ms 내 스크롤 이벤트 없음일 때만 true | unit |
| V2 | scrollTop>0 시작이면 어떤 이동량이어도 닫힘/개입 없음 | unit |
| V3 | 슬롭(8px) 이내는 미개입, 가로 우세·위 방향은 포기 | unit |
| V4 | 해제 판정: 거리≥22% 닫힘, 미만 복귀, 빠른 플릭(≥0.6px/ms, ≥48px) 닫힘, 느리고 짧으면 복귀 | unit |
| V5 | 훅: 모바일 폭이 아니면 리스너 미등록(데스크톱 무변경) | unit |
| V6 | 390px+hasTouch: 맨 위에서 끌어내려 거리 초과 → 시트가 따라 내려가고 닫힘(`onClose`) | Playwright |
| V7 | 스크롤 중간(scrollTop>0)에서 끌어내려도 시트는 이동하지 않고 닫히지 않음 | Playwright |
| V8 | 맨 위에서 짧게 끌고 놓으면 원위치 복귀(transform 0) | Playwright |
| V9 | 이동 중간 프레임 캡처 저장(`captures/`) | Playwright |
| V10 | 닫기 버튼·Esc·배경 탭, 포커스 복원 유지(기존 동작) | 코드 diff + Playwright(닫기 버튼) |
| V11 | prefers-reduced-motion: 트랜지션/닫힘 애니메이션 없이 즉시 처리 | unit |
| V12 | 데스크톱 폭(1280)에서 같은 제스처로 닫히지 않음 | Playwright |
| V13 | 관련 Vitest·`tsc -b` 새 실패 0 | 명령 |

## 범위 밖
다른 바텀시트 적용, 백드롭 투명도 연동, 실기기(iOS Safari) 검증.

## 바뀌는 기존 동작
없음(제스처 추가만). 모바일 폭에서 `.u2-sheet-scroll`에 `overscroll-behavior-y:contain` 추가.
