# SDD-347 Verify (구현 전 QA 체크리스트)

> 구현 전 작성. 사후 수정 금지(결과는 summary.md 에 기록). **개정 2026-12-09(대표님 결정: 웹 하강 대신 수동 재시도)** — A13 정정, A14·A15·C5 변경(기준 완화 없음, 사유는 summary).

## A. 자동 테스트 (이 환경에서 실행)
| ID | 대상 | 케이스(가짜 BLE 이벤트 순서) | 기대 |
|---|---|---|---|
| A1 | shouldStartNative | iOS·ID 없음·미래치 (start-before-band) | false |
| A2 | shouldStartNative | iOS·bandConnected / knownDeviceId / latched (band-late 후) | true |
| A3 | shouldStartNative | Android·ID 없음 / 있음 | false / true |
| A4 | shouldStartNative | path≠native 또는 hasIds=false | false |
| A5 | evaluateFirstPacket | 카운터 없음 | unknown |
| A6 | evaluateFirstPacket | eeg=0, 경과 14.9s / 15s | pending / missing |
| A7 | evaluateFirstPacket | eeg>0 | ok (경과 무관) |
| A8 | evaluateFirstPacket | eeg 문자열 "0"·"12"(브리지는 문자열 카운터) | 정확히 해석 |
| A9 | needsBandGate | 앱·밴드 사용·동의·미skip·미연결 | true |
| A10 | needsBandGate | 연결됨 / 보류됨 / skip / linkband none / 비동의 / 웹 / 이미 통과 | false |
| A11 | describeNativeStartFailure | native_no_first_packet 등 새 코드 | 안내 문구(기기 선택 다시·밴드 재부팅) |
| A12 | 서버 native-stage | 유효 단계 → 200, 알 수 없는 단계 422, 인증 없음 401/403, 개인정보 필드 거부 | 통과 |
| A13 | 시나리오 시뮬 | no-first-packet → 재시작 → 재시작 성공 / 3회 실패 | 측정 중단·`manualRetryNeeded`·path 는 native 유지(웹 하강 없음), 자동 재시작 없음 |
| A14 | [다시 시도] | 한도 도달 후 클릭 | 카운터 초기화·새 requestId 로 시작·`manualRetryNeeded` 해제. 또 3회 실패 시 다시 대기 |
| A15 | 서버 단계 | `retry_limit_reached`·`manual_retry_shown`·`manual_retry_clicked` | 200 + 로그 |

## B. 회귀
- `frontend` 기존 native-measurement·band-skip·class-flow 테스트 통과, `tsc --noEmit` 통과, backend 관련 pytest 통과.

## C. TestFlight 실기기 절차 (대표님, dev 서버 대상, 앱 재빌드 불필요 — 웹 변경은 dev 배포로 반영)
사전: develop 머지·dev 배포 후 TestFlight 앱(dev 접속)으로 확인. 단계마다 서버 로그의 `native-stage` 줄 확인.
| # | 시나리오 | 방법 | 기대 |
|---|---|---|---|
| C1 | 밴드 먼저 → 입장 | 대기 화면에서 밴드 연결 → 수업 시작 | 게이트 없이 입장, 첫 패킷 보고, features/batch 호출 |
| C2 | 입장 먼저 → 밴드 나중 | 수업 시작 후 "지금 입장하기" (밴드 미연결) | 입장 전 연결 화면이 뜸, capture.start 없음. 연결 후 입장·측정 |
| C3 | 대기에서 연결 끊김 → 재시도 | 대기 중 밴드 전원 끄고 수업 시작 → 켬 | 입장 전 연결 화면에서 자동 재연결 |
| C4 | 밴드 없이 참여 | 게이트에서 "LINK BAND 없이 계속하기" | 입장되고 측정 시작 안 함, 수업 정상 |
| C5 | 첫 패킷 없음 복구 | (재현 어려움) 서버 로그에 `no_first_packet`·`retry_limit_reached`·`manual_retry_shown` 확인 | 안내와 [다시 시도] 표시, 누르면 `manual_retry_clicked` 후 재시작 |
| C6 | 12/9 증상 재현 시도 | 새 가입 계정·밴드 켠 채 수업 시작 후 "지금 입장하기" ×5기기 | 모두 게이트 → 연결 후 EEG 흐름 |
| C7 | Android 회귀 | 동일 시나리오 | 현행과 동일 |

## D. 앱 재빌드가 필요한 확인(이번 범위 외)
plan §5 N1~N5. 네이티브 변경 후 별도 TestFlight 빌드에서 T0~T8(repro-plan.md) 수행.
