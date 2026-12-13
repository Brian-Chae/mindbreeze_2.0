# 프런트 리포트 그래프 전수조사 · 곡선 적용 (frontend)

## 선택한 방식 (강도 공유)
- **데이터 평활 없음(신규)**. 값·요약·결측은 그대로, 점 사이 "모양"만 단조 3차 에르미트 곡선(오버슈트 없음)으로 연결.
- 모양 강도(0=직선, 1=완전 곡선, 현재 1)는 **`backend/app/services/report-curve-settings.json` 의 `curveStrength` 한 곳**에만 있다. 프런트(`frontend/src/lib/report/smooth-curve.ts`)는 이 JSON 을 상대 경로 import 해 `REPORT_CURVE_STRENGTH` 로 쓰고, PDF(Python `report_chart_curve.py`)는 pathlib 로 읽는다. 접선 알고리즘(Butland 조화평균 접선·끝점 식·강도 볼록 혼합)도 두 구현이 동일하며 고정 값 테스트로 대조한다. SVG(`smoothRunsPath`)와 recharts(`reportCurve`)가 같은 코드를 쓴다. 점 2개 이하는 직선.
- 결측(null)은 구간을 끊어 연결하지 않음(기존 유지). 그룹 띠(±SD, p10~90, p25~75)는 **직선 경계 다각형 유지** — 위·아래 경계를 따로 곡선화하면 접선이 달라 구간 안에서 교차(순서 역전)할 수 있어서다. 직선이면 노드의 lo≤hi 가 구간 전체에서 보존된다(PDF 띠 다각형과도 동일). 띠 위 선(평균·p50)만 곡선.

## 전수조사
| 화면 | 파일 | 데이터 출처 | 기존 선 | 변경 |
|---|---|---|---|---|
| 회원 리포트 v2 시간 그래프(내 선·그룹 평균·±SD 띠) | member-report-v2/charts-v2.tsx `TimeChartV2` | SeriesV2.values/norm, group_band.mean/sd (백엔드 집계) | SVG `M…L` 직선 | 선 곡선, 띠 직선 유지 |
| 회원 리포트 v1 시간 그래프(내 선·p50·p10~90/p25~75 띠) | member-report/TimeChart.tsx | MetricSeries.values/norm, group_band.p10~p90 | SVG 직선 | 선 곡선, 띠 직선 유지 |
| 회원 그룹 서사(본인 측정 없음) | member-report-v2/GroupStoryV2.tsx | GroupStoryChartV2.values (집계) | SVG 직선 | 곡선(집계값 유지) |
| 수업 리포트 흐름 | class-report/FlowChart.tsx | ClassMetric.series(버킷 평균, n≥2) | recharts `linear` | `reportCurve` |
| 코치·회원 서사 리포트 몸/마음 추이 | reports/NarrativeSections.tsx `TrendLineChart` | eeg.timeline → 기존 `smoothSeries`(반경 5%) | `<polyline>` | 곡선(기존 평활 유지, 추가 평활 없음) |
| 세션 EEG 트렌드(리포트 상세) | reports/EegTimeline.tsx | report EEG timeline | recharts `monotone` | `reportCurve`(강도 통일) |
| 분포(KDE) | charts-v2.tsx `DistributionChartV2`, member-report/DistributionChart.tsx | density(이미 KDE 곡선) | 직선 연결 | **미변경**(분포 형태 요약 불변) |
| 제외 | SessionParticipantDetailPanel(실시간 패널), playground, data-center, design/* | 리포트 아님 | – | 미변경 |

## 테스트
- `frontend/tests/report-smooth-curve.test.ts`: 공용 JSON 강도 일치, Python 고정값(강도 1·0.5) 제어점 일치, 띠 직선·비교차, 2점 직선(path·recharts), 끝점 통과, 오버슈트 없음(강도 0/0.5/1·들쑥날쑥·계단·평탄), 단조 보존, 강도 0=직선, 결측 분리, 전부 결측, 띠 닫힘, recharts CurveFactory.
- `tests/narrative-sections.test.cjs`: `<polyline>` 단언을 `path.trend-line`으로 갱신(개수·결측 의미 동일).
- 환경 이슈: `report-modal-pdf`/`report-server-pdf`는 변경 전에도 5175 포트 연결 실패로 실패(무관).

## 추가: 회원 개인 분 단위 실선 표시 전용 극점 완화
- `report-curve-settings.json` 에 `displayPeakWeight: 0.25`(상한 0.25) 한 곳. FE `relaxPeaks`(smooth-curve.ts)·BE `relax_peaks`(report_chart_curve.py) 동일 식: 엄격한 고점/저점을 양쪽 이웃 차이 중 작은 쪽×weight 만큼 이웃 쪽으로 이동. 구간 양 끝 최대 ¼씩이라 증감 부호 보존, 첫·끝점·결측 경계·평탄·단조 불변.
- 적용: `TimeChartV2`·`TimeChart` 의 **내 선(mine)만**(`smoothRunsPath(..., relax=true)`). 그룹 평균/p50·띠·GroupStoryV2·FlowChart·NarrativeSections·EegTimeline·분포·요약·축은 미적용.
- 테스트: `report-smooth-curve.test.ts` 극점 완화 2건(범위·길이·방향·극점·빈/1점·입력 불변).
