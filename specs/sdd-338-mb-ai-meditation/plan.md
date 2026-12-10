# SDD-338 — Plan

정본 계약: `spec.md` §4. 워커 2명 병렬(BE / FE), 파일 소유 범위 분리. 커밋·푸시·배포는 Supervisor.

## BE (워커 A) — 소유: `backend/**`, `.github/workflows/deploy-dev.yml`(env 줄 추가만)

| T | 내용 | 파일 |
|---|---|---|
| B1 | 설정: `ai_meditation_enabled=False`, `ai_meditation_free_sessions=3`, `ai_meditation_live_model="gemini-3.8-live"`, `ai_meditation_tts_model="gemini-3.8-flash-tts"`, `ai_meditation_voice="Achird"`, `ai_meditation_text_model`(기본 `agent_llm_model`) | `app/config.py` |
| B2 | 모델 + Alembic `a338aimed0001`(down `a337temp0001`) | `app/models/ai_meditation.py`, `models/__init__.py`, `alembic/versions/a338aimed0001_sdd338_ai_meditation.py` |
| B3 | 프롬프트 모듈: 대화 시스템 지시(v2 톤: 해요체·1~2문장·맞장구+질문 1개·첫 마디 AI 고지·4턴 뒤 명상 권유·조언/진단/숫자 금지·위기 시 109 안내), 요약·계획 프롬프트, 명상 문장 프롬프트(Chatbank 가이드라인 핵심 규칙 이식: 도입-호흡 안정-본 기법-돌아오기 구조, 구간당 1~3문장, 쉼 초, 명령형 대신 권유형, 몸 감각 구체어, 판단어 금지) | `app/services/ai_meditation_prompts.py` |
| B4 | 서비스: 상태/동의/무료횟수, 세션 생성, 임시 토큰 발급(httpx, spec §4 형태, 키 로그 금지), 전사 저장+위기 감지(`agent_risk.detect`), 글 대화 응답(Gemini 텍스트 httpx, `agent_guard.sanitize`), 계획 생성 | `app/services/ai_meditation_service.py` |
| B5 | 명상 생성 Celery 태스크: 문장 JSON 생성 → 구간 TTS(동시 4) → WAV→MP3(ffmpeg, 없으면 WAV 그대로) → S3 업로드(`storage_service.upload_bytes`) → segments 갱신(구간 준비될 때마다 커밋) → `ready`. 실패 시 `failed` + error 코드 | `app/tasks/ai_meditation_task.py`, celery include 등록 |
| B6 | 라우터 `/api/v1/ai-meditation` + 스키마 | `app/api/v1/ai_meditation.py`, `app/schemas/ai_meditation.py`, `app/api/v1/__init__.py` |
| B7 | 테스트(외부 호출 전부 모킹): 플래그 404, 동의 403, 무료 402, 토큰 3회 429, 타인 404, 위기 stop, 글 대화, 계획 422, 태스크 구간 저장, 토큰 요청 바디 형태, 키 미노출 | `tests/test_ai_meditation_338.py` |
| B8 | deploy-dev: `.env.dev`에 `AI_MEDITATION_ENABLED=true` 보장(기존 4.5 블록 패턴) | workflow |

## FE (워커 B) — 소유: `frontend/src/pages/client/ai-meditation/**`, `frontend/src/lib/ai-meditation/**`, `frontend/src/lib/api/ai-meditation.ts`, `frontend/src/App.tsx`(라우트 1줄), 회원 홈 진입 카드 1곳, `frontend/.env.example`, deploy-dev `VITE_AI_MEDITATION_ENABLED=true` 1줄, `ios/App/App/Info.plist` 마이크 문구

| T | 내용 |
|---|---|
| F1 | `lib/ai-meditation/waves.ts` — 시안 `waves.js` ripple 이식(클래스, `mount(canvas, opts)`, `setSource(fn)`, `setMode`, `destroy`, reduced-motion) |
| F2 | `lib/ai-meditation/live-client.ts` — WebSocket 접속, setup, 마이크 AudioWorklet(16k PCM16 다운샘플), 24k 재생 큐, `interrupted` 시 큐 비움, 입·출력 전사 이벤트, 턴 끝마다 콜백, 입·출력 AnalyserNode 레벨, close/error 처리 |
| F3 | `lib/api/ai-meditation.ts` — spec §4 타입·호출 |
| F4 | 페이지 `/app/ai` 단일 라우트, 내부 단계 상태기계: start → (consent sheet) → voice/text → preparing → playing → done / crisis / limit. 시안 7화면 마크업·CSS 이식 |
| F5 | 명상 재생기: 구간 오디오 순차 재생 + `pause_after_s` 쉼 + BGM 0.18, 아직 준비 안 된 구간은 대기 표시, 경과/전체 시간 |
| F6 | 홈 진입 카드("오늘 하루, AI와 이야기해 볼까요?") — 플래그 on일 때만 |
| F7 | vitest: waves 레벨 매핑·reduced-motion, live-client 메시지 파싱(가짜 WebSocket), 단계 전이, API 오류 코드 → 화면 |

## Supervisor 통합
1. 두 워커 종료 후 `git status` 소유 범위 확인
2. backend pytest(신규 + 회귀), alembic upgrade/downgrade 임시 DB
3. frontend tsc·lint·vitest·build
4. 계약 grep 대조(BE 응답 키 ↔ FE 타입)
5. 로컬 실서버(uvicorn+vite) + Playwright 390px 7화면 캡처 → 시안 비교, 실제 Gemini로 글 대화·명상 생성 1회
6. 커밋 → 대표에게 dev 배포 승인 요청
