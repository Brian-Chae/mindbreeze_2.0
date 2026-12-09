# SDD-347 Summary — 아이폰 측정 연결 확정 후 시작과 대기화면 재연결

## 결과
웹뷰(프런트)·서버 변경만으로 "기기 번호 확정 전 측정 시작" 경로를 닫고, 첫 패킷 감시·입장 전 밴드 점검·단계 보고를 추가했다. **앱 재빌드 불필요**(dev 배포로 설치된 1.0.2/42 에도 적용). 네이티브(Swift/Kotlin) 변경은 못 했다(§못 한 것).

## 변경 파일
| 구분 | 파일 | 내용 | 앱 재빌드 |
|---|---|---|---|
| 웹 | `lib/measurement-web/use-native-measurement.ts` | `shouldStartNative` 에서 iOS 예외 제거(ID 확정 전 시작 금지), `evaluateFirstPacket`·15초 첫 패킷 감시·재시작/하강, 단계 보고 | 불필요 |
| 웹 | `lib/native-measurement/device-status.ts` | 새 실패 코드 안내 문구(밴드 다시 켜기·기기 다시 선택) | 불필요 |
| 웹(신규) | `lib/class/flow/live-band-gate.ts`, `components/class/flow/member/LiveBandGate.tsx` | 입장 직전 밴드 점검(기존 BandStepContainer 재사용, 없이 계속하기 opt-in) | 불필요 |
| 웹(신규) | `lib/native-measurement/stage-report.ts` | 단계 보고 클라이언트(실패 무시·게스트 제외) | 불필요 |
| 웹 | `pages/class/EntryPage.tsx` | live 분기를 `<LiveBandGate>` 로 감쌈(최소 변경) | 불필요 |
| 서버 | `api/v1/session.py`, `schemas/biosignal.py`, `services/biosignal_service.py` | `POST /sessions/{id}/native-stage` (구조화 로그만, DB 변경 없음, 개인정보 필드 거부) | - |

## 원인
- 확정(코드): iOS 는 ID 없이도 네이티브 측정 시작(`shouldStartNative` 의 iOS 예외), 네이티브는 capture.start→band.connect 순서, 확정·건강 판정에 패킷 수 없음, 입장 점검 없음. 고착 메커니즘 자체는 **추정**(실기기 미확인).

## 테스트 결과
| 명령 | 결과 |
|---|---|
| `npx vitest run tests/sdd347-ios-safe-start.test.ts tests/sdd347-native-start-flow.test.tsx` | 22 통과(A1~A13: start-before-band, band-late, no-first-packet→재시작→하강, 게이트 판정, 문구) |
| `npx vitest run tests/sdd246-web tests/sdd293-band-early-handoff.test.tsx tests/band-skip.test.ts tests/class-flow-member-prep.test.tsx` | 통과(기존 iOS 테스트 1건은 새 정책으로 갱신) |
| `npx tsc --noEmit` | 오류 0 |
| `pytest tests/test_sdd347_native_stage.py tests/test_sdd244_ingest.py` | 28 통과 |
| `npx vitest run` 전체 | 21파일 실패(54건) — 이번 변경과 무관: 3파일(sdd222·sdd297·measure-guard)은 변경 제거한 baseline 에서도 동일 실패 확인, 나머지는 브라우저(playwright)·내비 라벨·폰트·PDF 서버 의존 테스트 |

## 결정·주의
- 3회 실패 후 웹 경로(JS BLE) 하강은 기존 동작 유지.
- 게이트 통과 후 일시 끊김은 기존 플레이어 UI 가 처리(다시 막지 않음).
- `EntryPage.tsx` 는 SDD-346 과 겹칠 수 있음(live 분기 1곳). 머지 순서에 따라 rebase 확인 필요.
- Android 는 기존에도 ID 필수 — 동일 순수 함수로 통일, 회귀 테스트 추가.

## 못 한 것
- 네이티브 N1~N5(plan §5): 앱 재빌드·심사 필요. 특히 N1(capture.start 를 구독 성공 뒤로)·N2(notify 결과 처리)·N3(ID 없는 스캔 제거).
- 실기기 검증: verify.md C 절 TestFlight 절차 대기(대표님).
- "ID 없는 스캔 고착" 가설 확정(repro-plan T0~T8).
