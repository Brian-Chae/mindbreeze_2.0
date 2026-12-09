# fix-aim-integration-1209 — 통합 검증 체크리스트 (구현 전 작성)

## 대상
`fix-aim-situation-flow`(기반) + `fix-aim-situation-content` + `fix-aim-voice-consistency` 를 merge 로 합친다.

## 확인된 통합 문제 (구현 전)
- `backend/tests/test_ai_meditation_situation.py` 가 두 브랜치에서 각각 신규 생성(add/add).
- 값 불일치: 대화·plan 은 `sitting`, 콘텐츠 규칙 표는 `seated`. 그대로 합치면 plan 의 `sitting` 이 규칙 없는 값으로 취급된다.
- `SITUATIONS` 이름이 두 곳에 따로 정의된다(prompts: 튜플, situation: 규칙 dict).

## 결정
- 값은 `sitting` 으로 통일(`seated` 는 콘텐츠 브랜치의 규칙 표·테스트에서만 쓰여 사용처가 더 적다).
- 허용값 정의는 `ai_meditation_situation.py` 한 곳. 프롬프트 모듈은 그것을 참조한다.

## 체크리스트
| # | 시나리오 | 기대 |
|---|---|---|
| I1 | 병합 후 충돌 표시 | `<<<<<<<` 0건 |
| I2 | 두 상황 테스트 | `_situation_flow.py`·`_situation_content.py` 로 둘 다 보존, 건수 유실 없음 |
| I3 | 값 단일 정의 | `unknown` 을 뺀 모든 허용값에 콘텐츠 규칙이 1:1, `seated` 잔존 0 |
| I4 | plan.situation=sitting | 생성 시스템 프롬프트에 앉음 규칙 포함 |
| I5 | unknown / 키 없음 | 시스템 프롬프트가 `SCRIPT_SYSTEM` 그대로(눈 감기 필수 지시 없음), 후처리 없음 |
| I6 | 끝까지 전달 | plan API(driving) → 저장 → 태스크 실행 → 프롬프트에 운전 규칙 → 저장 구간에 "눈을 감" 0건 |
| I7 | 길이 바꿔 재계획 | 새 gen 의 plan.situation 이 driving 유지 (계획 LLM 이 다른 값·누락·실패여도) |
| I8 | 첫 계획이 unknown 이었던 재계획 | 새로 알아낸 값을 쓴다. 이미 알아낸 값은 바꾸지 않는다(대화 종료 뒤에는 발화가 추가되지 않음 — 구현 중 `_require_talking` 확인 후 문구 정정) |
| I9 | tts_style | 낭독 톤 문구만 담고 자세·눈·상황 지시 없음. 상황 규칙은 문장 프롬프트에만 |
| I10 | 준비 화면 문구 | 자세 무관 문구 |
| I11 | 회귀 | `pytest tests/test_ai_meditation*.py`, `vitest run ai-meditation`, `tsc --noEmit -p tsconfig.app.json`, 가능하면 backend 전체 |

## dev 재확인 (배포 후, 실제 모델 — 이 카드에서는 하지 않음)
1. "운전 중" 이라고 말하고 5분 생성 → 눈 감기 0건, 도로 시선·정차 안내. 10분으로 다시 만들어도 같은 상황.
2. 상황을 말하지 않고 생성 → 기존 명상.
3. 10분 명상 청취: 처음·중간·끝 같은 목소리·음량, 영어 지시문 미낭독.
