# 01. 실제 데이터 흐름 대조표 (스토어 심사 준비)

- 작성: 2026-10-23 / 기준: `develop @ c90ea4cb` (메인 체크아웃) / 성격: **읽기 전용 조사**(제품 코드·설정 수정 없음)
- 표기: **[확인]** 파일:줄로 직접 확인 / **[미확인]** 코드·매니페스트로 확인 불가(필요 근거 병기) / **[추정]** 정황 판단
- 분류: **차단 / 권고 / 확인완료 / 미확인**
- 한계: 운영 SSM 값, 운영 서버 파일시스템, 실제 AWS 콘솔 설정, `.env.*` 실값은 조회하지 않았다(규칙). 법률 판단은 하지 않았고 확정 표현을 쓰지 않는다.
- 경로 표기: 별도 표기 없으면 저장소 루트 기준. `be/`=`backend/app/`, `fe/`=`frontend/src/`.

---

## 0. 결론 (먼저 읽을 것)

1. **현재 공개 방침·약관은 "삭제하겠다"고 약속하지만, 운영에서는 삭제 스위프가 모두 꺼져 있다.** 탈퇴 30일 삭제(`deploy/jobs.tsv:21` enabled=0, `be/config.py:57` 기본 false)와 기록 원본 90일 삭제(`deploy/env-manifest.tsv:13` false, `deploy/jobs.tsv:16` enabled=0)가 모두 비활성이다. → **차단**
2. 현재 켜져 있는 삭제는 **레거시 크론 2개**뿐이다. 그마저 음성·영상 *청크 행*만 청크 생성 후 90일에 지우고, 병합 영상·STT 원문·비회원 개인정보·EEG 원본은 건드리지 않는다. EEG 원본은 설정 기본값이 **무기한**이다(`be/config.py:159`, 매니페스트에 키 없음). → **차단**(방침 제3조와 불일치)
3. **AI는 서버 가드가 실제로 막고 있다**(외부 Gemini/OpenAI 호출 지점 전부에 가드 확인). 그러나 **AI가 꺼져도 녹음·녹화 수집은 그대로** 진행된다(호스트 단말 마이크/카메라 → 서버 저장). 방침은 이를 "기록 원본"으로 고지하고 있어 AI off ≠ 수집 off 임을 심사 답변에 명확히 써야 한다. → 확인완료(가드) / 권고(답변 정합)
4. **음성 청크는 S3가 아니라 EC2 로컬 디스크**에 저장된다(`be/services/audio_service.py:23,125-126`, S3 업로드 코드 없음). 방침은 "AWS S3: 음성·영상·뇌파 원본"(`fe/lib/privacy-policy.ts:31`)이라 적었다. 영상·EEG는 S3. → **불일치**
5. **비회원 코드입장 경로에는 만 14세 검증이 없다**(생년월일만 받고 나이 판정 없음). 방침·약관은 "만 14세 이상"(`privacy-policy.ts:65`, `terms-page.tsx:5`)이라 한다. → 권고(R10 재확인: **여전히 유효**)
6. 공개 방침에는 아직 **"확인 필요/법무 확정 필요" 문구가 노출**된다(`privacy-policy.ts:31-35,41,44,105`). → 차단(B1 재확인: **여전히 유효**)

---

## 1. 수집 항목별 흐름 대조표

공통 근거(이후 표에서 반복 인용하지 않음):
- 운영 리전: S3 `ap-northeast-1` 정적 지정 `deploy/env-manifest.tsv:9`, `deploy/aws/common.sh:6`; RDS `ap-northeast-1c` `deploy/aws/t09-rds.sh:42`. **[확인]** (매니페스트 기준. 실제 운영 인스턴스 상태는 **[미확인]**)
- 로그: CloudWatch에는 nginx **error.log**·syslog만 수집(`deploy/aws/cloudwatch-agent.json:15-16`), 그룹 보존 90일(`deploy/aws/t13-monitoring.sh:40`). nginx access.log 수집·보존은 매니페스트에 없음 → **[미확인]**(Ubuntu 기본 로그 설정이 IP를 남기는지는 서버 확인 필요).

### 1-1. 생체신호 (LINK BAND: EEG / PPG / ACC)

| 항목 | 내용 | 근거 |
|---|---|---|
| 수집 데이터 | EEG raw(250Hz 기본, `sample_rate default=250`) → 청크 업로드 / 1초 단위 feature(집중·이완·스트레스 등 지수, 대역 파워) / PPG 기반 HRV(SDNN·RMSSD·LF/HF·심박·호흡수)와 ACC 움직임 활동도 특징값 | `be/models/record.py:106-114`(EEGRecord), `:119-` EEGRawChunk, `be/models/eeg_feature.py:80-102`, `be/schemas/eeg.py:9-22` **[확인]** |
| PPG/ACC **원시** 파형 서버 업로드 | 서버 스키마에는 HRV·움직임 **특징값**만 보인다. PPG/ACC raw 파형을 서버로 올리는지는 raw 청크 내용물(`stream_id`) 구성에 달려 있어 코드로 단정 불가 | 프론트 처리기 존재 `fe/lib/eeg/PPGSignalProcessor.ts`, `ACCSignalProcessor.ts` **[미확인]**(필요 근거: raw 청크 payload 포맷 `fe/lib/session-live/*` 직렬화부) |
| 목적 | 클래스 중 지표 표시·리포트(선택) | `privacy-policy.ts:67` |
| 필수/선택 | **선택**(LINK BAND 착용 + 뇌파 수집 동의). 미착용·미동의여도 서비스 이용 가능 | `privacy-policy.ts:67-69`, 서버 게이트 `be/services/recording_consent_service.py:6-7,69-73`(거부=False면 업로드 403 `EEG_CONSENT_REQUIRED`; **NULL은 구 행이라 허용**) **[확인]** |
| 동의 시점·철회 | 가입 시 선택 동의(`consents` type=eeg/research, 거부도 이력 저장 `be/services/signup_policy_service.py:132-`), 설정>개인정보에서 철회(`PUT /account/me/consents` `be/api/v1/account.py:106-113`, UI `fe/components/settings/privacy-consents.tsx:10-14`), 회차별 선택(`apply_eeg_choice` `recording_consent_service.py:62-65`) **[확인]** |
| 저장소 | raw: **S3** `eeg-raw/{session}/{participant}/…`(`be/services/eeg_raw_service.py:45-48,68-71`, presigned PUT에 `ServerSideEncryption=AES256` `be/services/storage_service.py:144-145`). 메타·feature·분석: **PostgreSQL**(`eeg_raw_chunks`, `eeg_records`, `eeg_feature_windows`) **[확인]** |
| 수탁자 | AWS(S3·RDS) **[확인]**. 연구 내보내기는 별도(§1-10) |
| 처리 국가 | S3 `ap-northeast-1`(도쿄) / RDS `ap-northeast-1c` — 매니페스트 기준 **[확인]**, 실제 운영 상태 **[미확인]** |
| 보존·삭제 | 방침: 종료 후 90일 삭제(`privacy-policy.ts:76`). **실제**: `retention_sweep` off → 삭제 안 됨. 레거시 `sweep_stale_eeg_raw`는 `eeg_raw_retention_days=0`(무기한)이라 만료 삭제 **없음**(`be/config.py:157-159`, `be/services/eeg_raw_service.py:367-381`). 매니페스트에 `EEG_RAW_RETENTION_DAYS` 키 없음 → 코드 기본 0 **[확인]** → **차단(불일치)** |
| 분류 | 차단(보존 불일치) / 확인완료(opt-in 서버 게이트) |

