# SDD-337 Plan

## 서버 (backend)
- 마이그레이션(추가형, nullable): `users.is_temp_member bool default false`, `users.temp_expires_at timestamptz null`, `users.temp_created_at`; `users.email`/`password_hash` 는 NOT NULL 유지 + 임시 계정은 **`temp-<uuid>@temp.invalid`** 형태 자리표시 이메일·무작위 해시(로그인 불가)로 채워 스키마 변경 최소화(운영 무해). 다른 코드 호환 위해 `is_temp_member` 확인 지점에서 이메일 노출 차단.
- `users.temp_report_email`(수신용, 로그인 ID 아님), `temp_device_token_hash`(기기 토큰 해시), `temp_org_id` 는 기존 `org_id` 사용.
- 설정: `temp_member_entry_enabled: bool=False`(config.py).
- API(`/api/v1/temp-members`, 스위치 off 이면 404):
  - `POST /enter` {code, name, gender, birth_ym('YYYY-MM'), device_token?} → 같은 기기 토큰이면 같은 users 행 재사용, 아니면 생성(role=client, org_id=클래스 기관). 응답 = LoginResponse + `device_token`(최초/갱신), `expires_at`, 이후 기존 `/sessions/enter`(user_id 경로)로 참가자 행 생성 → 회차 입장 결과 포함. 중복 행 0(user_id+session 유니크 경로 재사용).
  - `POST /report-email` (임시 회원 JWT) {email} → 수신 주소 저장, 이번 회차 리포트 생성/발송(기존 report_email_service 재사용), 본인 인증은 JWT.
  - `POST /promote` (임시 JWT) {email, password, email_verify_token, consents} → 같은 user id 승격(is_temp_member=false, 이메일·비번 설정). 소셜 승격은 후속.
  - `POST /merge` (기존 계정 JWT + 임시 `temp_access_token`) → 참가자·리포트·측정 user_id 이전, 같은 회차 중복 통합, 트랜잭션·멱등.
  - 만료 정리 서비스 `temp_member_expiry_service.run(db, now, execute)` + Celery 태스크, dry-run 지원.
- 이전 비회원 신규 입장 2종(`/sessions/enter` 비회원 분기, `/classes/{id}/guest-memberships`) : 스위치 on 일 때만 신규 생성 차단(과거 기록 유지). 스위치 off = 기존 동작 100% 불변.
- 임시 회원 연구 제외: 연구 내보내기/집계에서 `is_temp_member` 제외.
- 기관 회원 목록 API에 `member_kind`('regular'|'temp')·`temp_expires_at` 및 필터 파라미터.

## 프론트
- `VITE_TEMP_MEMBER_ENTRY_ENABLED` 플래그. 앱 로그인 화면 [코드로 바로 입장] → 코드→간단 정보(이름·성별·생년월)→기존 동의→밴드→수업→종료 선택(이메일/가입/나중에)→이메일·발송완료·가입·기존계정·합치기. 기기 보관 토큰(Preferences/보안 저장소)·"다른 사람으로 참여". 웹: 앱 안내(스토어·QR). 코치 라이브 '임시' 칩, 기관 회원 목록 '비회원(임시)' 필터.
- 화면은 시안 v2 컴포넌트(MemberFlowFrame, FlowCard/Button 등) 재사용.

## 테스트
pytest 신규 + 회귀(스위치 off 불변 테스트), vitest, tsc, Android/iOS 컴파일.

## 12월 1일 종료 화면과 소셜 승격
- 숲 배경 위에서 본문과 행동을 읽을 수 있도록 클래스 동의·정보 입력 화면의 프레임과 불투명 표면, 버튼을 재사용한다.
- 임시 회원 인증 상태에서 공급자별 승격 API를 호출한다. 일반 로그인의 공급자 인증과 기존 병합 로직을 공유해 계정 연결·약관 검증 규칙을 유지한다.
- 대표 지시 범위인 develop과 내부 dev 앱으로 배포한다. 실제 공급자 승인 및 목 인증 범위를 구별해 기록한다.
