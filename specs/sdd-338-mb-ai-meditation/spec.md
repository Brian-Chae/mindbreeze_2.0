# SDD-338 — MIND BREEZE AI 대화형 맞춤 명상 시험판

- 상태: Stage ① Spec — 승인(2026-12-03 대표 "좋아. 개발해줘.")
- 브랜치: `sdd/338-mb-ai-meditation`
- 작성일: 2026-12-03
- 기획: `docs/MIND_BREEZE_AI_대화형명상_기획.md`
- 확정 시안: `designs/ai-meditation/` (A안 7화면 + 3안 물결 `assets/waves.js`, 캡처 `s1~s7.png`)

## 1. 무엇을 왜

회원이 앱에서 AI와 **목소리(또는 글)로 오늘 하루를 짧게 이야기**하면, AI가 그 대화로 **그날의 맞춤 명상(5분/10분)**을 만들어 낭독해 준다.
PoC(2026-12-03)에서 일반 AI 목소리 + Chatbank 명상 가이드라인으로 명상 프로그램이 성립함을 확인했고, 대화 톤 v2(짧은 맞장구 + 가벼운 질문 1개)가 승인됐다.
이번 SDD는 **dev 시험판**: 기능 플래그 뒤에서 실제 회원 계정으로 끝까지 돌아가는 1차 제품.

## 2. 범위

### 포함
1. 화면 7종(시안 그대로): ① 시작 ② 음성 대화(내가 말할 때/AI가 말할 때) ② 글 대화 ③ 명상 준비 ③ 명상 진행 ③ 명상 마침
2. **실시간 음성 대화**: Gemini Live(`gemini-3.8-live`)에 **브라우저가 직접 WebSocket 접속**. 서버는 설정(시스템 지시·목소리·모델)을 잠근 **1회용 임시 토큰**만 발급(API 키는 서버 밖으로 안 나감). 끼어들기(말하면 AI가 바로 멈춤) 지원.
3. **글 대화**: 마이크를 못 쓰거나 원할 때. 서버가 Gemini 텍스트로 응답.
4. **맞춤 명상 생성**: 대화 기록 → 요약 태그 3개 + 명상 계획(기법·길이) → 명상 문장(구간별 쉼 포함) → 구간별 TTS → S3 저장. 비동기(Celery), 준비되는 구간부터 재생.
5. **안전**: 회원 발화마다 기존 규칙 감지기(`agent_risk.detect`) 실행 → 감지 시 대화 즉시 종료 + 안내 화면(자살예방 상담전화 **109**, 기존 `/crisis-help`). AI임 고지, 진단·치료 표현 금지.
6. **무료 횟수**: 회원당 무료 3회(설정값). 초과 시 "무료 체험을 모두 쓰셨어요" 안내(결제는 범위 밖).
7. **동의**: 첫 사용 시 AI 대화 동의 1회(기존 `consents` 표, type=`ai_meditation`, version `1.0`).

### 제외 (다음 단계)
- 결제·구독, 코치 목소리 복제, 뇌파(LINK BAND) 연동, 대화 기억(이전 회차 맥락), 상담사 열람, 운영(prod) 배포, 배경음악 선택 UI.

## 3. 결정 (기술 세부 — 대표 결정 불필요 항목은 기본값 고정)

