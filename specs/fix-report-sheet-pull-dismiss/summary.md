# [FIX] 모바일 리포트 바텀시트 pull-to-dismiss — summary

## 결과
모바일 폭(<768px)에서 리포트 시트 스크롤이 맨 위(scrollTop≤0)인 상태로 **새로 시작한** 아래 드래그가 시트를 손가락 따라 내리고, 거리/플릭을 넘으면 닫고 미달이면 복귀한다. 원인·방침은 `plan.md`, 체크리스트는 `verify.md`.

## 변경 파일
- `frontend/src/lib/pull-to-dismiss.ts` (신규) — 임계값·순수 판정(`canStartPull`·`classifyMove`·`resolveRelease`)
- `frontend/src/hooks/use-pull-to-dismiss.ts` (신규) — 공용 훅(touch 리스너, transform 직접 갱신)
- `frontend/src/components/ui-v2/ui-v2-report-sheet.tsx` — 훅 적용(리포트 시트만), 스크롤 ref 추가
- `frontend/src/styles/ui-v2.css` — 모바일 폭 `.u2-sheet-scroll{overscroll-behavior-y:contain}`
- `frontend/tests/pull-to-dismiss.test.tsx` (신규, 21건) — 순수 로직 + 훅
- `frontend/e2e/report-sheet-pull/{harness.html,harness.tsx,run.mjs}` (신규) — 390px·hasTouch Playwright(합성 API)

## 임계값
슬롭 8px / 닫힘 거리 시트 높이 22% / 플릭 ≥0.6px/ms 이면서 ≥48px / 모멘텀 가드 120ms / 트랜지션 220ms / 모바일 폭 ≤767px.

## 테스트 결과
- 단위: `pull-to-dismiss.test.tsx` 21건 통과(구현 전 RED = 모듈 없음 → GREEN). 관련 `sdd318-ui-v2-reports`·`sdd320e-pc-shell` 포함 48건 통과.
- Playwright(`node e2e/report-sheet-pull/run.mjs`) 7건 통과, 3회 연속 안정: 맨 위 드래그 닫힘+포커스 복원, 중간 스크롤 불개입, 미달 복귀, 빠른 플릭 닫힘, 닫기 버튼, 데스크톱 1280 무시, 중간 프레임 캡처.
- 대조: 시트 훅 제거 시 Playwright 즉시 실패(이동 없음) 확인.
- 전체 Vitest: 21파일·54건 실패 = develop 기존과 동일, 신규 실패 0. `tsc -b` 0 오류.
- 캡처: `captures/01~05*.png` (공유: `~/.hermes/share/dk-1209-6sotyntv/report-sheet-pull/`).

## 디버깅 메모
- Playwright `page.screenshot`은 CDP 터치를 취소해 시트가 복귀한 뒤 찍힘 → 중간 프레임은 합성 TouchEvent로 고정해 촬영.
- CDP 터치는 이벤트 간격이 ~150ms라 플릭 속도를 낼 수 없음 → 플릭만 페이지 내 합성 TouchEvent 사용.

## 미검증 / 한계
- **실기기(iOS Safari·Android Chrome) 미검증**: 고무줄 바운스, `preventDefault` 후 동작, 모멘텀 가드(120ms) 체감은 실기기 확인 필요.
- 백드롭 투명도는 드래그와 연동하지 않음(범위 밖).
- 다른 바텀시트는 미적용(훅만 공용화).
