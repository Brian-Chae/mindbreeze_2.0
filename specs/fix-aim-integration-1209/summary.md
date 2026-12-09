# fix-aim-integration-1209 — 통합 결과

## 병합
- `fix-aim-situation-flow`(기반) ← `fix-aim-situation-content` ← `fix-aim-voice-consistency` (merge, rebase 없음)
- 충돌 1건: `test_ai_meditation_situation.py`(add/add) → `_situation_flow.py`·`_situation_content.py` 로 분리 보존.
  병합 커밋에서 `_flow.py` 가 한 번 빈 파일로 들어가 바로 다음 커밋에서 원본(3dfa0cd6)으로 복구했다.
- `ai_meditation_prompts.py`·`ai_meditation_task.py` 는 자동 병합. 충돌 표시 0건.

## develop 변화 (작업 중 확인)
- 음성 카드가 PR #364 로 `origin/develop`(57089825)에 먼저 머지됐다. 같은 커밋이며 `git merge-tree` 상 이 브랜치와 충돌 없음.
- 따라서 이 PR 의 실질 변경은 상황 파악·콘텐츠·초반 질문이다.

## 통합하며 고친 것
- **값 통일**: `seated` → `sitting`. 허용값 정의는 `ai_meditation_situation.py` 한 곳(`SITUATION_VALUES`)이고 계획 프롬프트·검증이 참조한다.
- **재계획 시 상황 유실**: 길이 변경·재시도에서 계획 LLM 이 실패하거나 다른 값을 주면 `driving` 이 사라졌다. 이미 알아낸 값은 유지한다.
- **12/9 추가 결정**: 대화 초반에 ① 눈 감고 편하게 혼자 있을 수 있는지 ② 몇 분을 원하는지 묻는다. ①이 "아니요"뿐이면 상황을 한 번 더 묻는다. transit·working 의 눈 뜬 명상은 변경 없음.
- `tts_style` 은 낭독 톤만, 상황 규칙은 문장 프롬프트에만 있어 충돌 없음.
- 준비 화면 문구는 자세와 무관한 문장임을 확인.

## 테스트
- `pytest tests/test_ai_meditation*.py` → 635 passed
- `vitest run ai-meditation` → 556 passed (12 파일)
- `tsc --noEmit -p tsconfig.app.json` → 통과
- backend 전체: 6465 passed, 696 skipped, 2 failed (65분). 실패 2건은 `origin/develop`(57089825) 사본에서도 같게 재현되는 선재 실패
  - `test_guest_entry_live_pg` — 로컬 Redis(6379) 없음
  - `test_real_pdf_metric_pages` — WeasyPrint 경로가 잡히면 "4페이지 초과" 422(단독 실행 시에는 skip)
- Python 은 메인 체크아웃의 `backend/venv` 를 실행에만 사용(이 워크트리에는 venv 없음).

## SDD-345 가 풀어야 할 제약 (길이 최대 60분)
- 대화 프롬프트 "길이는 한 번에 5분 또는 10분", 초반 질문의 "지금은 5분이나 10분으로" 안내
- 맞춤 도출 질문·`SHAPE_ASK_EXAMPLE`·`_phase_note` 의 "5분/10분" 선택지
- `PLAN_SYSTEM` 의 `minutes` 5·10, `build_plan`·`extract_minutes`·`schemas/ai_meditation.py` 의 5·10 제한
- `script_user_prompt` 의 구간 수(5·10분 기준), `SCRIPT_SYSTEM` 길이 지시, `max_tokens=8192`, 구간별 TTS 호출 수
- 상황 후처리의 대체 문장이 2~3개뿐이라 긴 분량에서 반복될 수 있음

## 남은 위험
- "눈 감기 안 됨"만 답하고 상황을 끝내 말하지 않으면 `unknown` → 기존(앉음) 명상이 나온다. 눈 뜬 명상으로 보장되지 않는다.
- 첫 계획에서 LLM 이 실패하면 운전 중이어도 `unknown`.
- 첫 계획이 상황을 잘못 읽으면 길이를 바꿔 다시 만들어도 같은 값이 유지된다.
- 초반 두 질문은 프롬프트 지시뿐이다. 모델이 안 묻거나 두 번 물을 수 있다. 길이를 못 알아들으면 제안 전 도출 질문에서 5·10분을 다시 물을 수 있다.
- 충돌 검사는 정규식 사전이라 돌려 말한 표현은 못 잡는다.

## 확인 못 한 것
- 실제 대화·생성·TTS 모델 호출, 음성 청취, 화면 눈 확인.
