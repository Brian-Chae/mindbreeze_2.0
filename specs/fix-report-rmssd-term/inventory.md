# 변경 전 용어 검색 색인

`b95974b7`의 backend·frontend·scripts·docs 추적 텍스트 기준. 표의 숫자는 줄 번호다. 리듬과 약어가 같이 나온 줄은 리듬 열에만 적었다. 지표명·분류·해석·리포트 외 도구의 처리 구분은 verify.md 참조.

|파일|RMSSD만 포함|심장(의) 리듬 계열|
|---|---|---|
|`backend/app/schemas/eeg.py`|14|—|
|`backend/app/schemas/member_report.py`|451|—|
|`backend/app/schemas/member_report_v2.py`|11, 18, 195, 338|424|
|`backend/app/services/ai_meditation_prompts.py`|58|—|
|`backend/app/services/class_report_narrative.py`|422|—|
|`backend/app/services/export_package.py`|560|—|
|`backend/app/services/hrv_recompute_service.py`|1|—|
|`backend/app/services/member_report_book.py`|49|—|
|`backend/app/services/member_report_builder.py`|98, 113, 141, 335, 336, 487, 585|104, 105, 106, 571, 573|
|`backend/app/services/member_report_metrics.py`|66, 102, 115, 130|—|
|`backend/app/services/member_report_narrative.py`|135|—|
|`backend/app/services/member_report_v2_builder.py`|222, 240|218|
|`backend/app/services/member_report_v2_wording.py`|3, 56, 227|14, 222, 255|
|`backend/app/services/member_report_wording.py`|72, 118, 242, 289|—|
|`backend/app/services/normalization_distribution.py`|14|—|
|`backend/app/services/report_narrative.py`|194|—|
|`backend/app/services/report_pdf_narrative.py`|160|—|
|`backend/app/tasks/summary_task.py`|162|—|
|`backend/scripts/recompute_ppg_hrv.py`|1|—|
|`backend/tests/fixtures/member_report/member-report-group-hidden.json`|134, 139, 153, 203, 624, 789, 1709|172, 174, 447, 629, 811|
|`backend/tests/fixtures/member_report/member-report-no-aperiodic-insufficient_window.json`|134, 139, 153, 203, 1751, 2237, 2241, 4920|172, 174, 1007, 1756, 2499|
|`backend/tests/fixtures/member_report/member-report-no-aperiodic-no_raw.json`|134, 139, 153, 203, 1751, 2237, 2241, 4920|172, 174, 1007, 1756, 2499|
|`backend/tests/fixtures/member_report/member-report-no-aperiodic-poor_fit.json`|134, 139, 153, 203, 1751, 2237, 2241, 4920|172, 174, 1007, 1756, 2499|
|`backend/tests/fixtures/member_report/member-report-not-worn.json`|127|—|
|`backend/tests/fixtures/member_report/member-report-partial-missing-rmssd.json`|139, 153, 203, 1751, 4928|172, 174, 1007, 1764|
|`backend/tests/fixtures/member_report/member-report-sample.json`|134, 139, 153, 203, 1751, 2237, 2241, 5663|172, 174, 1007, 1756, 2499|
|`backend/tests/fixtures/member_report/member-report-short.json`|102, 217, 223, 256|175, 222, 269|
|`backend/tests/fixtures/member_report_v2/bodycare.json`|203, 1767|115, 137, 200, 206, 1254, 1259, 1260, 1269, 4066|
|`backend/tests/fixtures/member_report_v2/mindcare.json`|203, 1572|115, 137, 200, 206, 1124, 1129, 1130, 1139, 3140|
|`backend/tests/test_ai_meditation_338.py`|667|—|
|`backend/tests/test_fix_hrv_recompute.py`|1, 141|—|
|`backend/tests/test_member_report_builder.py`|178|—|
|`backend/tests/test_member_report_contract.py`|51, 97|—|
|`backend/tests/test_member_report_metrics.py`|56, 262, 269|—|
|`backend/tests/test_member_report_v2_builder.py`|20|—|
|`backend/tests/test_member_report_v2_contract.py`|27|—|
|`backend/tests/test_member_report_wording.py`|148|—|
|`docs/reviews/store-review-prep-20261023/01-data-flow.md`|32|—|
|`frontend/src/components/member-report/StableFive.tsx`|1|—|
|`frontend/src/components/playground/MetricsPanel.tsx`|117|—|
|`frontend/src/components/playground/NormalizationPanel.tsx`|43|—|
|`frontend/src/components/playground/PpgPanel.tsx`|81|—|
|`frontend/src/components/playground/TrendPanel.tsx`|32|—|
|`frontend/src/hooks/useBand.ts`|242, 337, 380, 912|—|
|`frontend/src/lib/api/session.ts`|185|—|
|`frontend/src/lib/biosignal/feature-collector.ts`|18|—|
|`frontend/src/lib/eeg/AnalysisMetricsService.ts`|3, 79, 101, 266, 295, 296, 608, 616, 639, 643, 697, 699, 708|—|
|`frontend/src/lib/eeg/BasicSignalProcessor.ts`|889, 906|—|
|`frontend/src/lib/eeg/PPGSignalProcessor.ts`|220, 239, 1076, 1100, 1353, 1421, 1463, 1476, 1478, 1485|—|
|`frontend/src/lib/member-report/__fixtures__/member-report-group-hidden.json`|134, 139, 153, 203, 624, 789, 1709|172, 174, 447, 629, 811|
|`frontend/src/lib/member-report/__fixtures__/member-report-no-aperiodic-insufficient_window.json`|134, 139, 153, 203, 1751, 2237, 2241, 4920|172, 174, 1007, 1756, 2499|
|`frontend/src/lib/member-report/__fixtures__/member-report-no-aperiodic-no_raw.json`|134, 139, 153, 203, 1751, 2237, 2241, 4920|172, 174, 1007, 1756, 2499|
|`frontend/src/lib/member-report/__fixtures__/member-report-no-aperiodic-poor_fit.json`|134, 139, 153, 203, 1751, 2237, 2241, 4920|172, 174, 1007, 1756, 2499|
|`frontend/src/lib/member-report/__fixtures__/member-report-not-worn.json`|127|—|
|`frontend/src/lib/member-report/__fixtures__/member-report-partial-missing-rmssd.json`|139, 153, 203, 1751, 4928|172, 174, 1007, 1764|
|`frontend/src/lib/member-report/__fixtures__/member-report-sample.json`|134, 139, 153, 203, 1751, 2237, 2241, 5663|172, 174, 1007, 1756, 2499|
|`frontend/src/lib/member-report/__fixtures__/member-report-short.json`|102, 217, 223, 256|175, 222, 269|
|`frontend/src/lib/member-report/__fixtures__/v2/bodycare.json`|203, 1767|115, 137, 200, 206, 1254, 1259, 1260, 1269, 4066|
|`frontend/src/lib/member-report/__fixtures__/v2/mindcare.json`|203, 1572|115, 137, 200, 206, 1124, 1129, 1130, 1139, 3140|
|`frontend/src/lib/member-report/types-v2.ts`|13, 128|179|
|`frontend/src/lib/member-report/types.ts`|155|—|
|`frontend/src/lib/report/narrative.ts`|437|—|
|`frontend/tests/fix-rmssd-zero-phase.test.ts`|8, 30, 86, 88, 99|—|
|`frontend/tests/member-report-contract.test.ts`|68|—|
|`frontend/tests/member-report-v2-contract.test.ts`|19|—|
|`frontend/tests/member-report-v2-view.test.tsx`|24|—|
|`frontend/tests/member-report-view.test.tsx`|80|—|
|`frontend/tests/sdd244-algorithms.test.ts`|78, 83, 84|—|
