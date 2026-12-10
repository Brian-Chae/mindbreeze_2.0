# SDD-338 — Verify (구현 전 QA 체크리스트)

테스트 ID 접두사 `QA338-`. BE는 pytest, FE는 vitest, 통합은 Supervisor Playwright.

## 서버 (pytest, 외부 호출 모킹)
| ID | 시나리오 | 기대 |
|---|---|---|
| QA338-01 | 플래그 off로 모든 엔드포인트 호출 | 404 `AI_MEDITATION_DISABLED` |
| QA338-02 | 동의 전 `POST /sessions` | 403 `AI_MED_CONSENT_REQUIRED` |
| QA338-03 | 동의 후 `/status` | consented true, free_left 3 |
| QA338-04 | 세션 3개 만든 뒤 4번째 | 402 `AI_MED_FREE_LIMIT`, `/status` free_left 0 |
| QA338-05 | 상담사 역할로 호출 | 403 |
| QA338-06 | 다른 회원 세션 id로 GET/plan/utterances/live-token | 404 |
| QA338-07 | live-token 요청 바디 | `uses=1`, model `models/gemini-3.8-live`, voice Achird, systemInstruction에 "AI"·"109" 포함, 응답에 API 키 없음 |
| QA338-08 | live-token 4번째 | 429 `AI_MED_TOKEN_LIMIT` |
| QA338-09 | text 세션에 live-token | 409 `AI_MED_MODE_MISMATCH` |
| QA338-10 | utterances에 위기 문장(user) | `stop=true,crisis=true`, status `stopped_safety`; 이후 messages/plan 409 `AI_MED_SESSION_CLOSED` |
| QA338-11 | utterances 일반 | transcript 누적, turn_count 증가, ai 역할 문장은 감지 대상 아님 |
| QA338-12 | messages 일반 | reply 비어 있지 않음, 금지어 제거, transcript user/ai 2건 추가, 4턴 이후 `suggest_meditation=true` |
| QA338-13 | messages LLM 실패 | 503 `AI_MED_LLM_UNAVAILABLE`, transcript에 user만 남지 않음(롤백) |
| QA338-14 | plan — user 발화 0건 | 422 `AI_MED_EMPTY_TALK` |
| QA338-15 | plan 정상 | status preparing, summary.tags 1~3개, plan.minutes ∈ {5,10}, 태스크 enqueue 1회 |
| QA338-16 | 태스크: 문장 JSON → 구간 TTS(모킹) | segments_total=N, 구간마다 S3 키 업로드, 모두 끝나면 ready |
| QA338-17 | 태스크: TTS 1구간 실패 1회 재시도 후 성공 / 2회 실패 | 성공 시 ready / 실패 시 failed + error 코드 |
| QA338-18 | GET 세션 | 준비된 구간만 audio_url(presigned) 있음 |
| QA338-19 | finish feeling 41자 | 422 / 40자 이내 → done |
| QA338-20 | 로그 캡처 | 어느 로그에도 API 키·토큰 값이 없음 |
| QA338-21 | alembic upgrade → downgrade → upgrade | 성공 |

## 앱 (vitest)
| ID | 시나리오 | 기대 |
|---|---|---|
| QA338-31 | 플래그 off | `/app/ai` 라우트·홈 카드 없음 |
| QA338-32 | waves: 레벨 0 vs 0.8 | 진폭 차이, reduced-motion이면 rAF 미사용 |
| QA338-33 | live-client: setupComplete → ready, audio chunk → 재생 큐, interrupted → 큐 비움, turnComplete → 전사 콜백 1회 |
| QA338-34 | 단계 전이: start→consent→voice→preparing→playing→done |
| QA338-35 | 402 → 무료 소진 안내, 403 consent → 동의 시트, crisis → 109 안내 화면 |
| QA338-36 | 마이크 거부 → 글 대화로 안내 |
| QA338-37 | 재생기: 구간 순차 + pause_after_s 대기, 미준비 구간 대기 |

## 통합 (Supervisor)
| ID | 시나리오 | 기대 |
|---|---|---|
| QA338-41 | 390×844 Playwright 7화면 | 가로 넘침 0, 시안 캡처와 구성 일치 |
| QA338-42 | 실제 Gemini 글 대화 4턴 → plan → 명상 | 첫 구간 30초 안 ready, 금지어 0, 해요체 |
| QA338-43 | 실제 임시 토큰 발급 → 브라우저 WebSocket setupComplete | 성공 |
| QA338-44 | 금지어 grep(신규 FE 문자열) | 0건 |
