# SDD-341 Plan

## 백엔드
- `ai_meditation_prompts.py`: 대화 방식 문구 개정(친근·질문 줄이기·"오늘 컨디션→바라는 쉼→길이" 흐름), 제안 문장에 길이 포함 변형(`NUDGE_LINES_WITH_MINUTES`), 음성 전환 규칙에 "먼저 시작을 청하면 제안 없이 전환" 추가, plan 프롬프트에 사용자가 말한 길이·바라는 쉼 반영 규칙.
- `ai_meditation_service.py`:
  - `extract_minutes(user_texts)`: 회원 발화에서 5/10분 추출(숫자·한글 수사·짧게/길게). 최신 언급 우선.
  - `is_direct_start_request(text)`: 제안 없이도 분명한 시작 요청 판정(낱말 단위, 공용 표 고정).
  - `shape_state(...)`: 첫 제안 직전 1회 "도출 질문"(`ask=shape`) 단계. 질문 후 다음 회원 답에서 바로 제안.
  - `_phase_note` 에 도출 질문 안내·질문 없는 턴 안내 추가. 질문 연속은 서버가 후처리(제안·도출 턴 제외).
  - `nudge_line` 이 길이를 알면 길이 포함 문장 사용. `make_plan` 이 minutes 미지정 시 `extract_minutes` 사용.
  - `send_message`: 직접 시작 요청 → 즉시 `start_meditation`.
## 프런트
- `flow.ts`: `isDirectStartRequest`(BE 동일). 
- `live-client.ts`: 도구 호출·전사 판정이 제안 없이도 직접 시작 요청이면 수락.
- `use-live-voice.ts`: `suggest` = (AI 제안 턴이 끝났고 AI 재생이 끝난 상태) || 6분 초과. 회원이 다른 말을 하면 닫힘.
## 테스트
- BE: pytest 신규 `test_ai_meditation_341.py`(추출·직접 시작·도출 흐름·질문 억제·plan minutes), 기존 379건 유지.
- FE: vitest 신규(직접 시작 차등·음성 버튼 타이밍), 기존 AI 명상 테스트 갱신.
- 공용 표: `start-request-cases.json`.
