# 04. 기술 보완 계획 (스토어 심사 대비)

> 작성 2026-10-23 · 기준 develop @ c90ea4cb · 담당 W4 · **조사·계획 전용 — 제품 코드·설정·배포 미변경**
> 표기: [확인]=이번에 코드에서 직접 본 근거 / [미확인]=운영 실제값·외부 콘솔 등 확인 불가 / [추정]=근거 부족한 추론.
> 아래 diff는 **리뷰용 제안**이며 어떤 파일에도 적용하지 않았다. 운영 SSM·DB·AWS·스토어 콘솔은 조회하지 않았다.

## 0. 결론 요약

| # | 항목 | 분류 | 한 줄 결론 |
|---|---|---|---|
| 1 | 탈퇴 30일·retention 스위프 | **차단**(방침 약속 vs 구동) | 코드·cron 모두 기본 off. 운영 켜기 전 매니페스트에 키가 **없어** 렌더러가 거부 → 매니페스트 보완부터 필요 |
| 2 | Apple 토큰 철회 | 권고(코드는 구현됨, 운영 키 미배선) | 기존 감사 R2("미확인")는 **어긋남**: revoke 구현·outbox 있음. 단 운영 env에 Apple 키 4종이 매니페스트에 없음 |
| 3 | 채팅 신고 전달 | 권고→차단 가능 | 신고는 단일 개인 메일(`signup_notice_email`)로만 전달, SLA·담당·에스컬레이션 없음 |
| 4 | 위기연락처 | **차단** | 배열 비어 있음. 임의 번호 금지, 임시 안내 구조만 제안 |
| 5 | prod 빌드 dev 혼입 | **차단→부분 해소** | API 주소는 define으로 고정되나 LiveKit·Google ID·stale dist 경로 잔존 |
| 6 | Google/Apple client ID | 권고 | 웹 CI는 변수 주입, 네이티브는 하드코딩 폴백(공유 ID), `.env.prod`에 키 없음 |
| 7 | GEMINI_API_KEY / AI off | 권고 | 서버·프론트 기본 off(이중방어). 키는 매니페스트 `required=1`이라 **제거 불가 구조** |
| 8 | 방침 '확인 필요' 가드 | **차단** | 현재 공개 문구에 노출 중, 금지 문자열 테스트 없음 |
| 9 | 비회원 코드입장 14세 | 권고(정책 결정 필요) | 비회원 가입은 생년월일을 받지만 연령 검증 코드가 없음 |
| 10 | iOS PrivacyInfo / Android 권한 | 권고 | 앱 manifest는 존재, 플러그인별 manifest 0건·Facebook SDK 전이 의존성 확인 필요 |

공통 원칙: 이 문서의 모든 "활성화"는 대표님 승인 후 DEPLOY/OPS 창구에서 실행한다(`.claude/rules/taskbox.md` §2-1).

---

## 1. 탈퇴 30일 스위프 · retention 스위프 (기본 off vs 운영값 미확인)

### 1-1. 파일/근거
- [확인] `backend/app/config.py:57` `account_deletion_sweep_enabled: bool = False`, `:58` `account_deletion_grace_days: int = 30`
- [확인] `backend/app/config.py:147` `retention_sweep_enabled: bool = False`, `:149` raw 90일, `:151` 비회원 PII 90일, `:155` `retention_apply_from: str = ""`(비면 실삭제 거부)
- [확인] `deploy/env-manifest.tsv:13` `RETENTION_SWEEP_ENABLED static 1 false` — **static 고정**이라 SSM으로 바꿀 수 없다(`deploy/render_env.py` 의 static 규칙: SSM 값이 다르면 problem).
- [확인] `deploy/env-manifest.tsv` 에 `ACCOUNT_DELETION_SWEEP_ENABLED`, `ACCOUNT_DELETION_GRACE_DAYS`, `RETENTION_APPLY_FROM`, `RETENTION_RAW_DAYS`, `RETENTION_GUEST_PII_DAYS` 행이 **없다**(grep 0건). `render_env.py` 는 "매니페스트에 없는 키"를 problem으로 거부 → 운영에서 SSM으로 이 값을 줄 방법이 현재 없음.
- [확인] `deploy/jobs.tsv`: `retention_sweep`(enabled=0, 03:00 UTC), `account_deletion_sweep`(enabled=0, 10분 주기) — **둘 다 timer 비활성**.
- [확인] `backend/account_deletion_sweep_cron.py`: 설정 false면 dry-run 보고만. 소셜 해제 재시도·삭제 요청 알림은 `process_outbox=not dry_run` 이라 **timer가 꺼져 있으면 이것도 안 돈다**(아래 §2·§3과 연결).
- [확인] `backend/app/tasks/{eeg_raw,media_cleanup}_task.py`: `retention_sweep_enabled` 가 켜지면 기존 두 cron은 skip(이중 삭제 방지). 즉 retention 켜기 = 기존 `sweep_stale_eeg_raw`/`sweep_stale_media` 대체.
- [확인] `backend/app/services/account_deletion_sweep_service.py:455-` `run_account_deletion_sweep(execute=False 기본)`; `LEGAL_HOLD_ITEMS = ()`(법정 보관 확정 전 비어 있음, 무기한 보관 금지).
- [확인] `backend/tests/test_sdd220_deletion_sweep.py:430` 기본값 off를 테스트로 고정.
- [미확인] 운영 SSM·실제 `prod.env`·systemd timer 상태(운영 접근 금지). `RETENTION_SWEEP_ENABLED` 외 키는 운영 설정 경로 자체가 없어 **현재 구조에서는 off로 간주하는 것이 안전하나 확정은 아님**.

### 1-2. 현재 동작
- 사용자가 `DELETE /api/v1/account/me` 하면 즉시 접근 차단(`status='deleted'`, `purge_after = deleted_at+30일`)만 일어난다. 영구 삭제는 `account_deletion_sweep` timer가 enabled=1이고 `ACCOUNT_DELETION_SWEEP_ENABLED=true` 일 때만 실행. 현재 둘 다 아님 → **방침이 약속한 "30일 내 삭제"가 자동으로 이행되지 않는다**(수동 개입 없을 시 무기한 보관).
- 원본(raw) 90일·비회원 PII 90일 삭제도 retention_sweep off라 이행되지 않음(단 기존 `sweep_stale_media` 가 음성·영상 90일을 별도로 수행 — `media_cleanup_service.MEDIA_RETENTION_DAYS`, `sweep_stale_eeg_raw` 는 `eeg_raw_retention_days=0` 기본이라 EEG는 **무기한**) [확인: config.py:159, jobs.tsv].

### 1-3. 수정 방법 (제안 diff)
(a) 매니페스트에 운영 스위프 키를 **명시적 off**로 등록 → 값이 "미설정=조용한 기본값"이 아니라 "기록된 결정"이 되게 한다.
```diff
--- a/deploy/env-manifest.tsv
+++ b/deploy/env-manifest.tsv
@@ RETENTION_SWEEP_ENABLED static 1 false ...
+ACCOUNT_DELETION_SWEEP_ENABLED	static	1	false	SDD-220 — dry-run 승인·법무(LEGAL_HOLD) 확정 전 활성 금지
+ACCOUNT_DELETION_GRACE_DAYS	static	1	30	방침 문구(30일)와 동일해야 함 — 변경 시 방침·테스트 동시 수정
+RETENTION_APPLY_FROM	ssm	0		YYYY-MM-DD(UTC). 비면 retention 실삭제 거부(안전장치)
```
(b) 방침 문구 vs 구동 일치 게이트(테스트 신규 제안, `backend/tests/test_store_policy_alignment.py`):
```python
# 방침이 '30일'을 말하면 매니페스트·config 기본값이 30이어야 한다
def test_grace_days_matches_policy():
    assert settings.account_deletion_grace_days == 30
    assert any(r["key"] == "ACCOUNT_DELETION_GRACE_DAYS" and r["static_value"] == "30" for r in load_manifest())
```
(c) 활성화 절차(승인 후, 코드 변경 없이 순서만 — **이 문서는 실행하지 않음**):
1. 사전 점검(아래 1-4 쿼리, **읽기 전용·승인된 OPS 창구에서만**)로 대상 규모 파악.
2. dry-run: `cd backend && venv/bin/python account_deletion_sweep_cron.py --dry-run` → 보고서의 `due`/`would_delete`/`objects` 확인 (dry-run은 DB 쓰기·외부호출 0, `--dry-run`이면 소셜 해제 outbox도 처리 안 함).
3. 법무 확정 전 `LEGAL_HOLD_ITEMS` 비어 있음(`legal_hold_confirmed=false`)을 보고서에서 확인 → 비어 있는 채로 가는 것에 대한 대표님 결정 기록.
4. 대표님 승인 → 매니페스트 `ACCOUNT_DELETION_SWEEP_ENABLED` 를 true로 바꾸는 PR(DEPLOY 창구 머지) → `deploy/jobs-ctl.sh enable` 로 timer 활성(`jobs.tsv` enabled=1 PR 포함).
5. 첫 실행은 `limit=100` 기본 배치. 실행 후 `account_deletion_ledger.status` 분포·`account_deletion_objects.status='failed'` 건수 점검.
6. retention: `RETENTION_APPLY_FROM` 에 **출시 이후 날짜**를 지정(과거 데이터 일괄 삭제 방지, N-5), 먼저 `dry_run` 이력(`retention_sweep_runs.mode='dry_run'`)을 수일 확인한 뒤 enable.

