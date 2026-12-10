# SDD-346 — 뇌파 동의 재확인과 미동의 리포트 고지

- 상태: Stage ① Spec 완료 (대표 결정 12/9 반영)
- 브랜치: `sdd/346-eeg-consent-reconfirm`
- 작성일: 2026-12-09

## 1. 배경 (12/9 대구교육청 클래스 실측)
입장 23명 중 3명(Android 2·iOS 1)은 `session_participants.eeg_collection_consented=False` 라 측정 시작 신호(`capture.start`)가
서버에서 거부(`eeg_consent_required`)되어 데이터가 0이었다. 밴드는 연결·보고까지 됐지만 본인도 현장도 몰랐다.

### 현황(코드 확인)
| 항목 | 위치 |
|---|---|
| 동의 컬럼 `eeg_collection_consented/_at`, `eeg_notice_version` | `backend/app/models/session.py:240-242` |
| 동의 저장 API `PUT /sessions/{id}/entry/eeg-consent` | `backend/app/api/v1/session.py:710`, `recording_consent_service.apply_eeg_choice` |
| capture.start 게이트(미동의 시 거부) | `backend/app/services/session_live_commands.py:381` |
| 클라이언트 측 게이트(웹 측정) | `frontend/src/lib/measurement-web/capture-adapter.ts:56` |
| 준비 마법사의 동의 질문(밴드 단계 c, 통합 동의 a) | `EntryPage.tsx`(wizard a/c), `BandStepContainer`, `EegConsentChoiceView` |
| 진행 화면의 동의 전달 | `EntryPage.tsx` live → `MemberClassContainer eegConsent={eegChoice === true}` |

### 원인
준비 마법사에서 한 번 거절(또는 계정 기본값 False)한 뒤에도, **대기 화면·진행 화면에서 밴드를 연결할 수 있고**(기기 시트, 자동 재연결,
"지금 입장하기"로 마법사 생략) 이때는 다시 묻는 곳이 없다. 연결은 되지만 `eegConsent=false` 라 측정이 시작되지 않고 사용자에게 알리지도 않는다.

## 2. 요구
### R1. 재확인 모달
- 조건: 밴드 사용 회차(`linkbandMode !== 'none'`) + 뇌파 동의가 `false` + **밴드가 연결되어 있거나 연결된 채 입장**.
- 문구: "동의하지 않으면 뇌파가 측정되지 않아요. 측정을 위해 동의하시겠습니까?" / [동의하고 측정하기] / [동의하지 않고 계속].
- 시점: ① 대기 화면 진입 시(사전 예방) ② 대기를 건너뛴 입장(지금 입장하기)·진행 화면에서 밴드 연결이 확인된 때.
- **한 입장(EntryPage 마운트) 당 1회.** "동의하지 않고 계속" 후 같은 입장에서는 다시 묻지 않는다. 다음 입장은 다시 물을 수 있다.
- 밴드 없이 참여(`bandMode none`, 또는 연결 안 함)는 묻지 않는다. 동의가 이미 `true` 면 묻지 않는다.
- 동의 시 기존 API(`setEegCollectionConsent`)로 `eeg_collection_consented=True`·시각·`eeg-1` 저장 → `eegChoice=true` 로 갱신되어 측정이 이어진다.
  저장 실패 시 동의한 것으로 보지 않고 오류를 보여 주며 모달을 유지한다.
- 웹·Android·iOS: `EntryPage` 는 웹뷰 공유 화면이므로 같은 코드로 적용. 별도 네이티브 화면은 없음(확인).
- 코치 화면: 서버가 이미 `eeg_collection_consented` 를 모니터링에 내려주는지 확인하고, 없으면 최소 표시를 추가(plan §3).

### R2. 미동의 리포트 고지
- 대상: 회원 리포트 v2(명상 클래스). 본인 측정이 없고 `eeg_collection_consented is False` 인 참가자.
- 이미 있는 SDD-329 D `group_story`(본인 측정 없을 때 그룹 기록 서사)를 재사용한다. 추가:
  1. **고지**: group_story 첫 문단·표지 장비 문구에 "뇌파 측정에 동의하지 않아 개인 측정 기록이 없다"를 명시(`reason="no_consent"`).
  2. **그룹 해석**: 그룹 집계(가운데 값)만, 개인 식별 불가. 점수·종합점수 없음, 서사와 변화량만(기존 규칙 유지).
  3. **최소 인원**: 기존 `MIN_GROUP_N = 10`(유효 측정 인원)을 그대로 쓴다. 근거: 개인 식별 방지(k-익명) 기준이 이미 SDD-329 에서 대표 승인된 값이며,
     브리프 예시(3명)는 더 약해 별도 기준을 만들면 동일 리포트 안에서 기준이 둘이 된다. 미만이면 그래프·숫자 없이 고지 + 수업 과정 서사만(`chart_hidden_reason="min_n"`).
- 상담사용 리포트(`counselor`): 변경 없음(코드 미수정, 회귀 테스트로 확인).
- 기존 "데이터 없음" 경로와의 관계: `_skip_auto_approve_no_data` 는 group_story 가 있으면 자동 승인 대상에서 제외하지 않는다(SDD-329 D).
  따라서 미동의 회원도 group_story 가 붙어 일반 리포트와 같이 자동 승인·발송된다. 상담 도메인(비명상)은 종전 동작 유지.

## 3. 범위 밖
- 연구용 동의(`research_consents`) 변경 없음. `consent_eeg`(내보내기 의미) 의미 변경 없음 — 별도 컬럼이며 이번 기능은 `eeg_collection_consented` 만 쓴다.
- 서버 게이트(capture.start 거부) 변경 없음. 모델·DB 마이그레이션 없음.

## 4. QA 체크리스트 (= verify.md 시나리오 요약)
| # | 시나리오 | 기대 |
|---|---|---|
| Q1 | 동의 false + 밴드 연결 + 대기 화면 | 모달 1회 → 동의 → API 저장 → eegChoice true |
| Q2 | 위에서 [동의하지 않고 계속] | 모달 닫힘, 저장 없음, 같은 입장에서 재질문 없음 |
| Q3 | 동의 true | 모달 없음 |
| Q4 | 밴드 없음(none/연결 안 함) | 모달 없음 |
| Q5 | 지금 입장하기(대기 생략) + 진행 중 밴드 연결 | 연결 확인 시 모달 1회 |
| Q6 | 재입장(마운트 새로) | 다시 물을 수 있음 |
| Q7 | 동의 저장 실패 | 오류 표시, 동의로 보지 않음 |
| Q8 | 미동의 회원 리포트 | 고지 문구 + (≥10명) 그룹 그래프 / (<10명) 서사만 |
| Q9 | 측정자·상담사 리포트 | 변경 없음 |
