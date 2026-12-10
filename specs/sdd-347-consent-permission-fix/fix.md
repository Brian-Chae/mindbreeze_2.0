# [FIX] SDD-346/347 후속 — 동의·권한 팝업 디자인, 수동 재시도 배너, 코치 지표 (TestFlight 1.0.3(28) 실기기 피드백)

브랜치 `fix/consent-permission-ui` (origin/develop 7caf3cf2 기준). 원인 분석 → verify(구현 전) → 수정 → 테스트.

## 1. 원인 분석 (코드 근거)

### 요청 1·2 — 팝업 디자인
- `EegReconfirmModal`: `#fff` 인라인 스타일 박스. 이 모달은 `EntryPage` 에서 그려져 `.pz-root`(클래스 화면 토큰 스코프) **밖**이므로 클래스 화면 토큰(`--sheet-bg-strong`, `--tx-hi`, `--mb-purple` …)을 쓸 수 없었다. → 토큰이 필요 없는 독립 클래스(`mb-dialog`)에 같은 값(폴백 포함)을 쓴다.
- `PermissionGuide`: Tailwind `bg-white` + 기본 버튼. 같은 이유로 `mb-dialog` 로 통일.
- 설정 이동: `AppSettings` 플러그인(`openAppSettings`: iOS `UIApplication.openSettingsURLString`, Android 앱 상세 Intent)·`lib/native/app-settings.ts`·`PermissionShortcuts` 가 **이미 있고 앱에 포함돼 있다**(SDD-330). → **웹 변경만으로 가능, 앱 재빌드 불필요**. 플러그인이 없는 구버전 앱은 `openAppSettings()` 가 false → 버튼을 숨긴다(기존 안내 문구 유지).
- '마지막 거부일 때만' 판단: 이 안내는 권한 **요청 전** 사전 안내라 거부 상태를 아직 알 수 없다. iOS 는 한 번 거부하면 OS 창이 다시 뜨지 않고, 사전 안내에서 설정 이동을 함께 보여 주는 게 막힘이 없다. → 네이티브 앱에서만(웹·구버전 앱 제외) 보조 버튼 `설정 열기` 를 항상 노출. 주 버튼(확인하고 계속)·'나중에' 우선순위는 유지.

### 요청 3 — 상단 '다시 시도' 배너
- 후보 `AppUpdateBanner`: '다시 시도'는 업데이트 다운로드 `phase==='error'` 일 때만 → 실기기 스크린샷(둘 다 배너 없음)·동의 흐름과 무관 → **배제**.
- `NativeManualRetryBanner`(SDD-347)가 유일한 클래스 화면 상단 '다시 시도'. `manualRetryNeeded` 는 `haltForManualRetry` 에서만 true 가 되며 호출 경로는 ① 스트림 미확정 20초 ×3, ② 첫 패킷 15초 ×3, ③ 시작 예외 5회, ④ 건강 이상.
- **확정된 결함(재현 테스트 B·C)**:
  - (B) `manualRetryNeeded` 는 `path==='native'` 와 무관하게 그대로 반환되고, 동의 철회·경로 이탈 시 **초기화되지 않는다** → 한 번 뜨면 동의를 꺼도 배너가 남는다.
  - (C) 서버가 `capture.start` 를 `eeg_consent_required` 로 거절하면 네이티브는 `BLOCKED(consent_missing)`+밴드 해제(`MeasurementManager.captureDenied`). 웹 훅은 이 사유를 보지 않고 스트림 미확정으로만 판단 → 20초×3 재시작 후 수동 재시도 배너(동의가 없는 것이 원인인데 "밴드를 다시 켜세요"). 클라이언트 동의 상태(true)와 서버 참가자 동의(false)가 어긋나면 발생.
- 훅은 `eegConsent=false` 면 path='off' 라 시작을 시도하지 않는다(테스트 A 통과). 따라서 "동의 꺼진 채 시작"은 훅 자체에서는 일어나지 않으며, 어긋남(클라 true/서버 false)이 실제 경로다. **실기기에서 실제로 어느 경로였는지는 서버 로그(`native-stage` 보고) 없이는 미확인.**