### 1-4. 사전 점검 쿼리 설계 (실행 금지 · 읽기 전용 SELECT만 · 개인정보 컬럼 조회 금지, 건수·집계만)
```sql
-- Q1 탈퇴 후 대기 규모 / 이미 30일 경과해 즉시 삭제 대상이 될 건수
SELECT count(*) FILTER (WHERE purge_after <= now())            AS due_now,
       count(*) FILTER (WHERE purge_after >  now())            AS waiting,
       min(purge_after) AS oldest_purge_after
FROM users WHERE status = 'deleted' AND purge_after IS NOT NULL;
-- Q2 원장 상태 분포(이미 시도된 건/실패 건)
SELECT status, count(*), max(attempts) FROM account_deletion_ledger GROUP BY status;
SELECT status, count(*) FROM account_deletion_objects GROUP BY status;
-- Q3 소셜 연결 해제 outbox 적체(§2 연계)
SELECT provider, status, count(*), max(attempts) FROM social_revoke_outbox GROUP BY 1,2;
-- Q4 retention 대상(세션 종료일 기준 90일 경과) 규모 — 정확한 판정식은 retention_sweep_service._eligible_sessions 와 동일해야 하므로
--     SQL 재구현 대신 dry-run 보고서(retention_sweep_runs.report JSON의 raw.sessions 등 건수 필드)를 1차 근거로 쓴다.
SELECT mode, status, started_at, report->'raw' AS raw_summary FROM retention_sweep_runs ORDER BY started_at DESC LIMIT 5;
-- Q5 EEG 무기한 보관 여부(설정값은 SSM/ENV에서 키 존재만 확인, 값 조회 시 마스킹)
```
- 컬럼명 `started_at` 등은 [추정] — 실행 전 `backend/app/models/retention_sweep_run.py` 로 확정.

### 1-5. 검증 방법
- 단위: `cd backend && pytest tests/test_sdd220_deletion_sweep.py tests/test_sdd209_b12_retention_sweep.py tests/test_sdd210_deploy_templates.py -q` (이번 W4에서는 전체 실행 금지 지침에 따라 **미실행**).
- 렌더 검증: `python3 deploy/render_env.py --check-file <렌더 결과>` (키 이름만 출력).
- 시나리오: 스테이징(dev)에서 계정 탈퇴 → `purge_after` 를 과거로 당긴 테스트 계정 → dry-run → enable 전/후 `due` 감소 확인.

### 1-6. 우선순위 / 선행 결정 / 리스크
- 우선순위: **차단**(방침이 삭제를 약속하는 한). 대안: 방침 문구를 "탈퇴 후 최대 30일 이내 삭제(운영 절차에 따라 수행)"로 완화하는 길도 있으나 이는 정책 결정.
- 선행 대표님 결정: (A) 출시 시점에 스위프를 켤지(권장: 켠다, dry-run 1회 확인 후) / (B) 법정 보관 항목 없이(`LEGAL_HOLD_ITEMS=()`) 삭제 진행 승인 여부(법무 확인 필요, 현재 코드는 "무기한 보관 금지" 원칙) / (C) EEG raw 무기한(`eeg_raw_retention_days=0`)을 방침의 "원본 90일"과 맞출지.
- 리스크: 되돌릴 수 없는 영구 삭제 — 첫 실행 전 dry-run 필수, `limit` 소량부터. retention 켜면 기존 두 cron 대체됨. dev 배포=재시작이므로 진행 중 수업과 무관한 시간대.

---

## 2. Apple 계정 삭제 시 Sign in with Apple 토큰 철회

### 2-1. 파일/근거
- [확인] `backend/app/api/v1/account.py` `DELETE /me`(`delete_me`): 재인증(비밀번호 또는 5분 소셜 proof) → `account_deletion_service.delete_account(...)` → 커밋 후 `process_revoke_outbox(db, user_id=...)` best-effort, 실패해도 재시도 큐 유지.
- [확인] `backend/app/services/account_deletion_service.py:123 _queue_revoke`: Apple identity가 있으면 `SocialRevokeOutbox(provider='apple', client_id, encrypted_token=identity.encrypted_refresh_token, status='pending' | 토큰 없으면 'skipped'/'no_revocable_token')`.
- [확인] `account_deletion_service.process_revoke_outbox`(:242-): 복호화 → `apple_auth_service.revoke_token(client_id, token, 'refresh_token')` → 성공 시 `done`, 실패 시 `attempts+1`·`next_attempt_at=+REVOKE_RETRY_MINUTES`·pending 유지. 완료/불가 시 `encrypted_token=None`.
- [확인] `backend/app/services/apple_auth_service.py:29` `APPLE_REVOKE_URL = https://appleid.apple.com/auth/revoke`, `:245 revoke_token` (client_secret = ES256 JWT, team/key id/.p8 필요), 비-200은 `AppleUnavailable` → 재시도.
- [확인] 토큰 확보: `backend/app/api/v1/auth.py:1033-1056` — **신규 가입(new_account)일 때만** `authorization_code` 교환 → refresh token을 Fernet 암호화해 `social_identities.encrypted_refresh_token` 저장. 프론트는 `frontend/src/lib/native/apple.ts:36`·`AppleLoginButton.tsx:61`에서 `authorization_code` 전송(`useProperTokenExchange: true`).
- [확인] `apple_auth_service.py:164-` Fernet 키는 `social_token_encryption_key`; 비면 `encrypt_token`=None → 토큰 미저장 → outbox `skipped`(**철회 안 됨**).
- [확인] 운영 설정 경로 공백: `deploy/env-manifest.tsv` 에 `APPLE_CLIENT_IDS`/`APPLE_TEAM_ID`/`APPLE_KEY_ID`/`APPLE_PRIVATE_KEY`/`SOCIAL_TOKEN_ENCRYPTION_KEY` 행 **없음**(grep 0건) → `render_env.py` 가 SSM에 두어도 "매니페스트에 없는 키"로 렌더 실패. 즉 **현재 구조에서 운영 Apple 로그인·토큰 철회는 구동 불가**(`allowed_client_ids()` 빈 목록 → 모든 Apple 로그인 `bad_audience` 401).
- [확인] `deploy/jobs.tsv` `account_deletion_sweep` enabled=0 → 즉시 철회 실패분의 **재시도 주기가 돌지 않는다**.
- [어긋남] 기존 감사 R2 "Apple 토큰 철회 미확인(account.py:116)"은 현 코드 기준 **구현 확인됨**(위 근거). 남은 위험은 운영 배선·재시도 timer·기존 연결(링크) 사용자 토큰 부재.
- [확인/미확인] 기존 계정에 Apple을 "연결"하는 경로(`SocialIdentity(` 생성처는 auth.py:1049 한 곳뿐)에서는 토큰 저장이 없다. 이메일 가입 계정이 Apple 연결을 지원하는지는 코드상 생성처가 1곳이라 **연결 경로 없음**[확인]. Apple 가입자만 대상이므로 영향은 신규 가입자 한정.

### 2-2. 현재 동작 (운영 가정)
- Apple 키·암호화 키 미배선 시: Apple 로그인 자체가 동작하지 않음 → iOS 심사에서 Sign in with Apple 요구(소셜 로그인 제공 시 Guideline 4.8)·계정 삭제(5.1.1(v)) 시연이 모두 막힘. 배선되면: 가입 때 코드 교환 성공 시 토큰 저장 → 탈퇴 시 revoke. 교환 실패(Apple 장애/설정 오류)면 가입은 유지되고 토큰 없음 → 탈퇴 시 `skipped`(조용히 철회 안 됨).

### 2-3. 수정 방법 (제안 diff)
```diff
--- a/deploy/env-manifest.tsv
+++ b/deploy/env-manifest.tsv
+APPLE_CLIENT_IDS	ssm	1		iOS 번들 ID(+웹 Services ID) 쉼표 구분 — 공개 값
+APPLE_TEAM_ID	ssm	1		
+APPLE_KEY_ID	ssm	1		
+APPLE_PRIVATE_KEY	ssm	1		.p8 PEM 또는 경로(/etc/mindbreeze/apple.p8) — 로그·응답 금지
+SOCIAL_TOKEN_ENCRYPTION_KEY	ssm	1		Fernet 키 — 분실 시 기존 토큰 복호화 불가, 오프라인 백업 필수
```
```diff
--- a/backend/app/api/v1/auth.py (운영 가시성: 교환 실패를 조용히 넘기지 않기)
@@ if new_account:
         if req.authorization_code:
             refresh_plain = await apple_auth_service.exchange_authorization_code(req.authorization_code, client_id)
+            if refresh_plain is None:
+                logger.warning("[apple] 신규 가입 revoke 토큰 확보 실패(탈퇴 시 철회 불가) — 설정 점검 필요")
```
```diff
--- a/deploy/jobs.tsv
+account_deletion_sweep ... 	0	→ 	1   # outbox 처리(소셜 해제 재시도)만이라도 켜려면 스위프 영구삭제와 분리 필요
```
- 분리안(권장): cron의 `process_outbox` 는 비파괴이므로 **timer enabled=1 + `ACCOUNT_DELETION_SWEEP_ENABLED=false`** 조합이 이미 지원됨(`account_deletion_sweep_cron.py` 주석: "켜도 false면 영구 삭제는 dry-run 보고만"). 따라서 코드 변경 없이 jobs.tsv enabled=1 만으로 "해제 재시도+삭제요청 알림 on / 영구삭제 off" 구성 가능 [확인].
- 설계 보강(선택): Apple 심사는 "계정 삭제 시 토큰 철회"를 권고(Apple Developer: *Revoke tokens* REST API `POST https://appleid.apple.com/auth/revoke`, `client_id`/`client_secret`/`token`/`token_type_hint`) — 토큰 부재 사용자(교환 실패) 대비로 `skipped/no_revocable_token` 건수를 주간 점검 쿼리(§1-4 Q3)에 포함.
- 외부 공식 문서 [검증 제한]: 이번 세션에서 Apple 문서 사이트를 조회하지 않았다. 위 엔드포인트/파라미터는 코드 주석·구현(`apple_auth_service.py:29,245-264`)에서 확인한 값이며, 최신 조항은 W3(정책 조사) 산출물 또는 심사 전 재확인 필요.

