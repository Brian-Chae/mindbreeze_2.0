# 기관관리자 테스트 계정 시드 수정 결과

- `orgadmin@test.com` / `테스트기관관리자` / `org_admin`을 기존 두 계정과 같은 환경변수·해시·멱등 방식으로 추가했다.
- 소속 기준은 `UserOrgMembership`이다(SDD-079). 활성 membership 중 `kind=institution`이며 비활성화되지 않은 기관을 생성 시각·ID 순으로 선택한다. 개인상담소는 `kind=individual`이므로 제외한다.
- 일반 기관이 없으면 새 테스트기관을 만들고 상담사·관리자 소속만 추가한다. 이름만 같은 타 기관은 재사용하지 않는다. 기존 소속·주 소속·담당자·개인상담소는 보존한다. 서비스의 개인상담소 주 소속 자동 승격을 피하기 위해 이 추가 전용 시드에 한해 membership을 직접 추가한다.
- 기존 관리자 역할·주 소속 충돌은 중단한다. CLI 예외는 롤백한다. 계정의 비밀번호·상태 갱신은 기존 동작이다.
- production/prod 환경은 로컬 URL이어도 차단한다. 비운영 환경에서는 로컬 SQLite/PG 및 정확한 mindbreeze-dev RDS 호스트 패턴만 허용한다. query는 PG의 sslmode/connect_timeout/application_name만 허용하고 접속 대상 변경 옵션은 거부한다. 우회 옵션은 없다. CLI의 세션 생성 전과 함수의 실제 bind 검사로 보호한다.

## 검증

- TDD: 기존 코드에서 신규 18개 테스트 실패 확인 → 구현 후 통과. 추가 역할 충돌·SSL 허용도 각각 실패 확인 후 보완했다.
- 최종 집중: `tests/test_seed_test_accounts.py tests/test_sdd220_review_seed.py tests/pg/test_sdd214_reset.py -q` — **33 passed, 13 skipped**, 의존성 deprecation 경고 3건.
- 해시·비밀번호 교체·기관 추가/선택·멱등·보존·운영 가드 외에 실제 FastAPI 로그인과 선택 기관 상담사 목록 API 200까지 확인했다.
- 기존 심사 시드 테스트 7건 통과. PG 전용 재시드 테스트는 세 계정 계약으로 기대값 갱신했으나 실제 PG 실행은 하지 않았다.
- 전체 pytest(`-q --maxfail=1`): **978 passed, 451 skipped, 1 failed**, 39 warnings. `tests/test_data_exports.py::test_migration_can_render_offline`의 Alembic 자식 프로세스를 격리 런처가 차단한 실패다. 제품 코드 실패/전체 통과로 판단하지 않는다. 이 지점 이후 전체 테스트는 미검증이다.
- 실행 런처는 `_env_file=None`, SQLite, test 환경을 주입하고 감사 훅으로 환경파일 읽기·네트워크·자식 프로세스를 차단했다. 서버·dev/prod DB·.env·메일 접근 없음.
- 독립 검증자 읽기 전용 리뷰 완료: 기존 역할 충돌 중단 및 관리자 API 접근 테스트 보완 후 추가 차단 결함 없음. 감독이 diff와 집중 테스트를 재검증했다.
- `git diff --check` 통과. 실제 dev 계정 생성은 OPS 실행 이후에만 확인 가능하다.

## OPS 실행

별도 승인된 dev 반영 후 backend 가상환경에서 기존 dev 설정과 dev RDS 대상을 확인한다. production 설정을 임시 덮어써 우회하지 않는다. 비밀 관리 도구로 `TEST_ACCOUNTS_PASSWORD`를 환경변수에 주입한다. 값은 명령·문서·로그에 남기지 않는다.

```sh
cd <dev 백엔드 경로>
python scripts/seed_test_accounts.py
```

세 계정 모두 주입된 비밀번호로 갱신된다. 기존 두 계정만 있으면 생성 1/갱신 2, 이후 재실행은 생성 0/갱신 3이다. 기관관리자로 로그인해 같은 기관의 상담사 목록을 확인하고 비밀번호 환경변수를 해제한다. 메일 발송은 없다.

머지·develop 푸시·배포·DB 적용은 수행하지 않는다.

## 감독 재검증 실패 수정

