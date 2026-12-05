# SDD-340 Plan (원인 분석)

- 원인: `backend/app/tasks/report_task.py` `report_task` → `generate_report_inline` 단독 호출. 자동 승인 분기는
  `report_service.generate_client_reports_for_session`(세션 일괄)에만 있다.
- 겹침 시나리오
  1. 개별 경로가 락 보유 → 세션 일괄 경로는 건너뛰고 `pending_analysis` 상태를 보고 승인 안 함 → 개별 경로 완료 후 `pending_review` 방치. **(이번 수정 대상)**
  2. 세션 일괄 경로가 락 보유 → 개별 경로 건너뜀 → 일괄 경로가 승인. (기존에도 정상)
- 수정
  1. `report_service.auto_approve_generated_report` — 일괄 경로와 같은 판정 함수.
  2. `report_task.generate_and_auto_approve` — 생성 후 1을 호출, Celery 태스크가 사용.
- 테스트: `backend/tests/test_sdd340_report_task_auto_approve.py` (verify V1~V7), 회귀 `-k "report or approve"`.
- 배포: main 대상 PR(운영) → develop 역병합.
