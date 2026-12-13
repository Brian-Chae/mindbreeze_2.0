# 회원 리포트 심박 변이도 표시명 검증 기준

대표님 확정: `심박 변이도(RMSSD)` / `심박 변이도(SDNN)`을 실제 지표 키와 대조한다. 같은 리포트의 두 카드·값·단위가 구분되는지, 과거 저장 제목 보존, 약어 예외 범위, 구명칭 잔존 0건, pytest·vitest·tsc 및 네 화면 폭의 캡처를 검증한다.

## 최초 조사

|기존 표현|노출 위치(변경 전 줄)|처리|
|---|---|---|
|심장 리듬의 여유|member_report_v2_wording.py:14,222,255, v2_builder.py:218, schemas/member_report_v2.py:424, types-v2.ts:179|카드·목차·그래프·짧은 측정·방법 각주에 공통 표시명. SDNN은 별개 지표|
|RMSSD 단독|member_report_builder.py:98,105,141,487, member_report_book.py:49, member_report_wording.py:242,289, schemas/member_report.py:451, types.ts:155|v1 제목·표·목차·요약의 지표명 변경|
|심장 리듬·자율신경|member_report_builder.py:104–106,571|심박수·LF/HF·안정 5분을 아우르는 분류와 RMSSD 개별 이름을 구분|
|RMSSD 또는 심장 리듬 설명|member_report_builder.py:113,573,585, member_report_wording.py:118, member_report_narrative.py:135, v2 각주|해석 내용 유지. 좋다/나쁘다 판단 추가 금지|
|fixture·테스트|backend/tests/fixtures/member_report{,_v2}, frontend/src/lib/member-report/__fixtures__, 양측 계약·뷰 테스트|레이블 동기화, 약어 금지 예외는 공식 표시명에 한정|
|PDF·안내|report_pdf_narrative.py:160, frontend/src/lib/report/narrative.ts:437|별개 구형 요약의 약어 순화 규칙. 회원 책자와 구분|
|리포트 외|playground의 MetricsPanel/PpgPanel/TrendPanel/NormalizationPanel, EEG 스키마·내보내기·AI 금칙어|측정 도구·개발자 및 다른 기능의 용어는 유지|

검증: 생성기·스키마·웹 목차 및 렌더 시험, SDNN 오표기·약어 중복·조사 점검. DB 접속 없이 저장/조회 코드를 추적하고 기존 문서 표시 정책을 기록. 관련 pytest, vitest, tsc 실행. 점수·판정·수치 산식 변경 없음.