### 1-2. 음성 녹음

| 항목 | 내용 | 근거 |
|---|---|---|
| 수집 방식 | **호스트(진행자) 단말**의 `getUserMedia({audio})` 로컬 스트림을 5초 청크로 서버 업로드. 참여자 단말 마이크를 서버가 개별 수집하는 경로는 확인되지 않음. LiveKit은 실시간 전달만(서버 녹화/egress 없음, §1-3) | `fe/hooks/useAudioRecorder.ts:5,48,53`, 호출처 `fe/pages/sessions/ClassPlayerPage.tsx:372-376`, `be/services/audio_service.py:105-` **[확인]** |
| 참여자 발화가 포함되는가 | 오프라인 현장 클래스는 호스트 마이크가 현장 대화를 포착하므로 **참여자 발화 포함 가능**(고지 문구도 "현장 대화를 녹음": `fe/lib/class/flow/recording-consent.ts:16-17`). 온라인에서 LiveKit 원격 음성이 호스트 로컬 스트림에 섞이는지는 코드상 별도 믹싱 없음 → 호스트 스피커 누출 외에는 포함되지 않는 것으로 보임 **[추정]** |
| 목적 | 클래스 기록 보관·(AI on일 때만) 전사·요약 | `privacy-policy.ts:66` |
| 필수/선택 | 호스트가 녹음하는 회차는 **참여자의 회차별 녹음·녹화 동의가 필수**(미동의 시 입장 자격·LiveKit 토큰 403 `RECORDING_CONSENT_REQUIRED`). 비회원도 동일 | `be/services/recording_consent_service.py:3-4,53-62`, 회원 API `be/api/v1/class_membership.py:85-88`, 입장 `be/api/v1/session.py:509-516` **[확인]** |
| 호스트 마이크 off | `consent_audio=false` → `record.status="manual"` → STT 스킵 | `be/services/audio_service.py:63-90` **[확인]** |
| 동의 시점·철회 | 회차별 입장 전. 철회 경로(회차 입장 후)는 `set_session_recording_consent`(`be/services/class_member_consent_service.py`)가 담당하나 **철회 시 이미 입장한 회차의 수집 중단 여부는 코드 미추적** | **[미확인]**(필요 근거: `set_session_recording_consent` 본문) |
| 저장소 | **EC2 로컬 디스크** `AUDIO_CHUNK_DIR` 기본 `/var/lib/mindbreeze/audio`(`audio_service.py:23`)에 `.bin` 저장 후 경로를 `audio_chunks.file_path`에 기록(`:125-131`). **S3 업로드 코드 없음**, `audio_s3_key`는 코드에서 **할당되는 곳이 없음**(조회·삭제 경로만 존재: `be/services/retention_sweep_service.py:151,182-184`, `media_cleanup_service.py:70`) **[확인]**. `AUDIO_CHUNK_DIR`은 매니페스트에 없음 → 기본 경로 사용 추정 **[추정]** |
| 디스크 암호화·스냅샷·백업 | EBS 암호화·스냅샷 정책은 `deploy/aws/t10-ec2.sh` 등에서 별도 확인 필요 | **[미확인]** |
| 보존·삭제 | 방침 90일(종료일 기준). 실제 켜진 레거시 크론: 청크 `created_at < now-90d` 행+파일 삭제(`be/services/media_cleanup_service.py:26,140-143`, 크론 `deploy/jobs.tsv:13` enabled=1). 즉 **세션 종료일이 아니라 청크 생성일 기준**, 대용량 클래스 종료 후 90일과 거의 같으나 정의가 다름. 전사 원문·병합본은 해당 크론 대상 아님 **[확인]** |
| 수탁자·처리 국가 | AWS EC2(자사 서버). 배포 스크립트 기본 리전이 `ap-northeast-1`(`deploy/aws/common.sh:6`)이므로 도쿄로 보이나 실제 인스턴스 리전은 **[미확인]** |
| 분류 | 차단(저장 위치 고지 불일치·보존 불일치) / 미확인(디스크 암호화·철회 후 수집 중단) |

### 1-3. 영상 녹화 · LiveKit

| 항목 | 내용 | 근거 |
|---|---|---|
| LiveKit 구조 | **자체 호스팅**(LiveKit 서버 + coturn)이며 SaaS(LiveKit Cloud) 아님. 서버 설정에 **egress/녹화 설정 없음**. 백엔드 코드에 egress/RoomComposite 호출 **없음**(grep 0건) | `deploy/templates/livekit/livekit.yaml.tpl:5-15`, `be/config.py:186-189`, `deploy/env-manifest.tsv:27` (`LIVEKIT_HOST=wss://api.mindbreeze.looxidlabs.com/livekit`) **[확인]** |
| LiveKit 처리 국가 | 자사 EC2(`ap-northeast-1` 계정 기준) — 방침의 "대한민국(운영 서버 위치)"(`privacy-policy.ts:34`)과 **리전 불일치 가능**: 코드·매니페스트는 도쿄(`ap-northeast-1`)만 보인다 | `common.sh:6`, `t09-rds.sh:42` → **불일치 가능, 운영 EC2 리전 [미확인]** |
| 외부 STUN | LiveKit이 **Google 공개 STUN**(`stun.l.google.com:19302`)을 사용 → 접속 IP가 Google로 전달될 수 있음. 방침에 Google 미기재 | `livekit.yaml.tpl:12-13` **[확인]** |
| 영상 수집 | **호스트 카메라 영상만** MediaRecorder 3초 청크로 업로드(`withAudio=micOn`). 참여자 영상은 서버에 저장되지 않는다고 서비스 코드가 명시 | `fe/hooks/useVideoRecorder.ts:1,24`, `fe/pages/sessions/ClassPlayerPage.tsx:378-382`, `be/services/video_service.py:3-5` **[확인]** |
| 저장소 | **S3** `video/…` 청크(`upload_bytes` AES256, 실패 시 로컬 폴백 `VIDEO_CHUNK_DIR` 기본 `/var/lib/mindbreeze/video`) → 종료 후 병합본을 S3에 업로드 | `be/services/video_service.py:27-30,168,330-340` **[확인]** |
| 필수/선택 | 호스트가 켠 경우에만(카메라 사용 동의 포함). 참여자 회차 녹음·녹화 동의는 필수(위 §1-2) | `fe/ios/App/App/Info.plist:66-69`, `recording_consent_service.py` **[확인]** |
| 보존·삭제 | 레거시 크론: 영상 청크 90일(`media_cleanup_service.py:143`). **병합본(`video_s3_key`)은 `retention_sweep`(off)만 삭제**(`retention_sweep_service.py` 1번 단계) → 현재 **미삭제** **[확인]** → 차단(불일치) |
| 백업 | S3 버저닝 **Enabled**, 현재 객체 기간 삭제 없음, **이전 버전 30일 후 삭제**(`deploy/aws/t08-s3.sh:18,29-31`) → 삭제 후에도 이전 버전이 최대 30일 잔존할 수 있음 **[확인]**. 방침에는 이 사실이 없음 |
| 분류 | 차단(병합본 미삭제) / 권고(STUN·리전·버저닝 고지) |

