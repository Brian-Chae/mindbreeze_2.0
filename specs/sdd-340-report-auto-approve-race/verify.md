# SDD-340 Verify — 구현 전 체크리스트

| # | 시나리오 | 기대 |
|---|---|---|
| V1 | 자동 승인 켜진 진행자, 개별 생성 완료(측정 있음) | `completed`, `approval_source=auto`, `sent_at` 기록, 자동 코멘트 존재 |
| V2 | 개별 생성이 락에 막혀 건너뜀 | 상태 변경 없음(`pending_analysis` 유지) |
| V3 | 자동 승인 꺼짐 | `pending_review` 유지 |
| V4 | 명상 회차, 측정 없음(`not_measured`), 그룹 기록 없음 | `pending_review` 유지 (SDD-237) |
| V5 | 명상 회차, 측정 없음 + 그룹 기록 있음 | `completed` (SDD-329 D) |
| V6 | 이미 승인된 리포트 | 재승인 호출 없음(메일·알림 중복 없음) |
| V7 | 승인 단계 예외 | 생성 결과 유지(`pending_review`), 태스크는 예외 없이 종료·로그 |
| V8 | 기존 리포트·승인 테스트 회귀 | 전부 통과 |
