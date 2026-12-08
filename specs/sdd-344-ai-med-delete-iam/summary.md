# SDD-344 Summary
- 수정: `storage_service.delete_prefix_everywhere` — 현재 객체 먼저(필수), 과거 버전은 권한 있을 때만. 테스트 QA344 2건 추가, 기존 343 테스트·contract 포함 92건 통과.
- 남은 위험: 버킷이 버저닝이면 과거 버전 오디오가 남는다(dev IAM 에 ListBucketVersions·DeleteObjectVersion 없음). 운영 버킷 버저닝·IAM 은 별도 점검 필요(변경은 승인 사항).
- dev 실측 결과는 PR 코멘트에 기록.