### 1-4. 채팅

| 항목 | 내용 | 근거 |
|---|---|---|
| 수집 데이터 | 텍스트·파일 URL 메시지, 읽음 상태, 신고(본문 발췌 `message_excerpt`) | `be/models/chat.py:33-50,77,105` **[확인]** |
| 목적 | 상담사-회원/기관 소통, 신고·차단 처리 | `be/services/chat_moderation_service.py:1-6` **[확인]** |
| 필수/선택 | 기능 사용 시 발생(별도 동의 UI 없음, 가입 시 개인정보·민감정보 동의에 포함) **[추정]** |
| 저장소 | PostgreSQL (`chat_messages`, `chat_reports`, `chat_blocks`) **[확인]** |
| 보존·삭제 | 일반 메시지: **retention 스위프 대상 아님**(원본 정의에 채팅 없음). 탈퇴 시 `chat_messages.sender_id`를 **NULL로만** 바꾸고 메시지 본문은 유지(`be/services/account_deletion_sweep_service.py` `NULLIFY` 사전 `"chat_messages": ("sender_id",)`), 신고·차단 행(본문 사본 포함)은 당사자 탈퇴 시 삭제(`USER_OWNED chat_reports/chat_blocks`). **본문 삭제·익명화 여부는 방침에 명시 없음**. 약관 "개인 식별 텍스트는 삭제하거나 익명화"(`terms-page.tsx:8`)는 본문 내 이름 등 식별 텍스트 제거를 코드가 하지 않으므로 **불일치 가능** **[확인]** → 권고 |
| 신고 알림 경로 | 신고 시 운영 알림 outbox → `signup_notice_email`(기본 `brian.chae@looxidlabs.com`) 수신자 지정(`chat_moderation_service.py:283`, `be/config.py:119`). 운영 SLA·처리 절차는 문서 없음 | **[확인]**(경로) / **[미확인]**(운영 정책) |

### 1-5. 이메일 · 계정 · 소셜 로그인(Google·Apple)

| 항목 | 내용 | 근거 |
|---|---|---|
| 수집 데이터 | 이름, 이메일(불변 아이디), 비밀번호 해시(argon2), 역할, 전화번호(선택, 가입 정보 저장 시), 프로필 이미지·소개, 생년월일·성별(§1-8) | `be/models/user.py:112-118,133`, `be/api/v1/auth.py:454-457` **[확인]** |
| 소셜 로그인 | **Google**: id_token/access_token을 `oauth2.googleapis.com/tokeninfo`·`googleapis.com/oauth2/v3/userinfo`로 검증(`be/api/v1/auth.py:762,780,790`). **Apple**: JWKS 검증·authorization_code 교환·refresh token **암호화 저장**·탈퇴 시 revoke(`be/services/apple_auth_service.py:26-29,225,245`, `be/api/v1/auth.py:1034-1055`) **[확인]** |
| Apple 토큰 철회(R2 재확인) | **구현됨**: 탈퇴 즉시 `social_revoke_outbox`에 Apple/Google 행 생성 후 revoke 시도, 실패 시 재시도 큐(`be/services/account_deletion_service.py:123-157,242-290`, `be/api/v1/account.py:143-148`). 단 암호화 키 `SOCIAL_TOKEN_ENCRYPTION_KEY`·`APPLE_*` 키가 **운영 매니페스트에 없음**(`deploy/env-manifest.tsv` 전체에 해당 키 없음) → 운영에서 키 미주입이면 refresh token을 저장하지 못해 revoke는 `skipped("no_revocable_token")`(`account_deletion_service.py:130-137`). **R2는 "코드 구현됨, 운영 주입 미확인"으로 갱신** → 미확인(차단 후보: Apple 심사 5.1.1(v)) |
| 필수/선택 | 이메일·이름·비밀번호는 계정에 필수. 소셜은 선택 로그인 수단 |
| 동의 시점 | 가입 시 tos/privacy/sensitive 3종 필수(서버 강제 `signup_policy_service.py:96-112`), eeg/research 선택 |
| 동의 버전 | `CONSENT_VERSIONS`가 모든 유형 `"1.0"`(`signup_policy_service.py:22-28`) ↔ 방침 버전 `2.0`(`privacy-policy.ts:4`) → **사후 입증 약함(불일치)** **[확인]** |
| 철회 경로 | 필수 동의는 탈퇴로만 해제(`privacy_consent_service.py:3-4`). 선택 동의는 설정에서 철회 |
| 저장소 | PostgreSQL(`users`, `consents`, `social_identities`) |
| 수탁자 | Google(로그인 검증·revoke), Apple(로그인·revoke), AWS(RDS) — **방침 수탁자 표(`privacy-policy.ts:30-35`)에 Google·Apple 없음** → 권고 |
| 이메일 발송 | **Resend**(`https://api.resend.com/emails` `be/tasks/email.py:15`, 키 `RESEND_API_KEY` 필수 `deploy/env-manifest.tsv:23`, 발신 `noreply@mindbreeze.looxidlabs.com` `:24`) — 수신 이메일·안내/리포트 링크 전달 **[확인]**. Resend 처리 국가 **[미확인]** |
| 보존·삭제 | 탈퇴 즉시: `status=deleted`, 이름 "탈퇴한 사용자", 이메일 자리표시, 전화·프로필·bio null, 비밀번호 무효, refresh token·푸시토큰 삭제(`account_deletion_service.py:160-240`). 30일 후 영구 삭제는 스위프(off) |
| 분류 | 차단(30일 삭제 off) / 미확인(Apple 키 운영 주입) / 권고(동의 버전·수탁자 표) |

### 1-6. 기기정보 · 푸시 토큰 (FCM / APNs)

| 항목 | 내용 | 근거 |
|---|---|---|
| 수집 데이터 | 푸시 토큰, platform(ios/android/web), 앱 버전, 기기 라벨, 웹푸시 키(p256dh/auth), 마지막 접속 | `be/models/device_token.py:30-42`, `fe/lib/native/push.ts:102` **[확인]** |
| 서버 기록 접속정보 | refresh token에 `user_agent`·`ip_address` 저장 | `be/models/refresh_token.py:23-24` **[확인]** |
| 목적 | 알림 전송, 로그인 세션 관리 | `privacy-policy.ts:50` |
| 필수/선택 | 알림은 선택(권한 요청 시, `fe/lib/native/push.ts:59-62`; OS 설정에서 해제) |
| 전달 경로 | Android/iOS 모두 **FCM HTTP v1**(`fcm.googleapis.com`)로 발송, iOS는 FCM→APNs 경유, APNs 직접 연동 없음(`be/services/push_service.py:7,24`). 웹은 VAPID(`be/tasks/push_task.py:12,168`). iOS는 `aps-environment` 엔타이틀먼트만 있고 `GoogleService-Info.plist`는 저장소에 없음(`fe/ios/App/App/App.entitlements`) → **iOS 푸시 실동작 여부 [미확인]**(W2 확인 대상) |
| 저장소 | PostgreSQL `device_tokens`, `refresh_tokens`; FCM 서비스계정 JSON은 서버 파일(`deploy/env-manifest.tsv:36-37`) |
| 수탁자 | Google FCM(+ Apple APNs는 FCM 경유). 방침 표에는 FCM만(`privacy-policy.ts:33`) |
| 보존 | 탈퇴 즉시 토큰 삭제 **[확인]**. 만료·무효 토큰 정리 정책 **[미확인]** |
| 분류 | 권고(방침에 IP·UA·APNs 경유 표기) / 미확인(iOS 푸시) |

