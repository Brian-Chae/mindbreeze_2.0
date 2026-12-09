# [FIX] AI 명상 마이크 실패 안내·재시도 — verify (구현 전)

## 원인분석 (경로: frontend/src)
확정(코드로 확인):
- `lib/ai-meditation/mic-capture.ts:50-55` — DOMException `name`을 버리고 `denied`/`failed` 2종으로 축약, 로그 없음.
- `pages/client/ai-meditation/ai-meditation-page.tsx:155-161` — 열기 실패 시 글 세션 자동 생성(무료 1회 차감, 음성 재시도 불가). `:192`, `:226`도 같음.
- `lib/ai-meditation/live-client.ts:323-328` — `mic.start` 예외를 버림.
- `pages/client/ai-meditation/screens-talk.tsx:19,43` — `failReason`을 보지 않아 마이크 실패도 "연결이 끊겼어요".

추정(이번 범위 아님): 제보 현상의 직접 원인(권한·장치·무음)은 미확정. 이번 수정은 원인을 가릴 수 있게 만든다.

## 체크리스트
| ID | 확인 내용 | 방법 |
|---|---|---|
| V1 | `MicError`가 DOMException name을 보존하고 권한 차단·장치 없음·점유·미지원·기타를 구분 | unit |
| V2 | 열기 실패 시 `[aim] {event:'mic', stage:'open', name}`만 기록(라벨·ID·예외 전문 없음) | unit |
| V3 | 시작 실패 시 `stage:'start'` 기록 | unit |
| V4 | 열기 실패 → 시작 화면 유지, 세션 생성 0회, 사유별 안내 + [다시 시도]·[글로 하기] | page |
| V5 | [다시 시도] → 새 MicCapture·PcmPlayer, 이전 것 해제, 성공하면 음성 세션 1회 | page |
| V6 | [글로 하기] → 그때만 글 세션 1회 | page |
| V7 | 동의 시트를 거친 최초 경로도 V4와 같음 | page |
| V8 | 권한 대기 중 화면을 벗어나면 뒤늦게 허용돼도 세션을 만들지 않음 | page |
| V9 | 대화 중 `failReason==='mic'`이면 상태 라벨·안내가 마이크 문구, 그 외는 기존 문구 | page |
| V10 | 기존 AI 명상 테스트·타입 검사·빌드 통과 | 명령 |

## 범위 밖
입력 장치 선택, 무음 감지, 권한 대기 안내, 연결 타임아웃, 백엔드 변경.

## 바뀌는 기존 동작
QA338-36 "마이크 거부 → 글 세션 자동 생성"은 V4로 대체(테스트 갱신).
