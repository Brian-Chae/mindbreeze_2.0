# SDD-350 plan

## R3 구현 승인 — dev 시험만, 운영 금지
R3 recovery-contract.md와 verify.md가 우선. 실기기 시험용 dev 배포만 허용. 기존 live:presence에 선택 키 sensor_health 추가(스트림 소유자만). 값은 {seq: 양의 안전 정수, missing: 중복 없는 소문자 문자열 배열 eeg/ppg/acc, reason: partial 또는 offline 또는 recovered, attempts: 정수 0~2}. 장애 전 키 생략, 복귀 시 빈 배열과 recovered. seq는 상태 변경 시만 증가, 동일 상태는 매 presence에 같은 값 재전송. stream_id와 owner_generation으로 범위 제한, 새 소유자에 이전 상태 승계 금지. 기존 presence 수명 연장 실패로 이어지지 않게 별도 검증한다. 코치 GET sessions/{id}/live-metrics 참여자 행 sensor_health 동일 구조 또는 null. 참여자별 상태를 폴링으로 표시하며 이름은 기존 화면 값만 사용. 코치 본인 밴드 상태와 분리. 순서 역전, 누락, 권한, 수업 종료와 비활성 경로 시험 필수.

R2는 recovery-contract.md 우선. 양 OS 가상시계 실패 재현 → SensorRecovery 정책 → BandGattClient/BandBLE 연결 → 독립 회귀 → 실기기 순서.
## Architecture / Files to Change / Tasks
|작업|파일|목표·예상|
|---|---|---|
|수정|packages/measurement-core/src/engine.rs, dsp/acc.rs|3초 신선도, 재개 창 초기화와 중력 기준 편차 보완, 10분|
|수정|BandGattClient.kt, BandBLE.swift 및 감시기|센서별 실제 알림, 세대 격리, 유한 복구, 각 10분|
|점검·수정|member_report_metrics.py 및 표시 경로|결측 제외·안내, 10분|
## Testing Strategy
각 경계에서 실패 재현 → 최소 수정 → 독립 재실행. 물리 모델은 고정 1g 초과분만 보던 계산에 창 중심 대비 가속도 크기 변동을 별도 보완한다. 일정 오프셋 자체를 움직임으로 더하지 않는다. 기존 기준과 호환 및 실측 검증 전 신규 산식을 기본 활성화하지 않는다.
