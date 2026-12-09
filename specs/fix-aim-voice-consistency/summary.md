# [FIX] AI 명상 음성 톤 일관성 — summary

## 원인
- 확정(구조): 구간마다 TTS 를 따로 호출(`ai_meditation_task.py` `run_generation`, 10분 26~34회).
- 확정(코드) / 인과는 추정: 스타일 문구에 화자 고정 지시가 없었다(`ai_meditation_prompts.py` `TTS_STYLE`).
- 확정(코드) / 편차 크기는 미측정: 구간별 음량 맞춤이 없었다.
- 배제: 재시도·폴백의 목소리/모델 변경, 구간별 설정 차이, 앱 재생 속도·음량.

## KCCS 에서 고친 방법 (읽기만 함)
- `kccs_ai_script_web` `9f10428`(#53): 블록별 합성에서 Gacrux(여성)가 32블록 중 8개가 125Hz 미만(남성 음역).
  `build_style` 앞에 `Same consistent mature {gender} voice throughout, ` 추가 → 0/12.
- KCCS 는 그 외에 블록 앞뒤 무음 trim, 최종본 -16 LUFS 마스터링(한 파일로 병합)을 한다.

## 수정
- `ai_meditation_prompts.tts_style(voice)`: KCCS 형식의 화자 고정 접두어. Achird → male. 모든 구간 동일.
- `ai_meditation_task.normalize_loudness`: 발화부 RMS 를 -21dBFS 로(±12dB, 피크 -1dBFS). numpy 사용, 새 의존성 없음.

## 테스트
- 신규 `tests/test_ai_meditation_voice_consistency.py` — 구현 전 실패 확인 후 통과.
- `pytest tests/test_ai_meditation*.py` → 476 passed.
- 독립 확인(ffmpeg volumedetect): -33.1 / -27.1 / -15.1 dB 입력 → -21.1 / -21.0 / -21.0 dB.
- 이 확인에서 길이 미기재(0xFFFFFFFF) 스트리밍 WAV 저장 실패를 발견해 수정(V7b).

## 안 한 것과 이유
| 항목 | 이유 |
|---|---|
| 구간 묶어 합성 | 구간별 쉼(D7)·자막·순차 재생이 구간 단위. 묶으면 무음 위치로 다시 잘라야 해 어긋날 위험 |
| 앞 문장을 컨텍스트로 전달 | `speech_metadata` 에 해당 자리 확인 못 함. 본문에 넣으면 소리로 읽힘 |
| seed/temperature 고정 | TTS Interactions API 지원 여부 확인 못 함. 미지원이면 생성 전체가 실패할 수 있음 |
| ffmpeg loudnorm | 짧은 구간·긴 무음에서 부정확(KCCS 실측: 단일 패스가 목표를 벗어남) |
| 경계 페이드 | 구간이 별도 파일이고 사이에 쉼이 있음. 클릭음 제보·근거 없음 |
| 무음 trim | 톤 문제와 무관, 전체 길이 계산에 영향 |

## 확인 못 한 것
- 실제 TTS 호출(키 사용 금지): 목소리 일치 여부, 접두어 미낭독, 실제 음량 분포(-21dBFS 가 배경음과 맞는지).
- KCCS 실측은 여성 목소리(Gacrux) 기준. 남성(Achird)에서의 효과는 미검증.
- 이미 만들어진 명상(다시 듣기)은 옛 음원 그대로다.
- 음성 대화(Live 모델)와 낭독(TTS 모델)은 목소리 이름이 같아도 모델이 달라 톤이 다를 수 있음 — 이번 범위 밖.

## dev 재확인
1. 10분 명상을 새로 생성해 처음·중간·끝이 같은 사람으로 들리는지 청취.
2. 구간 경계의 음량 차이와 배경음 대비 낭독 크기 확인.
3. 영어 지시문이 읽히지 않는지 확인.