### 1-7. 로그 · 분석 · 크래시 SDK

| 항목 | 내용 | 근거 |
|---|---|---|
| 분석·광고·크래시 SDK | **없음.** 프론트 `package.json` 의존성에 Sentry/Crashlytics/Firebase Analytics/GA/Mixpanel 등 없음, `Podfile` 없음(SPM: Capacitor 코어+플러그인 9종만 `fe/ios/App/CapApp-SPM/Package.swift:12-20`), Android Gradle에 Firebase 라이브러리 직접 의존 없음(`fe/android/app/build.gradle:69-77`, `capacitor.build.gradle:12-19`; `google-services` 플러그인은 푸시용) → grep 0건 **[확인]** |
| 외부 폰트 CDN | Google Fonts·jsDelivr `@import` → **접속 IP가 Google·jsDelivr로 전달**, 방침 미고지. 모바일 앱에서도 WebView가 호출 | `fe/index.css:26`, `fe/mb-tokens.css:12-13` **[확인]** → 권고(셀프호스팅 시 해소) |
| 서버 로그 | 입장 코드 마스킹(`be/core/log_redaction.py:1-25`). SQL echo 기본 off(`be/config.py:136`, 운영 `DEBUG=false` `deploy/env-manifest.tsv:6`) **[확인]** |
| iOS PrivacyInfo | `NSPrivacyTracking=false`, 수집 선언 11종(Name·Email·UserID·DeviceID·Health·AudioData·PhotosorVideos·OtherUserContent·PhysicalAddress·SensitiveInfo·PhoneNumber) 모두 Linked=true·Tracking=false·AppFunctionality | `fe/ios/App/App/PrivacyInfo.xcprivacy:5-6,20-154` **[확인]** |
| PrivacyInfo ↔ 실제 | PhysicalAddress=상담사 프로필 주소(`be/models/counselor_profile.py:27-28`), PhoneNumber=`users.phone`(`user.py:117`)로 근거 있음. **Health·SensitiveInfo는 EEG/상담 내용 성격 선언**. 단 **생년월일·성별은 선언 항목에 없음**(Apple 분류상 `Other Data Types`/Sensitive 여부는 W4 매핑 필요), **AI off일 때도 AudioData·Photos/Videos가 필요**(호스트 녹음) → 선언 유지 타당 |
| 분류 | 확인완료(분석 SDK 없음) / 권고(폰트 CDN, PrivacyInfo 항목 W4 확인) |

### 1-8. 프로필(생년월일 · 성별 등)

| 항목 | 내용 | 근거 |
|---|---|---|
| 회원 | `users.birth_date`(14세 확인용, 신규만, deferred), `client_profiles.gender/birth_date/concerns/interests`, 상담사 `counselor_profiles`(주소·전문분야 등) | `be/models/user.py:131-133`, `be/models/client_profile.py:18-21`, `counselor_profile.py:27-28` **[확인]** |
| 목적 | 만 14세 확인, 서비스 제공·계정 관리, (동의 시) 연구 | `privacy-policy.ts:65,96` |
| 필수/선택 | 신규 가입 생년월일 **필수**(서버 검증 `be/schemas/auth.py:34`, `be/services/signup_policy_service.py:152`), 성별·고민 항목은 온보딩 입력 |
| "고민(우울·불안)" 수집 | 회원 온보딩 칩에 **우울·불안** 포함(`fe/pages/onboarding/ClientOnboardingPage.tsx:17-25`) — 건강 관련 민감정보 성격(§3 의료 표현 참조) |
| 저장소·삭제 | PostgreSQL. 탈퇴 30일 후 `client_profiles`·`counselor_profiles` 삭제 대상(스위프 off) `be/services/account_deletion_sweep_service.py`(USER_OWNED) |
| 분류 | 권고(고민 입력 필드의 민감정보 고지 점검) |

### 1-9. 비회원 코드입장 정보 (상세는 §4)

| 항목 | 내용 | 근거 |
|---|---|---|
| 수집 | 이름, 성별(male/female/other), 생년월일, 리포트 이메일(+ 선택 알림 `reminder_opt_in`), 리포트 반영·연구 동의 여부 | `be/schemas/class_guests.py:8-21`, `be/services/class_guest_service.py:167-173` **[확인]** |
| 저장 | PostgreSQL `class_members`(kind='guest') |
| 목적 | 참여자 확인·진행자 안내·리포트 이메일 | `privacy-policy.ts:123-124` |
| 보존 | 방침 90일(`privacy-policy.ts:125`) / **실제 스크럽은 `retention_sweep`(off)에서만**(`be/services/retention_sweep_service.py:46-` + `scrub_expired_guests`) **[확인]** → 차단(불일치) |

### 1-10. 연구 활용 · 외부 AI(참고)

| 항목 | 내용 | 근거 |
|---|---|---|
| 연구 내보내기 | 기본·운영 모두 **비활성**(`RESEARCH_EXPORT_ENABLED=false` `deploy/env-manifest.tsv:14`, 크론 `deploy/jobs.tsv:17` enabled=0). 활성 시 S3 `research-export/` 스테이징 후 외부(Spark)가 pull(`be/config.py:94-99`). 동의는 기본 거부(`privacy-policy.ts:95`) | **[확인]** |
| 연구 가명 키 | `RESEARCH_ID_KEY_V1` 필수(`deploy/env-manifest.tsv:34`) — 값 비조회 |
| Gemini/OpenAI | `GEMINI_API_KEY` **required=1**(`env-manifest.tsv:30`), `OPENAI_API_KEY` 선택(`:32`), `DEEPSEEK_API_KEY` 선택(`:33`, **코드 참조 없음** — 사용처 grep 0건). 호출 코드는 §2 가드 뒤에만 도달 |

---

## 2. AI · STT off 실제 경로

### 2-1. 서버 가드 [확인]

- 스위치: `AI_FEATURES_ENABLED`(기본 false `be/config.py:40`), `STT_ENABLED`(기본 false `:45`). **운영 매니페스트에 두 키 모두 없음**(`deploy/env-manifest.tsv` 전체) → 운영은 코드 기본(false)에 의존. SSM에 추가 주입됐는지는 **[미확인]**(`render_env.py`는 매니페스트 키만 렌더 — 매니페스트에 없으면 prod.env에 안 들어감: `deploy/README.md` 렌더 절).
- 판정: `be/core/ai_features.py:27-49` — 호출 시점마다 설정을 읽음(캐시 금지). STT는 AI AND STT.
- 외부 호출 지점(전부 가드 확인):

