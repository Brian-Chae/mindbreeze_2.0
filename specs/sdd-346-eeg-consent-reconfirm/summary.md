# SDD-346 Summary — 뇌파 동의 재확인과 미동의 리포트 고지

## 원인
준비 마법사에서 뇌파 동의를 거절(또는 계정 기본 False)한 뒤에도 대기·진행 화면에서 밴드를 연결할 수 있고, 이때 다시 묻는 곳이 없었다.
연결은 되지만 `eegConsent=false` 라 `capture.start` 가 서버에서 `eeg_consent_required` 로 거부(`session_live_commands.py:381`)되어 데이터 0, 사용자·현장 모두 인지 못 함.

## 구현
- 프론트: `eeg-reconfirm.ts`(판정) · `useEegReconfirm.ts`(입장당 1회 상태) · `EegReconfirmModal.tsx`(별도 컴포넌트) → `EntryPage.tsx`(대기·진행 두 화면에 모달, 동의 시 기존 `setEegCollectionConsent` + 엔트리 갱신) · `MemberClassContainer.tsx`(밴드 연결 여부 콜백 prop 1개).
- 백엔드: 미동의(`eeg_collection_consented is False`) + 본인 측정 없음이면 `group_story.reason="no_consent"`, 첫 문단 고지, 표지 "뇌파 측정 미동의". 그룹 해석은 기존 SDD-329 D(집계 가운데 값, `MIN_GROUP_N=10`) 재사용. v1 스키마 불변(v2 전용 `GroupStoryV2`).
- 프론트 리포트: `GroupStoryV2` 에 고지 표시, FE JSON Schema 사본 갱신.
- 코치 화면: 이미 `consent_declined` → "측정 거절" 표시(`host-player-case.ts:170`) — 확인만, 변경 없음.
- 상담사 리포트·서버 게이트·DB 마이그레이션 변경 없음.

## 결정·근거
- 최소 인원은 기존 10명 유지(브리프 예시 3명은 k-익명성이 약하고 한 리포트 안에 기준이 둘이 됨). 변경 원하면 `MIN_GROUP_N` 한 곳.
- "데이터 없음" 경로: group_story 가 있으면 자동 승인 제외 대상이 아니라서 미동의 회원도 고지 포함 리포트가 자동 승인·발송됨(SDD-329 D 동작).

## 테스트
- 백엔드: `test_sdd346_no_consent_report.py` 4건(RED 확인 후 GREEN) + 기존 member_report 계열 136 통과·1 skip.
- 프론트: `sdd346-eeg-reconfirm.test.tsx` 11건, `sdd346-group-story-no-consent.test.tsx` 2건 + 입장 화면 관련 기존 9파일 101건 통과. tsc·eslint 통과.
- 프론트 전체: 21파일·54건 실패이나 develop(a6dce2a3) 기준선에서도 동일 21파일·54건 실패(내 변경 무관, 기존 실패). 신규·관련 테스트는 전부 통과.
- 프론트 모달 단위 테스트는 구현과 같은 단계에서 작성해 RED 단계를 따로 확인하지 못함(정직 기록).
- EntryPage 전체 통합(실제 밴드 연결) 테스트와 V14(동의 후 capture.start 승인)는 자동화하지 않음 — 기존 게이트 테스트에 의존.

## 못 한 것
- 실기기(Android/iOS/웹) 동작 확인(verify D 수동 M1~M3).
- 동의 직후 이미 연결된 밴드에서 측정이 즉시 시작되는지는 훅 의존성(`eegConsent` 변경)에 근거한 추정 — dev 실기기 확인 필요.