### 요청 4 — 코치 화면 지표 없음
- (a) 동의 저장 후 측정 시작: 훅은 `ready`(=path native)가 false→true 로 바뀌면 effect 가 다시 돌아 시작한다. 재현 테스트 A(동의 false+밴드 연결 → 동의 true → start 1회·running) **통과 → 코드상 즉시 시작됨**(SDD-346 의 '추정'을 테스트로 확인).
- (b) 서버 게이트(`session_live_commands.py:381`)는 start 시점에 `participant.eeg_collection_consented` 를 DB 에서 읽는다. 동의 API(`set_eeg_collection_consent`)가 같은 행을 commit → **변경 즉시 반영**(캐시 없음).
- (c) 코치 화면은 소켓/폴링으로 행을 매번 다시 계산하고, 지표는 데이터(feature/v2 metric)가 도착해야 채워진다. 별도 캐시·고정 상태가 없어 **시간이 지나도 데이터가 안 오면 계속 유지**, 오면 갱신된다.
- 결론: 코치 쪽 갱신 결함은 없고 원인은 **회원 쪽에서 동의 직후 데이터가 안 올라온 것**. 가능한 경로는 위 (C)(서버 동의 불일치→네이티브 BLOCKED)·밴드 JS→네이티브 인계 실패(첫 패킷 없음)이며, 둘 다 이 FIX 에서 사용자에게 올바른 안내로 바뀐다. 어느 쪽이었는지는 dev `native-stage`·서버 로그 조회 없이는 **미확인**(OPS 창구 확인 필요).
- 부수 발견: `measure_cause_service.load_cause_context` 의 `declined` 는 `ResearchConsentEvent`(연구 동의) 최신 값이 False 이면 EEG 수집 동의와 무관하게 '거절'로 분류한다. 지표가 없을 때 라벨에만 영향(데이터가 오면 `with_data` 로 제외). 범위 밖이라 **수정하지 않고 보고만 한다**.

## 2. 수정 범위
| 파일 | 변경 |
|---|---|
| `components/native/mb-dialog.css`(신규) | 클래스 화면 톤(다크 보라 글래스, 토큰 폴백)의 공용 다이얼로그 스타일 |
| `EegReconfirmModal.tsx`, `permission-guide.tsx` | `mb-dialog` 적용, 흰 박스 제거. permission-guide 에 `설정 열기` 보조 버튼(네이티브 앱 한정, `openAppSettings` 재사용) |
| `native-manual-retry-banner.tsx` | 클래스 화면 톤 |
| `use-native-measurement.ts` | `manualRetryNeeded` 는 path native·동의일 때만 노출 + 경로 이탈·동의 철회 시 초기화, `consent_missing` 차단 감지 시 재시작·배너 없이 `consentBlocked` 로 멈춤 |
| `device-status.ts` | `isConsentBlocked`(순수), 안내 문구 |
| `MemberClassContainer.tsx` | 변경 없음 — `consent_missing` 은 기존 `describeNativeStartFailure` 오류줄로 안내 |

## 3. 한계
- 실기기 미검증. 서버 로그·DB 조회 미수행(접근 경로 없음).

## 4. 결과·증거
- 렌더 비교(전/후, Playwright 헤드리스 크롬, 빌드 산출 CSS 사용): `specs/sdd-347-consent-permission-fix/evidence/{before,after}-{modal,guide,banner}.png` (배경·링·패널은 클래스 화면을 흉내 낸 하네스, 아이콘은 `~` 대체).
- 빌드 산출물 CSS 에 `.mb-dialog*`·`.mb-retry-banner` 규칙 생성 확인.
- 네이티브 코드 변경 없음 → **앱 재빌드 불필요**(웹 배포만으로 반영. 단 앱이 번들 웹을 쓰는 구성이면 웹 번들 갱신 필요 — 현재 앱은 원격 로드/번들 여부를 이 FIX 에서 확인하지 않음).

