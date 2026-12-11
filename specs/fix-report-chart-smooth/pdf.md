# 백엔드 PDF·서버 렌더러 시계열 전수 조사 (fix-report-chart-smooth)

범위: `backend/app` 의 SVG 생성 코드 전수(`<svg|<polyline|<path` grep). 서버에 matplotlib/PIL/엑셀 차트 렌더러는 없음.
PDF 는 FE 렌더를 쓰지 않고 서버가 SVG 를 직접 그린다 → 구현 필요.

## 조사표

| # | 파일:함수 | 사용처 | 데이터 | 변경 전 | 처리 |
|---|---|---|---|---|---|
| 1 | `member_report_svg.py:time_series_svg` (나의 매분 값) | 회원 책 PDF v1 지표·여정 | 분 단위 원시 값/norm, 결측 None | 직선 `M/L` | **곡선화** (`_path`→`monotone_path`) |
| 2 | 〃 그룹 중앙(p50) 점선 | 〃 | 분 단위 집계 | 직선 | **곡선화** (집계 좌표 그대로) |
| 3 | 〃 그룹 p25~p75 `<polygon>` 밴드 | 〃 | 집계 | 직선 다각형 | 유지 — FE 도 띠는 직선(경계별 곡선화 시 구간 내 교차 가능) |
| 4 | `member_report_v2_svg.py:time_series_svg_v2` (나의 값) | 회원 책 PDF v2 | 분 단위 값/norm | 직선 | **곡선화** |
| 5 | 〃 그룹 평균 점선 | 〃 | 집계 | 직선 | **곡선화** |
| 6 | `member_report_book.py:_group_chart_svg` | 책 PDF 그룹 기록 쪽 | 그룹 중앙값 매분, 인원 부족 None | `<polyline>` | **곡선화** (`<path>`) |
| 7 | `report_pdf_narrative.py:trend_svg` | 코치 리포트 PDF(`report_pdf_service`) 지표 카드 | timeline, 웹 `smoothSeries` 와 동일 이동평균 후 좌표 | `<polyline>` | **곡선화** (이동평균 결과 좌표 위에 곡선) |
| 8 | `member_report_svg/v2_svg:distribution_svg*` density `<polyline>` | 분포 도표 | 시계열 아님(값 분포 KDE) | polyline | 제외 |
| 9 | `reference_scale_svg`, `dual_bar_svg`, 막대·삼각형 | — | 시계열 아님 | — | 제외 |
| 10 | `report_pdf_service.py:140` 장식 svg | 표지 | 장식 | — | 제외 |
| 11 | `member_report_builder.py` 내 `<svg` | 문자열 매치(차트 생성 아님) | — | — | 제외 |

## 구현

- 신규 `app/services/report_chart_curve.py:monotone_path(pts)` — 단조 3차 에르미트 보간(FE 와 동일 접선)을 SVG `C` 경로로 출력.
  - 모든 원본 좌표를 통과 → 값 불변. 구간 y 는 양 끝 사이를 벗어나지 않음(오버슈트 0), 증감 방향 유지, 극값은 접선 0 으로 부풀지 않음. 강도 0 이면 직선.
  - **강도·접선 모두 FE 와 동일**: 강도는 `report-curve-settings.json`(`curveStrength`)을 pathlib 로 읽고(FE 도 같은 파일 import), 접선은 FE `smooth-curve.ts` 와 같은 Butland 조화평균·끝점 식·강도 혼합식. 결측 단절·단점·2점 직선은 기존 `_runs` 로직 유지.
  - x 비증가(중복) 입력은 직선 폴백.
- 원시 수치 요약(평균·델타·구간 중앙값·축 눈금 등)은 코드 미변경.
- #7 의 이동평균(`_smooth`, `half=max(2, round(n*0.05))`)은 기존 웹 `smoothSeries` 이식 — 이번 변경 이전부터 존재, 이번에 건드리지 않음. FE 가 상수를 바꾸면 동기화 필요(결정 항목).

## 테스트

- `tests/test_report_chart_curve.py` (신규): 공용 JSON 강도, FE 와 공유하는 고정 값(강도 1·0.5) 대조, 강도 0 직선, 빈값·단점·2점, 무작위 200 케이스에서 원 좌표 통과·구간 오버슈트 0·방향 유지·x 단조, 극값·평탄.
- 기존 `<polyline` 단언 3건을 `<path`/stroke 기준으로 갱신(test_sdd070_pdf_metrics, test_sdd329_group_story).

## 추가: 회원 개인 분 단위 실선 표시 전용 극점 완화
- `report-curve-settings.json` 에 `displayPeakWeight: 0.25`(상한 0.25) 한 곳. FE `relaxPeaks`(smooth-curve.ts)·BE `relax_peaks`(report_chart_curve.py) 동일 식: 엄격한 고점/저점을 양쪽 이웃 차이 중 작은 쪽×weight 만큼 이웃 쪽으로 이동. 구간 양 끝 최대 ¼씩이라 증감 부호 보존, 첫·끝점·결측 경계·평탄·단조 불변.
- 적용: `member_report_svg.py`(#1)·`member_report_v2_svg.py`(#4) 내 실선 `_path(relax_peaks(run))` 만. #2·#3·#5·#6·#7·분포·요약·축 미적용.
- 테스트: `test_report_chart_curve.py::test_표시전용_극점완화`(범위·길이·방향·극점·빈/1점·입력 불변·무작위 200).
