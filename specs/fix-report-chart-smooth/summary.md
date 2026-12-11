# 리포트 시계열 표시 개선

원인·사용처·데이터 출처는 `frontend.md`, `pdf.md` 표 참조. 수업 집계는 30분 미만 2분, 그 외 5분 버킷이다(`class_report_stats_service.py:31,154`). 원시 EEG 파형을 평활하는 변경이 아니다.

개인 분 단위 선에서만 양옆의 작은 변화폭의 25%만큼 꼭짓점을 완화한다. 모든 점에 이동평균을 씌우거나 EMA를 추가하면 짧은 구간의 변화 시점이 밀리거나 방향이 바뀔 수 있어 제외했다. 그룹·수업 평균에는 이중 평활을 적용하지 않는다. 수치 산출·전후 비교·분포·점수 정책은 변경하지 않았다. 공통 설정은 `backend/app/services/report-curve-settings.json` 한 곳이다.

- 최종 `tsc -b --force` 통과, Vitest 곡선·서사 26건 통과. 전체 실행 기록은 5521 통과·53 실패·7 건너뜀(최종 개인 실선 완화 전 실행). 전체 실패 모두를 기준 커밋과 대조한 것은 아니다.
- 최종 pytest 곡선·PDF 지표·그룹 서사 24 통과·1 실패. 코치 PDF 4쪽 제약에 걸리는 기존 fixture는 변경 전에도 6쪽으로 렌더되어 422다.
- 같은 회원(몸·마음) 및 수업 fixture의 전후 캡처 각 24장: `~/.hermes/share/report-smooth/{before,after}/`. 390/1440 전체·차트 PNG, 390/768/1194/1440 가로 넘침·페이지 오류 0. PDF 자체의 전후 캡처는 포함하지 않는다.
- 충돌 검토: `NarrativeSections.tsx`, `charts-v2.tsx`, `TimeChart.tsx`, `GroupStoryV2.tsx`, `report_pdf_narrative.py`, `member_report_book.py`. 이 카드의 변경은 그래프 생성·테스트에 한정한다.