| # | 쟁점 | 결정 |
|---|---|---|
| D1 | 음성 대화 연결 | 브라우저 ↔ Gemini Live 직결 + 서버 임시 토큰. 서버 중계(WebSocket 프록시)는 지연·서버 부하 때문에 안 함 |
| D2 | 실시간 모델 | `gemini-3.8-live` (실측: 토큰 발급 1.2s, 접속 1.6s, 첫 음성 0.94s, 한국어 정상). `gemini-2.5-flash-native-audio-latest`는 제약 토큰에서 오디오 거부(1007) → 사용 안 함 |
| D3 | 대화 목소리 | `Achird`(PoC 승인 목소리). 명상 낭독도 같은 목소리(TTS `gemini-3.8-flash-tts`) |
| D4 | 녹음 저장 | **음성 원본 저장 안 함**. 대화는 글(전사)만 저장 |
| D5 | 명상 길이 | 5분 또는 10분(대화 내용으로 AI가 고르고, 회원이 준비 화면에서 바꿀 수 있음) |
| D6 | 명상 문장 규칙 | Chatbank 가이드라인(`kccs_ai_script_web/backend/guideline/`, 라이선스 승인됨)에서 핵심 규칙을 **MB 쪽 프롬프트 모듈로 옮김**(소스 의존·임포트 없음) |
| D7 | 쉼(침묵) | 오디오에 침묵을 굽지 않고 구간 사이 쉼 초를 데이터로 보냄 → 앱이 타이머로 쉼. 파일 크기·생성 시간 절감 |
| D8 | 배경음 | 기존 `frontend/public/bgm/bgm-ambient.mp3` 낮은 볼륨(0.18) 고정 |
| D9 | 플래그 | 서버 `AI_MEDITATION_ENABLED`(기본 false), 앱 `VITE_AI_MEDITATION_ENABLED`(기본 false). dev만 켬 |
| D10 | 무료 횟수 | `AI_MEDITATION_FREE_SESSIONS=3`. **대화를 시작한 회차** 수로 셈(명상까지 안 가도 1회) |
| D11 | 대화 길이 상한 | 음성 대화 최대 6분(앱 타이머 + 토큰 만료). 4턴 이후 AI가 명상을 권함 |
| D12 | 금지어 | 화면·AI 응답: 점수·등급·스트레스·우울·진단·치료·위험·완치 금지. 서버는 기존 `agent_guard.sanitize` 재사용 |

## 4. API 계약 (정본 — BE·FE 동일)

접두사 `/api/v1/ai-meditation`. 모두 회원(client) 로그인 필수. 플래그 off면 **404** `{"detail":{"code":"AI_MEDITATION_DISABLED"}}`.

| 메서드 | 경로 | 요청 | 응답 |
|---|---|---|---|
| GET | `/status` | – | `{consented: bool, free_total: int, free_used: int, free_left: int}` |
| POST | `/consent` | `{agree: true}` | `{consented: true}` |
| POST | `/sessions` | `{mode: "voice"\|"text"}` | 201 `AiMedSession` (아래). 동의 없으면 403 `AI_MED_CONSENT_REQUIRED`, 무료 소진 402 `AI_MED_FREE_LIMIT` |
| POST | `/sessions/{id}/live-token` | – | `{token: str, model: str, ws_url: str, expires_at: iso, voice: str}` — voice 세션만, 세션당 최대 3회(재연결용) 초과 429 `AI_MED_TOKEN_LIMIT` |
| POST | `/sessions/{id}/utterances` | `{items: [{role: "user"\|"ai", text: str}]}` (음성 전사 묶음, 턴 끝마다) | `{stop: bool, crisis: bool}` — user 발화 감지 시 `stop=true, crisis=true`, 세션 `status=stopped_safety` |
| POST | `/sessions/{id}/messages` | `{text: str}` (글 대화, 1~500자) | `{reply: str, stop: bool, crisis: bool, suggest_meditation: bool}` |
| POST | `/sessions/{id}/plan` | `{minutes?: 5\|10}` | `AiMedSession` (status=`preparing`) — 명상 생성 태스크 시작. 대화 user 발화 0건이면 422 `AI_MED_EMPTY_TALK` |
| GET | `/sessions/{id}` | – | `AiMedSession` (구간 오디오는 presigned URL, 10분 유효) |
| POST | `/sessions/{id}/finish` | `{feeling?: str(≤40자)}` | `AiMedSession` (status=`done`) |

`AiMedSession`:
```json
{
  "id": "uuid", "mode": "voice|text",
  "status": "talking|preparing|ready|playing|done|stopped_safety|failed",
  "started_at": "iso", "turn_count": 0,
  "summary": {"tags": ["피곤한 하루", "어깨 긴장", "쉬고 싶은 마음"], "line": "오늘 이야기로 만든 명상", "technique": "body_scan|breath|loving_kindness|grounding"} | null,
  "plan": {"minutes": 10, "title": "어깨를 내려놓는 바디스캔"} | null,
  "segments": [{"index": 0, "text": "…", "pause_after_s": 6.0, "audio_url": "https://…|null", "duration_s": 12.3|null}],
  "segments_total": 24, "segments_ready": 7,
  "feeling": "가벼워요" | null
}
```
- 다른 회원의 세션 id → 404(존재 숨김).
- `status` 전이: `talking → preparing → ready → done`, 어느 단계든 `stopped_safety`/`failed` 가능. `playing`은 쓰지 않아도 됨(앱 상태).