| 호출 | 가드 | 근거 |
|---|---|---|
| Gemini STT/전사 | `require_ai_enabled`+`require_stt_enabled` | `be/tasks/stt_task.py:53-59` |
| Whisper(OpenAI) | 동일 | `stt_task.py:119-124` |
| Gemini 요약 | `require_ai_enabled` | `be/tasks/summary_task.py:40-44` |
| 서사 요약 | `is_ai_enabled` 아니면 규칙 서사 | `summary_task.py:111-116` |
| 루시/에이전트 LLM | `require_ai_enabled`/`is_ai_enabled` | `be/services/agent_llm.py:99-101,171-175,240-242` |
| 상담사 코멘트 초안 | `is_ai_enabled` | `be/services/report_comment_service.py:248-250` |
| 에이전트 API 라우터 | 403 `AI_FEATURES_DISABLED` | `be/api/v1/agent.py:33`, `agent_counselor.py:45` |
| 이미 큐에 있던 작업 | STT/요약 태스크 진입 시 off면 외부 호출 없이 `completed`로 마감 | `stt_task.py:505-522`, `summary_task.py:274-290` |

→ **AI off 시 외부 LLM 호출 0건** 확인완료. (단 `report_task.py:105-107`·`report_progress_service.py:137,161`은 UI 사유 코드 분기만.)

### 2-2. 프론트 플래그 [확인]

- `VITE_AI_ENABLED === 'true'`일 때만 AI UI 노출(`fe/lib/feature-flags.ts:12-14`), STT UI는 `VITE_STT_ENABLED` 추가 필요(`fe/lib/features.ts:24-39`). `.env.example` 기본 false(`fe/.env.example:10-12`). **운영 빌드 값(`.env.prod`)은 비조회 → [미확인]**.
- 문구 분기: AI off면 "녹음" 표기만(`fe/components/class/flow/member/NoticeStepView.tsx:80-82`, `fe/lib/class/flow/recording-consent.ts:12-17`, `fe/components/session/ConsentModal.tsx:33-38`). 루시 채팅은 AI off면 라우트에서 제거(`fe/pages/chat/ChatPage.tsx:64-81`).
- 이중 방어이지만 **서로 독립**: 프론트만 켜고 서버 off면 403, 서버만 켜고 프론트 off면 UI만 숨김.

### 2-3. AI off 상태에서도 남는 수집 경로 (표)

| 경로 | AI off일 때 동작 | 저장소 | 비고 |
|---|---|---|---|
| 호스트 음성 녹음(회차 동의 후) | **그대로 수집**(청크 업로드·저장) | EC2 로컬 디스크 | STT·요약만 스킵. 방침 제2조·제3조가 "기록 원본"으로 고지(`privacy-policy.ts:66,76`) |
| 호스트 영상 녹화 | **그대로 수집** | S3 | 동일 |
| 기존 전사 원문(과거 데이터) | 보존, 새로 생성 안 함 | PostgreSQL `session_records.transcript` | 방침 `:66`에 명시 |
| 리포트 | 전사 없이 규칙 서사로 생성 | PostgreSQL | `be/config.py:42-44` |
| 채팅·신고 | 영향 없음 | PostgreSQL | AI 무관 |
| EEG/PPG/ACC | 영향 없음 | S3/PostgreSQL | AI 무관 |

심사 답변 시 "AI 미제공"과 "음성·영상 미수집"을 혼동하지 말 것. 방침 `:46`은 "AI 전사·요약을 위한 외부 AI 사업자 위탁은 제공 범위에서 제외"라 쓰는데, 운영에는 **GEMINI_API_KEY가 required로 잔존**(`env-manifest.tsv:30`)하고 호출 코드도 존재한다(가드로 차단). 표현은 "현재 호출하지 않음"이 정확하며 "코드·키 없음"이 아니다.

---

## 3. 의료·웰니스 표현 검토

| # | 위치 | 문구/내용 | 판단 | 근거 |
|---|---|---|---|---|
| W1 | 공통 면책 | "본 서비스와 LINK BAND는 의료기기가 아니며, 의학적 진단·치료·처방을 대신하지 않습니다." + "집중도·이완도·스트레스는 추정 참고 지표" | 확인완료(문구 단일 출처). 검사 함수가 이 문장만 예외 허용 | `fe/lib/legal-copy.ts:2-3,10-14` |
| W2 | 약관 | 한계 절에 면책 사용 | 확인완료 | `fe/pages/terms-page.tsx:9` |
| W3 | 리포트 화면 면책 | "본 리포트는 **의료 진단이 아닌 두뇌건강 관리 목적**의 참고 자료입니다" — 공통 상수가 아닌 **별도 문구 3곳**, "진단" 단어·"두뇌건강" 표현 포함, `findPublicCopyViolations` 검사 대상 문구와 충돌(‘진단’ 금지어 목록) | **권고**: 상수화·표현 통일(대표 결정: "두뇌건강" 어휘 유지 여부) | `fe/components/reports/ReportDetailView.tsx:465`, `ClientReportViewer.tsx:161`, `fe/pages/reports/ReportViewPage.tsx:167` |
| W4 | 서비스 유형 라벨 | **임상심리상담 / 최면심리상담** (세션 유형 라벨 다수) | **차단 후보**(법무 확인 필요): 자격 표현으로 오인될 소지. 단 **상담 영역은 `VITE_COUNSELING_ENABLED` 기본 false로 숨김**(`fe/lib/feature-flags.ts:3-6`, 위저드에서 clinical/hypnosis 제외 `fe/lib/class/class-wizard.ts:86-94`). **백엔드 스키마에는 clinical/hypnosis 유형이 그대로 허용**(`be/schemas/session.py:11`) → 서버 우회 시 생성 가능 | 라벨 위치: `fe/lib/class/class-labels.ts:23-24`, `fe/components/session/SessionCard.tsx:8-9`, `fe/pages/OrgPublicPage.tsx:11-12`, `fe/pages/client/ClientReportListPage.tsx:88` 등. **운영 빌드의 COUNSELING 플래그 값은 [미확인]** |
| W5 | 증상 입력 | 회원 고민 칩 **우울·불안**, 상담사 전문 **우울증·불안·트라우마·중독** | 권고(R9 유효): 진단명 성격 선택지 — 웰니스 포지셔닝과 충돌 가능 | `fe/pages/onboarding/ClientOnboardingPage.tsx:17-25`, `CounselorOnboardingPage.tsx:18-28`, `fe/components/settings/ClientProfileSection.tsx:155`(placeholder "불안, 우울, 관계") |
| W6 | 전문분야 placeholder | "임상심리, 최면, 명상" | 권고 | `fe/components/settings/ProfileSection.tsx:171`, `fe/components/counselor/counselor-info-editor.tsx:190` |
| W7 | 호스트 마법사 | "LINK BAND는 진단·치료 목적이 아니에요" | 확인완료(면책 취지) | `fe/components/class/flow/host/wizard-steps.tsx:466` |
| W8 | 디자인 시안 | "두뇌건강 리포트·스트레스 지수" 등 | 공개 안 됨: `/design/*` 라우트는 `isDesignRoutesEnabled()`(개발 또는 플래그)일 때만 등록, 운영 번들 검사가 시안 청크 포함 시 빌드 실패 | `fe/App.tsx:246-257`, `fe/lib/feature-flags.ts:21-23`, `frontend/scripts/check-release-bundle.mjs:17-19` **[확인]**; 운영 빌드 플래그 값은 **[미확인]** |
| W9 | 점수 환원 | 서사 중심, "건강 상태 판정이 아님" 문구 보유(과거 감사 인용) | 현재 코드로 재확인 안 함 | **[미확인]** (`NarrativeSections.tsx:290,299`) |
| W10 | 긴급 도움 | 긴급연락처 배열 **비어 있음**, 페이지에 "공식 안내 확인 후 게시할 예정" 문구 노출 | **차단(B3 재확인: 유효)**: 상담·정서 앱에서 긴급 연락처 부재 + 미정 문구 공개 | `fe/lib/legal-copy.ts:8`, `fe/pages/crisis-help-page.tsx:10-12` |

