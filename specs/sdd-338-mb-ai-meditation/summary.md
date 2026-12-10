# SDD-338 — Summary

## 구현 결과
- 백엔드: `/api/v1/ai-meditation` (status·consent·sessions·live-token·utterances·messages·plan·GET·finish), 표 `ai_meditation_sessions`(Alembic `a338aimed0001`), 명상 생성 Celery 태스크(문장 JSON → 구간 TTS 4병렬 → MP3 → S3, 구간마다 커밋). 기능 스위치 `AI_MEDITATION_ENABLED`(dev 배포 시 true 보장).
- 앱: `/app/ai` 단일 라우트 7화면(시작·동의·음성·글·준비·진행·마침 + 위기·무료 소진·오류), 3안 ripple 물결(`waves.ts`), Gemini Live 원시 WebSocket 음성 대화, 구간 순차 재생기 + BGM, 회원 홈 진입 카드. `VITE_AI_MEDITATION_ENABLED`(운영 빌드는 false 고정).
- 워커 2명(Claude sonnet, BE/FE 분리) 구현 → Supervisor 통합·재검증.

## 통합 중 발견·수정
1. **TTS 가 지시문까지 낭독** — `generateContent` 본문 앞 스타일 문구가 소리로 나옴(받아쓰기로 확인, 1구간 12.9s). Interactions API + `annotations[speech_metadata].style` 로 분리(Chatbank 와 동일) → 같은 문장 4.8s, 지시문 미낭독.
2. **음성→글 전환 시 새 세션** — 무료 횟수 이중 차감. 같은 세션에서 글로 이어가도록 수정, 서버는 음성 전사를 맥락으로 사용(QA338-12b 추가).

## 테스트
| 구분 | 결과 |
|---|---|
| pytest 신규 | 35 passed |
| pytest 회귀(alembic·agent·config·ai_meditation) | 366 passed, 5 skipped |
| vitest 신규 | 46 passed |
| tsc -b / eslint(신규 파일) / vite build | 통과 |
| alembic upgrade (로컬 PG 임시 DB) | 통과 |
| 실 Gemini 통합 | live-token 0.52s, WS setupComplete·AI 첫인사 0.56s / 글 대화 0.6~1.0s / plan 0.8~1.0s / 5분 명상 생성 30.5s(18구간, 전체 5:17) |
| 브라우저(Chrome, 390px) 실서버 흐름 | 로그인 → 홈 카드 → 시작 → 음성(AI 첫인사 자막) → 글로 전환 → 4턴 → 명상 카드 → 준비 → 재생(0:07→0:40 진행, 자막 갱신). 가로 넘침 0 |

## 남은 것
- 실기기(https·앱 WebView) 마이크 음성 대화 — dev 배포 후 확인.
- 대화 4턴 전에는 글 화면에서 명상으로 넘어갈 버튼이 없음(설계대로) — 사용 후 판단.
- 생성 길이 편차(LLM), 억양 단조 등 PoC 잔여 품질은 다음 단계(코치 목소리)와 함께.
