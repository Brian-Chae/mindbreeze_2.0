# SDD-345 — 구현 계획

- 상태: Stage ② — 구현 보류(`fix/aim-integration-1209` 머지 후 감독 지시)
- 전제: spec §4.3 점진 생성 + C안. **①②(화면·차감)는 spec §8 확인 후 착수**(T0·F3·F6·T10·F7 이 영향).
- **T0(실기기 시험)를 가장 먼저.** 통합 머지와 파일이 겹치지 않아 감독 지시가 있으면 선행 가능.

## 0. 착수 전
1. `git fetch && git rebase origin/develop` (통합 머지분 포함 확인: `ai_meditation_situation.py`, `generate_segments`, `build_script_system`, `normalize_loudness`).
2. spec §3 의 줄 번호는 `a6dce2a3` 기준 → 심볼 이름으로 다시 찾는다.
3. 통합 카드가 길이 질문·안내 문구를 바꿨는지 확인(spec §6).
4. 기존 AI 명상 테스트 통과 수를 기록(회귀 기준).

## 1. 파일 담당 (같은 파일은 한 워커)

| 트랙 | 파일 |
|---|---|
| BE | `services/ai_meditation_prompts.py`, `ai_meditation_service.py`, `ai_meditation_situation.py`, **신규** `ai_meditation_length.py`, `tasks/ai_meditation_task.py`, `schemas/ai_meditation.py`, `backend/tests/test_ai_meditation_345*.py` |
| FE | `lib/api/ai-meditation.ts`, `lib/ai-meditation/{transition,flow,player}.ts`, `pages/client/ai-meditation/*`, `frontend/tests/ai-meditation-345*.test.ts(x)` |

- Android(`AndroidManifest.xml`, 전면 서비스 연결)는 FE 트랙 담당.
- DB 마이그레이션 없음. 서버 배포 설정 변경 없음. **앱 재출시 필요**(APP 창구).
- 병렬: BE 와 FE 는 §2 계약 고정 후 **병렬 가능**. 각 트랙 안은 순차. 워크트리 분리(`sdd/345-be`, `sdd/345-fe` → `sdd/345-integrate`, PR 1개).

## 2. 트랙 간 계약
- `POST /sessions/{id}/plan` `minutes`: int 5~60.
- `plan` 응답: `{minutes, title, requested_minutes?: int}`.
- 세션 응답 추가: `progress {total, ready, ready_prefix, ready_prefix_s, playable, degraded}`, `audio_url_expires_at`, `segments[].state: pending|ready|silent`.
- `segments` 길이·인덱스는 첫 저장 뒤 불변. `pending` 은 `text=""` 일 수 있음. `silent` 는 `audio_url=null`, `pause_after_s`=전체 침묵 길이.
- 시작 가능 = `progress.playable`.
- 오류: 409 `AI_MED_REGEN_LIMIT`.

## 3. 작업 (TDD: 실패 테스트 먼저)

### 선행
| T | 내용 | 통과 기준 |
|---|---|---|
| T0 | 화면 꺼짐 재생 시험(임시 시험 화면, 커밋하지 않는 코드) — 무음 오디오 연결 방식, 배경음, 네트워크 받기 | iOS 앱·Android 앱·모바일 웹에서 잠금 15분 이상 끊김 없음. 실패하면 중단하고 R2 재설계 보고 |

