# [MB261209][OPS] 태블릿 측정 데이터 → 실제 참가자 계정 이관 (plan)

> 회차 52943f1b-86ef-49f3-873f-f1e482a4fde1 (대구교육청 12/9). 코드·로컬 시험만 — 운영 DB·서버·.env·SSH·실제 S3 접근 없음.
> 구현 전 작성(코드는 이 문서 커밋 뒤). 모델 근거: `backend/app/models/{biosignal,record,eeg_feature,live_state,session,session_ingest_expected,research,class_membership}.py`.

## 1. 이관 대상 매핑 (participant id 기준)

| 실제 참가자 | 임시 참가자 | 밴드 | 확신도 |
|---|---|---|---|
| 이지연 c8f78704-… | 테스트 회원 2 e2ad9a25-… | LXB-01420039 | 확정 |
| 정다은 175d1324-… | 테스트 회원 3 7b60b7b4-… | 미기록 | 추정(시각 일치) → 사람 확인 필수 |
| 김현아 c7be9f71-… | 테스트 회원 1 5cc29ee2-… | LXB-017200DF | 추정(시각) |

## 2. 원칙

- **측정 데이터는 옮기고(UPDATE participant_id), 참가자 속성은 실제 쪽 것을 유지**한다. 삭제하지 않는다(실제 쪽 "데이터 없는 실패 시도"는 보존).
- 단일 트랜잭션. 앞서 대상 행 전체를 JSON 백업 파일로 덤프(행 전 컬럼 + 테이블별 건수). 오류 시 전체 롤백.
- **S3 객체는 건드리지 않는다.** 모든 읽기 경로가 DB 행의 `object_key`를 그대로 쓴다(`biosignal_manifest_service.py:460`, `biosignal_artifact_service.py:240`, `biosignal_export_adapter.py:106`). 키 문자열(`biosignal-raw/{sid}/{임시pid}/…`)에 임시 pid가 남지만 기능상 무해. 키를 바꾸려면 S3 복사가 필요해 위험만 늘어 하지 않는다.
- 안전망: `Base.metadata`에서 `participant_id` 컬럼 보유 테이블을 자동 탐색해, **처리표에 없는데 임시 쪽에 행이 있는 테이블이 있으면 apply를 중단**한다(스키마 변경 대응).
- apply 전 **충돌 사전검사**(유니크 키 겹침). 하나라도 겹치면 쓰기 전에 중단.

## 3. 테이블별 처리표