- 감독 환경의 실패 6건을 `DATABASE_URL=postgresql://user@example.com/db`, `ENVIRONMENT=production`으로 재현했다(수정 전 6 failed / 19 passed).
- 실제 시드 함수는 이미 `db.get_bind().url`을 검사하고 있었다. 직접 원인은 테스트가 전역 `settings.environment`의 production 기본값에 의존한 것이다. 이전 격리 런처가 이를 test로 바꾸어 실패를 숨겼다.
- 테스트의 seed fixture에서 환경만 test로 명시하고 monkeypatch로 복원한다. database_url은 변경하지 않는다. 운영 거부 테스트는 production을 자체 주입한다. 운영 코드는 변경하지 않았다.
- 원격 설정에서도 실제 SQLite bind로 시드하는 회귀 및 main의 원격 URL 세션 생성 전 차단 회귀를 추가했다.
- 같은 원격 URL·production 환경의 격리 런처로 관련 테스트 **35 passed / 13 skipped**. 독립 읽기 전용 리뷰에서 운영 보호 약화 없음 확인. 전체 테스트는 이번 수정에서 재실행하지 않았다.


## OPS dev 실행 결과 — 2026-10-24

- Brian의 이번 1회 dev 시드 실행 승인 및 감독의 스크립트 1개 전달 승인에 따라 수행했다.
- Deploy Dev run `40047861929`: `c38b8de94f0aec4da8a647b0a35ebcfb50881aa3` 성공 확인. 서버 의존 모듈 9개의 파일·심볼 존재 및 승인 커밋과 SHA-256 일치를 확인했다. 서버의 구 `src/.git`은 배포본 버전 근거로 사용하지 않았다.
- 서비스 경로에 스크립트가 없었다. 승인 커밋의 파일 1개만 `/home/ubuntu/mindbreeze/backend/scripts/seed_test_accounts.py`에 복사했다. 복사 전후 SHA-256: `e47d733556e1f608ff6b3041d26f5166a3d30387ab1cc5e691d6c6a250f1ffe1`. 복사본은 유지했다.
- 서비스와 같은 `backend/venv` 및 `.env.dev` 환경에서 `python scripts/seed_test_accounts.py`를 **1회** 실행했다. 비밀번호는 기존 프로젝트 메모리·야간 도구 비밀 소스의 일치만 확인해 stdin으로 전달하고 자식 프로세스의 `TEST_ACCOUNTS_PASSWORD` 환경변수로만 주입했다. 값·토큰·DB URL·환경파일 본문 출력 없음. 별도 DB 조회·조작 없음. prod 가드 변경·우회 없음.
- 실행 종료 0: **생성 1 / 갱신 2**. 연결 기관: **테스트기관**.
- dev API에서 세 테스트 계정 각각 1회 로그인: 모두 HTTP 200 및 역할 일치. 로그인 응답에는 org_id가 없어 소속 판정은 실제 관리자 화면이 호출한 API로 확인했다. 기관관리자의 소속 상담사 API HTTP 200, `counselor@test.com` 포함 확인. 대시보드 API의 기관명도 일치했다. 개인정보는 위 최소 요약만 보고했다.
- 야간 설정에 `orgadmin@test.com`을 추가하고 기관관리자 건너뜀을 해제했다. 로컬 nightly의 dry-run은 사본 reset/checkout을 생략하도록 보완했고, explore는 기관명·대상 상담사 포함 여부만 수집한다. 서버의 다른 파일은 변경하지 않았다.
- 전체 `mb-e2e-nightly.py --dry-run`: 종료 **0**, 회원 8·상담사 16·기관관리자 13 = **37화면**, 발견 문제 **0**. 세 역할 모두 데스크톱·모바일 로그인 HTTP 200 및 각 홈 진입 확인. 기관명 수집 보완 후 `MAX_PAGES=1` 추가 dry-run도 종료 0, 3역할·기관명·상담사 포함 재확인.
- 읽기 전용 탐색 가드가 채팅 읽음 PUT 1건을 차단했다. 회귀 목록·야간 상태파일·autofix 일시정지 파일의 해시 불변 확인. 외부 발송·push·배포·서비스 재시작·삭제 없음. 서비스 시작 시각은 실행 전후 `2026-10-24 01:04:30 UTC`로 동일하다.
- 독립 검증자는 로컬 변경을 읽기 전용 리뷰했고, 감독은 실제 결과 JSON의 로그인 6건·기관명·상담사 포함 여부를 별도로 확인했다. 증거 및 변경 전 백업: `~/.hermes/share/backups/mb-ops-orgadmin-20261024-101027/`.
- knowledge `0 Personal/Tasks/2026-10.md` MINDBREEZE의 기관관리자 시드 행 완료 및 야간 E2E 행 3역할 반영 완료.

### 남은 위험 및 후속 제안

- 배포 번들에 `backend/scripts/seed_test_accounts.py`가 포함되지 않는다. **이번에는 고치지 않았다.** 별도 작업에서 필요한 수동 운영 스크립트의 번들 포함 또는 검증된 전달 절차를 정할 것을 제안한다.
- 이번 검증은 로그인·읽기 전용 탐색이다. 실제 상담/수업 생성·메일·BLE·운영 환경은 검증 범위에 포함하지 않았다. autofix는 계속 일시정지 상태다.