### BE
| T | 내용 | 파일 | 핵심 |
|---|---|---|---|
| T1 | 길이 규칙 모듈 | 신규 `ai_meditation_length.py` | `MIN=5, MAX=60`, `clamp_minutes`, `shape(minutes, situation)` → 재생 구간·합성 수·쉼 상한·앵커 사용 여부(spec §4.2). 순수 함수 |
| T2 | 대화 길이 해석 | `service.extract_minutes`, `_SHAPE_ASKED_RE`, `build_plan`, `make_plan` | spec §5.7. 반환은 요청 원값, 클램프는 `make_plan`. 인식·오인식 표를 테스트 parametrize 로 |
| T3 | 스키마·계획 | `schemas`, `service`, `prompts.PLAN_SYSTEM` | 5~60, `requested_minutes`. `situation` 유지 로직(통합분) 뒤에 두어 건드리지 않음 |
| T4 | 앵커 대본 | `prompts`(`build_script_system`, `script_user_prompt`), `task.parse_script`·`generate_segments` | 11분 이상: `{"title","anchors":[{"id","text"}],"segments":[{"text"} 또는 {"anchor":id}, "pause_after_s"]}`. `parse_script` 가 앵커를 펼치고 `anchor` 키를 남김. 모르는 id 는 버림. 상황 검증·보정은 펼친 뒤 적용. 구간·합성 수 상한 |
| T5 | 쉼 맞춤 | `task.fit_pauses` | 상한을 인자로, 잘린 몫을 남은 구간에 재분배(반복). 11분 이상 ±5%. 5·10분 결과는 기존과 동일 |
| T6 | 합성 중복 제거·실패 대체 | `task.run_generation` | 같은 문장은 1회 합성 후 같은 `s3_key` 기록. 실패 처리는 T12 |
| T7 | 시간 제한·고착 해제 | `task` 데코레이터, `service` | `soft 900/hard 960`, `SoftTimeLimitExceeded` 처리(스레드 풀 `cancel_futures`, spec §5.3). 정지 감지는 T13. 대본 호출 타임아웃 60초(`generate_json` 에 인자) |
| T8 | 비용 상한·URL 수명 | `service.make_plan`, `presign_audio`, `serialize_session` | 세대 4회 초과 409. TTL 600 유지, `audio_url_expires_at` 응답 |
| T10 | 무료 차감 | `service`(`_used_count`, `get_status`, `make_plan`, `delete_history_session`), `task` | spec §5.9. 계정 행 잠금 아래 남은 횟수 확인, 실패 시 되돌림, 삭제 때 `charged` 보존 |
| T11 | 2단계 생성 | `task`(`generate`, 신규 `fill`), `prompts`, `length` | 1차 대본(도입+앵커+마무리) → 자리 M개 저장 → 도입·앵커·마무리 합성 → `fill` 발행. 세대·claim 검사를 `fill` 에도 적용(중복 배달 시 1회). 5·10분은 단일 태스크 |
| T12 | 구간 실패 대체 | `task` | spec §4.3 1~4단계, `degraded`, `finally` 에서 `pending` 이 남지 않게. `_is_history_row` 가 `silent` 인정 |
| T13 | 끊긴 생성 재개 | `service`(`get`·`make_plan`·삭제), `task` | 3분 정지 → 1회 재발행(행 잠금으로 중복 방지), 음성 있는 구간 건너뜀. 두 번째 정지는 채움 또는 `failed` |
| T14 | 진행 상태·마치기 | `schemas`, `service`(`serialize_session`, `finish`) | `progress` 계산(순수 함수). 생성 중 `finish` 는 `status` 를 `preparing` 으로 두고 `plan.finished` 기록 → 완성 시 `done` |
| T9 | 대화 안내 문구 | `prompts` | spec §6 두 줄만. 질문 문구는 그대로 |