| 테이블 | 임시 건수 | 유니크/제약 | owner 컬럼 | 처리 |
|---|---|---|---|---|
| eeg_feature_windows | 4351/4307/4186 | uq(session,pid,play_group,window_index), 부분 uq(play_group NULL) | participant_id, **user_id** | UPDATE pid + user_id=실제 user. 실제 쪽 0건 → 충돌 없음(사전검사) |
| display_snapshots | 4352/4307/0 | uq(session,pid,stream_alias,view_instance_alias,second_index); FK artifact_pk→artifacts | participant_id | UPDATE pid. 실제 쪽 268/109 보존, alias 겹침 사전검사 |
| eeg_raw_chunks | 1261/1254/1215 | uq_v2(session,pid,signal,stream_id,segment,chunk_index), 부분 uq(chunk_alias) | participant_id, **user_id** | UPDATE. `stream_id`("eeg:{sid}:{pid}" 형태 가능)는 **그대로**(제약에 pid가 따로 있어 충돌 없음, 재해석 용도 아님) |
| eeg_records | 1 | uq(session,pid) | participant_id, **user_id**, s3_key | 실제 쪽 없으면 UPDATE. 있으면 중단(수동 판단) |
| biosignal_artifacts | 437/432/70 | uq(alias), uq slot(kind,stream,segment,signal,view,sequence) | participant_id | UPDATE. 실제 쪽 24/7/0 보존, alias·slot 겹침 사전검사. object_key 무변경 |
| biosignal_streams | 3 | uq(session,pid,stream_id) | participant_id | UPDATE |
| biosignal_manifest_revisions | 50/55/43 | uq(session,pid,revision) | participant_id | UPDATE. content(JSONB)에 임시 pid 해시 alias 포함(`participant_alias`)이나 공개 변환에서 alias만 쓰고 의미상 무해 |
| biosignal_manifest_current | 1 | PK(session,pid) | participant_id | 실제 쪽에 없으면 UPDATE. 있으면 중단 |
| biosignal_gap_events | 48/50/38 | uq(session,pid,event_id) | participant_id | UPDATE |
| biosignal_close_intents | 2/2/1 | uq(session,pid,intent_id) | participant_id | UPDATE |
| biosignal_feature_aliases | 0 | uq(session,pid,alias) | participant_id | UPDATE(0건이어도 코드 포함) |
| **capture_stream** | 1 | uq(pid,generation), **부분 uq 활성 1개/참가자** | participant_id, **owner_actor_id** | UPDATE pid + owner_actor_id=실제 user_id. `generation`은 실제 쪽 최대+1부터 재부여(fencing 단조 유지). 이관 stream이 active이고 실제 쪽에 active가 있으면 실제 쪽을 `superseded`(close_reason='ops_tablet_migrate')로 닫음 — 삭제 안 함 |
| session_band_devices | 1/1/0 | uq(pid,serial) | participant_id | UPDATE. 같은 serial이 실제 쪽에 있으면 실제 쪽 last_seen만 갱신하고 임시 행은 백업 후 삭제. + 실제 `session_participants.band_connected=true`, `linkband_device_id`=이관 serial(리포트 측정 의도 판정용) |
| session_ingest_expected | 1 | PK(pid) | participant_id | 실제 쪽 행은 폰 보고 총량(데이터 없음)이라 업로드 진행 판정이 어긋남 → 실제 쪽 행을 백업 후 삭제하고 임시 행을 UPDATE |
| reports | 1 | uq(session,pid,type) | participant_id, user_id | **이관 안 함**. 리포트는 그 사람의 산출물이고 재생성하면 이관 데이터로 채워짐. 임시 쪽은 그대로 둠(§6 참조) |
| report_choice_events | 1 | 없음(FK 없음) | participant_id | **이관 안 함** — 본인의 리포트 반영 선택 이력. 임시 계정의 선택은 실제 사람의 의사가 아님 |
| class_attendance_events | 1 | 없음 | participant_id, member_id | **이관 안 함** — 출석은 실제 참가자 속성(실제 쪽 이미 존재) |
| research_consents / _events | 1/1 | uq(participant_id) | participant_id | **이관 안 함** — 동의는 본인 의사. 임시 쪽 동의로 실제 사람 데이터를 연구용으로 내보내면 안 됨. ⚠ 실제 쪽 동의 상태(`consented`)가 연구 export 대상 여부를 결정함 |
| session_records.subjective_state(JSON) | – | – | 키=participant_id | 이관 안 함(본인 체크인 응답) |
| live_command_ledger.actor_id | – | – | 임시 user/participant | 이관 안 함(명령 감사 이력) |
| 그 외(data_export_*, research_signal_receipts, session_presence_leases, research_*) | 0 | – | – | 처리 안 함. 임시 쪽 행이 생겨 있으면 apply 중단(자동 탐색) |

## 4. 근거·판단

- **user_id 소유자 컬럼**: eeg_feature_windows·eeg_records·eeg_raw_chunks는 `user_id`가 있어 실제 참가자의 `session_participants.user_id`로 함께 바꿔야 "내 데이터" 조회(user 기준)가 맞다. 실제 참가자의 user_id가 NULL(게스트)이면 NULL로 둔다.
- **리포트 입력 경로**: `_build_eeg_content`는 `eeg_feature_windows`(session_id, participant_id) 기준 집계 → pid만 바꾸면 실제 참가자로 조회됨.
- **member_report(v11)·display**: `display_snapshots`/`biosignal_artifacts`를 같은 pid로 조회 → 함께 이관해야 일관됨.
- **임시 쪽 측정 0건 검증**: apply 마지막에 측정 테이블 전부 임시 pid 건수 0을 확인하지 못하면 롤백.

## 5. 사람이 판단할 정보(출력)

dry-run·apply 모두 앞부분에 출력: 임시 쪽 band serial(session_band_devices), 임시 측정 첫/마지막 eeg_feature_windows `created_at`·`window_index` 범위, 임시 `capture_stream.opened_at/closed_at`, 실제 쪽 capture_stream별(generation/status/opened_at/closed_at). `--expect-serial LXB-…` 지정 시 임시 쪽 serial 집합에 없으면 **중단**(밴드 번호가 기록된 이지연·김현아에 사용; 정다은은 serial 미기록이므로 시각 판단).