### 2-4. 검증 방법
- 단위: `pytest backend/tests -k "apple or revoke" -q` (본 작업에서는 미실행).
- 시나리오(스테이징·테스트 Apple 계정): 신규 Apple 가입 → DB에서 `social_identities.encrypted_refresh_token IS NOT NULL` 건수 확인(값 조회 금지) → `DELETE /me` → `social_revoke_outbox.status='done'` 및 `encrypted_token IS NULL` 확인 → iOS 설정 > Apple ID > 앱 목록에서 앱이 사라지는지 사람이 확인.
- 장애 시나리오: `APPLE_PRIVATE_KEY` 빈 상태에서 탈퇴 → outbox `skipped` 로 남는지 확인(조용한 실패 탐지).

### 2-5. 우선순위 / 결정 / 리스크
- 우선순위: 운영 배선은 **차단**(iOS 로그인·삭제 심사 시연 불가), 토큰 철회 보강은 권고.
- 선행 결정: Apple Developer 키(.p8)·Services ID 발급/보관 주체, Fernet 키 백업 정책, Apple 로그인을 iOS에만 둘지(현재 `isAppleLoginAvailable()`는 iOS 한정 — 웹은 미제공).
- 리스크: Fernet 키 분실 시 기존 refresh token 복호화 불가(`decrypt_token`→None→skipped). 키 로테이션 설계 없음 [확인: 단일 키].

---

## 3. 채팅 신고 outbox → 사람 전달 경로 · 처리 SLA 운영 설계

### 3-1. 파일/근거
- [확인] `backend/app/api/v1/chat.py:248` `POST /chat/reports` → `chat_moderation_service.report_user(...)`.
- [확인] `backend/app/services/chat_moderation_service.py` (약 275-300행): 한 트랜잭션에서 `ChatReport` + 상호 `ChatBlock` + `NotificationOutbox(channel='email', recipient=settings.signup_notice_email, payload.kind='chat_report', status='pending')` 생성. 본문에는 신고 ID·신고자/대상 ID·사유·방/메시지 ID만, "chat_reports 테이블에서 내용을 확인해 주세요".
- [확인] `backend/app/config.py:119` `signup_notice_email: str = "brian.chae@looxidlabs.com"` — 신고 수신자가 **코드 기본값의 개인 메일**이며 `deploy/env-manifest.tsv` 에 `SIGNUP_NOTICE_EMAIL` 행이 없어 운영에서 바꿀 수 없다(grep 0건).
- [확인] 소비자: `deploy/jobs.tsv` `process_email_outbox`(enabled=1, 매 분) → `backend/app/tasks/outbox.py:16 process_email_outbox` 가 `channel='email' & pending` 을 집어 `send_email_notification` (Resend)로 발송. `push_task.py` 는 `channel='push'`만 처리하므로(`push_task.py:39,80` 필터) **이 신고 알림과 무관**. 또한 메일 발송은 `email_app` Celery worker·Resend 키가 필요(CLAUDE.md "email_app worker 필수").
- [확인] 신고 데이터에 `message_excerpt`(최대 500자) 증거 사본 포함, 탈퇴 삭제 대상(`account_deletion_sweep_service.py:59` `chat_reports`).
- [미확인] 신고 처리 상태 컬럼(접수/처리중/완료), 담당자, 처리 이력, 관리자 화면: `ChatReport` 모델에 status/handled_by 필드 **없음**[확인: models/chat.py:80-103]. 운영 관리자 신고 목록 UI/API 존재 여부는 이번에 조사하지 않음[미확인].

### 3-2. 현재 동작
신고 즉시 사용자 간 상호 차단은 동작(UGC 심사에서 요구하는 "차단·신고" 기능 근거). 그러나 사람에게는 **개인 메일 1통**만 가고, 처리 여부를 기록·추적하는 필드가 없어 "24시간 내 조치" 같은 약속을 지킬 근거 데이터가 없다. 메일 발송 실패는 outbox `failed` 로만 남고 알림 경로가 없다.

### 3-3. 수정 방법 (제안)
1. 수신자 외부화(코드 최소 변경 + 매니페스트):
```diff
--- a/deploy/env-manifest.tsv
+SIGNUP_NOTICE_EMAIL	ssm	1		가입·신고 운영 알림 수신 주소(공용 메일링 리스트 권장)
+MODERATION_NOTICE_EMAIL	ssm	0		채팅 신고 전용(없으면 SIGNUP_NOTICE_EMAIL)
```
```diff
--- a/backend/app/config.py
@@ signup_notice_email
+    moderation_notice_email: str = ""   # 비면 signup_notice_email 사용
--- a/backend/app/services/chat_moderation_service.py
-                recipient=settings.signup_notice_email,
+                recipient=(settings.moderation_notice_email or settings.signup_notice_email),
```
2. 처리 추적 컬럼(마이그레이션은 SDD당 1인 규칙 준수, 수동 리뷰):
```python
# models/chat.py ChatReport 에 추가 제안
status: Mapped[str] = mapped_column(String(20), nullable=False, default="received", index=True)  # received|reviewing|actioned|dismissed
handled_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), ForeignKey("users.id"), nullable=True)
handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
```
3. 미처리 경보 cron(신규 제안 `sweep_unhandled_chat_reports`): `status='received' AND created_at < now()-interval '24 hours'` 건수가 있으면 ALERT_SNS(`ALERT_SNS_TOPIC_ARN`, 매니페스트 기존 키) 발송 — 본문엔 ID만.
4. **SLA 운영안(초안, 대표님 확정 필요)**: 접수 즉시 자동 상호 차단(현 구현) / 영업일 24시간 내 1차 검토 / 위법·아동·자해 암시 등 중대 건은 즉시 에스컬레이션 / 조치 유형(경고·채팅 제한·계정 정지) / 신고자에게 결과 알림 여부. 이 수치는 **권장 초안일 뿐 법적·스토어 요구 수치가 아님**[추정].
5. 문서화: 심사 메모/지원 URL에 "신고 방법·처리 절차" 한 단락(W3 문구 담당과 합의).

### 3-4. 검증 방법
- 단위: `pytest backend/tests -k "chat_moderation or report" -q`(미실행). 신규: 신고 → outbox 행 recipient가 설정값인지, status 전이, 24h 경보 쿼리.
- 시나리오(dev): 두 테스트 계정으로 채팅 → 신고 → `notification_outbox` pending→sent 전환 확인(수신 메일함은 본인 주소 테스트만; CLAUDE.md "메일 임의 발송 금지") → 차단 효과 확인(상대 메시지 전송 거부).
- `process_email_outbox` timer enabled=1 / `email_app` worker active 여부 점검은 OPS 창구.

### 3-5. 우선순위 / 결정 / 리스크
- 우선순위: 수신자 외부화·처리 SLA 정의는 **권고(UGC 심사 대비로 사실상 차단 후보)**, 상태 컬럼·경보는 권고.
- 선행 결정: 신고 담당자/메일링 리스트, SLA 수치, 중대 건 에스컬레이션 대상, 신고 내용 열람 권한(개인정보·상담 비밀 — 최소 권한).
- 리스크: 알림 본문에 대화 내용 미포함(현 설계 유지 권장). 마이그레이션 헤드 1개 유지(`python3 scripts/check-alembic-heads.py`). 신규 컬럼 추가는 기존 `chat_reports` 삭제 스위프(`USER_OWNED`)와 충돌 없음.

---

## 4. 위기연락처 TODO (긴급연락처 번호 임의 작성 금지)

### 4-1. 파일/근거
- [확인] `frontend/src/lib/legal-copy.ts:8` `TODO_VERIFIED_CRISIS_CONTACTS = []` (주석: "게시 직전 공식 출처와 관할 확인 후 채운다. 미검증 번호를 노출하지 않는다.")
- [확인] `frontend/src/pages/crisis-help-page.tsx:1-12`: 배열이 비어 있으면 번호 줄이 렌더되지 않고 "공공 긴급 연락처는 공식 안내 확인 후 게시할 예정입니다." 문구가 **그대로 공개**된다. 현재 안내는 "가까운 응급실이나 현지 긴급 구조기관에 즉시 도움 요청"까지만.
- [확인] 컴포넌트가 `contact.source` 를 `href` 로 쓰므로 `source` 는 URL이어야 한다(타입은 string).
- [미확인] 앱 내 이 페이지로의 진입 경로(라우트·푸터·설정·설문 위험 문항)와 서비스 대상 국가(KR 단독인지) — 이 문서는 조사하지 않았다. `region`은 대표님 결정.

### 4-2. 확인 방법 (번호는 이 문서에 쓰지 않는다)
1. **관할 결정**: 서비스 제공 국가가 대한민국 단독인지 먼저 확정(대표님). 해외 이용 가능성이 있으면 관할별 분기 필요.
2. **공식 출처만 사용**: 보건복지부·한국생명존중희망재단·중앙자살예방센터·정신건강복지센터 등 **정부/공공기관 공식 사이트의 연락처 페이지** 또는 정부 포털(정책브리핑·복지로)의 최신 고시를 사람이 직접 열어 번호·운영시간을 확인한다. 확인일·URL·담당자를 §4-3 표에 기록.
3. **교차 확인 2개 이상** 공식 출처가 일치할 때만 채택. 불일치 시 게시 보류.
4. 번호는 `tel:` 링크 + 표기 문자열을 코드가 아닌 **검증 기록과 함께** 반영(리뷰어가 출처를 대조 가능하게).
5. 연 1회·심사 제출 직전 재확인 일정을 장부에 등록.

