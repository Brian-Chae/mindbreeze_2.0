# SDD-344 — AI 명상 기록 삭제 S3 권한 오류 수정 ([Fix])

- 원인(dev 실측 12/8): SDD-343 `DELETE /ai-meditation/sessions/{id}` 가 502 `AI_MED_DELETE_FAILED`. 서버 로그 `기록 삭제 중 오디오 삭제 실패 … AccessDenied`.
- 근거: IAM `mindbreeze-dev-s3-access` 허용 = Put/Get/DeleteObject·ListBucket·HeadObject 뿐. `list_object_versions`(s3:ListBucketVersions)·버전 삭제(s3:DeleteObjectVersion) 없음 → 첫 호출에서 거절. 버저닝 조회 권한도 없어 버킷 버저닝 여부 미확인(조회 출력 없음).
- 수정(코드 쪽, IAM 변경 없음): 현재 객체 삭제(list_objects_v2+delete_objects)를 먼저·필수로, 과거 버전 정리는 그 뒤 선택으로 하고 이 단계의 AccessDenied 만 경고 후 건너뜀. 현재 객체 삭제 실패·다른 오류는 그대로 502(DB 불변, 재시도 가능).
- 비범위: IAM 정책 변경(승인 필요한 인프라 변경), 운영 버킷 버저닝 점검.