권고: W4·W5는 "상담 영역 off" 상태의 출시 범위를 명문화(명상 클래스 중심)하면 대부분 완화된다. 단 대표 결정 필요(§6).

---

## 4. 미성년(14세) · 비회원 경로

### 4-1. 14세 차단 경로

| 경로 | 14세 검증 | 근거 |
|---|---|---|
| 이메일 가입 | **있음**(서버 422 `AGE_RESTRICTED`) | `be/services/signup_policy_service.py:57-86`, `be/api/v1/auth.py:326,877` |
| Google·Apple 신규 가입 | **있음**(신규 생성 시만, 재로그인 제외) | `be/api/v1/auth.py:877,965`, 프론트 `fe/pages/LoginPage.tsx:54,209` |
| 레거시 `/auth/register`·가입 신청(상담사 신청) | **있음** | `be/services/signup_application_service.py:210-214`, `be/schemas/signup_application.py:29` |
| **비회원 코드입장** | **없음** — `birth_date`는 `date` 타입 필수일 뿐 `validate_birth_date`/`is_age_eligible` 호출 없음 | `be/schemas/class_guests.py:14`, `be/services/class_guest_service.py:167-171`; 호출처 전수 grep: `signup_policy_service.py:152`와 `signup_application_service.py:214`뿐 **[확인]** → **차단 후보(R10 유효)** |
| 이메일 초대·기관 초대 가입 | 초대 수락이 위 신규 가입 경로를 타는지 코드로 전수 추적 안 함 | **[미확인]** |
| 기존 사용자 | 소급 없음(`birth_date` NULL 허용) | `be/models/user.py:131` **[확인]** |

### 4-2. 비회원 경로 특성

- 입장: 4자리 숫자 코드(`class_guests.py:10`), 코드 입력 실패 제한은 `code_limited`(`be/api/v1/class_guests.py:22-24`) **[확인]**. 방침 제7조가 추측 가능성을 고지(`privacy-policy.ts:133-135`).
- 비회원도 회차별 녹음·녹화 필수 동의 후에만 입장 자격 발급(`recording_consent_service.py:3-4`) **[확인]**. 입장 코드 로그 마스킹(`log_redaction.py`).
- 보존: 방침 종료 후 90일 스크럽 vs 실제 스위프 off(§1-9). 탈퇴 개념 없음 → 비회원의 **삭제 요청 경로는 이메일 문의뿐**(`privacy-policy.ts:78,150`). 공개 삭제 요청 접수 API는 존재하나(`be/api/v1/account.py:166-` `public_deletion_request`) 대상은 **계정 보유자 이메일** 기준으로 보이며 비회원 적합성은 **[미확인]**.
- 14세 미만이 보호자 없이 코드를 받으면 개인정보(이름·성별·생년월일·이메일) 입력 가능. 스토어 연령 등급·"아동 대상 아님" 답변과 충돌 소지(W4 매핑 필요).

---

## 5. 보존·삭제·백업 실제 동작 요약

| 장치 | 코드 상태 | 운영 상태 | 근거 |
|---|---|---|---|
| 본인 즉시 탈퇴 | 구현·접근 차단·토큰/푸시 삭제·소셜 revoke outbox | **작동**(앱 내 `DELETE /account/me`, UI `/account-deletion`·설정) | `be/api/v1/account.py:116-151`, `fe/App.tsx:182`, `fe/components/settings/account-deletion.tsx` |
| 탈퇴 30일 영구 삭제 스위프 | 구현(원장·객체 재시도·삭제 대상 전수 분류) | **꺼짐**: `ACCOUNT_DELETION_SWEEP_ENABLED` 매니페스트에 없음 → 기본 false(`be/config.py:57`), 잡 enabled=0(`deploy/jobs.tsv:21`). 켜도 false면 dry-run | **[확인]** → 차단 |
| 삭제 원장 | `account_deletion_ledger`·`account_deletion_objects`·`social_revoke_outbox` | 테이블 존재(코드). 실데이터 **[미확인]** | `be/models/account_deletion.py` |
| 기록 원본 90일 스위프(retention_sweep) | 구현(원본·비회원 PII·연구 게이트·dry-run 기본) | **꺼짐**: `RETENTION_SWEEP_ENABLED=false`(`env-manifest.tsv:13`), 잡 enabled=0(`jobs.tsv:16`). 켜져도 `RETENTION_APPLY_FROM` 비면 실삭제 거부(`be/services/retention_sweep_service.py:309-318`) | **[확인]** → 차단 |
| 레거시 미디어 크론 | 음성·영상 **청크**를 `created_at` 90일 경과 시 삭제 | **켜짐**(`jobs.tsv:13`). `retention_sweep` 켜면 대체 `be/tasks/media_cleanup_task.py:22-24` | 병합본·전사·비회원PII 미삭제 |
| 레거시 EEG 크론 | 업로드 완료분 만료 삭제 로직 있으나 보관일 기본 0=무기한 | **켜짐이나 사실상 고아·실패분만 정리**(`jobs.tsv:12`, `be/config.py:159`) | **[확인]** |
| S3 원본 삭제 | 객체 삭제 `storage_service.delete_object` | 버킷 **버저닝 Enabled**, 비현재 버전 30일 후 만료 → 삭제 후에도 최대 30일 이전 버전 잔존. 현재 객체 기간 삭제 없음 | `deploy/aws/t08-s3.sh:3-5,18,29-31` |
| 개별 원본 삭제 | 플랫폼 관리자 전용 `original_deletion_service` | 처리 기록(`original_deletion_audit`) 남김 | `be/services/original_deletion_service.py`, `be/models/original_deletion_audit.py` **[확인]** |
| RDS 백업 | 자동 백업 **14일**, 암호화(KMS), Multi-AZ 아님, 삭제 방지, 스냅샷 태그 복사 | 매니페스트 기준 **[확인]**, 실제 값 **[미확인]**. **탈퇴·삭제 후에도 백업에 최대 14일 잔존**(방침 미고지) | `deploy/aws/t09-rds.sh:40-45` |
| 로컬 디스크(음성·폴백 영상) | 파일 삭제 `os.remove` | EBS 스냅샷/백업 정책 **[미확인]** | `media_cleanup_service.py:40-52` |
| 법정 보관 | `LEGAL_HOLD_ITEMS=()` 비어 있음, 무기한 보관 금지 | 법무 확정 대기 | `be/services/account_deletion_sweep_service.py` M3 주석 |
| 탈퇴 시 공유 데이터 | 공유 세션 혼합 녹음·영상은 세션 소유자 자료로 보존(tombstone users 행 잔존), 채팅 본문 유지·발신자 NULL | 코드 설계대로(스위프 off) | `account_deletion_sweep_service.py` `RETAIN_REFERENCE`/`NULLIFY` |

---

