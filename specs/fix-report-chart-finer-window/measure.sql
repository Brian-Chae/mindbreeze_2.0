\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '30s';

-- 요청받은 시험 리포트와 세션에만 범위를 한정한다. 결과는 지표별 집계만 반환한다.
WITH target_session AS (
    SELECT id, started_at
    FROM sessions
    WHERE left(id::text, 8) = '927daabf'
), target_report AS (
    SELECT r.session_id, r.participant_id
    FROM reports r JOIN target_session s ON s.id = r.session_id
    WHERE left(r.id::text, 8) = '6ed91d6c' AND r.type = 'client'
      AND r.participant_id IS NOT NULL
), roster AS (
    SELECT s.id AS session_id, s.started_at, p.id AS participant_id,
           CASE WHEN p.id = r.participant_id THEN 'me' ELSE 'group' END AS cohort
    FROM target_session s
    JOIN target_report r ON r.session_id = s.id
    JOIN session_participants p ON p.session_id = s.id
    WHERE (SELECT count(*) FROM target_session) = 1
      AND (SELECT count(*) FROM target_report) = 1
      AND (p.id = r.participant_id OR (
          p.report_included IS TRUE AND p.is_waitlisted IS FALSE AND p.removed_at IS NULL
          AND p.attendance_status IS DISTINCT FROM 'excused'
          AND p.attendance_status IS DISTINCT FROM 'withdrawn'
          AND (p.entered_at IS NOT NULL OR NOT EXISTS (
              SELECT 1 FROM session_participants entered
              WHERE entered.session_id = s.id AND entered.is_waitlisted IS FALSE
                AND entered.entered_at IS NOT NULL
          ))
      ))
), source AS (
    SELECT w.participant_id, p.cohort, w.quality, w.algorithm_version, w.created_at,
           w.rmssd, w.heart_rate, w.focus_index, w.total_neural_activity, w.emotional_stability, w.motion,
           floor(coalesce(w.device_timestamp_ms / 1000, extract(epoch FROM w.created_at)))::bigint AS sec,
           floor(extract(epoch FROM p.started_at))::bigint AS session_sec
    FROM eeg_feature_windows w
    JOIN roster p ON p.session_id = w.session_id AND p.participant_id = w.participant_id
), scoped AS (
    SELECT *, sec - coalesce(session_sec, min(sec) OVER ()) AS rel_sec
    FROM source
), windows AS (
    SELECT participant_id, cohort, rel_sec, metric, value,
           CASE
               WHEN metric = 'rmssd' THEN value > 0 AND (
                   algorithm_version <> '' OR created_at IS NULL
                   OR created_at >= timestamptz '2026-10-26 16:39:00+00'
               )
               WHEN metric IN ('focus_index', 'total_neural_activity', 'emotional_stability')
                   THEN quality IS DISTINCT FROM 'invalid'
               ELSE true
           END AS usable,
           metric IN ('focus_index', 'total_neural_activity', 'emotional_stability') AS is_eeg,
           quality IS DISTINCT FROM 'invalid' AS eeg_ok
    FROM scoped
    CROSS JOIN LATERAL (VALUES
        ('rmssd', rmssd), ('heart_rate', heart_rate), ('focus_index', focus_index),
        ('total_neural_activity', total_neural_activity),
        ('emotional_stability', emotional_stability), ('motion', motion)
    ) m(metric, value)
    WHERE rel_sec >= 0
), seconds AS (
    -- 원시 행이 한 초에 겹치면 그 초의 중앙값을 사용한다. 비어 있는 초는 반복 지속을 끊는다.
    SELECT participant_id, cohort, metric, rel_sec,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY value)
               FILTER (WHERE value > '-Infinity'::float8 AND value < 'Infinity'::float8) AS raw_value,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY value)
               FILTER (WHERE usable AND value > '-Infinity'::float8 AND value < 'Infinity'::float8) AS valid_value,
           bool_or(is_eeg) AS is_eeg, bool_or(eeg_ok) AS eeg_ok
    FROM windows
    GROUP BY participant_id, cohort, metric, rel_sec
), run_edges AS (
    SELECT *,
           lag(rel_sec) OVER seq = rel_sec - 1 AS adjacent,
           lag(raw_value) OVER seq IS NOT DISTINCT FROM raw_value AS repeats
    FROM seconds
    WHERE raw_value IS NOT NULL
    WINDOW seq AS (PARTITION BY participant_id, metric ORDER BY rel_sec)
), run_ids AS (
    SELECT *, sum(CASE WHEN adjacent AND repeats THEN 0 ELSE 1 END)
                  OVER (PARTITION BY participant_id, metric ORDER BY rel_sec) AS run_id
    FROM run_edges
), runs AS (
    SELECT participant_id, cohort, metric, run_id, count(*) AS run_seconds,
           count(*) FILTER (WHERE adjacent AND NOT repeats) AS transitions
    FROM run_ids
    GROUP BY participant_id, cohort, metric, run_id
), cadence AS (
    SELECT cohort, metric, count(DISTINCT participant_id) AS people, sum(run_seconds) AS observed_seconds,
           count(*) AS runs, sum(transitions) AS transitions,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY run_seconds) AS run_p50,
           percentile_cont(0.9) WITHIN GROUP (ORDER BY run_seconds) AS run_p90,
           max(run_seconds) AS run_max,
           round(sum(run_seconds)::numeric / nullif(sum(transitions), 0), 2) AS observed_seconds_per_change
    FROM runs
    GROUP BY cohort, metric
), baseline AS (
    SELECT participant_id, cohort, metric, rel_sec / 60 AS bucket,
           60 AS width, 'mean' AS aggregation, avg(value) FILTER (
               WHERE usable AND value > '-Infinity'::float8 AND value < 'Infinity'::float8
           ) AS point
    FROM windows
    GROUP BY participant_id, cohort, metric, rel_sec / 60
    HAVING 2 * count(*) FILTER (WHERE CASE WHEN is_eeg THEN eeg_ok
        ELSE usable AND value > '-Infinity'::float8 AND value < 'Infinity'::float8 END) >= count(*)
), candidates AS (
    SELECT participant_id, cohort, metric, rel_sec / width AS bucket, width, 'median' AS aggregation,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY valid_value) AS point
    FROM seconds CROSS JOIN (VALUES (10), (15), (30), (60)) w(width)
    GROUP BY participant_id, cohort, metric, width, rel_sec / width
    HAVING 2 * count(*) FILTER (WHERE CASE WHEN is_eeg THEN eeg_ok ELSE valid_value IS NOT NULL END)
        >= count(*)
), person_points AS (
    SELECT * FROM baseline UNION ALL SELECT * FROM candidates
), series_points AS (
    SELECT * FROM person_points
    UNION ALL
    SELECT NULL::uuid, 'group_mean', metric, bucket, width, aggregation, avg(point)
    FROM person_points
    WHERE cohort = 'group' AND point IS NOT NULL
    GROUP BY metric, width, aggregation, bucket
    HAVING count(*) >= 10
), scales AS (
    SELECT participant_id, metric,
           percentile_cont(0.95) WITHIN GROUP (ORDER BY point)
               - percentile_cont(0.05) WITHIN GROUP (ORDER BY point) AS span
    FROM series_points
    WHERE width = 60 AND aggregation = 'mean' AND bucket >= 2
    GROUP BY participant_id, metric
), successive AS (
    SELECT p.*, span,
           CASE WHEN lag(bucket) OVER seq = bucket - 1
                THEN abs(point - lag(point) OVER seq) END AS jump
    FROM series_points p JOIN scales s
        ON p.participant_id IS NOT DISTINCT FROM s.participant_id AND p.metric = s.metric
    WHERE point IS NOT NULL AND bucket * width >= 120
    WINDOW seq AS (PARTITION BY p.participant_id, p.metric, width, aggregation ORDER BY bucket)
), marks AS (
    SELECT cohort, metric, width, aggregation, count(DISTINCT participant_id) AS individual_people,
           count(*) AS points, count(jump) AS adjacent_pairs,
           count(jump) FILTER (WHERE jump = 0) AS flat_pairs,
           count(jump) FILTER (WHERE span > 0) AS scaled_pairs,
           count(jump) FILTER (WHERE span > 0 AND jump > span * 0.1) AS abrupt_pairs,
           round(60.0 * count(jump) FILTER (WHERE span > 0 AND jump > span * 0.1)
               / nullif(width * count(jump) FILTER (WHERE span > 0), 0), 4) AS abrupt_per_observed_minute,
           round((percentile_cont(0.9) WITHIN GROUP (ORDER BY jump / nullif(span, 0)))::numeric, 4)
               AS normalized_jump_p90,
           round((percentile_cont(0.9) WITHIN GROUP (ORDER BY jump / nullif(span, 0))
               FILTER (WHERE jump > 0))::numeric, 4) AS normalized_nonzero_jump_p90,
           round(max(jump / nullif(span, 0))::numeric, 4) AS normalized_jump_max
    FROM successive
    GROUP BY cohort, metric, width, aggregation
)
SELECT jsonb_build_object(
    'sessions', (SELECT count(*) FROM target_session),
    'reports', (SELECT count(*) FROM target_report),
    'participants', (SELECT count(*) FROM roster),
    'rows', (SELECT count(*) FROM source),
    'cadence', (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY metric, cohort), '[]'::jsonb) FROM cadence c),
    'jumps', (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY metric, cohort, width DESC, aggregation), '[]'::jsonb)
              FROM marks m)
) AS measurement;
ROLLBACK;
