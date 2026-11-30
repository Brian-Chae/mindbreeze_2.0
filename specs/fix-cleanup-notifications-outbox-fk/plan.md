# [Fix] 알림 정리 작업 outbox FK 위반 수정

## 원인
- `notification_outbox.notification_id → notifications.id` FK 에 ON DELETE 동작이 없다(기본 NO ACTION).
- `cleanup_notifications` 가 outbox 정리(sent/failed 30일)보다 먼저 `notifications` 를 지워, outbox 행이 남은 알림 삭제가 FK 위반으로 실패(운영 11/30 04:00 UTC).

## 수정 방식 (마이그레이션 없음, 비파괴)
- 삭제 대상 알림 ID 를 먼저 조회 → pending outbox 가 걸린 알림은 이번 회차 제외(미발송 보존).
- 나머지는 연결 outbox(sent/failed) 를 먼저 삭제한 뒤 알림 삭제(500건 단위 청크).
- FK 를 CASCADE 로 바꾸지 않은 이유: 제약 교체 마이그레이션 위험 회피, pending 보존 로직을 코드에서 명시 제어.

## 검증
- tests/test_notification_outbox.py 재현 테스트 추가(sent 연결 삭제 / pending 연결 유지).