### 4-3. 임시 안내 구조 (미확인 시) — 제안 diff
번호가 확정되기 전에는 "예정" 문구를 노출하지 말고(심사자에게 미완성으로 보임), **번호 없이도 유효한 안내**만 보이게 한다. 번호는 쓰지 않는다.
```diff
--- a/frontend/src/pages/crisis-help-page.tsx
-    <p>공공 긴급 연락처는 공식 안내 확인 후 게시할 예정입니다.</p>
+    {TODO_VERIFIED_CRISIS_CONTACTS.length === 0 && (
+      <p>지금 즉시 위험하다면 거주 지역의 긴급 구조 전화와 가까운 응급실에 연락하세요. 이 앱은 긴급 상황에 대응하지 않습니다.</p>
+    )}
```
```diff
--- a/frontend/src/lib/legal-copy.ts
-export const TODO_VERIFIED_CRISIS_CONTACTS: ReadonlyArray<{ name: string; phone: string; source: string }> = [];
+export interface VerifiedCrisisContact { name: string; phone: string; source: string; verifiedAt: string; region: string }
+/** 공식 출처 2곳 이상 대조 후에만 추가한다. verifiedAt(YYYY-MM-DD)·source(URL)가 없으면 게시 금지 — 테스트로 강제 */
+export const VERIFIED_CRISIS_CONTACTS: ReadonlyArray<VerifiedCrisisContact> = [];
```
```ts
// frontend/tests/crisis-contacts.guard.test.ts (제안)
it('연락처는 출처 URL·확인일이 있어야 하고, 미확인 상태에서 TODO 문구가 없다', () => {
  for (const c of VERIFIED_CRISIS_CONTACTS) {
    expect(c.source).toMatch(/^https:\/\//); expect(c.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  }
});
```
- 영향: `crisis-help-page.tsx` 외 `TODO_VERIFIED_CRISIS_CONTACTS` 참조처는 없음[확인: frontend/src grep 2건]. 이름 변경 시 해당 2곳과 `sdd220-public-copy.test.tsx` 점검.

### 4-4. 우선순위 / 결정 / 검증
- 우선순위: **차단**(웰니스·정신건강 인접 앱의 안전 안내는 심사·책임 측면에서 중요; 심사 규정상 필수 여부는 W3 조사 참조 [미확인]).
- 선행 결정: 서비스 국가 범위, 번호 게시 여부(공식 확인 완료 시점 vs 임시 문구로 출시), 앱 내 노출 지점(설문·감정 위험 응답 시 연결 여부).
- 검증: `cd frontend && npx vitest run tests/sdd220-public-copy.test.tsx`(미실행) + 화면 확인(`/crisis-help` 라우트 이름은 [미확인] — 라우터에서 확정).

---

## 5. prod 빌드에 dev API 혼입 방지

### 5-1. 파일/근거
- [확인] `frontend/vite.config.ts:19-40` 릴리스 모드(`prod`|`production`)에서 `define` 으로 `VITE_API_BASE_URL`·`VITE_SOCKET_URL` 을 **강제 치환**하고 localhost/dev-api/`.local`/비-https를 빌드 실패 처리. 기본값은 `https://api.mindbreeze.looxidlabs.com/api/v1`. → **API 주소는 .env.dev가 섞여도 번들에 못 들어간다.**
- [확인] `frontend/package.json:25` `build:prod = tsc -b && vite build --mode prod && node scripts/check-release-bundle.mjs`; `cap:ios/android`·`android:bundle:prod` 는 모두 `build:prod` 선행. 단, **`cap:sync`** 계열 중 `cap sync` 단독 실행과 dev 스크립트(`cap:*:dev`, `--mode dev`)는 별도.
- [확인] `frontend/scripts/check-release-bundle.mjs`: dist의 js/json/html/css에서 `dev-api\.|mindbreeze-dev|(localhost|127.0.0.1):8000` 검출. **`18.183.86.88`, `dev.mindbreeze`, `://dev.` 는 검사 안 함**(백엔드/CI용 `deploy/ci/scan_dev_leaks.py` 패턴 `dev-api|dev\.mindbreeze|mindbreeze-dev|18\.183\.86\.88|ROLE_SIM|dev/auth` 와 불일치).
- [확인] 로컬 `frontend/dist` 는 현재 `dev-api.mindbreeze.looxidlabs.com` 문자열을 6회 포함하는 **dev 빌드 산출물**(4개 asset). 이 상태에서 `cap sync` 만 실행하면 dev 번들이 네이티브에 복사된다. (dist는 gitignore 로컬 산출물이라 CI엔 영향 없음[확인: 워크플로는 `rm -rf dist` 후 빌드].)
- [확인] `frontend/.env`, `.env.local`, `.env.dev`, `.env.prod` 는 모두 gitignore(`.gitignore:6-7`), 추적 파일은 `.env.example` 뿐. 키 이름만 확인: `.env`/`.env.local` = `VITE_API_BASE_URL, VITE_GOOGLE_CLIENT_ID`, `.env.dev` = API+GOOGLE+LIVEKIT, `.env.prod` = API+LIVEKIT (**GOOGLE 없음**). 값은 조회하지 않았다.
  - Vite는 모드와 무관하게 `.env`, `.env.local` 을 먼저 로드하고 `.env.prod`가 덮는다 → **`.env`/`.env.local`의 `VITE_GOOGLE_CLIENT_ID`(dev 값일 가능성[추정])가 prod 네이티브 빌드에 그대로 들어갈 수 있다.** 값 확인은 로컬 담당자가 번들 검사(§5-3)로 한다.
  - `.env.prod`의 `VITE_LIVEKIT_URL` 이 있으면 `livekit-url.ts` 가 API 유도보다 우선(`livekit-url.ts:12`) → define으로 덮이지 않는 **dev LiveKit 혼입 경로**. 값 [미확인]; 패턴 `dev-api\.`/`mindbreeze-dev` 에 걸리면 기존 검사가 잡지만, 다른 호스트면 못 잡음.
- [확인] `.github/workflows/release-build.yml:131-147`: 웹 릴리스 CI는 `VITE_API_BASE_URL`·`VITE_PUBLIC_APP_URL`·`VITE_GOOGLE_CLIENT_ID(vars.GOOGLE_CLIENT_ID_PROD)` 를 env로 주입, `.env` 파일 생성 없음, `npm run build`(= `tsc -b && vite build` → mode **production**)를 쓰므로 `check-release-bundle.mjs` 는 **CI에서 호출되지 않는다**. 대신 `grep -rqF "$PROD_API_HOST" dist` 만 확인(prod 주소 존재 여부). `deploy/ci/build-release.sh` 가 별도로 `scan_dev_leaks.py` 를 쓰는지는 [미확인 — 호출 여부 grep 필요].
- [확인] 네이티브: `frontend/capacitor.config.ts` 에 `server.url` 없음(dist 번들 사용), 환경별 분기 없음. Android는 `productFlavors { dev(.dev 접미사) / prod }` + `src/dev/res/values/strings.xml` 로 앱 이름 분리, `variables.gradle` 에 서버 주소 없음[확인]. iOS: Info.plist/entitlements에 API 주소 없음[확인], `APS_ENVIRONMENT` 는 xcconfig 치환(값 [미확인]).
- [미확인] `google-services.json`(Android, `app/build.gradle:83` 존재 시 플러그인 적용), `GoogleService-Info.plist`(iOS) 의 dev/prod 구분 — 파일은 gitignore/비추적이며 열람하지 않음. 네이티브 푸시가 dev Firebase 프로젝트를 가리킬 가능성은 확인 필요.

### 5-2. 현재 동작
API/Socket은 prod 모드에서 안전. LiveKit·Google ID·Firebase 설정 파일·stale dist는 사람의 절차에 의존. CI 웹 빌드는 번들 검사 스크립트를 쓰지 않는다.

### 5-3. 수정 방법 (제안 diff + 검증 스크립트 설계)
1. `check-release-bundle.mjs` 패턴을 서버 쪽 스캐너와 통일하고 dev 클라이언트 ID·LiveKit 검사 추가:
```diff
--- a/frontend/scripts/check-release-bundle.mjs
-        if (/dev-api\.|mindbreeze-dev|(?:localhost|127\.0\.0\.1):8000/.test(content)) problems.push(`${name}: 개발 서버 주소`);
+        if (/dev-api\.|dev\.mindbreeze|mindbreeze-dev|18\.183\.86\.88|(?:localhost|127\.0\.0\.1):8000|ROLE_SIM|dev\/auth/i.test(content)) problems.push(`${name}: 개발 서버 주소/흔적`);
+        // 환경 변수로 주입된 값은 EXPECT_* 로 대조(공개 값이라 비교 가능, 값은 로그에 싣지 않는다)
+        if (process.env.FORBID_STRINGS) for (const s of process.env.FORBID_STRINGS.split(',').filter(Boolean))
+          if (content.includes(s)) problems.push(`${name}: 금지 문자열 포함(길이 ${s.length})`);
```
2. 웹 릴리스 CI에도 같은 검사 추가:
```diff
--- a/.github/workflows/release-build.yml
           npm run build   # = tsc -b && vite build ...
+          node scripts/check-release-bundle.mjs dist
           grep -rqF "$PROD_API_HOST" dist || ...
```
3. `build:prod` 에 dev 입력 차단 사전 검사(.env 파일 키 이름만 검사, 값 비출력):
```bash
# frontend/scripts/preflight-prod-env.sh (제안, 새 파일)
set -euo pipefail
# 1) .env/.env.local 에 prod 빌드에 새면 안 되는 키가 있는지 '키 이름'만 경고
for f in .env .env.local; do [ -f "$f" ] && grep -oE '^VITE_(GOOGLE_CLIENT_ID|LIVEKIT_URL|API_BASE_URL)=' "$f" && echo "경고: $f 의 위 키가 prod 모드에도 로드됩니다" >&2; done
# 2) 빌드 전 dist 삭제(stale dev 번들 방지)
rm -rf dist
```
```diff
--- a/frontend/package.json
-    "build:prod": "tsc -b && vite build --mode prod && node scripts/check-release-bundle.mjs"
+    "build:prod": "bash scripts/preflight-prod-env.sh && tsc -b && vite build --mode prod && node scripts/check-release-bundle.mjs"
```
4. 번들 grep 검증 스크립트(수동/CI 공통, 스토어 업로드 직전):
```bash
# 산출물 = dist, ios/App/App/public, android/app/src/main/assets/public (cap sync 결과)
for d in dist ios/App/App/public android/app/src/main/assets/public; do
  [ -d "$d" ] || continue
  grep -rIlE 'dev-api\.|dev\.mindbreeze|mindbreeze-dev|18\.183\.86\.88|localhost:8000|ROLE_SIM|dev/auth' "$d" && { echo "FAIL $d"; exit 1; }
  grep -rIqF 'api.mindbreeze.looxidlabs.com' "$d" || { echo "FAIL $d: prod API 없음"; exit 1; }
done
```
   - 네이티브 복사 결과(`ios/App/App/public`, `android/app/src/main/assets/public`)까지 검사하는 것이 핵심(dist만 보면 sync 이후 stale 복사를 놓침). 경로명은 Capacitor 기본값[추정] — 실제 경로는 `cap sync` 후 `ls` 로 확인.