## 6. 리포트 재발행 경로 조사

코드: `app/tasks/report_task.py::generate_report_inline(report_id, db)` → `_generate_report_inline`.

- **같은 행을 같은 참가자로 다시 생성**: `generate_report_inline`은 기존 `reports` 행을 읽어 `content`를 통째 교체한다(행 삭제/신규 생성 없음 — `uq_report_session_participant_type`에 안전). 승인된(completed) 리포트는 **승인 상태를 유지**(RPT-REGEN-005), 생성 실패 시 기존 승인 본문을 보존. 같은 리포트 동시 생성은 Redis 락(`_acquire_generation_lock`, TTL 600s)으로 막힘 → 운영에서 Redis 접근 필요.
- **자동 발송 부작용**(재발행 시 실제로 발생 가능한 것):
  1. `_generate_report_inline` 끝 `_maybe_enqueue_client_report_email` → client 리포트 + status∈(pending_review, completed) + `participant.report_email`(없으면 계정 이메일로 채움) + `report_email_sent_at is None` + `report_included=True`이면 `enqueue_report_email`(Celery email_app). 실발송은 `deliver_report_email`이 `status=='completed'`일 때만. **이미 completed이고 아직 미발송이면 재발행 즉시 메일이 나간다.** 이미 발송(sent_at 있음)이면 재발송 안 됨.
  2. `tasks.report`(`generate_and_auto_approve`) 경로는 호스트 `auto_approve_report=True`면 승인 + 발송 예약까지 이어짐 — **우리는 이 경로가 아닌 `generate_report_inline`만 호출**.
  3. `_maybe_enqueue_class_narrative`(상담사 리포트 서사 Celery 예약), 실패 시 호스트 알림.
- **끄는 방법(스크립트에서)**: 호출 동안 `app.services.report_email_service.enqueue_report_email`, `report_task._maybe_enqueue_class_narrative`(상담사용은 `--include-counselor` + `--allow-narrative` 때만 허용)를 no-op으로 패치. 따라서 이 스크립트는 **메일을 보내지 않는다**. 발송은 재발행 결과를 사람이 확인한 뒤 별도 승인/재발송 경로로.
- **발송 대상 주소**: `session_participants.report_email`(없으면 `User.email`; 임시 회원 `is_temp_member`면 `temp_report_email`). 스크립트가 각 참가자의 해석된 주소·`report_email_sent_at`·`report_included`·리포트 status를 **마스킹(앞 2글자+도메인)** 으로 출력. 실제 참가자 3명은 이미 리포트·메일 이력이 있을 수 있어 `sent_at`을 확인한다.
- **상담사용 리포트**: 회차 단위 1건(participant_id NULL)이며 included 참가자 전원의 집계(`session_wide`)·클래스 통계. 임시 3명 데이터가 실제 참가자로 들어오면 집계가 바뀌므로 **3명 이관·재발행 후 1회 재생성 권장**. 스크립트 `--include-counselor` 옵션(기본 끔).
- **임시 계정의 기존 reports**: 임시 쪽 리포트는 측정이 0건이 되어 재생성하면 "미측정"으로 바뀜. 이관만으로는 건드리지 않음. 임시 참가자가 `report_included=True`면 클래스 집계·그룹 서사에 "미측정 회원"으로 잡힐 수 있으므로 운영에서 임시 참가자 제외 여부를 Brian이 결정(스크립트 범위 밖, plan §8 위험 참조).

## 7. 산출물

- `backend/scripts/ops_move_participant_data.py` — 이관(dry-run 기본, `--apply`, `--backup-dir`, `--expect-serial`)
- `backend/scripts/ops_regenerate_participant_report.py` — 재발행(dry-run 기본, `--apply`, `--include-counselor`)
- `backend/tests/test_ops_move_participant_data.py` — SQLite 로컬 시험(합성 데이터)
- 운영 실행 순서는 보고서에 기재.

## 8. 위험·미확인

