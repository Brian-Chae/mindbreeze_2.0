# fix-aim-situation-content — 요약

## 결과
- `plan["situation"]`(7종)이 있으면 상황 규칙을 프롬프트에 넣고, 생성 문장을 검사해 충돌 시 재생성 1회 → 문장 제거·안전 문장 대체.
- 값이 없으면 기존과 동일. **값을 채우는 `fix/aim-situation-flow` 가 합쳐지기 전에는 상황별 생성이 켜지지 않는다.**
- 준비 화면의 "앉거나 누워" 문구는 상황과 무관한 문장으로 바꿨다(상황 값과 상관없이 적용).

## 파일
- `backend/app/services/ai_meditation_situation.py` (신규): 규칙 표, 탐지·보정 순수 함수
- `backend/app/services/ai_meditation_prompts.py`: `build_script_system`, 사용자 프롬프트의 "지금 하는 일"
- `backend/app/tasks/ai_meditation_task.py`: `generate_segments`
- `frontend/src/pages/client/ai-meditation/screens-meditation.tsx`: 준비 화면 문구
- `backend/tests/test_ai_meditation_situation.py` (신규)

## 병합 시 확인 (감독)
- 계획 단계에서 `plan["situation"]` 을 저장해야 한다. 현재 `build_plan` 은 `minutes`·`title` 만 남긴다.
- 길이 변경 재생성(`make_plan`)에서도 `situation` 이 유지돼야 한다.

## 테스트
- 백엔드 `pytest tests/test_ai_meditation_*.py`: 587 통과 (기존 462)
- 프런트 `vitest run ai-meditation`: 556 통과, `tsc -p tsconfig.app.json` 통과

## 한계
- 금지어는 정규식 사전이라 돌려 말한 표현("눈을 쉬게 해요" 등)은 못 잡는다.
- 앉음·누움에서는 "운전"·"걸음"이 든 문장이 하루 회상이어도 제거된다.
- 실제 모델 생성·음성 청취, 화면 눈 확인은 하지 않았다.
- 30분 길이는 지원하지 않는다(5·10분만).