5. 빌드 계정 분리: 스토어 빌드는 클린 체크아웃/CI 러너에서 수행(로컬 `.env`, `.env.local` 의 영향 제거).
6. 설정 파일: Firebase 파일 prod용인지(프로젝트 ID 접두사만 확인) 체크리스트에 추가 — 파일 내용은 열람하지 않고 키 존재·프로젝트 ID 문자열만 로컬 담당자 확인.

### 5-4. 검증 방법
- `cd frontend && npm run build:prod` 후 위 grep 스크립트, 이어 `grep -c 'api.mindbreeze.looxidlabs.com'`. 의도적 실패 테스트: `.env.local`에 dev LiveKit 주소를 넣고 FORBID_STRINGS 로 실패 확인.
- 단위: `check-release-bundle.mjs` 는 `checkReleaseBundle(root)` 를 export하므로 vitest에서 임시 디렉터리로 테스트 가능[확인: export 존재].

### 5-5. 우선순위 / 결정 / 리스크
- 우선순위: **차단**(심사자가 dev 서버로 연결되면 데이터 오염·심사 실패). 현재 API는 보호되어 있어 "혼입 가능성"으로 격하 가능 — 최종 판정은 실제 스토어 빌드 산출물 검사 결과로 한다.
- 선행 결정: 스토어 빌드 수행 주체(로컬 vs CI), `.env.local` 폐기 여부, Firebase prod 프로젝트 사용 확정.
- 리스크: 검사 패턴이 과도하면 합법 문자열(예: `dev-api` 주석) 오탐 → 허용목록 방식은 dist에 적용하지 않음(서버 스캐너 정책과 동일).

---

## 6. Google / Apple 로그인 client ID 주입 (운영)

### 6-1. 근거
- [확인] 웹: `frontend/src/main.tsx:10` `VITE_GOOGLE_CLIENT_ID || ''`; `release-build.yml:131` 변수 `GOOGLE_CLIENT_ID_PROD` 로 주입, 비면 **경고만 하고 빌드 성공**(빈 값 → Google 로그인 버튼 비활성: `LoginPage.tsx:65 hasGoogleClientId`).
- [확인] 네이티브 Google: `frontend/src/lib/native/google.ts:5-12` — `VITE_GOOGLE_NATIVE_WEB_CLIENT_ID`/`VITE_GOOGLE_NATIVE_IOS_CLIENT_ID` 미설정 시 **코드에 하드코딩된 폴백 ID**(Firebase 프로젝트 `mind-breeze` 의 웹·iOS 클라이언트)를 사용. 이 ID가 dev/prod 공용인지 prod 전용인지 [미확인]. 서버는 `google_client_id` + `google_extra_client_ids`(쉼표) aud 목록으로 검증(`config.py:162-165`), 매니페스트 `GOOGLE_CLIENT_ID`(required=1) · `GOOGLE_EXTRA_CLIENT_IDS`(선택) 존재 [확인].
- [확인] 네이티브 Apple: `google.ts` 가 `SocialLogin.initialize` 로 Apple 공급자 공유 초기화(`useProperTokenExchange: true`, `redirectUrl: ''`). Apple `aud` = 앱 번들 ID 이므로 서버 `APPLE_CLIENT_IDS` 는 `com.looxidlabs.mindbreeze2` 와 정확히 일치해야 한다.
- [확인] **번들 ID 불일치 위험**: Xcode 번들 ID = `com.looxidlabs.mindbreeze2`(`ios/App/App.xcodeproj/project.pbxproj:335,359`, `capacitor.config.ts:4`). 반면 `google.ts:9-10` 주석은 iOS Google OAuth 클라이언트가 Firebase iOS 앱 `com.looxidlabs.mindbreeze.ios` 용이라고 적는다. iOS OAuth 클라이언트 ID는 **등록된 번들 ID와 앱 번들 ID가 같아야** 동작한다. 폴백 ID가 어느 번들 ID로 등록됐는지는 Google Cloud/Firebase 콘솔 확인 필요 [미확인]. 불일치면 iOS Google 로그인이 운영에서 실패한다. 이 문서 초판의 "표기 의심"은 pbxproj 확인으로 **번들 ID는 mindbreeze2 로 확정**, 남은 쟁점은 콘솔 등록 값이다.
- [확인] `.env.example` 에는 `VITE_GOOGLE_NATIVE_*`, `VITE_APPLE_SERVICE_ID`, `VITE_APPLE_REDIRECT_URI` 가 있으나 코드에서 `VITE_APPLE_*` 사용처는 위 grep(`import.meta.env.VITE`)에 없음[확인] → 웹 Apple 로그인은 미구현(`isAppleLoginAvailable()` iOS 한정).
- [확인] `.env.prod` 에는 Google 키 없음(키 이름 확인) → 네이티브는 폴백 하드코딩 의존.

### 6-2. 수정 방법 (제안)
```diff
--- a/.github/workflows/release-build.yml
         env:
           VITE_API_BASE_URL: ...
           VITE_GOOGLE_CLIENT_ID: ${{ vars.GOOGLE_CLIENT_ID_PROD }}
+          VITE_GOOGLE_NATIVE_WEB_CLIENT_ID: ${{ vars.GOOGLE_NATIVE_WEB_CLIENT_ID_PROD }}
+          VITE_GOOGLE_NATIVE_IOS_CLIENT_ID: ${{ vars.GOOGLE_NATIVE_IOS_CLIENT_ID_PROD }}
         run: |
-          if [ -z "${VITE_GOOGLE_CLIENT_ID:-}" ]; then
-            echo "::warning::..."
+          for v in VITE_GOOGLE_CLIENT_ID VITE_GOOGLE_NATIVE_WEB_CLIENT_ID VITE_GOOGLE_NATIVE_IOS_CLIENT_ID; do
+            [ -n "${!v:-}" ] || { echo "::error::$v 비어 있음 — 스토어 제출 빌드는 중단"; exit 1; }
+          done
```
```diff
--- a/frontend/src/lib/native/google.ts   (하드코딩 폴백 제거: prod에서 의도치 않은 공용 ID 사용 방지)
-const NATIVE_WEB_CLIENT_ID = import.meta.env.VITE_GOOGLE_NATIVE_WEB_CLIENT_ID || '1087…';
+const NATIVE_WEB_CLIENT_ID = import.meta.env.VITE_GOOGLE_NATIVE_WEB_CLIENT_ID || '';
+// 빈 값이면 네이티브 Google 로그인 버튼을 숨기고 오류 로그(릴리스 가드와 이중 방어)
```
- 서버: 매니페스트 `GOOGLE_EXTRA_CLIENT_IDS` 에 네이티브 웹·iOS 클라이언트 ID 포함 여부 점검(값은 공개 값이지만 운영 SSM 실제값은 [미확인]).
- 네이티브 빌드(로컬): `frontend/.env.prod` 가 아니라 **빌드 스크립트 env 주입**(셸 환경변수)로 전달해 파일 의존 제거. 스토어 제출 체크리스트에 "Info.plist `CFBundleURLSchemes` 에 iOS Google reversed client ID 존재" 확인 포함 [`Info.plist` URL scheme은 이번에 미확인].

### 6-3. 검증
- 번들에서 클라이언트 ID 대조(공개 값): `grep -o '[0-9]*-[a-z0-9]*\.apps\.googleusercontent\.com' dist -r | sort -u` → 기대 목록과 일치하는지 사람 확인. 서버: prod 앱으로 Google/Apple 로그인 1회(테스트 계정)로 aud 검증 통과 확인.

### 6-4. 우선순위 / 결정
- Google: **권고**(빈 값이면 로그인 불가이므로 사실상 차단 후보). Apple: §2에 합산 **차단**(소셜 로그인 제공 시).
- 선행 결정: prod 전용 Firebase/Google Cloud 프로젝트 사용 여부, 번들 ID 확정, 스토어 빌드 주체.

---

## 7. 운영 GEMINI_API_KEY 잔존 / AI off 확정

### 7-1. 근거
- [확인] `backend/app/config.py:40` `ai_features_enabled=False` 기본, `:45` `stt_enabled=False`. `backend/app/core/ai_features.py` 단일 판정 + 네트워크 직전 가드. `agent_llm.py:101` `is_ai_enabled() and bool(settings.gemini_api_key)`. `stt_task.py:250,296`, `summary_task.py:46` 는 키 존재 시 호출 경로이나 가드(`require_ai_enabled`) 통과 시에만 — 가드 호출 위치는 [부분 확인: 모듈 설계·테스트로 보장 주장, 개별 호출부 전수 확인은 W2/기존 감사 연계].
- [확인] `deploy/env-manifest.tsv:30` `GEMINI_API_KEY ssm 1` — **required=1**이라 키가 없으면 렌더가 중단된다. 즉 AI를 끄더라도 키를 운영 SSM에 **반드시 넣어야 하는 구조**. 또한 `AI_FEATURES_ENABLED`·`STT_ENABLED` 도 매니페스트에 **없다**(grep 0건) → 운영 서버 값은 기본 false 고정(SSM으로 켤 수도 없음). `OPENAI_API_KEY`(Whisper 폴백)·`DEEPSEEK_API_KEY` 는 required=0.
- [확인] 프론트: `frontend/src/lib/feature-flags.ts:13` `VITE_AI_ENABLED === 'true'` 일 때만 AI UI 공개, `features.ts:25` STT 동일. `.env.prod` 에 해당 키 이름 없음(키 이름 확인) → 기본 off.
- [확인] 방침은 "AI 기능은 현재 제공하지 않으므로 외부 AI 사업자 위탁은 제외"(privacy-policy.ts 처리 위탁 조항).
- [확인] 녹음 원본은 AI off여도 수집·저장(STT 없이 리포트 생성) — config.py:41-44 주석. 방침의 "음성·영상 원본" 항목과 정합해야 함.