## 6. 방침·약관 ↔ 실제 동작 불일치 목록

(방침 `fe/lib/privacy-policy.ts`, 약관 `fe/lib/terms.ts`·`fe/pages/terms-page.tsx`. 참고: `terms.ts`는 **메뉴 용어 사전**이며 약관 본문이 아니다. 약관 본문은 `terms-page.tsx` 6개 절뿐.)

| # | 분류 | 방침/약관 | 실제 | 근거 |
|---|---|---|---|---|
| D1 | **차단** | 방침이 "수탁자 실명·국가·보유기간 **확인 필요**", "법정 보관…**법무 확정이 필요**합니다", "연구 이력…법무 확인이 필요합니다" 공개 노출 | 미확정 내부 메모가 사용자 공개 페이지에 노출(B1 유효) | `privacy-policy.ts:31-35,41,44,105` |
| D2 | **차단** | 탈퇴 후 30일 영구 삭제(방침 `:39`, 약관 `terms-page.tsx:8`, 앱 `account-deletion-copy.ts:7`) | 스위프 off, 현재 30일 후 삭제 **실행되지 않음** | `deploy/jobs.tsv:21`, `be/config.py:57` |
| D3 | **차단** | 기록 원본(뇌파·음성·영상·전사)을 종료일부터 90일 후 삭제(`:76`), 비회원 정보 90일(`:125`), ConsentModal "종료일부터 90일"(`fe/components/session/ConsentModal.tsx:38`) | retention_sweep off(B2 유효). 켜진 레거시는 청크 행만·생성일 기준, EEG 무기한 | `env-manifest.tsv:13`, `jobs.tsv:12-13,16`, `be/config.py:147-159` |
| D4 | **차단** | "AWS S3: 음성·영상·뇌파 원본" 저장(`:31`) | 음성은 EC2 로컬 디스크 | `be/services/audio_service.py:23,125-126` |
| D5 | 권고 | 방침 제8조 "제3자 제공 없음" + 수탁자 4곳만 표시 | 로그인 검증·철회 시 **Google·Apple API 호출**, **Google STUN**, **Google Fonts/jsDelivr**, FCM→**APNs** 경유가 표에 없음 | `be/api/v1/auth.py:762-790`, `apple_auth_service.py:26-29`, `livekit.yaml.tpl:12-13`, `fe/index.css:26`, `push_service.py:7` |
| D6 | 권고 | LiveKit "대한민국(운영 서버 위치)"(`:34`) | 코드·매니페스트는 `ap-northeast-1`(도쿄)만 확인. S3는 "기본 설정은 일본 도쿄"(`:31`)로 이미 모순 | `common.sh:6`, `t09-rds.sh:42` (운영 EC2 리전 **[미확인]**) |
| D7 | 권고 | 방침 `:46` "AI 기능은 현재 제공하지 않으므로… 외부 AI 사업자 위탁은 제공 범위에서 제외" | 운영 매니페스트에 `GEMINI_API_KEY` **required**, Gemini/OpenAI 호출 코드 존재(가드로 차단). 안전하나 문구는 "호출하지 않음/활성화 시 개정"으로 정확화 필요 | `env-manifest.tsv:30,32`, `stt_task.py:53-59` |
| D8 | 권고 | 가공 결과 보관: "서비스 제공을 위하여 보관"(`:80`) — 기간 미특정 | 스위프 대상 아님(N-2). 채팅 본문·리포트·집계 무기한 | `retention_sweep_service.py:16-17` 안내 |
| D9 | 권고 | "탈퇴자의 개인 식별 텍스트는 삭제하거나 익명화"(`:40`, `terms-page.tsx:8`) | 채팅 본문은 `sender_id` NULL만(본문 내 식별 텍스트 미처리) | `account_deletion_sweep_service.py` NULLIFY |
| D10 | 권고 | 백업 언급 없음 | RDS 자동백업 14일, S3 비현재 버전 30일 잔존 | `t09-rds.sh:43`, `t08-s3.sh:29-31` |
| D11 | 권고 | 방침 개정 이력 "버전 2.0"(`:4,173`) | 동의 저장 버전은 모두 `"1.0"`(`signup_policy_service.py:22-28`) → 어떤 문구에 동의했는지 사후 입증 약함 | **[확인]** |
| D12 | **차단 후보** | "만 14세 미만은 가입할 수 없습니다"(`:65`), 약관 `terms-page.tsx:5` | 비회원 코드입장은 14세 검증 없음(R10) | `class_guest_service.py:167-171` |
| D13 | 권고 | 자동수집: IP·브라우저 정보·갱신 쿠키(`:50`) | 일치(refresh_tokens ip/user_agent). 단 nginx access.log·외부 CDN IP 전달은 미기재 | `refresh_token.py:23-24` |
| D14 | 권고 | 동의 철회: 설정 또는 문의처(`:98`), 필수 동의는 탈퇴로만 해제 | 선택 동의 철회 구현됨. **회차 녹음 동의 철회 시 이미 진행 중 수집 중단·이미 저장분 처리** 경로 미확인 | `account.py:106-113`, `privacy_consent_service.py:3-4` / **[미확인]** |
| D15 | 권고 | 약관(`terms-page.tsx`)은 6개 절 요약본: 책임 제한·분쟁·약관 변경·계정 정지 절차·결제/환불·준거법·기관 이용 조건 없음(R4 유효) | 서비스는 무료·결제 코드 없음(과거 감사 인용, 이번엔 재검증 안 함) | `terms-page.tsx:4-10` |
| D16 | **차단** | 긴급 도움: "공식 안내 확인 후 게시할 예정" 공개 노출, 연락처 배열 비어 있음(B3 유효) | 미정 문구 + 연락처 부재 | `fe/pages/crisis-help-page.tsx:12`, `fe/lib/legal-copy.ts:8` |
| D17 | 권고 | 표시 의료 문구 불일치(§3 W3) | 리포트 3곳 별도 문구("의료 진단이 아닌 두뇌건강 관리") | `ReportDetailView.tsx:465` 등 |
| D18 | 확인완료 | 회차별 녹음 동의 필수, 뇌파 선택, 연구 기본 거부, 필수 3종 가입 동의, 탈퇴 앱 내 제공 | 코드와 일치 | `recording_consent_service.py`, `signup_policy_service.py:96-112`, `account.py` |

---

## 7. 다른 워커용 확정 사실 요약 (W2 기술보완 · W4 스토어매핑 · W5 문서초안)

### 7-1. 확정 사실 ([확인]만)