### FE
| T | 내용 | 파일 | 핵심 |
|---|---|---|---|
| F1 | 타입 확장 | `lib/api`, `transition.ts`, `use-meditation-transition.ts`, `screens-talk.tsx`, `aim-layout.tsx`, `page` | `5\|10` → `number`, 오류 코드 추가 |
| F2 | 길이 선택 UI | `screens-meditation.tsx`(PrepScreen), css | 칩 5·10·20·30·45·60, 현재 값 선택 표시(표 밖 값은 그 값 칩 추가). `requested_minutes` 안내. 한도 초과 문구. 다시 듣기에서는 숨김. `home-card` 문구 |
| F3 | 화면 꺼짐 재생 | `player.ts`, `use-meditation-player.ts`, `segment-loader.ts`, `bgm-engine.ts` | `visibilitychange` 일시정지 제거, 쉼=무음 오디오(타이머 제거), 3구간 미리 받기, Media Session. 기존 재생기 테스트 갱신 |
| F6 | Android 전면 서비스 | `AndroidManifest.xml`, 신규 훅 | 재생 중에만 `mediaPlayback` 서비스·권한. 측정·수업 서비스와 겹칠 때 서로 끄지 않게 |
| F7 | 무료 차감 표시 | `screens-meditation.tsx`, `flow.ts`(`freeCountLabel`) | "30분 이상은 2회", 1회 남으면 30분 이상 비활성, "남은 N회" |
| F4 | 재생 중 생성 실패 | `page.onPolled`, `use-meditation-player`, `player.ts` | 재생 중 `failed` 가 와도 오류 화면으로 가지 않음(방어). 마무리 구간이 있으면 그리로 이동 |
| F8 | 시작 조건·진행 표시 | `screens-meditation.tsx`, `use-meditation-player.ts`, `use-session-poll.ts` | `progress.playable` + 첫 음원 확인 시 시작. "N/M 준비". 여유 180초 이상이면 10초 폴링. 생성 중 마친 뒤 재조회 불필요 |
| F9 | 따라잡힘 대기 | `player.ts`, `screens-meditation.tsx` | 배경음 유지, 90초 선택·300초 자동 마무리, `silent` 구간은 무음 재생. 대기·침묵에 `ended` 기반 시계 |
| F10 | 주소 재발급 | `player.ts`, `segment-loader.ts` | 만료 60초 전 갱신 후 받기, 갱신은 동시에 1건, 기존 실패 복구 유지 |
| F5 | 들은 시간 | `screens-entry.tsx`, `page` | 마침 화면 분 = 재생기 `elapsed` |

### 통합
| T | 내용 |
|---|---|
| I1 | 기존 5↔10 전제 테스트 갱신(`ai-meditation-339-core-l2-page`, `-343-history`, `test_ai_meditation_341` 의 "15분→None") — 의도 변경만, 삭제 금지 |
| I2 | 전체 AI 명상 pytest·vitest, `tsc`, build |
| I3 | verify.md 수동 항목(실 TTS 60분 1회: 생성 시간·용량·실제 길이 기록) — dev 배포는 승인 후 |
| I4 | summary.md |

## 4. 함정
- 일시정지·쉼 위치 계산이 무음 오디오의 `currentTime` 기준으로 바뀐다.
- `ready` 전환 후 폴링이 멈춘다 — URL 수명을 늘리지 않으면 B6 재발.
- `_is_history_row` 는 모든 구간에 `s3_key` 필요 → 실패 대체 때 빠뜨리면 기록에서 사라짐.
- 재생기는 인덱스 기반 — 생성 중 구간 수를 줄이거나 순서를 바꾸지 않는다.
- 2차 대본 구간 수가 자리 수와 다를 수 있다 → 남는 문장은 버리고 모자라면 앵커로 채운다. 길이 맞춤은 아직 재생 전인 구간의 쉼만 조정.
- 상황 검증·보정은 1·2차 대본 모두에 적용. 안전 문장 자동 삽입(`repair_segments` 의 0번 덧붙이기)이 2차에서 중복되지 않게.
- `repair_segments` 가 앵커 사본을 고치면 문장이 갈라져 중복 제거가 깨진다 → 보정은 결정적이어야 하며, 합성 키는 보정 후 문장 기준.
- `driving` 안전 문장은 도입 1회 + 앵커 순환. `find_conflicts` 를 앵커에도 통과.
- 배포 재시작은 진행 중 생성을 죽인다(early ack). `acks_late` 는 유료 TTS 중복 때문에 켜지 않는다.
