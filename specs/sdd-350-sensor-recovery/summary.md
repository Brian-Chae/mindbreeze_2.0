# SDD-350 — 센서 재연결 복구와 움직임 누락 방지
## What Was Built
- BandGattClient.kt / BandBLE.swift, SensorRecovery: 최초 구독·복귀 후 실제 센서별 수신 감시와 누락 센서 재구독(연속 시도 최대 두 번). 다른 센서 알림만으로 수신 정상 판정하지 않는다. 기기 펌웨어 원인은 미확정.
- engine.rs / timeline.rs 및 웹 WASM: 3초 초과 ACC는 gap/no_recent_acc, 정상 0 유지, 재개 창 분리, 과거 체크포인트 복원.
- member_report_metrics.py, 양 버전 builder: 미측정 안내, 누락 분이 포함된 고요 구간 제외. 기존 발행본 수정·재발송 없음.
## Test Results
- TS1: 합성 골든 일정에서 40~110초 ACC만 제외. 독립 비교 전/중/후 유효 프레임 수 30/60/30 → 30/0/30. 정상 일정 149프레임 수정 전후 일치. 두 일정 모두 Rust와 Node WASM 프레임·완료·상태 일치. cargo test 76 통과.
- TS2: Android 관련 Gradle 26 통과. 전체 307 중 기존 BatteryPolicyTest 권한, CoreBridgeTest 해시 2건 실패. iOS 코어 재빌드 후 Swift 292 중 7 생략, 실패 없음.
- TS3: 회원 리포트 및 저장 경로 pytest 270 통과, 1 생략. 웹·WASM Vitest 37 통과, npm run build 성공. 합성 입력만 사용.
- TS4: 고정 0.8g와 0.7/0.9g 변화 구별은 비교 실험만 통과. 실제 착용 검증 전 운영 기본 산식 보존.
- TS5: 미실시. Android·iOS + LINK BAND 실기기에서 정지/걷기, 센서 단독 중단·전체 연결 차단, 복귀 후 세 원본과 분 단위 결측 확인 필요.
## Debugging Journey
웹 기존 바이너리는 no_pulse 도입 전 버전. 재빌드 후 패리티 실패 2건은 변경 전 Rust에서도 동일한 맥박 품질 차단 3프레임으로 확인. 두 모델 기준 파일의 해당 bpm/resp/sdnn만 null로 동기화, 허용 오차 그대로. Android 검증 전 웹 빌드와 cap update로 생성 의존성 준비, 서명 없는 테스트만 수행.
## R3 개발용 검증
- 90분 모의: 부분 장애는 해당 센서만 최대 2회 재구독, 정상 센서 조작과 전체 재연결 0회. 전체 장애는 실제 단절과 합산해 최대 2회, 연결 후 15초 재관찰, 10초 연속 유효 수신으로 복귀.
- 웹 dev 환경 133건 통과(기존 소켓 시나리오 v1 명시, 경고 역순 응답은 v1·v2 모의). 백엔드 관련 474건 통과. Swift 301건 중 7건 생략, 실패 없음.
- Android dev 314건 중 2건 실패. 기준 소스에서도 manifestDoesNotDeclareExemptionRequestPermission 및 goldenSynthStreamMatchesRustReplayBaseline 실패 재현. 릴리스 검증 대체 불가.
- Android 1.0.5-dev(53) APK와 iOS 1.0.5(39) 아카이브에서 .dev 식별자와 dev API 주소 확인. 서버 반영·앱 배포 및 실기기→코치 경고 종단 확인 전.
## Notes for Reviewer
재구독 요청은 수신 보장이 아니다. Android GATT 쓰기 콜백이 오지 않을 때 동일 연결에 중복 쓰기하지 않음. 실기기 확인 전 출시 보류. 과거 앱이 이미 기록한 고정값은 동일 수치만으로 지우지 않는다. 배포·운영 변경 없음.