## 5. 요청 4 추가 증거 — 코치 화면 판정 입력 (대표님 dev DB 조회 반영)

### 확정(코드 근거)
- dev·운영 빌드 모두 `VITE_LIVE_PROTOCOL_V2=true`(deploy-dev.yml:45, vite.config.ts:34) → 코치 웹은 v2.
- v2 코치 행 = `toSessionLiveMetrics(LiveState)` (`ClassPlayerPage.tsx:1229`). `band_connected = freshness !== 'none'`, `last_eeg_at = metrics.observedAt`, 이완도 = `metrics.relaxation_display`. 코치가 `off`("밴드 없이 참여")로 그리는 조건은 **그 참가자의 `metrics.updated` 이벤트가 LiveState 에 없음** 하나다(`hostBandOf`: last_eeg_at null ∧ !band_connected).
- **참가자 DB 의 `band_connected`·`eeg_feature_windows` 는 v2 코치 판정의 입력이 아니다.** 관측된 `band_connected=False`·windows 0건은 (1) `band_connected` 는 `live:device`(connected 보고) 수락 시에만 True 가 되고 종료 때 disconnected 보고로 False 가 되므로 사후 조회 값이 False 인 것이 자연스러움, (2) feature windows 는 REST `/features/batch`(네이티브 FeatureUploader)로만 저장 — 코치 표시와 무관(코치는 소켓 projection).
- 서버 투영은 동의와 무관: `session_live_state` 에 동의 필터 없음. `_screen_windows`→`_project_latest` 는 stream active ∧ cutoff 없음 ∧ lease 유효 ∧ 현재 generation 일 때만 `metrics.updated` outbox 를 만든다.
- 비교 증거(vitest `sdd347-coach-input`): 정상 = `metrics.updated` 있으면 DB band_connected 와 무관하게 `on`+이완도 55 / 비정상 = 이벤트 없으면 시간이 지나도(0·1분·1시간 뒤) `off` 유지. 즉 **"시간이 지나면 바뀌나" → 이벤트가 오지 않는 한 계속 유지**(코치 쪽 타이머로 바뀌지 않음).

### 미확정 — 이벤트가 안 온 원인(서버 데이터 필요)
동의 55초 뒤 raw chunk 201개(archive 경로)는 들어왔지만 라이브 투영 경로(`live:metric` 소켓 → `metrics.updated`)와 feature REST 가 들어왔다는 증거는 없다. 가능한 분기:
 (가) 네이티브 live 소켓 미연결/미인증 → live:metric·live:device 가 서버에 안 닿음
 (나) stream lease 만료(`capture.renew` 실패) → `not_live` 로 ignored
 (다) 투영은 됐으나 코치 소켓이 못 받음(코치 측)
읽기 전용 구분 쿼리(건수·시각만, 대상 세션 6b11941e·참가자 b6c92178 및 비교용 '동의한 채 입장' 세션):
 1. `live_outbox` WHERE session_id=… AND entity_id=참가자: domain·event_type 별 count, min/max created_at — `metrics.updated` 0건이면 (가)/(나), 있으면 (다)
 2. `capture_streams` WHERE participant_id=…: generation·status·opened_at·closed_at·close_reason·lease_expires_at·cutoff_code
 3. 서버 로그 grep: `[ingest-batch] session=6b11941e` (accepted/rejected/codes), `[live-ingest]`, `ingest_signal_log` 의 "stream 없는 참가자" 경고
 4. 앱이 보낸 native-stage 단계(SDD-347 N4: `start_attempt`→`stream_confirmed`→`first_packet`) 도달 여부
 5. 같은 쿼리를 '동의한 채 입장'한 정상 세션에도 실행해 비교
이 데이터 전에는 코드를 추측으로 고치지 않는다.