1. S3 키·객체 내부에 임시 pid 문자열이 남음(객체는 불변). 기능 영향 없음으로 판단하나 **운영 S3에서 확인한 것은 아님**.
2. manifest `content`(JSONB) 내부 alias는 임시 pid 해시. apply 후 `biosignal_manifest_service.refresh`로 새 revision이 생기면 실제 pid 해시로 갱신됨(자동·S3 읽기 발생 — 운영 서비스 쪽 동작).
3. 정다은 매핑은 추정 — dry-run 출력의 시각 비교로 사람이 승인해야 함.
4. 리포트 자동 발송: 위 §6. 스크립트는 막지만, 이관 직후 서비스 쪽 sweep(`sweep_biosignal_orphans_cron`, `sweep_stale_reports_cron`)이 먼저 리포트를 재생성/승인하면 발송이 날 수 있음 → 이관과 재발행을 같은 작업창에서 연달아 실행.
5. 로컬 시험은 SQLite. PG 부분 인덱스·락 동작은 동일 SQL이지만 PG 실제 확인은 못 함(운영 전 스테이징 PG에서 dry-run 권장).

## 9. PG 전용 제약 점검 (2026-12-09 추가, 운영 실측 반영)

운영 PostgreSQL 에서 `biosignal_manifest_revisions` UPDATE 가 불변 트리거로 실패(전체 롤백, 운영 변경 0). SQLite 시험에서는 못 잡는 종류라 `models.__table_args__`·`alembic/versions` 를 다시 훑었다.

| 대상 | 종류 | 근거 | 이관 영향 | 처리 |
|---|---|---|---|---|
| biosignal_manifest_revisions | **BEFORE UPDATE 트리거** `trg_biosignal_manifest_revisions_immutable` | alembic `e036a0244003` | participant_id UPDATE 가 예외로 막힘 | apply 트랜잭션 안에서 해당 UPDATE 직전 `DISABLE TRIGGER`, 직후 `ENABLE TRIGGER`(같은 트랜잭션 → 롤백 시 자동 복원). 커밋 직전 `pg_trigger.tgenabled='O'` 검증, 아니면 롤백·중단. SQLite 는 분기로 건너뜀 |
| class_attendance_events / class_guest_merges / class_member_consent_events | append-only 트리거(UPDATE/DELETE 차단) | alembic `e036a0000057` | 이관 대상 아님(출석은 실제 쪽 유지) | 건드리지 않음 |
| capture_stream | 부분 유니크 인덱스(active 1개/참가자) + uq(participant, generation) | 모델 | 이관 stream 의 generation 재부여·실제 active 를 superseded 로 닫아 만족 | 구현·SQLite 시험 완료. PG 동작은 `--rollback-after` 로 확인 |
| eeg_raw_chunks | CHECK `ck_eeg_raw_v2_participant`(participant_id NOT NULL), 부분 유니크(chunk_alias), `NOT VALID` CHECK 추가분 | 모델·alembic `e036a0244001` | UPDATE 후에도 pid NOT NULL 이라 통과. UPDATE 시 CHECK 재평가 | 위험 낮음, `--rollback-after` 로 확인 |
| biosignal_artifacts | CHECK(kind/status/counts), 표현식 유니크 `uq_biosignal_artifact_slot`(COALESCE) | 모델·alembic `e036a0244002` | 사전검사에서 alias·slot 겹침 확인(정규화 중복은 §3 보강 규칙: 동일하면 삭제) | 구현 완료 |
| eeg_feature_windows | 부분 유니크(play_group NULL) | 모델 | 실제 쪽 0건 → 충돌 없음 | 사전검사 |
| 모든 측정 테이블 | FK → session_participants `ON DELETE CASCADE` | 모델 | 참가자 행을 지우지 않으므로 무영향 | – |
| DDL 권한 | `ALTER TABLE … DISABLE TRIGGER` 는 테이블 소유자(또는 superuser) 필요, ACCESS EXCLUSIVE 락 | PG | 운영 DB 접속 계정 권한 확인 필요 | `--rollback-after` 로 사전 확인 |

`--rollback-after`: 백업 저장 → 전 과정·사후 검증(트리거 상태 포함)까지 실행 → 무조건 롤백. 운영에서 영구 변경 없이 실제 apply 경로를 시험할 수 있다. 단 같은 트랜잭션 동안 대상 테이블 행·`biosignal_manifest_revisions` 락이 걸리므로 클래스 진행 중이 아닐 때 실행.
