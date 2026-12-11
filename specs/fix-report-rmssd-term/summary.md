# 회원 리포트 심박 변이도 표시명 — 확정

신규 리포트는 실제 산출 키를 이용해 `심박 변이도(RMSSD)` 또는 `심박 변이도(SDNN)`를 표시한다. 백엔드 단일 매핑은 `backend/app/core/report_terms.py:3`. 웹·PDF는 서버 저장 제목을 우선하며, 웹 목차에서 제목이 비어 있을 때만 `frontend/src/lib/member-report/hrv-label.ts`를 사용한다. 공식 표시명 전체만 전문용어 검사에서 제외하며 약어 단독 예외는 없다. 계산, 수치, 방향·해석 의미, 결측 처리에는 변경이 없고 점수도 추가하지 않았다.

## 어느 값이 실제로 쓰이나

|회원 리포트 위치|표시하는 값|코드 근거|
|---|---|---|
|v1 개별 지표 쪽·그래프|RMSSD. SDNN으로 대체하지 않는다.|`member_report_builder.py:91,99`, `member_report_metrics.py:54–67`에서 윈도우 값을 독립 키로 매핑|
|v1 안정된 5분 척도·요약|선택한 창에 유효한 RMSSD·SDNN 값을 각각 ms로 표시한다.|`member_report_builder.py:141–151,559–573,659–662`|
|v2 개별 쪽·비교 그래프|RMSSD의 첫 5분 기준 상대 변화. SDNN은 별도 본문 지표 쪽이 아니다.|`member_report_v2_builder.py:199–235,338`|
|v2 가장 편안했던 5분|같은 구간에서 RMSSD와 SDNN의 상대 변화를 **각자 자기 기준값**으로 계산해 따로 표시한다. 산출 불가 항목은 수치를 만들어 넣지 않는다.|`member_report_v2_builder.py:362–373`, `member_report_v2_wording.py:225–230`|

**기존 리포트는 저장 당시 문구를 유지한다.** `backend/app/tasks/report_task.py:800–815`는 생성 성공 시 JSON을 저장하고 실패하면 이전 기록을 이월한다. `backend/app/api/v1/me_reports.py:107–137`은 이 JSON을 반환하거나 그대로 책자를 렌더한다. 과거 기록을 읽을 때의 문자열 치환, DB 조회·백필, 기존 PDF 재작성은 하지 않았다.

## 검증 결과

- 메인 체크아웃 backend/venv의 Python, `DYLD_FALLBACK_LIBRARY_PATH=/opt/homebrew/lib`: 관련 pytest 207개 통과. 기본 환경에서 수집이 생략되었던 v1 PDF 모듈은 임시 위치에 PyMuPDF를 설치해 37개 추가 통과(총 244개).
- 프런트 `npx --no-install vitest run tests/member-report` 7파일 91개 통과, `npx --no-install tsc -b` 성공. 백엔드·프런트 샘플 JSON 동일성 계약 및 저장 제목 우선·빈 제목 대체 경로 포함.
- v1·v2 각 변경 전/후 JSON으로 PDF 4개를 실제 생성·텍스트 추출. 모두 18쪽. 새 표시명(RMSSD/SDNN 각각)은 과거본 0/0회, 신규 v1 5/3회, 신규 v2 6/2회.
- 로컬 Chrome 실제 v2 화면: `captures/hrv-{390,768,1194,1440}.png`. 네 폭 모두 한 화면에 두 제목이 함께 보였고 가로 넘침 0px. 기존 측정값과 해석 본문은 유지했다.
- 이전 공식 이름 및 단일 RMSSD 전용 심볼은 앱·테스트·fixture에서 grep 0건. 개발 서버·실기기·실계정은 미검증. PDF 전송/다운로드 기능은 별도 카드 범위다.

## 남은 위험 / dev 재확인

1. 저장 문구 보존으로 과거·신규 리포트를 나란히 열면 이름이 다르다. 재생성하지 않은 과거본의 웹·PDF로 재확인한다.
2. 미착용·결측·짧은 측정에서는 두 수치를 항상 볼 수 있는 것이 아니다. 신규 실측 리포트에서 있는 지표만 자기 약어와 단위로 표시하는지 본다.
3. 표시명만 바뀌었다. 증가·감소를 좋고 나쁨으로 해석하는 문제는 별도이며, 실제 태블릿·휴대폰의 PDF 뷰어에서 줄바꿈도 재확인한다.