### 7-2. 수정 방법 (제안)
- 결정안 A(권장): AI는 출시 시점 off 확정 → `GEMINI_API_KEY` 를 `required=0` 으로 낮추고 운영 SSM에서 키 삭제(**삭제는 OPS 창구, 대표님 승인 후**). 매니페스트에 `AI_FEATURES_ENABLED static 1 false`·`STT_ENABLED static 1 false` 를 명시.
```diff
--- a/deploy/env-manifest.tsv
-GEMINI_API_KEY	ssm	1		
+GEMINI_API_KEY	ssm	0		AI off 출시: 비워 둠(키 잔존 금지). AI 활성화 승인 시 required=1 로 복귀
+AI_FEATURES_ENABLED	static	1	false	SDD-220 — 방침에 AI 위탁 미기재. 활성화 전 방침·위탁 목록 개정 필수
+STT_ENABLED	static	1	false	SDD-228
```
- 결정안 B: AI를 켠다면 방침의 "AI 위탁 제외" 문구와 처리 위탁 표에 Google(Gemini)·OpenAI 추가가 선행(법무/방침 개정) — 이 경우 본 계획 범위 밖.
- `render_env.py` 쪽 요건: required=0 이면 키 부재 시 줄 생략 → `settings.gemini_api_key=""` → 코드 경로 모두 RuntimeError 전에 가드에서 차단[확인: ai_features 설계].

### 7-3. 검증
- `python3 deploy/render_env.py --check-file <렌더 결과>`(키 이름만): `GEMINI_API_KEY` 부재, `AI_FEATURES_ENABLED="false"` 확인.
- 운영(OPS): 실제 SSM 키 목록 `aws ssm describe-parameters` 로 **이름만** 확인(값 `--with-decryption` 금지) — 잔존 여부 [미확인].
- 시나리오: 키 없는 환경에서 루시/AI 초안/STT 엔드포인트가 403 `AI_FEATURES_DISABLED` 반환(기존 테스트 존재 여부 `pytest -k ai_features` 확인).

### 7-4. 우선순위 / 결정 / 리스크
- 우선순위: 권고(운영 값 확인 필요). 선행 결정: 출시 시 AI 완전 off 확정 여부(방침 "AI 미제공" 유지 전제).
- 리스크: 키 삭제 후 AI 재활성 시 SSM 재등록 필요. 이미 쌓인 stt/report 큐 작업 처리 방식 점검.

---

## 8. 방침 '확인 필요' 노출 문구 배포 전 차단 (빌드 가드)

### 8-1. 근거
- [확인] `frontend/src/lib/privacy-policy.ts:31-34` PROCESSOR_DISCLOSURES 4개 항목(AWS S3·Resend·FCM·LiveKit)의 `country`·`retention` 에 "확인 필요" 문구, `:43` 처리 위탁 조항 "…운영·법무 확인이 필요합니다. 확정 후 게시 내용을 보완합니다." 그 외 법정 보관 항목 "법무 확정이 필요합니다"(:40 부근) — 기존 감사가 말한 :32-35,43-44,56 와 행 번호는 일부 어긋나나 **노출 사실은 확인됨**(현재 develop).
- [확인] 공개 테스트: `frontend/tests/privacy-policy.test.tsx` 는 금지어·항목 정합을 검사하지만 "확인 필요" 문자열 금지 규칙은 **없음**(grep 0건). `legal-copy.ts` 의 `findPublicCopyViolations` 는 결제·의료 용어만 검사.
- [확인] 방침 페이지가 실제로 사용자 공개 라우트인지는 `PrivacyPolicyPage` 존재와 테스트의 `/privacy` 라우트로 확인.

### 8-2. 수정 방법 (제안 diff — 가드 테스트)
```ts
// frontend/tests/public-copy-no-placeholders.test.ts (신규 제안)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const FORBIDDEN = ['확인 필요', '확인필요', '확정 필요', '법무 확정', '예정입니다', 'TODO', 'TBD', 'FIXME', '미정', 'PLACEHOLDER'] as const;
const PUBLIC_FILES = ['src/lib/privacy-policy.ts', 'src/lib/terms.ts', 'src/lib/legal-copy.ts', 'src/pages/crisis-help-page.tsx',
  'src/pages/terms-page.tsx', 'src/pages/PrivacyPolicyPage.tsx'];
describe('공개 법무 문구에 내부 확인용 표현이 없다', () => {
  for (const f of PUBLIC_FILES) it(f, () => {
    const text = readFileSync(resolve(__dirname, '..', f), 'utf-8');
    // 식별자 TODO_VERIFIED_CRISIS_CONTACTS 같은 코드 이름은 제외하기 위해 문자열 리터럴 내부만 검사하는 편이 안전 — 아래는 단순안
    for (const bad of FORBIDDEN) expect({ f, bad, hit: text.includes(bad) }).toMatchObject({ hit: false });
  });
});
```
- 주의: 식별자 `TODO_VERIFIED_CRISIS_CONTACTS` 가 `legal-copy.ts` 에 있어 'TODO' 단순 검사는 오탐 → §4-3 의 리네임(`VERIFIED_CRISIS_CONTACTS`) 또는 렌더 결과(`textContent`) 기반 검사로 전환 권장. 가장 정확한 안: `privacy-policy.test.tsx` 의 `renderPage()` 결과 텍스트에 금지어를 검사 + 약관/위기 페이지 렌더 텍스트 동일 검사.
- 배포 가드 연결: (a) `frontend` vitest가 `ci-feature.yml`/Release Build 에서 돌므로 PR 게이트가 됨(공통 영역 변경은 전체 실행 — `scripts/test-changed` 규칙 확인). (b) 릴리스 직전 수동 스크립트: `grep -rn "확인 필요\|확정 필요" frontend/dist` 를 `check-release-bundle.mjs` 에 포함(정규식 `/확인\s*필요|확정\s*필요/`).
- 본 가드를 켜면 **현재 develop 에서 테스트가 실패**하는 것이 정상(차단 B1 이 해소돼야 통과). 따라서 방침 문구 확정(W3 초안)과 같은 PR로 묶어야 한다.

### 8-3. 검증 / 우선순위 / 결정
- 검증: `cd frontend && npx vitest run tests/public-copy-no-placeholders.test.ts`(미실행). 실패→문구 수정→통과 순서의 TDD 확인.
- 우선순위: **차단**. 선행 결정: 수탁자 정보(국가·보유기간) 확정 방법(§교차 불일치, W3 연계) 또는 "확인 필요" 문구를 사실 그대로의 표현("제공 국가: 일본(도쿄 리전), 계약 보유기간: 해지 시까지 등")으로 대체할 근거 자료.

---

## 9. 비회원(코드 입장) 14세 미만 경로

### 9-1. 근거
- [확인] 계정 가입 경로: `signup_policy_service.py:24 MIN_SIGNUP_AGE = 14`, `:58 is_age_eligible`, `:85 AGE_RESTRICTED(422)` — `validate_new_account` 에서 적용(Apple/Google/이메일 신규 가입).
- [확인] 비회원 클래스 입장: `backend/app/schemas/class_guests.py` `GuestJoin` 이 `birth_date: date` 를 필수로 받고(코드 4자리 `^[0-9]{4}$`), `backend/app/services/class_guest_service.py:167-171` 가 `ClassMember(kind='guest', birth_date=birth …)` 로 저장. `is_age_eligible`/`AGE_RESTRICTED`/`MIN_SIGNUP_AGE` 의 사용처는 `signup_policy_service.py` 외 **0건**[확인: grep] → **비회원 경로에는 연령 검증이 없다.** 미래 날짜·비정상 연령 검증도 스키마에 없음(date 타입만).
- [확인] 프론트의 "만 14세" 문구는 `LoginPage.tsx`/`signup.ts`/`auth/age.ts`/`terms-page`/`privacy-policy` 에 있으나 비회원 입장 화면에서의 연령 안내는 이번에 파일 단위로 확인하지 않음 [미확인: guest join 컴포넌트 경로].
- [확인] 비회원 PII(이름·성별·생년월일·이메일)는 retention_sweep(비활성)의 `guest_pii` 단계와 `scrub_expired_guests` 로 90일 후 스크럽 설계 → §1 스위프 off 이면 생년월일도 계속 보관.
- [미확인] 세션 코드 입장(`session.py` `verify_entry_code`/참가) 경로가 별도 존재하며 생년월일을 받는지(스키마 `birth_date` 3곳: `schemas/session.py:134,286,538`) — 상세 미조사.

### 9-2. 현재 동작
14세 미만이 코드와 생년월일만 입력하면 입장·개인정보 저장이 가능하다(서버 거부 없음). 방침은 "만 14세 이상" 서비스로 서술 → **방침과 실제 동작 불일치 가능**. 아동 대상 앱 심사(Kids Category/COPPA/Families 정책)는 대상 연령 선언과 연동되므로 W3의 연령 등급·타깃 선언 조사와 일관성이 필요.

