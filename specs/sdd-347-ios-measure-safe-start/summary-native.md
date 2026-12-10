# SDD-347 네이티브 후속(N1~N5) Summary

> 브랜치 `sdd/347-native` (PR #370 위에 쌓음). **앱 재빌드·심사 필요.** 실기기·BLE 검증은 못 했다(TestFlight 필요).

## 변경
| 항목 | 내용 | 파일 |
|---|---|---|
| N1 | ID 없는 시작 거절(`device_id_required`) + `capture.start` 를 밴드 구독 성공 뒤 1회로 이동 | `MeasurementManager.swift`, `NativeMeasurementPlugin.swift` |
| N2 | notify 결과(`didUpdateNotificationStateFor`) 처리, 세 notify 가 모두 켜져야 subscribed, discover 오류·10초 무응답·notify 5초 무응답 → 연결 취소 후 재시도 | `BandBLE.swift` |
| N3 | ID 없으면 스캔·연결 안 함(`blocked/device_id_missing`), 발견도 같은 ID 만, `PeripheralPick` 은 expected 없으면 nil | `BandBLE.swift` |
| N4 | iOS: `BleStage`·`BleStageLog`, 스냅샷 `collection.ble_stages`. Android: `deriveBleStages`. 웹: `pickBleStages` → 기존 `native-stage` 보고에 합류(서버 enum 확장). 계약 스키마에 선택 필드 추가 | Swift·`BridgeModel.kt`·`stage-report.ts`·`use-native-measurement.ts`·`bridge.schema.json`·`schemas/biosignal.py` |
| N5 | 복구 시 저장된 credentialHandle 를 `makeLive` 전에 호스트에 알려 소켓 주소가 `invalid.local` 이 되지 않게 함 | `MeasurementManager.swift`, `MeasurementHost.swift` |

## Android
- 기존 동작 유지: 웹이 주소 없이는 시작하지 않고, `SubscribeSequencer` 가 이미 구독 완료를 확인한 뒤 connected 로 올린다(N1·N2 해당 없음). N4 만 맞췄다. 그 외 변경 없음.

## 테스트 변경 사유(기준 완화 아님)
- 시작이 ID 를 요구하고 capture.start 가 구독 뒤로 이동해, 기존 시나리오 테스트는 `startSubscribed` 도우미(ID 부여 + 구독 성공 통지)로 바꿨다. "ID 없이 시작하면 스캔" 을 기대하던 3건은 "거절" 검증으로, "ID 없이도 이미 연결된 밴드를 잡는다" 1건은 "잡지 않는다" 로 뒤집었다. device_seq 기대값은 도우미가 구독을 먼저 알려 [1,2,3]→[1,2].

## 버전
- 저장소 `project.pbxproj`: MARKETING_VERSION 1.0.0 / CURRENT_PROJECT_VERSION 4 (4곳) — 스토어 빌드는 아카이브 때 주입(기록: 스토어 1.0.2 (42), MB Dev TestFlight 1.0.2 (21)). **파일은 바꾸지 않았다**(주입값이 정본이라 혼선 방지). 네이티브 동작이 바뀌므로 새 값은 1.0.3 이상·빌드 번호는 App Store Connect 최고값+1(최소 43)로 주입 권장.
