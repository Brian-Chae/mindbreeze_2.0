# SDD-346 Plan — 뇌파 동의 재확인과 미동의 리포트 고지

## 1. 설계
### 프론트(모달)
- `frontend/src/lib/class/flow/eeg-reconfirm.ts` — 순수 판정 `shouldReconfirmEeg({ linkbandMode, eegChoice, bandPresent, asked })`.
  `linkbandMode !== 'none' && eegChoice === false && bandPresent && !asked`. (`null/undefined/true` 는 묻지 않음 — null 은 기존 마법사 질문 경로 담당.)
- `frontend/src/components/class/flow/member/EegReconfirmModal.tsx` — 별도 컴포넌트(충돌 최소화). props: `open, saving, error, onAgree, onDecline`.
- `EntryPage.tsx` — 변경 최소: `asked` ref + `reconfirmOpen` 상태 + 저장 핸들러 + wait/live 두 return 에 모달 렌더.
  - 밴드 존재 신호: 대기=`prep.draft.bandOutcome==='connected'` 또는 `bandSnapshot.state==='connected'`, 진행=`MemberClassContainer` 가 올리는 콜백.
- `MemberClassContainer.tsx` — 선택 prop `onBandConnectedWithoutEegConsent?: () => void`. 밴드(JS BLE) 또는 네이티브가 연결됐고 `!eegConsent` 이면 호출(1회성 효과). 그 외 로직 불변.
- 동의 저장은 기존 `setEegCollectionConsent` + `saveEntry` 갱신 + `setEegChoiceOverride(true)` → `eegConsent=true` 가 되어 측정 훅이 시작.

### 백엔드(리포트)
- `GroupStory.reason: Optional[Literal["no_consent"]]` 추가(스키마, 선택값).
- `member_report_group_story.build_group_story(..., no_consent=False)` — True 면 첫 문단을 미동의 고지로 교체하고 `reason="no_consent"`.
- `member_report_v2_builder.build_member_report_v2` — `not worn and roster.me.eeg_collection_consented is False` 이면 `no_consent`; `ReportInputs.no_consent`로 전달.
  표지 `device_text` = "뇌파 측정 미동의", 종합 의견 본문 = 고지 문장.
- 프론트 `types-v2.ts`(`reason?`)·`GroupStoryV2.tsx`(고지 뱃지) 반영.
- 상담사 리포트 경로 미수정.

### 코치 화면 표시
- 구현 중 확인(`session_service.py:3231-3235` 에 `eeg_consented` 가 이미 모니터링 판정에 쓰임). 이미 "뇌파 동의 안 함"이 보이면 확인만, 없으면 최소 표시를 추가하고 summary 에 기록.

## 2. 파일 담당 표 (충돌 가능성)
| 파일 | 변경 | 충돌 가능(347 등) |
|---|---|---|
| `frontend/src/lib/class/flow/eeg-reconfirm.ts` | 신규 | 없음 |
| `frontend/src/components/class/flow/member/EegReconfirmModal.tsx` | 신규 | 없음 |
| `frontend/src/pages/class/EntryPage.tsx` | 소규모(+상태·렌더 한 줄) | **높음** — 347 대기 화면 수정 가능. 추가분을 한 블록으로 모아 리베이스 용이하게 |
| `frontend/src/components/class/player/member/MemberClassContainer.tsx` | prop 1개 + effect 1개 | 중 |
| `backend/app/schemas/member_report.py` | `GroupStory.reason` | 낮음 |
| `backend/app/services/member_report_group_story.py`, `member_report_v2_builder.py` | 미동의 고지 | 낮음 |
| `frontend/src/lib/member-report/types-v2.ts`, `GroupStoryV2.tsx` | 고지 표시 | 낮음 |
| 테스트: `frontend/tests/sdd346-*.test.ts(x)`, `backend/tests/test_sdd346_*.py` | 신규 | 없음 |

## 3. Task
- [ ] T1 verify 커밋(구현 전)
- [ ] T2 (RED) `eeg-reconfirm` 판정 단위 테스트 → GREEN
- [ ] T3 (RED) 모달 컴포넌트 테스트 → GREEN
- [ ] T4 EntryPage·MemberClassContainer 연결 + 통합 테스트(Q1~Q7)
- [ ] T5 (RED) 백엔드 group_story 미동의 고지 테스트(≥10/<10명, 측정자 불변) → GREEN
- [ ] T6 프론트 리포트 고지 표시 + 테스트
- [ ] T7 코치 화면 확인
- [ ] T8 전체 테스트·타입·빌드, summary, 푸시·PR(머지·배포 금지)