### 임시 토큰(서버 → Google) — 실측된 REST 형태
`POST https://generativelanguage.googleapis.com/v1alpha/auth_tokens` 헤더 `x-goog-api-key: <GEMINI_API_KEY>`
```json
{"uses": 1, "expireTime": "<now+8m>", "newSessionExpireTime": "<now+1m>",
 "bidiGenerateContentSetup": {"model": "models/gemini-3.8-live",
   "generationConfig": {"responseModalities": ["AUDIO"],
     "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Achird"}}, "languageCode": "ko-KR"}},
   "systemInstruction": {"parts": [{"text": "<서버 시스템 지시>"}]},
   "outputAudioTranscription": {}, "inputAudioTranscription": {}}}
```
응답 `{"name": "auth_tokens/…"}` → `token`. 앱 접속 URL:
`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained?access_token=<token>` 후 첫 메시지 `{"setup":{"model":"models/gemini-3.8-live"}}` → `setupComplete`.
오디오: 보낼 때 `realtimeInput.audio {data: base64 PCM16 16kHz mono, mimeType: "audio/pcm;rate=16000"}`, 받는 것 `audio/pcm;rate=24000`. `serverContent.interrupted` 오면 재생 큐 즉시 비움.

## 5. 데이터

새 표 `ai_meditation_sessions` (Alembic `a338aimed0001`, down=`a337temp0001`):
`id uuid pk, user_id fk users ondelete cascade (index), mode str(8), status str(20), turn_count int, live_token_count int, transcript jsonb [{role,text,at}], summary jsonb null, plan jsonb null, segments jsonb [] , error str null, feeling str(40) null, started_at, finished_at null, created_at, updated_at`.
- 오디오 S3 키: `ai-meditation/{user_id}/{session_id}/{index}.mp3`
- 회원 탈퇴 시 cascade 삭제(오디오 객체는 기존 삭제 스윕 범위 밖 — 시험판 한계로 summary에 기록).

## 6. 화면 규칙 (시안 `designs/ai-meditation/` 정본)

- 390×844 기준 모바일 우선, 데스크톱은 가운데 폰 폭(최대 440px) 컬럼.
- 물결: `waves.js`의 **ripple** 변형을 TS로 이식. 평소 미세 호흡, 소리 크기에 따라 동심원 확대(내가 말할 때 민트 `#01F0C8`, AI 말할 때 라벤더 `#B373EF`), 명상 준비·마침은 6초 호흡, 진행은 calm.
- 음량 원천: 내 목소리 = 마이크 AnalyserNode, AI 목소리 = 재생 AnalyserNode, 명상 = 낭독 `<audio>` AnalyserNode.
- `prefers-reduced-motion`이면 물결 정지(정적 원).
- 배경: `public/images/background1/5/8.webp` + 어두운 스크림(시안 값).
- 글자: Pretendard, 본문 대비 `#BDB3C8` 이상, 터치 44px.

## 7. 수용 기준 (요약 — 상세는 verify.md)

- AC1 플래그 off: API 404, 앱 메뉴·라우트 안 보임.
- AC2 동의·무료 3회 규칙이 서버에서 강제된다.
- AC3 음성: 마이크 허용 → AI가 먼저 인사(AI 고지 포함) → 말하면 AI가 멈추고 듣는다 → 전사가 서버에 저장된다.
- AC4 글 대화로 같은 흐름 완주 가능.
- AC5 위기 문장 입력 시 대화 종료 + 109 안내, 이후 같은 세션 재사용 불가.
- AC6 명상 준비 → 첫 구간 30초 안에 재생 시작, 끝까지 재생, 마침 화면 한마디 저장.
- AC7 다른 회원 세션 접근 404, API 키·토큰이 로그·응답(토큰 발급 API 외)에 안 나온다.
- AC8 시안과 화면 일치(7화면 캡처 비교), 390px에서 넘침 0.