### 9-3. 수정 방법 (선택지 3안 — 대표님 결정)
- 안 1(권장): 비회원도 만 14세 미만이면 입장 거부(서버 422 `AGE_RESTRICTED`) + 생년월일을 저장하지 않고 "14세 이상 확인" 체크만 받는 방식으로 개인정보 최소화.
- 안 2: 14세 미만은 법정대리인 동의 흐름 도입(개인정보보호법상 법정대리인 동의 요건 — **법률 확정 아님, 법무 검토 필요**).
- 안 3: 연령 미검증 유지 — 비권장(방침 불일치).
```diff
--- a/backend/app/services/class_guest_service.py
@@ birth = data.get('birth_date') ...
+        from app.services.signup_policy_service import is_age_eligible, api_error
+        if birth is None or not is_age_eligible(birth, now.date()):
+            raise api_error(422, 'AGE_RESTRICTED', '만 14세 이상만 참여할 수 있어요')
--- a/backend/app/schemas/class_guests.py
+    @field_validator('birth_date')
+    @classmethod
+    def _not_future(cls, v: date) -> date:
+        if v > date.today(): raise ValueError('birth_date_in_future')
+        return v
```
- 프론트: guest join 화면에서 `AGE_RESTRICTED` 오류 문구 처리(`frontend/src/lib/auth/age.ts` 재사용). 컴포넌트 경로는 [미확인].
- 호스트 쪽 영향: 상담사가 초대한 미성년 내담자 대응(운영 정책)과 충돌하지 않는지 확인 필요.

### 9-4. 검증 / 우선순위 / 리스크
- 검증: `pytest backend/tests -k "guest and age"`(신규) — 경계값(만 13세 364일/14세 생일 당일/2월 29일생, `is_age_eligible` 주석 규칙 재사용), 기존 `test_sdd220_*`·guest 테스트 회귀(미실행).
- 우선순위: **권고**(아동 대상 선언 결정에 따라 차단으로 상향 가능). 선행 결정: 안 1/2/3, 연령 등급 선언(W3).
- 리스크: 현재 운영 중인 비회원 입장 데이터(생년월일 이미 저장분)의 처리 — 신규 가드는 과거분에 영향 없음.

---

## 10. iOS PrivacyInfo.xcprivacy · 서드파티 SDK privacy manifest · Android 권한/FGS

### 10-1. iOS — 근거
- [확인] 앱 `frontend/ios/App/App/PrivacyInfo.xcprivacy`: `NSPrivacyTracking=false`, 추적 도메인 없음, `NSPrivacyAccessedAPITypes` = UserDefaults(`CA92.1`) 1개, 수집 데이터 10종(Name·Email·UserID·DeviceID·Health·AudioData·PhotosorVideos·OtherUserContent·PhysicalAddress·SensitiveInfo·PhoneNumber, 전부 Linked=true·Tracking=false·Purpose=AppFunctionality). → 기존 감사 R7 "PrivacyInfo 없음"은 **어긋남**(파일 있음).
  - [의심] `PhysicalAddress`·`PhoneNumber` 수집 선언은 코드상 수집처가 있는지 [미확인]. 과잉 선언·과소 선언 모두 문제 → **실제 수집 항목과의 1:1 대조 필요**(W3 App Privacy 표와 교차). `Health`(EEG)·`SensitiveInfo` 선언은 EEG 선택 수집과 정합 [추정].
  - Required-reason API: 앱 코드/플러그인이 `NSPrivacyAccessedAPICategoryFileTimestamp`, `SystemBootTime`, `DiskSpace` 등을 쓰는지 점검 필요 [미확인].
- [확인] `ios/App/CapApp-SPM/Package.swift`: SPM 의존 — `capacitor-swift-pm 8.5.3`, bluetooth-le, keep-awake, app, keyboard, push-notifications, status-bar, `@capgo/capacitor-social-login`. 소셜 로그인 플러그인은 `facebook-ios-sdk` 와 `GoogleSignIn-iOS` 를 **전이 의존**으로 가진다(plugin Package.swift의 url 목록 확인). `ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved` 에 `facebook-ios-sdk`, `firebase-ios-sdk`, `GoogleAppMeasurement` 가 해결돼 있다 [확인: Package.resolved:41,50,70]. 즉 **Facebook·Firebase·AppMeasurement(분석 계열) SDK가 링크 대상**이며, 사용 안 해도 App Privacy·ATT·"SDK 없음" 신고와 충돌할 수 있다. 실제 링크 여부(타깃 의존 vs 해결만)는 Archive의 Privacy Report로 확정 [미확인]. Firebase 분석 수집이 켜져 있는지(`GoogleService-Info.plist` 의 `IS_ANALYTICS_ENABLED`)도 확인 필요 — 파일은 열람하지 않음.
- [확인] 플러그인 `ios` 디렉터리에 `PrivacyInfo.xcprivacy` **0건**(7개 플러그인 모두). Capacitor 코어(`@capacitor/ios`, CapacitorCordova)는 포함[확인]. 단 SPM 빌드 시 각 플러그인 타깃 리소스가 번들되는지는 Xcode 집계 리포트로 확인해야 함 → **미확인**.
- [확인] `Info.plist`: `UIBackgroundModes = [bluetooth-central, audio]`, 마이크·카메라·블루투스 사용 목적 문구(한글, 선택 사용 명시), `ITSAppUsesNonExemptEncryption=false`. 위치·사진·연락처 권한 키 없음(해당 키 grep 범위 내). `App.entitlements`: `aps-environment=$(APS_ENVIRONMENT)`, `applesignin=Default`.

### 10-2. iOS — 점검 방법 (Xcode 또는 명령, 읽기 전용)
1. Xcode → Product → Archive → Organizer → **Generate Privacy Report**: 앱+임베드 SDK manifest 합본 PDF에서 (a) 추적 도메인 (b) required-reason API (c) 수집 데이터 목록 확인, 앱 선언과 대조.
2. 명령(소스 단계): `find frontend/ios frontend/node_modules/@capgo/capacitor-social-login/ios -name PrivacyInfo.xcprivacy`; SPM 해결물(`~/Library/Developer/Xcode/DerivedData/*/SourcePackages/checkouts`)에서 `GoogleSignIn-iOS`, `facebook-ios-sdk`, `AppAuth`, `GTMSessionFetcher` 의 `PrivacyInfo.xcprivacy` 존재 확인.
3. App Store Connect 업로드 후 이메일/Organizer 경고(`ITMS-91053` 누락 required-reason API, `ITMS-91061` 서드파티 SDK 서명/manifest 누락)가 없는지 확인 — 코드 번호는 Apple 경고 체계의 일반 지식이며 [검증 제한: 이번 세션에서 Apple 문서 미조회].
4. Facebook SDK 제거 검토: `@capgo/capacitor-social-login` 설정에서 Facebook 미사용 시 제외 가능한 빌드 옵션/플러그인 대안 조사(옵션 조사 필요 [미확인]).
5. R5 `UIBackgroundModes`: `audio`(클래스 음성/BGM 재생·통화 유지 근거)와 `bluetooth-central`(LINK BAND 백그라운드 유지) 각각의 **실제 사용 시나리오와 심사 노트 설명** 준비. 사용처가 불명확한 모드는 제거가 안전(5.1.1/2.5.4 취지 — 조항 인용은 W3 담당).

### 10-3. Android — 근거 (`frontend/android/app/src/main/AndroidManifest.xml`)
- [확인] 권한: BLUETOOTH/ADMIN(≤SDK30), ACCESS_FINE_LOCATION(≤SDK30), BLUETOOTH_SCAN(`neverForLocation`), BLUETOOTH_CONNECT, POST_NOTIFICATIONS, INTERNET, FOREGROUND_SERVICE, `FOREGROUND_SERVICE_CONNECTED_DEVICE`, `FOREGROUND_SERVICE_MICROPHONE`, WAKE_LOCK, RECORD_AUDIO, CAMERA, MODIFY_AUDIO_SETTINGS; COARSE_LOCATION 제거(`tools:node="remove"`). 하드웨어 feature는 required=false.
- [확인] FGS: `AndroidForegroundService`(capawesome) `foregroundServiceType="connectedDevice|microphone"`. `targetSdkVersion=36`, `minSdk=24` (`variables.gradle`).
- [확인] 기존 감사 R6 "FGS 마이크·connectedDevice" 사실 맞음. 점검 포인트:
  1. Play Console **Foreground service 권한 선언**(FOREGROUND_SERVICE_CONNECTED_DEVICE, FOREGROUND_SERVICE_MICROPHONE 각각 사용 사유·시연 영상) — 제출 여부 [미확인], 10/22 Aside 기록 "앱콘텐츠 선언 10개 미제출"과 연계해 **기록으로만** 표기.
  2. 마이크 FGS는 앱이 포그라운드에서 시작되어야 하며 RECORD_AUDIO 런타임 권한 부여 후에만 시작 가능(Android 14+ 제약) — 클래스 시작 플로우에서 `startForegroundService` 호출 시점 확인 필요 [미확인].
  3. 불필요 권한 정리 후보: `MODIFY_AUDIO_SETTINGS`(WebRTC 필요 시 유지), `WAKE_LOCK`(keep-awake 플러그인), `BLUETOOTH`/`ADMIN`/`FINE_LOCATION` 는 maxSdk=30으로 이미 제한. `POST_NOTIFICATIONS` 는 푸시 사용 시 필수.
  4. `allowBackup=false` [확인]. `usesCleartextTraffic` 선언 없음(targetSdk 36 기본 차단) [확인].
  5. 병합 매니페스트 확인: `cd frontend/android && ./gradlew :app:processProdReleaseManifest` 후 `app/build/intermediates/merged_manifests/prodRelease/**/AndroidManifest.xml` 에서 플러그인이 추가한 권한(위치, `READ_PHONE_STATE` 등) 유무 확인(빌드 실행은 본 작업에서 미수행).
  6. `google-services.json` 부재 시 푸시 미동작(`build.gradle:83-88`) — 심사용 빌드에서 푸시가 필요 없으면 영향 없으나 prod 파일 포함 여부 확인.
- [확인] 서명: `signingConfigs.release` 가 prod flavor에만 지정(`build.gradle:54`); 키 저장소 값은 열람 금지·[미확인].

