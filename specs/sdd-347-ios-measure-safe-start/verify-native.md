# SDD-347 네이티브 후속(N1~N5) Verify — 구현 전 시나리오

> 브랜치 `sdd/347-native`(PR #370 위에 쌓음). 앱 재빌드·심사 필요. 12/10 대표님 결정으로 plan.md §5 를 구현한다.

## 자동 테스트 (이 환경: swift test / gradle 단위)
| ID | 항목 | 시나리오(가짜 BLE 이벤트 순서) | 기대 |
|---|---|---|---|
| N1-a | 시작 거절 | ID 인자 없음·직전 ID 없음 → `startMeasurement` | `deviceIdRequired`, state idle 유지, live·archive 안 만듦, capture.start 0 |
| N1-b | ID 인자가 UUID 아님 + 직전 ID 있음 | 시작 | 직전 ID 로 진행 |
| N1-c | capture.start 지연 | 시작 → (밴드 구독 전) | capture.start 미송신, state arming. 구독 성공 `didChange(.subscribed)` 뒤 정확히 1회 송신 |
| N1-d | 재구독 중복 | subscribed 가 두 번 와도 | capture.start 1회 |
| N1-e | 구독 전 정지 | 시작 → 정지 | capture.start 안 나감, 정상 봉인 |
| N2-a | 구독 판정(순수) | 특성 일부만 발견 / 3개 발견·notify 일부 / 전부 | waitingDiscovery / waitingNotify(missing) / ready |
| N2-b | 타임아웃 | 연결 후 notify 가 5초 안에 안 켜짐 | 연결 취소·재시도·`native_notify_timeout` 단계 |
| N2-c | discover 오류·무응답 | 오류 / 10초 무응답 | 재시도 경로, `native_discover_failed`/`native_discover_timeout` |
| N3-a | ID 없는 선택(순수) | expected=nil, connected=[A] | nil(첫 밴드 자동 연결 없음) |
| N3-b | expected=B, connected=[A] | | nil(스캔) / connected=[B] → B |
| N3-c | ID 없이 attempt | wantConnected, expected=nil | 스캔·연결 안 함, blocked(`device_id_missing`) |
| N4-a | 단계 기록(순수) | scan→connected→discovered→notify_ok→first_packet, 중복·한도 | 한 번씩만, 순서 유지, 16개 제한 |
| N4-b | 스냅샷 | 단계 도달 | `collection.ble_stages` 에 노출, 시작 때 초기화 |
| N4-c | 첫 패킷 | capturing 에서 EEG 패킷 | `native_first_packet` 1회 |
| N4-d | Android | `BridgeModel.deriveBleStages` | connecting/connected/first packet 에 맞는 단계, 스냅샷 `ble_stages` |
| N5-a | 복구 handle | `recoverOnLaunch` | `onRecoveredHandle(저장된 handle)` 가 makeLive 이전에 호출 |
| 웹 | 단계 합류 | 스냅샷 `ble_stages` 새 항목 | `native-stage` 로 1회씩 보고(서버 enum 확장) |

## 빌드
- `swift build`/`swift test`(MeasurementKit), 시뮬레이터 `xcodebuild build`(서명 없음), Android `gradlew testDebugUnitTest` (가능 시).

## TestFlight 실기기 절차(대표님·지휘, 새 빌드 필요)
| # | 시나리오 | 기대 |
|---|---|---|
| T-N1 | 밴드 먼저 → 클래스 입장 | 서버 로그 순서: 구독 성공 → `capture.start` → 첫 패킷. features/batch 호출 |
| T-N2 | 입장 먼저(밴드 미연결) | 입장 전 연결 화면(웹 게이트). 네이티브 시작 거절(`device_id_required`) 로그 없음/있어도 측정 시작 안 됨 |
| T-N3 | 측정 중 밴드 끊김→재연결 | 재연결 후 EEG 재개, 같은 기기 |
| T-N4 | 주변에 다른 밴드가 켜져 있고 내 ID 가 없을 때 | 남의 밴드에 붙지 않는다 |
| T-N5 | 측정 중 앱 강제 종료 후 재실행 | 복구 후 live 소켓이 올바른 서버로 연결(renew 재개) |
| T-N6 | notify 실패 유도(밴드를 멀리했다 가까이) | `native_notify_*` 단계가 서버 `native-stage` 로그에 남고 자동 재시도 |
| T-N7 | Android 회귀 | 기존 동작 동일 + `native_*` 단계 보고 |
