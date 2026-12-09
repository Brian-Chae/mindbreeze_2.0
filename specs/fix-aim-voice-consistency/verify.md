# [FIX] AI 명상 음성 톤 일관성 — verify (구현 전 작성)

## 제보
"명상 음성이 계속 톤이 바뀌면서 사람이 바뀐 것 같은 느낌" (KCCS 에서도 같은 현상을 고친 적 있음)

## 원인분석

| # | 원인 | 판정 | 근거 |
|---|---|---|---|
| 1 | 구간마다 TTS 를 따로 호출한다(10분 = 26~34회, 동시 4) | 확정(구조) | `backend/app/tasks/ai_meditation_task.py:345-346` |
| 2 | 스타일 문구에 화자 고정 지시(성별·동일 목소리)가 없다 | 확정(코드) / 이것이 흔들림을 만든다는 것은 추정(KCCS 실측 유추) | `backend/app/services/ai_meditation_prompts.py:167`, KCCS `9f10428` |
| 3 | 구간별 음량 맞춤이 없다(WAV→MP3 변환만) | 확정(코드) / 실제 음량 편차 크기는 미측정 | `ai_meditation_task.py:127-140, 233-238` |

### 배제
- 재시도·폴백 때 다른 목소리/모델: 없음. 같은 바디로 재호출(`ai_meditation_task.py:224-226`), ffmpeg 실패 폴백은 같은 음원의 WAV.
- 구간마다 스타일·설정 변동: 없음. `tts_request_body` 는 본문만 다르다(`:151-169`).
- temperature/seed 의 호출 간 차이: 애초에 보내지 않는다.
- 앱 재생 속도·음량 변동: 재생기는 구간별 속도·음량을 바꾸지 않는다(`frontend/src/lib/ai-meditation/player.ts`).

### KCCS 가 고친 방법
`9f10428` — 같은 모델·API(Interactions, `speech_metadata.style`)에서 블록별 합성 시 음색이 다른 성별 음역으로 흔들림
(Gacrux 블록 32개 중 8개가 125Hz 미만). 스타일 앞에 `Same consistent mature {gender} voice throughout, ` 를 붙여 0/12.

## 수정 범위
1. 스타일 문구에 KCCS 와 같은 형식의 화자 고정 접두어(설정 목소리의 성별에서 결정, 모르는 이름이면 성별 생략).
2. 구간 WAV 의 발화부 RMS 를 고정 목표로 맞춘다(numpy, ffmpeg 추가 필요 없음). 피크 상한·게인 상한 적용.

## 체크리스트

| ID | 시나리오 | 기대 |
|---|---|---|
| V1 | 기본 목소리(Achird)의 TTS 바디 | style 이 `Same consistent mature male voice throughout, ` 로 시작, 기존 문구 유지 |
| V2 | 여성 목소리 설정 / 목록에 없는 이름 | female / 성별 단어 없이 `Same consistent voice throughout, ` |
| V3 | 서로 다른 문장 2건의 바디 | 본문 text 를 뺀 모델·voice·style 이 완전히 동일 |
| V4 | 지시문 낭독 방지 | 본문 text 는 문장만 |
| V5 | 작은 음원·큰 음원(10dB 이상 차) 정규화 | 발화부 RMS 차 0.5dB 이내 |
| V6 | 앞뒤 무음 길이만 다른 음원 | 같은 게인(무음은 측정에서 제외), 길이 불변 |
| V7 | 무음·빈 음원·16bit 아님·깨진 WAV | 원본 그대로, 예외 없음 |
| V8 | 피크가 큰 음원 증폭 / 아주 작은 음원 | 피크 -1dBFS 이내 / 게인 +12dB 이내 |
| V9 | 태스크 `synthesize_and_upload` | 업로드되는 음원이 정규화된 것, duration_s 불변 |
| V10 | 회귀 | `pytest tests/test_ai_meditation*.py` 전부 통과 |

## dev 재확인(실제 TTS 필요 — 로컬에서 확인 불가)
- D1 10분 명상 생성 → 처음·중간·끝 청취: 같은 사람으로 들리는지.
- D2 구간 경계의 음량 차이, 배경음 대비 낭독 크기가 적당한지.
- D3 지시문("Same consistent …")이 소리로 읽히지 않는지.