### 10-4. 우선순위 / 결정 / 리스크
- iOS manifest 대조·Privacy Report: **권고**(누락 시 업로드 단계 경고/거절 가능 → 제출 직전 필수 점검). UIBackgroundModes/FGS 사용 사유 서술: **권고**(심사 메모 필수). 과잉/과소 선언은 W3 표와 교차 후 확정.
- 선행 결정: Facebook SDK 링크 허용 여부(플러그인 교체 비용), 백그라운드 모드 유지 범위, 수집 데이터 선언 최종 표.
- 리스크: 선언을 줄이면 기능 제한(백그라운드 BLE), 늘리면 심사 질문 증가.

---

## 11. 실행 순서 제안 (코드 변경은 모두 카드 워크트리에서, 승인 후)

| 순서 | 작업 | 담당 창구 | 차단 여부 |
|---|---|---|---|
| 1 | 결정 회수: 서비스 국가·AI off·스위프 on·14세 정책·신고 SLA | TASK BOX → 대표님 | 선행 |
| 2 | 방침 문구 확정(W3) + 금지 문자열 가드 테스트(§8) | 카드(FIX) | 차단 |
| 3 | 매니페스트 보완(§1·2·7) + 키 점검 | 카드 + OPS 확인 | 차단 |
| 4 | prod 빌드 가드(§5)·client ID(§6) | 카드 + APP | 차단 |
| 5 | 위기연락처 공식 확인·반영(§4) | 대표님 확인 + 카드 | 차단 |
| 6 | 신고 운영 설계(§3), 14세 가드(§9) | 카드 | 권고 |
| 7 | iOS/Android 선언 점검(§10) | APP | 권고 |

## 12. 대표님 결정 필요 목록
1. 서비스 제공 국가(위기연락처·관할·개인정보 국외이전 표 연결).
2. 출시 시 탈퇴 영구삭제·retention 스위프 on 여부, EEG 무기한 보관(0일) 처리, 법정 보관 항목 없이 진행 승인.
3. AI 기능 완전 off 유지 + GEMINI 키 삭제 승인.
4. Apple/Google 운영 자격 증명 발급·보관 주체, 번들 ID 확정, Facebook SDK 허용 여부.
5. 채팅 신고 수신 주소·처리 SLA·에스컬레이션.
6. 비회원 14세 미만 정책(거부/법정대리인/유지).
7. 스토어 빌드 수행 주체(로컬 vs CI)와 `.env.local` 폐기.

## 13. 교차 불일치 (W1/W3/W5 산출물 대조)

- 작성 후반(2026-10-23 16:49 경) 확인한 같은 디렉터리 산출물: `03-store-field-mapping.md`, `05-policy-law-verification.md`(본문 대부분 빈 주석 틀, 첫 표만 채워짐), `drafts/01-개인정보처리방침_전체_초안.md`, `02-이용약관_초안.md`, `03-민감정보_별도동의_초안.md`. **`01-data-flow.md`(W1), 신고·차단 운영정책 초안(`07-…`), 탈퇴·삭제 안내 초안(`06-…`), 국외이전 초안(`04-…`)은 미생성** → 해당 대조는 미수행. 아래 불일치는 위 존재 파일과의 대조 결과.
- **교차 불일치 (W5 `03-store-field-mapping.md` / W3 `05-…` / 초안 ↔ 본 문서)**:

| # | 항목 | 다른 문서 | 본 문서 | 처리 |
|---|---|---|---|---|
| C1 | Apple 토큰 철회 | `03` X11 "미확인(account.py:116 부근)", `03` §1.5는 R2로 유지 | `05` 첫 표 및 본 문서: 구현 **확인**(`account_deletion_service.py:123-,242-`, `apple_auth_service.py:29,245-`) | `03` X11을 "구현 확인·운영 배선 미확인"으로 정정 요청. 운영 배선 공백(매니페스트에 APPLE_*·SOCIAL_TOKEN_ENCRYPTION_KEY 없음)은 `03`에 없음 → 추가 요청 |
| C2 | 번들 ID | `03` §1: `com.looxidlabs.mindbreeze2` 확정(pbxproj:335) | 본 문서 §6: iOS Google OAuth 폴백 ID가 `.mindbreeze.ios` 용이라는 코드 주석 | `03`의 "번들 ID 일치" 점검에 **Google iOS 클라이언트 등록 번들 ID** 항목 추가 요청 |
| C3 | SDK 링크 | `03` X7: Facebook SDK 18.1.1 권고, Firebase 12.19.2·GoogleAppMeasurement 12.19.2·google-ads-on-device-conversion 3.7.0 해결 | 본 문서 §10: 동일 확인(Package.resolved), Firebase 분석 수집 설정 확인을 추가 | `03`이 "SDK 없음" 주장 M4 로 이미 표기 — 일치. **App Privacy에 Firebase 분석 포함 여부**를 W5가 확정해야 함 |
| C4 | 방침 노출 행 | `03` #1: `privacy-policy.ts:31-34`, `:41,44,105` / `05`: `:31-44` | 본 문서 §8: `:31-34`, `:43`(처리 위탁 조항), 법정 보관 안내 | 줄 번호 차이는 문서별 기준 줄 차이(내용 동일). 가드 테스트는 **파일 전체 금지어 검사**로 줄 번호 의존 없음 |
| C5 | 삭제 약속 vs 스위프 | `03` X2: `env-manifest.tsv:13` 인용(retention만) / 방침 초안 §4: 스위프 비활성이므로 이행 완료로 보지 말라 | 본 문서 §1: 매니페스트에 **탈퇴 스위프 키 자체 없음**, jobs.tsv enabled=0, EEG 0일(무기한) | `03` X2 근거에 `jobs.tsv`·ACCOUNT_DELETION_* 부재 추가 요청. 방침 초안 "원본(EEG 포함) 90일" 문구는 `eeg_raw_retention_days=0` 기본과 **불일치** — 초안의 원본 90일 서술은 retention 스위프 활성화 또는 EEG 설정 변경이 전제 |
| C6 | AI | `03` X8·초안 01/02/03: "AI 첫 출시 제외, 신규 음성 전사 안 함" | 본 문서 §7: `AI_FEATURES_ENABLED`·`STT_ENABLED` 매니페스트 키 없음(기본 false 고정), `GEMINI_API_KEY` required=1 | 서술은 코드 기본값과 일치. 단 "방침상 AI 제외"를 운영이 강제하려면 §7 매니페스트 보완 필요. 초안 01 §2의 "기존 전사 원문 보관" 정책은 AI off 이후 신규 생성이 없다는 전제 — 일치 |
| C7 | 14세 | `03` #9 R10: "근거 미확인", 타깃 연령 16–17·18+ 권장, 14세 가입 제한 | 본 문서 §9: 비회원 경로에 **연령 검증 코드 없음 [확인]** | `03` #9를 "미확인→코드 부재 확인"으로 상향 요청. 타깃 연령 16+ 선택과 14–15세 허용 정책(`age.ts:3`)은 **대표님 결정**으로 연결(W5 §2 타깃 연령) |
| C8 | 신고 운영 | `03` §1.5·초안 02: "신고 즉시 상호 차단, 상세 절차는 `07-…`" | 본 문서 §3: 알림 수신자가 개인 메일 하드코딩 기본값(`config.py:119`), 매니페스트에 키 없음, 처리 상태 필드 없음 | `07-…`(미생성) 작성 시 §3의 SLA 초안·수신 주소 외부화를 반영하도록 W2/W3에 전달 |
| C9 | PrivacyInfo 선언 | `03` M1~M4: PhoneNumber·PhysicalAddress·SensitiveInfo 근거 불명, 성별·생년월일 선언 없음, 연구 목적 별도 신고 가능 | 본 문서 §10: 동일 의심, 추가로 required-reason API 점검 필요 | 일치. 결론은 W5가 최종 표에서 확정 |
| C10 | 위기연락처 | `03` #2: 차단, 번호 미기재 | 본 문서 §4: 동일, 임시 안내 문구는 "게시할 예정" 삭제안 | 일치. 임시 문구 확정은 W3 법무 검토 필요 |

- `05-policy-law-verification.md` 의 Apple/Google/한국 법령 절은 **빈 상태**라 본 문서에서 인용한 정책 조항(4.8, 5.1.1(v), 2.5.4 등)은 W5(`03`) 인용에 의존하며, 직접 확인한 외부 문서는 없다 [검증 제한].
- 기존 감사 보고 vs 현재 코드 어긋남:
  1. R2 "Apple 토큰 철회 미확인(account.py:116)" → 구현 확인(§2). 남은 문제는 운영 키 배선.
  2. R7 "PrivacyInfo.xcprivacy" → 앱 manifest 존재(§10). 서드파티 manifest 확인이 남음.
  3. B1 방침 행 번호(32-35,43-44,56) → 현 파일에서는 31-34,43 확인(§8). 노출 사실은 동일.
  4. B2 인용 `env-manifest.tsv:13` 은 retention만 해당. 탈퇴 스위프 키는 매니페스트에 **없음**이 추가 발견(§1).
- 내부 관찰(다른 워커 산출물과 대조 시 확인할 항목): ① `appId com.looxidlabs.mindbreeze2` vs `com.looxidlabs.mindbreeze.ios` 번들 ID 표기(§6) ② `signup_notice_email` 개인 주소(§3) ↔ 방침/지원 연락처의 `admin-mindbreeze@looxidlabs.com`(R11) ③ 방침의 "AI 미제공"(§7) ↔ 운영 GEMINI 키 required=1 ④ 방침 "30일 삭제"(§1) ↔ 스위프 off.
- 후속: W1 `01-data-flow.md` 및 `05` 본문이 채워지면 C1~C10 을 재대조해야 한다(본 보고 시점에는 미생성/빈 틀).

## 14. 이번 조사에서 실행하지 않은 것 (정직한 범위)
- 테스트(pytest/vitest/tsc/gradle/xcodebuild) 전부 미실행(병렬 워커 지침). 운영 SSM·DB·AWS·스토어 콘솔·Apple/Google 문서 사이트 미조회 → 해당 사항은 모두 [미확인]/[검증 제한].
- `.env*` 파일은 **키 이름만** 추출(값 미출력). 로컬 `frontend/dist` 문자열 개수만 확인(내용 미출력).
