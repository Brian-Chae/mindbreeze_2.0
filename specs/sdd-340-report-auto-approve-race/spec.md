# SDD-340 — 리포트 개별 생성 경로 자동 승인 누락 수정

- 상태: Stage ⑤ Test 완료 (태그: [Fix])
- 브랜치: `hotfix/sdd-340-report-auto-approve` (← `origin/main` 분기, AI 명상 기능 미포함)
- 작성일: 2026-12-05

## 문제

12/4 14:30 운영 명상 수업(세션 `6b9512d0`)에서 회원 리포트 16건 중 1건이 `pending_review`로 멈춰 발송되지 않았다.

- 로그: `[report_task] 이미 생성 중 — 중복 생성 건너뜀: report_id=dbf54eb9…` (07:08:16Z)
- 세션 일괄 생성(`generate_reports_for_session` → `generate_client_reports_for_session`)과
  개별 생성(`tasks.report`, 회원 메일 요청 시 예약)이 같은 리포트에서 겹쳤다.
- 늦은 쪽은 생성 락(SDD-329 B)에 막혀 건너뛰고, 락을 잡은 개별 경로가 생성을 마쳤다.
- 개별 경로(`report_task`)는 `generate_report_inline`만 호출하고 **자동 승인 판정이 없어** 리포트가 검토 대기로 방치됐다.
- 11/25 회차 3건(`e433f9ea`)도 같은 원인으로 남아 있었다(12/4 수동 정상화 완료).

## 수정 범위

- `report_service.auto_approve_generated_report(report_id, db)` 신설 — 세션 일괄 경로와 같은 규칙
  (자동 승인 설정·명상 무데이터 제외(SDD-237)·그룹 기록 리포트 승인(SDD-329 D)·자동 코멘트·`approval_source='auto'`).
- `report_task.generate_and_auto_approve` — 개별 생성 후 위 함수를 호출. 락에 막혀 건너뛴 경우엔 생성 중 상태라 승인하지 않음(락 보유 쪽이 승인).
- 승인 실패는 생성 결과를 되돌리지 않고 로그만 남긴다.

## 범위 밖

- 세션 일괄 경로 로직 변경 없음.
- 측정 없는 `not_measured` 명상 리포트 보류 정책(SDD-237) 변경 없음.

## 브랜치 정책

- 운영 버그 수정이므로 `origin/main`에서 분기해 main으로 PR, 이후 develop에 역병합한다.
- develop에는 AI 명상(SDD-338/339)이 들어가 있어 develop 기반으로는 운영에 단독 반영할 수 없다.