- **분석·광고·크래시 SDK 없음**(npm·SPM·Gradle 전수). 광고 ID·추적 없음. `NSPrivacyTracking=false`(`PrivacyInfo.xcprivacy:5`).
- **외부로 나가는 개인 데이터 경로**: Resend(이메일), FCM(푸시 토큰·알림 내용, iOS는 APNs 경유), Google(로그인 토큰 검증/철회), Apple(로그인·revoke), AWS(S3·RDS·EC2). Gemini/OpenAI 호출 코드는 존재하나 **AI off 가드로 호출 0건**. Gemini/OpenAI/DeepSeek 키는 운영 매니페스트에 키 이름만 존재(DeepSeek는 코드 참조 없음).
- **LiveKit은 자체 호스팅**, 서버 녹화(egress) 없음. 녹음·녹화는 **호스트 단말 로컬 스트림**만 서버 업로드.
- **저장소**: 음성 청크=EC2 로컬 디스크(S3 아님), 영상=S3(AES256·버저닝), EEG raw=S3, 나머지=PostgreSQL(RDS 암호화 KMS·백업 14일). 연구 내보내기 off.
- **삭제 스위프 3종 중 켜진 것은 레거시 2개뿐**(`retention_sweep`·`account_deletion_sweep` off, `research_export` off).
- **EEG 원본 보존 기본 무기한**(`EEG_RAW_RETENTION_DAYS` 매니페스트 미설정).
- **S3 비현재 버전 30일·RDS 백업 14일** 잔존.
- **14세 검증은 이메일·Google·Apple·가입신청에 있고 비회원 코드입장에는 없음.**
- **AI**: 서버 기본 off(`AI_FEATURES_ENABLED`,`STT_ENABLED` 매니페스트 미등재=기본 false), 프론트 `VITE_AI_ENABLED` 기본 false. **AI off여도 녹음·녹화·채팅·EEG 수집은 계속됨.**
- **iOS**: `UIBackgroundModes`=bluetooth-central+audio(`Info.plist:59-63`), 권한 문구 3종(블루투스·카메라·마이크). **Android**: FGS 타입 connectedDevice|microphone(`AndroidManifest.xml:29-34`), 권한 RECORD_AUDIO·CAMERA·BLUETOOTH_SCAN(neverForLocation)·POST_NOTIFICATIONS 등(`:48-72`).
- **앱 식별**: `com.looxidlabs.mindbreeze2`(`capacitor.config.ts:4`, `android/app/build.gradle:17`), Sign in with Apple 엔타이틀먼트(`App.entitlements`).
- **지원·문의**: `admin-mindbreeze@looxidlabs.com`(`legal-copy.ts:4`, `privacy-policy.ts:12`), 보호책임자 "채용욱 대표이사"(`legal-copy.ts:5`). `mindbreeze.kr`은 1.0 도메인으로 혼용 금지.
- **상담 영역(임상심리·최면)은 프론트 플래그로 숨김**(기본 false), 서버는 해당 유형 허용.

### 7-2. 미확인 — 확인에 필요한 근거와 추천 선택지

| # | 미확인 | 필요 근거 | 추천 |
|---|---|---|---|
| U1 | 운영 `VITE_AI_ENABLED`/`VITE_COUNSELING_ENABLED`/`VITE_STT_ENABLED`/`VITE_DESIGN_ROUTES_ENABLED` 빌드 값 | `.env.prod`(비조회) 또는 빌드 로그·dist 번들 grep | 제출 빌드 산출물에서 직접 grep(내용 출력 없이 플래그 존재 여부만) |
| U2 | 운영 `AI_FEATURES_ENABLED`/`STT_ENABLED`, `ACCOUNT_DELETION_SWEEP_ENABLED`, `EEG_RAW_RETENTION_DAYS`, `SOCIAL_TOKEN_ENCRYPTION_KEY`·`APPLE_*` 주입 여부 | SSM `/mindbreeze/prod/*` 키 **존재 여부**(값 비조회) | OPS 창구에서 키 이름만 목록화 |
| U3 | 운영 EC2·RDS·S3 실제 리전, EBS 암호화·스냅샷 | AWS 콘솔/CLI 읽기 | OPS 확인 후 방침 국가 문구 확정 |
| U4 | Resend·FCM·Google·Apple 처리 국가·계약 보유기간 | 각 사 공식 DPA 문서 | W5 초안은 "수탁자 계약 확인 후 기재"로 두고 추정 금지 |
| U5 | PPG/ACC raw 파형 서버 업로드 여부 | raw 청크 직렬화 포맷 | W2가 `fe/lib/session-live` 조사 |
| U6 | 회차 녹음 동의 철회 후 수집 중단 | `class_member_consent_service.set_session_recording_consent` | W2 코드 확인 |
| U7 | iOS 푸시(FCM-APNs) 실동작 | `GoogleService-Info.plist`·FCM 콘솔 APNs 키 | APP 창구 확인. 미동작이면 iOS 푸시 문구·권한 요청 제거도 선택지 |
| U8 | 이메일·기관 초대 가입 경로의 14세 검증 | 초대 수락 라우트 | W2 |
| U9 | nginx access.log 보존·마스킹 | 서버 `/etc/nginx`·logrotate | OPS |
| U10 | 신고 운영 SLA·처리 문서 | 운영 정책 | 대표 결정 |

### 7-3. 대표님 결정 필요 항목

1. **삭제 스위프 활성 시점**: 방침 시행일(10/22) 이전 이미 시행 중이므로 (a) 스위프 dry-run 승인 후 즉시 켠다 (b) 방침 삭제 문구를 "처리 기준일" 중심으로 완화한다. 추천: (a), 단 `RETENTION_APPLY_FROM` 값은 대표 확정.
2. **EEG 원본 보존 정책**: 90일(방침 일치) vs 무기한 유지(방침 개정). 추천: 90일로 통일.
3. **비회원 14세 정책**: 코드입장에서 만 14세 미만 차단(서버 검증 추가) vs 보호자 동의 흐름. 추천: 차단.
4. **상담 영역(임상심리·최면) 출시 범위**: 첫 출시 제외 유지 시 서버에서도 유형 차단할지.
5. **긴급연락처 게시**: 공식 번호 확정(법무/임상 자문) 전까지 페이지 문구 처리.
6. **"두뇌건강" 어휘 유지 여부**와 리포트 면책 문구 통일.
7. **음성 저장 위치**: 로컬 디스크 유지(고지 수정) vs S3 전환(코드 변경, W2).

### 7-4. 재확인 결과 (공통 브리프 요지 대비)

| 브리프 항목 | 결과 |
|---|---|
| B1 방침 '확인 필요' 노출 | **유효** (`privacy-policy.ts:31-35,41,44,105`) |
| B2 삭제 약속 vs 스위프 off | **유효** (`config.py:57,147,155`, `env-manifest.tsv:13`, `jobs.tsv:16,21`) |
| B3 긴급연락처 비어 있음 | **유효** (`legal-copy.ts:8`) |
| B4 Play 앱콘텐츠 | **미확인**(이번 범위 밖, 10/22 기록으로만 취급) |
| R1 AI off 이중 방어 + 키 잔존 | **유효·확인완료**(가드 8곳), 녹음 원본 수집 계속 |
| R2 Apple 토큰 철회 | **갱신**: 코드 구현됨(`account_deletion_service.py:123-290`), 운영 키 주입 미확인 |
| R4 약관 간략 | **유효** |
| R5/R6 iOS 백그라운드·Android FGS | **확인**(`Info.plist:59-63`, `AndroidManifest.xml:29-34,58-62`), 정당화는 W2·W4 |
| R7 PrivacyInfo.xcprivacy | **갱신**: 파일 존재(`PrivacyInfo.xcprivacy`), 11개 수집 유형 선언 |
| R9 의료 표현 라벨 | **유효**(상담 영역 플래그로 가려지나 서버 허용) |
| R10 비회원 14세 | **유효** |
| R11 지원 URL | 문의 이메일 일치 확인, 지원 URL 페이지 자체는 이번 범위 밖 |
