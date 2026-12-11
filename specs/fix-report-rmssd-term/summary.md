# 회원 리포트 RMSSD 표시명

## 변경과 적용 범위
- 원인: 지표명과 목차 이름을 서버 v1·v2 생성기/스키마 및 웹 목차에서 각각 정의했다. 변경 전 위치·분류는 `verify.md`, 파일별 검색 줄은 `inventory.md` 참조.
- 신규 생성물의 기본 이름은 `backend/app/core/report_terms.py:9`의 `RMSSD_NAME` 한 줄이다. 웹 목차와 PDF는 저장된 지표 제목을 우선한다. v2 금칙어 검사에서는 완전한 공식 이름만 제외하고, 별도의 ‘불규칙’이나 점수·위험 표현은 계속 검사한다. 수치·방향 판정·해석 문장은 변경하지 않았다.
- 심박수·LF/HF도 속한 ‘심장 리듬·자율신경’ 장 분류, SDNN의 ‘전체 흐름’, 설명 안의 원어와 구형 요약의 약어 순화 규칙은 유지했다. 이 위치를 일괄 치환하면 다른 지표까지 RMSSD로 잘못 표시된다.
- **기존 리포트는 치환하지 않는다.** `backend/app/tasks/report_task.py:800–815`는 생성 시 `content['member_report']`를 저장하고 재생성 실패 시 이전 내용을 이월한다. `backend/app/api/v1/me_reports.py:107–137`은 저장 JSON을 반환하거나 같은 JSON으로 책자를 만든다. 기존 PDF 파일과 저장 문구는 변경하지 않는다. 서버 DB 조회·백필 없음.

## 검증
- 메인 체크아웃 `backend/venv/bin/python -m pytest -q -rs tests/test_report_rmssd_term.py tests/test_member_report_{builder,contract,wording,book,v2_builder,v2_contract,v2_core}.py`: **171 통과**, PyMuPDF 미설치로 v1 PDF 테스트 모듈 하나 수집 생략. macOS에서 `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib` 사용.
- 별도 WeasyPrint 생성 → pypdf 본문 추출: v1·v2 각각 변경 전/후 **4개 PDF 모두 18쪽**. 기존 fixture에서 새 이름 0회, 신규에서 각각 5회·6회.
- `npx --no-install vitest run tests/member-report`: **7파일 88개 통과**. `npx --no-install tsc -b --noEmit` 성공. 기존 `frontend/node_modules`가 실제 디렉터리라 링크 생성·삭제하지 않음.
- 로컬 Chrome + v2 bodycare 예시: 가로 390/768/1194/1440px 모두 새 이름 6회, 가로 넘침 0px. dev 로그인·실데이터·다운로드 전송은 검증 대상 아님.
- 병렬 카드와 겹칠 수 있는 파일: 회원 리포트 책자 렌더러, v1/v2 생성기·문구, 프런트 `lib/member-report/types*.ts` 및 샘플 JSON. 다운로드·그래프 컴포넌트는 미수정.

## 결정 필요
- ‘불규칙성’을 위험·부정맥의 징후로 읽을 수 있다. 설명하려는 것은 인접한 박동 간격의 변화 크기다. 대표님 제안을 기본값으로 유지하되 대안은 **‘심장 박동의 변화 폭(RMSSD)’**, **‘심장 리듬의 여유(RMSSD)’**. 운영 표시명은 공통 상수 한 줄로 변경 가능하며 예시 JSON과 기대값은 그때 동기화한다.
- v2 설명의 ‘몸이 쉬는 흐름과 함께 나타날 수 있어요’, 감소를 요약의 주의 문장에 묶는 구성, v1의 상승 방향 분류는 좋다/나쁘다로 오독할 여지가 있다. 이번 변경은 명칭만 다루며, 해석 수정은 별도 결정이다. 새 점수·종합점수는 추가하지 않았다.

## dev 재확인 시나리오
1. 신규 측정 리포트 웹·태블릿에서 목차·요약·RMSSD 카드·방법 각주를 확인하고 SDNN 카드와 구분한다.
2. 같은 리포트 PDF를 열어 화면과 표시명이 일치하고 잘리거나 겹치지 않는지 확인한다.
3. 변경 전 리포트를 재생성하지 않고 다시 열어 웹·PDF 모두 이전 문구가 유지되는지 확인한다.
