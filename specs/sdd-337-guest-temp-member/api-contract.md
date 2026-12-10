# SDD-337 API 계약 (서버·프론트 공통, 변경 시 이 파일 먼저 수정)

모든 `/api/v1/temp-members/*` 는 `TEMP_MEMBER_ENTRY_ENABLED=false` 이면 404(`{"detail":"Not Found"}`).

## POST /api/v1/temp-members/enter  (무인증)
요청: `{code:"1234", name, gender:"male|female|other", birth_ym:"YYYY-MM", device_token?:string, recording_consent?, recording_notice_version?, eeg_collection_consent?, eeg_notice_version?, new_person?:bool}`
 - new_person=true 이면 device_token 무시(공용 기기 '다른 사람으로 참여').
응답 201/200: `{access_token, token_type, user:{...UserResponse, is_temp_member:true}, device_token, temp_expires_at, enter:{...기존 /sessions/enter 응답(participant_id, session, is_waitlisted ...)}}`
 - 같은 device_token + 유효 임시 계정 → 같은 users 행·같은 참가자 행(200). 새 계정이면 201.
 - 에러: 404 코드 무효(기존과 동일 문구), 403 `{code:"UNDER_AGE"}` 만 14세 미만, 422 입력오류, 409 회차 닫힘.
 - refresh 쿠키/헤더는 기존 로그인과 동일 방식으로 발급(네이티브 refresh 헤더 포함).
## GET /api/v1/temp-members/me  (임시 JWT)
`{is_temp_member, temp_expires_at, days_left, report_email_masked|null, promoted:false}`
## POST /api/v1/temp-members/report-email  (임시 JWT)
요청 `{session_id, email, email_verify_token}` → 202 `{status:"generating|queued|sent|pending_review", message}`. 같은 회차만, 본인만(타인 403). 이메일 OTP로 확인한 주소만 허용한다(미인증 401). 수신 주소는 `temp_report_email` 로 분리 저장, 로그인 ID 아님.
## POST /api/v1/temp-members/promote  (임시 JWT)
요청 `{email, password, email_verify_token, consents, birth_date?}` → 200 LoginResponse(같은 user id, is_temp_member=false). 이미 가입된 이메일이면 409 `{code:"EMAIL_EXISTS"}`.
## POST /api/v1/temp-members/merge  (기존 계정 JWT = Authorization, 임시 자격 = body)
요청 `{temp_access_token, session_id?}` (temp_access_token 은 임시 계정의 access JWT) → 200 `{merged_sessions:n, deduped:n}`. 멱등. 양쪽 인증 필수. 이름·생일 일치만으로 불가.
## 만료
`temp_member_expiry_service.run(db, now, execute=False)` → `{candidates:n, executed:bool, ...}`; Celery 태스크 `tasks/temp_member_task.py`.
## 기존 API 변경
- `UserResponse` 에 `is_temp_member: bool = False`, `temp_expires_at?`.
- 기관 회원 목록 API 항목에 `member_kind: "regular"|"temp"`, `temp_expires_at?`, 쿼리 `member_kind=all|regular|temp`.
- 스위치 on 일 때만: `/sessions/enter` 비회원(로그인 없음) 신규 참가자 생성 → 403 `{code:"USE_APP_TEMP_ENTRY"}`, `/classes/{id}/guest-memberships` 신규 → 403 동일 코드. (기존 자격 refresh/exchange/기록 열람은 유지, 회원 로그인 입장 불변)
- 코치 라이브 참가자 payload 에 `is_temp_member: bool`.
- 입구 노출은 프론트 빌드 플래그(`VITE_TEMP_MEMBER_ENTRY_ENABLED`)로만 제어한다(공개 설정 API 없음). 서버 스위치 off 이면 enter 가 404 → 앱은 "지금은 사용할 수 없어요" 안내.
