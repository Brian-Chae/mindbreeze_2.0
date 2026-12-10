# SDD-347 Plan

## 1. 설계
### 측정 시작 상태기계(웹뷰)
```
[입장 전 게이트]  연결됨? ──no──> 연결 화면(BandStep: 자동 연결·재시도·실패 사유) ──연결/없이 계속──┐
        │yes                                                                                      │
        ▼                                                                                         ▼
 [ID 확정: JS 연결/캐시/보류 ID]──없음──> startForSession 호출 안 함(대기)            수업 화면(MemberClassContainer)
        │있음
        ▼
 capture.start (startForSession) → awaitConfirm(≤20s, streamId) → 첫 패킷 감시(≤15s, packets.eeg>0)
        │ 실패(unconfirmed / no_first_packet)
        ▼
 stop(완전 정리) → 3s×2ⁿ 후 새 requestId 로 재시작(최대 3회)  → 3회째: 측정 중단 + 안내 + [다시 시도] (웹 하강 없음) → 클릭 시 카운터 초기화 후 재시작
```
### 원칙
- `shouldStartNative` 는 플랫폼 구분 없이 "ID 확정(JS 연결·래치·알려진 ID)" 일 때만 true.
- 첫 패킷 판정은 순수 함수 `evaluateFirstPacket(snap, elapsedMs)` → `pending | ok | missing | unknown`. 카운터 없으면 unknown(재시작 안 함).
- 게이트 판정은 순수 함수 `needsBandGate(...)`. UI 는 기존 `BandStepContainer` 재사용.
- 단계 보고: `nativeStageReporter.report(stage, extra)` — 실패 무시(fire-and-forget), 같은 단계 중복 억제.

## 2. 파일 표
| 구분 | 파일 | 변경 | 앱 재빌드 |
|---|---|---|---|
| 웹 | `frontend/src/lib/measurement-web/use-native-measurement.ts` | `shouldStartNative` iOS 예외 제거, 첫 패킷 감시(`evaluateFirstPacket`) 추가, 단계 보고 호출 | 불필요 |
| 웹 | `frontend/src/lib/native-measurement/device-status.ts` | 새 코드 안내 문구(`NATIVE_MANUAL_RETRY_GUIDE`) | 불필요 |
| 웹(신규) | `frontend/src/components/class/player/member/native-manual-retry-banner.tsx` | 한도 도달 안내 + [다시 시도] | 불필요 |
| 웹 | `measurement-path.ts`·`use-web-measurement.ts`·`connection-diagnostics-model.ts`·`MemberClassContainer.tsx`·`native-measurement/index.ts` | 웹 하강 입력(`nativeFailed`)·회수(`reclaimJsBand`)·`web_fallback` 제거, 배너 연결 | 불필요 |
| 웹(신규) | `frontend/src/lib/class/flow/live-band-gate.ts` | `needsBandGate` 순수 함수 | 불필요 |
| 웹(신규) | `frontend/src/components/class/flow/member/LiveBandGate.tsx` | 입장 전 점검 래퍼(BandStepContainer 재사용) | 불필요 |
| 웹(신규) | `frontend/src/lib/native-measurement/stage-report.ts` | 단계 보고 클라이언트 | 불필요 |
| 웹 | `frontend/src/pages/class/EntryPage.tsx` | live 분기에서 `<LiveBandGate>` 로 MemberClassContainer 감싸기(최소 변경) | 불필요 |
| 서버 | `backend/app/api/v1/session.py` | `POST /sessions/{id}/native-stage` | - |
| 서버 | `backend/app/schemas/biosignal.py` | `NativeStageReport` 스키마(허용 단계 enum: 시작 시도·확정·첫 패킷·점검 + `retry_limit_reached`·`manual_retry_shown`·`manual_retry_clicked`) | - |
| 서버 | `backend/app/services/biosignal_service.py` | `record_native_stage` (권한 확인 후 구조화 로그만, DB 변경 없음) | - |
| 테스트 | `frontend/tests/sdd347-*.test.ts(x)`, `backend/tests/test_sdd347_native_stage.py` | 신규 | - |

### 충돌 가능 파일
`EntryPage.tsx`: `sdd/346-eeg-consent-reconfirm` 도 수정. 이 SDD 는 live 분기(468행 부근) return 구문 한 곳만 감싼다. 로직은 별도 컴포넌트·모듈에 둬서 병합 충돌을 줄인다. 머지 순서에 따라 DEPLOY 창구에서 rebase 확인 필요.

## 3. 마이그레이션
없음(DB 변경 없음). alembic 헤드 영향 없음.

## 4. 결정 (확정)
- **수동 재시도로 확정**(대표님 2026-12-09): 3회 실패 후 웹 경로(JS BLE)로 내려가지 않는다. 측정을 멈추고 안내 + [다시 시도] 버튼. 웹 하강 코드(`descendToWeb`·`nativeFailed`·`reclaimJsBand`·`web_fallback`)는 제거했다.

## 5. 네이티브 후속 — 2026-12-10 `sdd/347-native` 브랜치에서 구현(**앱 재빌드·심사 필요**, 시나리오는 verify-native.md, 결과는 summary-native.md)
| # | 항목 | 파일 |
|---|---|---|
| N1 | ID 없는 시작 요청 거절(`device_id_required`) + capture.start 를 구독 성공 이후로 이동 | `MeasurementManager.swift` |
| N2 | `didUpdateNotificationStateFor` 처리·discover 실패 재시도·notify 타임아웃 | `BandBLE.swift` |
| N3 | ID 없는 스캔의 "첫 밴드 자동 연결" 제거 | `BandBLE.swift` |
| N4 | 네이티브 단계(스캔/발견/연결/구독/첫 패킷)를 스냅샷 이벤트로 노출 → 웹 보고에 합류 | Swift·Kotlin |
| N5 | 재시작 복구 시 credentialHandle 로 소켓 생성(C6) | `MeasurementHost.swift` |
웹 변경(이번 PR)이 N1 의 효과(ID 없는 start 차단)를 앱 설치본에서도 먼저 준다.

## 6. Task
- [ ] T1 `shouldStartNative` 테스트(RED)→수정
- [ ] T2 `evaluateFirstPacket` 테스트→구현→훅 연결
- [ ] T3 `needsBandGate` 테스트→구현→`LiveBandGate`→EntryPage 연결
- [ ] T4 서버 `native-stage` 테스트→구현, 웹 reporter 연결
- [ ] T5 전체 vitest·pytest 관련·타입검사
- [ ] T6 summary.md
