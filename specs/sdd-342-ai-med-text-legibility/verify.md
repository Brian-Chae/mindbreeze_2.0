# SDD-342 verify (구현 전 작성)

| ID | 시나리오 | 기대 |
|---|---|---|
| V1 | `TextScreen` 렌더, 제안(suggest) 켬 | `.aim-ready` 의 부모가 `.aim-thread` 가 **아니다**(목록 밖) |
| V2 | 같은 렌더 | `.aim-lower` 에 `aim-lower--text` 가 붙는다 |
| V3 | CSS | `.aim-lower--text` 의 top 이 물결 높이에 의존하지 않는다(`--aim-gh` 미참조), `.aim-scrim--text` 가 물결(canvas)보다 위(z-index) · 대화(.aim-lower--text)보다 아래 |
| V4 | CSS | `.aim-thread` 위쪽 페이드 mask, AI·내 말풍선 배경 알파 ≥ .95 |
| V5 | 대비 | AI 말풍선(#29353e 위 #ede6f2)·내 말풍선(#44354c 위 #faf7fc)·제안 카드 글자 ≥ 4.5:1 (계산 스크립트) |
| V6 | 회귀 | 음성·시작·재생·준비 화면 CSS 불변: 기존 AI 명상 vitest 전체 통과 |
| V7 | 실화면 | dev 배포 후 높이 640/720/800/900 에서 마지막 AI·내 말풍선이 제안 카드·입력창과 겹치지 않고 완전히 보임(Playwright 영역 검사) |
