"""AI 리포트 생성 Celery 태스크 — SDD-022 단일 content 계약 + EEG 병합

핵심 원칙(§ SDD-022)
  1. null 보존 — 산출 불가는 None. `or 0`/`or {}` 로 0/빈값 치환 금지.
  2. content 하위호환 — headline 유지 + summary 추가.
  3. EEG 는 opt-in 확장 레이어 — feature 윈도우가 있을 때만 지표 산출,
     없으면 status="not_measured" (프론트에서 EEG 섹션 미노출).
"""

import logging
import os
from datetime import datetime, timezone
from uuid import UUID

from celery.exceptions import SoftTimeLimitExceeded
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session as DBSession

from app.models.session import Session, SessionParticipant
from app.models.record import SessionRecord, Report
from app.models.eeg_feature import EEGFeatureWindow
from app.models.normalization_model import NormalizationModel
from app.services import eeg_metrics
from app.services import report_progress_service
from app.services import report_quote
from app.services import report_scope
from app.services.eeg_rollup_service import summarize_hrv_motion
from app.services.report_narrative import build_metrics_summary
from app.services.normalization_score import brain_rest_score, sigmoid_score
from app.tasks.summary_task import _call_narrative_llm

logger = logging.getLogger(__name__)

REPORT_TASK_MAX_RETRIES = 3


def _ensure_aware_dt(dt):
    """naive datetime 을 UTC 로 간주한다 — epoch(ms) 변환 시 로컬 오프셋 오염 방지."""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt

# RPT-02: content.eeg.timeline 이 세션 길이에 선형으로 비대해져 장시간 수업에서 DB 행이
# 커지는 것을 막는다. 포인트 수가 이 값을 넘으면 인접 윈도우를 균등 버킷으로 묶어
# 평균값으로 다운샘플한다(짧은 세션은 원본 유지 → 해상도 손실 없음).
TIMELINE_MAX_POINTS = 300


def _downsample_timeline(points: list[dict], max_points: int = TIMELINE_MAX_POINTS) -> list[dict]:
    """타임라인 포인트가 max_points 를 넘으면 균등 버킷 평균으로 축약한다.

    null 보존 — 버킷 내 해당 필드가 전부 null 이면 결과도 None(0 치환 금지).
    """
    n = len(points)
    if n <= max_points:
        return points
    bucket_size = -(-n // max_points)  # ceil(n / max_points)
    keys = list(points[0].keys())
    result: list[dict] = []
    for start in range(0, n, bucket_size):
        chunk = points[start:start + bucket_size]
        averaged: dict = {}
        for key in keys:
            values = [c[key] for c in chunk if c.get(key) is not None]
            averaged[key] = round(sum(values) / len(values), 4) if values else None
        result.append(averaged)
    return result


def _emit_report_progress(session_id: str, db: DBSession) -> None:
    """SDD-095: 리포트 생성 진행 상태(`report:progress`) 브로드캐스트.

    완료(ready/partial) 시점에 프론트가 조용한 토스트 1회를 띄울 수 있게 push 한다.
    """
    try:
        report_progress_service.emit_report_progress(session_id, db)
    except Exception:  # noqa: BLE001 — WS 실패가 리포트 생성을 막지 않는다.
        logger.warning("[report_task] report:progress emit failed: %s", session_id)


def _ai_summary(record: SessionRecord | None) -> dict:
    """SessionRecord.ai_summary 안전 접근 (dict 아니면 빈 dict).

    ※ 이는 지표값의 null 치환이 아니라 dict 접근 가드다 — 산출 결과의
       None 은 여기서 절대 만들어지지 않는다."""
    if record is None:
        return {}
    summary = record.ai_summary
    return summary if isinstance(summary, dict) else {}


def _ai_record_block(record: SessionRecord | None) -> dict:
    """음성/AI 요약 가용성 계약 — EEG `not_measured` 패턴 준용 (SDD-085).

    마이크 오프(manual) 세션은 status="not_available" + reason="mic_off" 로
    프론트가 요약 섹션을 숨기고 사유를 표기한다.
    신뢰도 낮음(low_confidence)도 동일하게 not_available 로 내려 AI 요약을 숨기되,
    원본 전사문(transcript_segments)은 별도 필드로 유지된다.
    """
    if record is not None and record.status == "manual":
        return {"status": "not_available", "reason": "mic_off"}
    # SDD-085 G5 확장: 오디오 분석 신뢰도 낮음 — AI 요약 미제공(원본 전사문은 유지)
    if record is not None and _ai_summary(record).get("transcript_confidence") == "low":
        return {"status": "not_available", "reason": "low_confidence"}
    if record is None or not (record.transcript and record.transcript.strip()):
        # SDD-228: STT 미제공 빌드는 '말이 없음'이 아니라 별도 사유(stt_disabled)로 구분한다.
        from app.core.ai_features import is_stt_enabled

        return {"status": "not_available", "reason": "no_transcript" if is_stt_enabled() else "stt_disabled"}
    return {"status": "available"}


def _markers(record: SessionRecord | None) -> list[dict]:
    """마커를 UI 계약 [{label, value}] 로 정규화한다."""
    if record is None or not record.markers:
        return []
    out: list[dict] = []
    for m in record.markers:
        if isinstance(m, dict):
            label = m.get("label") or m.get("title") or m.get("type")
            if label is None:
                continue
            out.append({"label": str(label), "value": m.get("value", "")})
        elif isinstance(m, str):
            out.append({"label": m, "value": ""})
    return out


def _longest_usable_run(windows: list[EEGFeatureWindow]) -> int:
    """quality 가 valid/degraded 인 연속 윈도우의 최장 길이 (§A4.4)."""
    longest = run = 0
    for w in windows:
        if w.quality in ("valid", "degraded"):
            run += 1
            longest = max(longest, run)
        else:
            run = 0
    return longest


# SDD-122: 리포트 데이터 유실 표시 기반 — 유실(비정상)과 미측정(정상) 구분.
def _measurement_intent(
    session_id: UUID,
    participant_id: UUID | None,
    windows: list[EEGFeatureWindow],
    db: DBSession,
    participant_ids: list[UUID] | None = None,
) -> str:
    """밴드 측정 시도 여부 — 윈도우 존재 OR 실제 연결(band_connected) 기록.

    LINK BAND는 자체 저장소가 없어(실시간 스트리밍만) 연결이 끊기면 그 구간은 즉시
    영구 유실된다. 미측정(밴드 미연결 = 정상)과 유실(연결했으나 윈도우 0 = 비정상)을
    구분하는 근거가 된다.
    """
    if windows:
        return "yes"
    conditions = [SessionParticipant.session_id == session_id]
    if participant_ids is not None:
        # SDD-209(B3): 리포트에 반영하기로 한 참가자들만 대상으로 연결 여부를 본다.
        conditions.append(SessionParticipant.id.in_(participant_ids))
    elif participant_id is not None:
        conditions.append(SessionParticipant.id == participant_id)
    conditions.append(SessionParticipant.band_connected.is_(True))
    return "yes" if db.query(SessionParticipant).filter(*conditions).first() else "no"


def _coverage_ratio(windows: list[EEGFeatureWindow], started_at, ended_at) -> float | None:
    """유효(valid) 측정 비율 — 유효 윈도우 시간 / 세션 유효 시간.

    EEG-COVERAGE-008: 'coverage' 의 유효구간 정의를 eeg_rollup_service(coverage =
    valid_count / resolution, quality == 'valid' 만)와 통일한다. 이전에는 여기서만
    degraded 를 유효로 셈해 두 화면의 coverage 가 어긋났다.

    세션 경계(started_at~ended_at)가 없으면 None — 신뢰도 하향 판정을 못 하도록
    (과잉 라벨 방지). 윈도우는 1개 ≈ 1초(0-based 초 인덱스).
    """
    usable = sum(1 for w in windows if w.quality == "valid")
    if started_at is not None and ended_at is not None:
        seconds = (ended_at - started_at).total_seconds()
        if seconds > 0:
            return min(1.0, round(usable / seconds, 4))
    return None


def _loss_reason(windows: list[EEGFeatureWindow]) -> str | None:
    """품질 하향 사유(윈도우 존재 시) — valid 없이 저품질뿐이면 low_quality."""
    if not windows:
        return "band_disconnect"
    if not any(w.quality == "valid" for w in windows):
        return "low_quality"
    return None


def _build_eeg_content(
    session_id: UUID,
    db: DBSession,
    participant_id: UUID | None = None,
    *,
    started_at=None,
    ended_at=None,
    session_wide: bool = False,
    participant_ids: list[UUID] | None = None,
) -> dict:
    """EEGFeatureWindow 시계열 → content.eeg 단일 계약 블록.

    윈도우가 없으면(미착용/미수집) status="not_measured" — 프론트에서 섹션 숨김.
    SDD-088: 오픈(대기실) 중 수집된 EEG는 표시용일 뿐 분석 대상이 아니므로,
    started_at ~ ended_at 구간의 윈도우만 집계한다(경계 미전달 시 전체 유지 — 하위 호환).
    FUNC-06: participant_id 가 주어지면 해당 참가자만 집계한다(counselor 포함).
    세션 전체 합산은 session_wide=True 로 명시한다.
    SDD-209(B3): participant_ids 가 주어지면(session_wide 경로) 그 참가자들의 윈도우만 합산한다 —
    상담사 리포트가 리포트 반영에 동의한 참가자 전원의 집계를 내기 위한 필터(제외 참가자 기여분 0).
    FUNC-05(EEG-REPORT-BOUNDARY): 경계는 device_timestamp_ms(디바이스 측정 시각)를
    우선 사용하고, 없으면 created_at(서버 저장 시각)으로 폴백한다 — 오프라인 큐/지연
    업로드로 서버 저장이 세션 종료 이후가 된 윈도우가 누락되지 않게 한다.
    """
    q = db.query(EEGFeatureWindow).filter(EEGFeatureWindow.session_id == session_id)
    if participant_id is not None and not session_wide:
        q = q.filter(EEGFeatureWindow.participant_id == participant_id)
    if session_wide and participant_ids is not None:
        q = q.filter(EEGFeatureWindow.participant_id.in_(participant_ids))
    if started_at is not None:
        start_ms = int(_ensure_aware_dt(started_at).timestamp() * 1000)
        q = q.filter(or_(
            and_(
                EEGFeatureWindow.device_timestamp_ms.isnot(None),
                EEGFeatureWindow.device_timestamp_ms >= start_ms,
            ),
            and_(
                EEGFeatureWindow.device_timestamp_ms.is_(None),
                EEGFeatureWindow.created_at >= started_at,
            ),
        ))
    if ended_at is not None:
        end_ms = int(_ensure_aware_dt(ended_at).timestamp() * 1000)
        q = q.filter(or_(
            and_(
                EEGFeatureWindow.device_timestamp_ms.isnot(None),
                EEGFeatureWindow.device_timestamp_ms <= end_ms,
            ),
            and_(
                EEGFeatureWindow.device_timestamp_ms.is_(None),
                EEGFeatureWindow.created_at <= ended_at,
            ),
        ))
    windows = q.order_by(EEGFeatureWindow.window_index).all()
    # SDD-122: 유실(비정상)과 미측정(정상) 구분 — 밴드 연결/시도 여부로 판정.
    intent = _measurement_intent(session_id, participant_id, windows, db, participant_ids)
    if not windows:
        if intent == "yes":
            # 연결했으나 윈도우 0 → 전 구간 유실(lost). 숨기지 않고 표시한다.
            return {
                "status": "lost",
                "loss_reason": "band_disconnect",
                "coverage_ratio": 0.0,
            }
        return {"status": "not_measured"}

    def series(attr: str) -> list:
        return [getattr(w, attr) for w in windows]

    total = len(windows)
    valid = sum(1 for w in windows if w.quality == "valid")
    degraded = sum(1 for w in windows if w.quality == "degraded")
    longest = _longest_usable_run(windows)

    # 활성 표준 모델 조회 — 있으면 sigmoid 정규화, 없으면 코호트 상수 fallback (SDD-041)
    # SDD-069: 활성 모델이 없으면 가장 최근 계산된 모델을 기본으로 적용
    active_model = (
        db.query(NormalizationModel)
        .filter(NormalizationModel.is_active.is_(True))
        .first()
    )
    if active_model is None:
        active_model = (
            db.query(NormalizationModel)
            .order_by(NormalizationModel.version.desc(), NormalizationModel.id.desc())
            .first()
        )
    normalization_params = active_model.params if active_model else None
    normalization_version = active_model.version if active_model else None

    try:
        m = eeg_metrics.compute_session_metrics(
            focus_index=series("focus_index"),
            cognitive_load=series("cognitive_load"),
            relaxation_index=series("relaxation_index"),
            stress_index=series("stress_index"),
            emotional_stability=series("emotional_stability"),
            total_neural_activity=series("total_neural_activity"),
            faa=series("faa"),
            hemispheric_balance=series("hemispheric_balance"),
            windows_total=total,
            windows_valid=valid,
            windows_degraded=degraded,
            longest_usable_run=longest,
            normalization_params=normalization_params,
            normalization_version=normalization_version,
        )
    except Exception as exc:  # noqa: BLE001
        logger.exception("[report_task] EEG 지표 산출 실패: %s", exc)
        return {"status": "not_measured"}

    # 7지표 — null 보존 (0 치환 금지)
    metrics = {k: getattr(m, k) for k in eeg_metrics.DEFAULT_SCORE_WEIGHTS}
    # 마음·몸 지표 타임라인 (SDD-114)
    #   X축 t: device_timestamp_ms 기준 상대 초. window_index(≈10Hz 스트림 순번
    #   카운터, 1당 ~100.9ms)를 초로 오해해 시간축이 ~10배 과장되던 버그를 제거한다.
    #   디바이스 타임스탬프가 없으면 t=None (프론트가 레거시 축으로 폴백).
    #   마음 지표(집중/이완/스트레스/감정안정도)는 원천 스케일이 제각각(0~100·0~1·
    #   0.7~4853·0.0002~24.8)이라, compute_session_metrics 와 동일한 매핑으로 윈도우마다
    #   0~100 정규화해 내려준다(프론트의 반쪽 정규화·stress 역산 프록시 제거).
    base_ts = min(
        (w.device_timestamp_ms for w in windows if w.device_timestamp_ms is not None),
        default=None,
    )
    # SDD-114 회귀 수정: 마음 지표 타임라인도 세션 스코어와 동일하게
    # 표준 모델(sigmoid) 우선, 코호트 상수(percentile) fallback (SDD-041).
    std_params = normalization_params if isinstance(normalization_params, dict) else {}

    def mind_score(key: str, raw, fallback):
        """마음 지표 정규화: 표준 모델(sigmoid) 우선, 코호트 상수 fallback."""
        score = sigmoid_score(key, raw, std_params.get(key))
        return score if score is not None else fallback(raw)

    timeline = _downsample_timeline([
        {
            "t": (
                (w.device_timestamp_ms - base_ts) / 1000.0
                if (base_ts is not None and w.device_timestamp_ms is not None)
                else None
            ),
            "concentration": mind_score("focusIndex", w.focus_index, eeg_metrics.normalize_focus),
            # 이완도 = 두뇌 휴식(TNA 반전, 모델 없으면 None) — 웹·Rust 와 동일 정의
            "relaxation": brain_rest_score(w.total_neural_activity, std_params),
            "stress": mind_score("stressIndex", w.stress_index, eeg_metrics.normalize_stress),
            "emotional_stability": mind_score(
                "emotionalStability", w.emotional_stability, eeg_metrics.normalize_emotional_stability
            ),
            "heart_rate": w.heart_rate,
            "respiratory_rate": w.respiratory_rate,
            "sdnn": w.sdnn,
            "rmssd": w.rmssd,
            "lf_power": w.lf_power,
            "hf_power": w.hf_power,
            "lf_hf_ratio": w.lf_hf_ratio,
            "motion": w.motion,
        }
        for w in windows
    ])
    return {
        **summarize_hrv_motion(windows),
        "status": m.session_status,
        "loss_reason": _loss_reason(windows),
        "coverage_ratio": _coverage_ratio(windows, started_at, ended_at),
        "reliability": m.eeg_reliability,
        "drowsiness_flag": bool(m.drowsiness_flag),
        "score": m.meditation_total_score,  # 종합점수 — null 보존
        "metrics": metrics,
        # 두뇌휴식도 = relaxation_score 단일 소스 (§ SDD-022)
        "summary_labels": {"relaxation_score": "두뇌휴식도"},
        "timeline": timeline,
        "narrative": _call_narrative_llm(build_metrics_summary(windows, m.session_status), db),
        "normalization_source": m.normalization_source,
        "normalization_version": m.normalization_version,
    }


def _counselor_content(session: Session, record: SessionRecord | None, eeg_block: dict) -> dict:
    # STT 발화자 구분 segments — Gemini diarization 결과(ai_summary.segments)
    segments = _ai_summary(record).get("segments") if record else None
    return {
        "title": session.title or f"{session.type} 세션 리포트",
        "session_type": session.type,
        "scheduled_at": session.scheduled_at.isoformat() if session.scheduled_at else None,
        # AI 리뷰(summary/sections) 제거 — 1차는 원본 데이터(영상+STT) 기반으로 재구성
        "markers": _markers(record),
        "counselor_notes": (record.counselor_notes if record else None),
        "eeg": eeg_block,
        # SDD-085: 음성/AI 요약 가용성 — 마이크 오프 시 not_available + 사유
        "ai_record": _ai_record_block(record),
        # 신규: STT 발화자 구분 기록지 + 영상 리플레이 소스
        "transcript_segments": segments,
        "video": (
            {
                # STG-13: 내부 S3 object key 는 클라이언트에 노출하지 않는다. 재생은
                # /sessions/{id}/video/url 이 권한 확인 후 presigned URL 을 발급한다.
                # content 에는 가용 여부(available)와 상태만 담는다.
                "available": bool(record.video_s3_key),
                "status": record.video_status,
            }
            if record
            else None
        ),
        "approved": False,
    }


def _client_content(session: Session, record: SessionRecord | None, eeg_block: dict) -> dict:
    return {
        "title": session.title or "내 마음 리포트",
        "session_type": session.type,
        "scheduled_at": session.scheduled_at.isoformat() if session.scheduled_at else None,
        # AI 리뷰(summary/insights) 제거 — 1차는 뇌파(EEG) 기반 분석 리포트로 재구성
        "greeting": "오늘 세션을 함께해주셔서 감사합니다.",
        "eeg": eeg_block,
        # SDD-085: 음성/AI 요약 가용성 — 마이크 오프 시 not_available + 사유
        "ai_record": _ai_record_block(record),
        "approved": False,
    }


# SDD-027: EEG 품질 게이트(§A4.4) status → 데이터 신뢰도(data_credibility) 파생.
# not_measured(EEG 미측정)는 신뢰도 개념이 없으므로 None 유지(0/'low' 치환 금지).
# SDD-122: 유실(lost)과 커버리지<50%는 "very_low" 추가(신뢰도 매우 낮음).
_CREDIBILITY_BY_EEG_STATUS = {
    "valid": "high",
    "degraded": "medium",
    "invalid": "low",
    "insufficient": "low",
    "lost": "very_low",
}


def _derive_data_credibility(eeg_block: dict) -> str | None:
    """content.eeg 품질 게이트에서 데이터 신뢰도를 파생한다(미측정이면 None).

    SDD-122(B2): 유실(lost)이거나 유효 커버리지 < 50%면 "very_low" 로 하향한다.
    """
    if not isinstance(eeg_block, dict):
        return None
    status = eeg_block.get("status")
    if status == "not_measured":
        return None
    if status == "lost":
        return "very_low"
    coverage = eeg_block.get("coverage_ratio")
    if coverage is not None and coverage < 0.5:
        return "very_low"
    return _CREDIBILITY_BY_EEG_STATUS.get(status or "")


def _maybe_enqueue_client_report_email(report: Report, db: DBSession) -> None:
    """FUNC-04: 리포트 생성 완료 시 신청된 내담자에게 메일 발송을 예약한다.

    대상은 client 리포트 + participant.report_email 이 설정된 경우에 한한다.
    승인 전(pending_review)이면 deliver_report_email 이 상태 문자열만 반환하고
    실발송하지 않으므로, 승인 후 재요청 없이도 발송 경로가 이어진다.
    브로커 장애 등 예약 실패는 리포트 생성 자체를 막지 않는다(best-effort).
    """
    if report.type != "client" or not report.participant_id:
        return
    if report.status not in ("pending_review", "completed"):
        return
    participant = (
        db.query(SessionParticipant)
        .filter(
            SessionParticipant.id == report.participant_id,
            SessionParticipant.session_id == report.session_id,
        )
        .first()
    )
    from app.services.report_service import fill_member_report_email

    if not fill_member_report_email(participant, db):
        return
    if participant.report_email_sent_at is not None:
        return
    if not participant.report_included:
        # SDD-209(B3): 리포트 반영을 제외한 참가자에게는 메일을 보내지 않는다.
        return
    try:
        from app.services.report_email_service import enqueue_report_email

        enqueue_report_email(str(report.id))
    except Exception:  # noqa: BLE001 — 브로커 장애 시에도 리포트 생성은 완료로 유지
        logger.exception(
            "[report_task] 내담자 리포트 메일 예약 실패: report_id=%s participant_id=%s",
            report.id,
            report.participant_id,
        )


REPORT_GENERATION_LOCK_TTL_SEC = 600  # 태스크 time_limit(360s)보다 길게 — 죽은 워커의 락은 TTL 로 풀린다


def _acquire_generation_lock(report_id: str) -> tuple[bool, object | None]:
    """SDD-329 B: 같은 리포트의 동시 생성을 막는 Redis 락(SET NX EX). (획득 여부, 해제용 토큰).

    Redis 장애·미설정이면 (True, None) — 락 없이 기존 동작으로 진행한다(안전망이 본 흐름을 막지 않는다).
    """
    try:
        import uuid as _uuid

        from app.services.pipeline_backlog_service import get_redis_client

        token = _uuid.uuid4().hex
        ok = get_redis_client().set(f"report_gen_lock:{report_id}", token, nx=True, ex=REPORT_GENERATION_LOCK_TTL_SEC)
        return (True, token) if ok else (False, None)
    except Exception:  # noqa: BLE001
        logger.warning("[report_task] 생성 락 사용 불가 — 락 없이 진행: report_id=%s", report_id, exc_info=True)
        return True, None


def _release_generation_lock(report_id: str, token: object | None) -> None:
    if token is None:
        return
    try:
        from app.services.pipeline_backlog_service import get_redis_client

        client = get_redis_client()
        key = f"report_gen_lock:{report_id}"
        if client.get(key) in (token, str(token).encode()):  # 내 락일 때만 해제
            client.delete(key)
    except Exception:  # noqa: BLE001 — 해제 실패는 TTL 로 풀린다
        logger.warning("[report_task] 생성 락 해제 실패: report_id=%s", report_id, exc_info=True)


def _latest_approval(report: Report, db: DBSession) -> tuple[bool, dict | None]:
    """SDD-329 B: DB 의 최신 승인 상태를 행 잠금(FOR UPDATE)으로 다시 읽는다. (승인됨 여부, 최신 content).

    생성 시작 시 스냅샷한 was_approved 는 생성 중에 일어난 승인(자동 승인 포함)을 모른다.
    아직 flush 되지 않은 변경을 읽기가 밀어내지 않도록 autoflush 를 끈다.
    """
    with db.no_autoflush:
        row = (
            db.query(Report.status, Report.content)
            .filter(Report.id == report.id)
            .with_for_update()
            .first()
        )
    if row is None:
        return False, None
    return row[0] == "completed", row[1] if isinstance(row[1], dict) else None


def generate_report_inline(report_id: str, db: DBSession) -> Report | None:
    """리포트 생성. 같은 리포트의 동시 생성은 Redis 락으로 하나만 진행한다(SDD-329 B)."""
    acquired, token = _acquire_generation_lock(report_id)
    if not acquired:
        logger.warning("[report_task] 이미 생성 중 — 중복 생성 건너뜀: report_id=%s", report_id)
        report = db.query(Report).filter(Report.id == UUID(report_id)).first()
        if report is not None:
            db.refresh(report)
        return report
    try:
        return _generate_report_inline(report_id, db)
    finally:
        _release_generation_lock(report_id, token)


def generate_and_auto_approve(report_id: str, db: DBSession) -> Report | None:
    """SDD-340: 개별 생성(tasks.report) — 생성 후 세션 일괄 경로와 같은 자동 승인 규칙을 적용한다.

    생성 락에 막혀 건너뛴 경우엔 리포트가 아직 생성 중이라 승인하지 않는다(락을 잡은 쪽이 승인한다).
    승인 실패는 생성 결과를 되돌리지 않고 로그로 남긴다.
    """
    report = generate_report_inline(report_id, db)
    try:
        from app.services import report_service

        report_service.auto_approve_generated_report(report_id, db)
    except Exception:  # noqa: BLE001
        db.rollback()
        logger.exception("[report_task] 개별 생성 후 자동 승인 실패: report_id=%s", report_id)
    return report


def _generate_report_inline(report_id: str, db: DBSession) -> Report | None:
    rid = UUID(report_id)
    report = db.query(Report).filter(Report.id == rid).first()
    if not report:
        logger.warning("[report_task] report not found: report_id=%s", report_id)
        return None
    session = db.query(Session).filter(Session.id == report.session_id).first()
    if not session:
        logger.warning(
            "[report_task] session not found: report_id=%s session_id=%s",
            report.id,
            report.session_id,
        )
        return report

    record = db.query(SessionRecord).filter(SessionRecord.session_id == session.id).first()

    # RPT-REGEN-005: 재생성 전 승인 게이트/내용을 스냅샷한다.
    #   완료(승인) 리포트를 재생성해도 승인(status="completed")이 취소되지 않도록 한다.
    previous_status = report.status
    previous_content = report.content
    previous_credibility = report.data_credibility
    previous_generation_status = report.generation_status
    was_approved = previous_status == "completed"

    # SDD-095: 리포트 생성 시작 — 진행 상태를 '처리 중'으로 반영한다.
    # (프론트 종료 화면 스텝퍼의 '리포트 완료' 스텝이 active 로 표시된다)
    report.generation_status = report_progress_service.GENERATION_PROCESSING
    # SDD-101 후속: 이전 실패 잔재(status=error / generation_error)를 리셋한다.
    # 재생성 진행 중에도 /reports 목록이 '생성 실패'로 오표시되지 않도록 승인 게이트를 대기로 되돌린다.
    # RPT-REGEN-005: 단, 이미 승인(completed)된 리포트는 승인 게이트를 되돌리지 않는다.
    if not was_approved:
        report.status = "pending_analysis"
    report.generation_error = None
    # SDD-095 후속(워치독): processing 진입 시각 기록 — beat 스윕이 먹통을 감지하는 기준
    # SDD-137: 재생성 시에도 시작 시각을 리셋 — 이전 시각이 남아 워치독이 즉시 '먹통'으로 오판하는 것을 방지.
    report.generation_started_at = datetime.now(timezone.utc)
    db.commit()

    failed = False
    try:
        scope = report_scope.scope_for_session(session.id, db)
        if report.type == "client" and scope.is_excluded(report.participant_id):
            # SDD-209(B3): 리포트 반영을 제외한 참가자 본인 리포트 — 지표·서사·기록 없이 안내만.
            eeg_block = report_scope.excluded_eeg_block()
            content = report_scope.client_excluded_content(
                session.title,
                session.type,
                session.scheduled_at.isoformat() if session.scheduled_at else None,
            )
        elif report.type != "client" and scope.has_participants:
            # SDD-209(B3): 상담사 리포트 = 리포트 반영에 동의한 참가자 전원의 집계(1:1 은 그 1명).
            # 전원 제외면 EEG 를 비우고 안내만. 공통 녹음 파생(발화 기록·영상·AI 요약)은 제외자가 1명이라도
            # 있으면 넣지 않는다(원본은 보존).
            if scope.all_excluded:
                eeg_block = report_scope.excluded_eeg_block()
            else:
                eeg_block = _build_eeg_content(
                    session.id,
                    db,
                    None,
                    started_at=session.started_at,
                    ended_at=session.ended_at,
                    session_wide=True,
                    participant_ids=sorted(scope.included_ids, key=str),
                )
            content = _counselor_content(session, record, eeg_block)
            if scope.any_excluded:
                content = report_scope.strip_counselor_shared_sources(content)
            content["report_scope"] = report_scope.scope_marker(scope)
        else:
            # SDD-088: 대기실(open) 중 수집 EEG 제외 — started_at~ended_at 구간만 집계
            # FUNC-06: counselor 도 report.participant_id 로 집계 대상을 좁힌다(전체 참여자
            # 혼합 방지). 참여자 미지정 세션 단위 집계는 session_wide=True 로 명시한다.
            eeg_block = _build_eeg_content(
                session.id,
                db,
                report.participant_id,
                started_at=session.started_at,
                ended_at=session.ended_at,
                session_wide=report.participant_id is None,
            )
            if report.type == "client":
                # 그룹 세션의 공통 녹음 요약은 다른 참가자의 상담 내용을 포함할 수 있다.
                client_record = None if session.participant_mode == "group" else record
                content = _client_content(session, client_record, eeg_block)
                content["report_scope"] = report_scope.scope_marker(scope)
            else:
                content = _counselor_content(session, record, eeg_block)
        # SDD-237: 명상 클래스 회차의 상담사용 리포트만 클래스 통계 블록을 추가한다(상담 도메인은 무변경).
        if report.type != "client":
            from app.services.report_service import report_domain

            if report_domain(session) == "meditation":
                _attach_class_report(content, previous_content, session, db)
        # SDD-027: 분석 성공 → 승인 게이트(pending_review) 로 전이 + 신뢰도 파생
        report.data_credibility = _derive_data_credibility(eeg_block)
        # RPT-REGEN-005: 이미 승인된 리포트는 재생성 후에도 승인(completed)을 유지한다.
        report.status = "completed" if was_approved else "pending_review"
    except Exception as exc:  # noqa: BLE001
        logger.exception(
            "[report_task] generate failed: report_id=%s session_id=%s participant_id=%s error=%s",
            report.id,
            session.id,
            report.participant_id,
            exc,
        )
        failed = True
        error_message = str(exc)
        # SDD-101: 실패 사유를 generation_error 에 기록(50자) — /reports 목록에서 로그로 노출.
        report.generation_error = (f"{type(exc).__name__}: {exc}")[:50]
        if was_approved:
            # RPT-REGEN-005: 승인 리포트 재생성 실패 — 기존 승인 내용을 보존한다(덮어쓰기 금지).
            report.status = "completed"
            report.data_credibility = previous_credibility
            report.generation_status = previous_generation_status
            content = previous_content if isinstance(previous_content, dict) else {}
        else:
            content = {
                "headline": "리포트 생성 실패",
                "error": error_message,
                "error_message": error_message,
                "fallback": True,
            }
            # SDD-027: 분석 실패 → error 상태(신뢰도 판정 불가 — None 유지)
            report.status = "error"
            report.data_credibility = None
        # SDD-093: 리포트 생성 실패 알림 발화
        # SDD-211(U3 변경): 호스트(상담사)에게만 보낸다. 회원에게는 '리뷰 중' 으로만 보이므로 실패 알림을 중단한다.
        try:
            from app.services import notification_service

            if report.user_id:
                notification_service.notify_event(
                    "report_generation_failed",
                    session.host_id,
                    {
                        "title": "리포트 생성에 실패했습니다",
                        "body": f"'{session.title or '세션'}' 리포트 생성 중 오류가 발생했습니다.",
                        "extra": notification_service.build_standard_extra(
                            "report_generation_failed", "report", str(report.id),
                        ),
                    },
                    db,
                )
        except Exception:  # noqa: BLE001 — 알림 실패가 리포트 상태 반영을 막지 않도록
            # MB-ERR-005: 알림 발화 실패를 삼키지 않고 로그로 남긴다(원인 진단 가능하게).
            logger.exception(
                "[report_task] 리포트 생성 실패 알림 발화 실패: report_id=%s user_id=%s",
                report.id,
                report.user_id,
            )

    # SDD-087: content 통째 교체로 기존 상담사 코멘트가 유실되지 않게 이월한다 (방어 가드)
    prev = report.content if isinstance(report.content, dict) else {}
    prev_comment = prev.get("counselor_comment")
    excluded_stub = isinstance(content.get("report_scope"), dict) and content["report_scope"].get("excluded")
    if (
        isinstance(prev_comment, str)
        and prev_comment.strip()
        and "counselor_comment" not in content
        and not excluded_stub  # SDD-209(B3): 제외한 참가자의 리포트에는 기존 코멘트도 이월하지 않는다
    ):
        content["counselor_comment"] = prev_comment

    # SDD-237: 생성 실패 스텁이 상담사 수정본이 든 클래스 블록을 지우지 않도록 이월한다.
    prev_class_report = prev.get("class_report")
    if report.type != "client" and isinstance(prev_class_report, dict) and "class_report" not in content:
        content["class_report"] = prev_class_report

    # SDD-318 F-C: 인용 한 줄(quote) — 회원(client) 리포트 전용. 항상 문자열 또는 None.
    # 코치(counselor) 리포트 content 는 종전 생성기 결과와 같아야 하므로(SDD-237 회귀) 건드리지 않는다.
    # 제외 참가자·그룹·실패 스텁은 None.
    if report.type == "client":
        scope_info = content.get("report_scope") if isinstance(content.get("report_scope"), dict) else {}
        quote_excluded = bool(scope_info.get("excluded")) or bool(scope_info.get("excluded_participants"))
        try:
            report_quote.attach_quote(content, session, record, prev, excluded=quote_excluded)
        except Exception:  # noqa: BLE001 — 인용 실패가 리포트 저장을 막지 않는다.
            logger.exception("[report_task] quote 생성 실패: report_id=%s", report.id)
            content["quote"] = None

    # SDD-327 T5: 명상 클래스 회차의 회원(client) 리포트에 v11 개인 리포트(member_report)를 병행 저장한다.
    # 기존 4쪽 서사형 content 는 그대로 두고, 실패해도 리포트 상태·저장을 막지 않는다.
    if report.type == "client":
        _attach_member_report(content, prev, report, session, db)

    # SDD-329 B: 생성 중에 승인(자동 포함)이 끝났다면 오래된 was_approved 로 승인을 되돌리지 않는다.
    #   저장 직전에 최신 DB 상태를 행 잠금으로 다시 읽고, 승인 완료면 status·content.approved 를 유지한다.
    latest_approved, latest_content = _latest_approval(report, db)
    if latest_approved and not was_approved:
        logger.warning(
            "[report_task] 승인 역행 차단: report_id=%s 생성 중 승인됨 — completed 유지 (생성 결과 status=%s)",
            report.id, report.status,
        )
        if failed:
            content = dict(latest_content or {})  # 실패 스텁이 승인된 본문을 덮지 않게 한다
            report.data_credibility = previous_credibility
        report.status = "completed"
    if report.status == "completed":
        content["approved"] = True  # 승인 상태와 본문 플래그를 항상 일치시킨다(승인=completed ⇔ approved=true)

    report.content = content
    # SDD-095: 최종 생성 상태 — ai_record 가용(전사+요약)이면 ready, 아니면 partial.
    # 승인 게이트(report.status)와는 독립 축이다.
    report.generation_status = report_progress_service.generation_status_for_content(content, record)
    db.commit()
    db.refresh(report)
    _emit_report_progress(str(report.session_id), db)
    _maybe_enqueue_class_narrative(report, session)
    # FUNC-04: 비동기 생성 완료 — 신청된 내담자(client) 리포트면 메일 발송을 예약한다.
    _maybe_enqueue_client_report_email(report, db)
    return report


def _attach_member_report(content: dict, previous_content: dict, report: Report, session: Session, db: DBSession) -> None:
    """SDD-327 T5: `content["member_report"]` 에 v11 회원 리포트를 저장한다(명상 클래스 회차·참여자 있는 client 리포트만).

    제외 참가자·생성 실패 스텁에는 만들지 않는다. 계산 실패 시 이전 member_report 가 있으면 이월하고, 없으면 키를 두지 않는다
    (구 화면은 member_report 없는 content 로 그대로 동작).
    """
    from app.services.report_service import report_domain

    scope_info = content.get("report_scope") if isinstance(content.get("report_scope"), dict) else {}
    if (
        report_domain(session) != "meditation"
        or report.participant_id is None
        or content.get("fallback")
        or scope_info.get("excluded")
    ):
        return
    prev = previous_content.get("member_report") if isinstance(previous_content, dict) else None
    try:
        # SDD-328: 기본은 v2(범용·실측 기반·AI 없음). 환경 변수 MEMBER_REPORT_SCHEMA=v1 이면 v1 로 되돌린다(롤백용).
        if os.environ.get("MEMBER_REPORT_SCHEMA", "v2").strip().lower() == "v1":
            from app.services import member_report_builder

            content["member_report"] = member_report_builder.build_member_report(db, session.id, report.participant_id)
        else:
            from app.services import member_report_v2_builder

            content["member_report"] = member_report_v2_builder.build_member_report_v2(
                db, session.id, report.participant_id)
    except Exception:  # noqa: BLE001 — member_report 실패가 리포트 저장을 막지 않는다.
        logger.exception("[report_task] member_report 생성 실패: report_id=%s", report.id)
        if isinstance(prev, dict):
            content["member_report"] = prev


def _attach_class_report(content: dict, previous_content, session: Session, db: DBSession) -> None:
    """SDD-237: 명상 클래스 회차의 상담사용 리포트에 클래스 통계·규칙 서사 블록(`class_report`)을 저장한다.

    통계는 결정론이며 AI 는 부르지 않는다(AI 서사는 별도 Celery 태스크). 이전 블록의 상담사 수정본·AI 초안은 이월한다.
    계산이 실패해도 리포트 상태는 바꾸지 않는다 — 이전 블록이 있으면 그대로 두고, 없으면 error 블록을 둔다.
    """
    from app.services import class_report_narrative

    prev = previous_content.get("class_report") if isinstance(previous_content, dict) else None
    prev = prev if isinstance(prev, dict) else None
    try:
        content["class_report"] = class_report_narrative.build_block(db, session, prev)
    except Exception:  # noqa: BLE001 — 통계 실패가 리포트 생성·승인 상태를 흔들지 않게 한다.
        logger.exception("[report_task] class_report 계산 실패: session_id=%s", session.id)
        content["class_report"] = prev if prev is not None else class_report_narrative.error_block()


def _maybe_enqueue_class_narrative(report: Report, session: Session) -> None:
    """SDD-237: 상담사용 클래스 리포트에 AI 서사가 필요하면 별도 Celery 태스크를 예약한다(best-effort).

    AI 지연·실패·브로커 장애가 리포트 생성·승인을 막지 않는다. 같은 입력 해시로 이미 시도했으면 예약하지 않는다.
    """
    if report.type == "client" or not isinstance(report.content, dict):
        return
    block = report.content.get("class_report")
    if not isinstance(block, dict):
        return
    try:
        from app.core.ai_features import is_ai_enabled
        from app.services import class_report_narrative
        from app.tasks import class_report_task

        if is_ai_enabled() and class_report_narrative.ai_call_needed(block):
            class_report_task.enqueue_class_report_narrative(str(session.id))
    except Exception:  # noqa: BLE001
        logger.exception("[report_task] AI 서사 예약 실패: session_id=%s", session.id)


def _mark_pipeline_failure(session_id: str, db: DBSession, exc: Exception) -> None:
    """CEL-CHAIN-01: 리포트 체인 최종 실패를 durable 하게 마킹한다.

    실패를 조용히 유실하지 않도록 리포트(status=error + generation_error)와
    세션 기록(status=failed)에 남긴다. 마킹 자체의 실패가 원 예외 전파를 막지 않는다.
    """
    try:
        sid = UUID(str(session_id))
        reason = f"{type(exc).__name__}: {exc}"[:50]
        for report in db.query(Report).filter(Report.session_id == sid).all():
            # 이미 승인(completed)된 리포트 내용·상태는 보존한다.
            if report.status == "completed":
                # 생성 중으로 남으면 메일 발송이 영구히 미뤄지므로 부분 산출로 마감만 한다.
                if report.generation_status in (
                    report_progress_service.GENERATION_PENDING,
                    report_progress_service.GENERATION_PROCESSING,
                ):
                    report.generation_status = report_progress_service.GENERATION_PARTIAL
                continue
            report.status = "error"
            report.generation_status = report_progress_service.GENERATION_PARTIAL
            report.generation_error = reason
        record = db.query(SessionRecord).filter(SessionRecord.session_id == sid).first()
        if record is not None and record.status not in ("completed", "manual"):
            record.status = "failed"
        db.commit()
        # 생성 중이라 발송이 미뤄진 승인 완료 리포트가 영구히 메일을 못 받지 않도록, 부분 산출 상태로 마감된
        # 리포트의 메일을 다시 예약한다(생성이 끝난 상태라 deliver 가 발송한다).
        for report in db.query(Report).filter(Report.session_id == sid, Report.status == "completed").all():
            _maybe_enqueue_client_report_email(report, db)
    except Exception:  # noqa: BLE001 — 마킹 실패가 원 예외 전파를 막지 않게 한다.
        logger.exception("[report_task] 실패 상태 마킹 실패: session_id=%s", session_id)


REPORT_REQUEUE_MAX_ATTEMPTS = 3


def _requeue_missing_reports(db: DBSession) -> list[str]:
    """종료 후 회원 리포트 누락·정지 회차를 report 큐에 다시 넣는다(best-effort, 회차당 최대 3회).

    횟수는 Redis 카운터(6시간 TTL)로 제한해 영구 실패 회차가 알림을 반복 발화하지 않게 한다.
    Redis 장애 시에는 재큐잉하지 않는다(안전망이 본 흐름을 흔들지 않도록).
    """
    enqueued: list[str] = []
    try:
        session_ids = report_progress_service.find_sessions_needing_report_requeue(db)
        if not session_ids:
            return enqueued
        from app.services.pipeline_backlog_service import get_redis_client

        redis_client = get_redis_client()
        for sid in session_ids:
            key = f"report_requeue:{sid}"
            attempts = int(redis_client.incr(key))
            if attempts == 1:
                redis_client.expire(key, 6 * 60 * 60)
            if attempts > REPORT_REQUEUE_MAX_ATTEMPTS:
                logger.warning("[report_task] 재큐잉 한도 초과: session_id=%s", sid)
                continue
            generate_reports_for_session.apply_async(args=[sid])
            logger.warning("[report_task] 누락 리포트 재큐잉: session_id=%s attempt=%s", sid, attempts)
            enqueued.append(sid)
    except Exception:  # noqa: BLE001
        logger.exception("[report_task] 누락 리포트 재큐잉 실패")
    return enqueued


try:
    from app.core.celery_app import celery_app

    @celery_app.task(name="tasks.report", soft_time_limit=300, time_limit=360)
    def report_task(report_id: str) -> None:
        from app.core.database import SessionLocal

        db = SessionLocal()
        try:
            generate_and_auto_approve(report_id, db)
        finally:
            db.close()

    @celery_app.task(name="tasks.sweep_stale_reports")
    def sweep_stale_reports_task() -> int:
        """타임아웃 워치독 스윕 — beat 가 주기 호출한다. 마감한 세션 수를 반환한다."""
        from app.core.database import SessionLocal
        from app.services import report_progress_service

        db = SessionLocal()
        try:
            affected = report_progress_service.sweep_stale_reports(db)
            for session_id in affected:
                report_progress_service.emit_report_progress(session_id, db)
            # 안전망: 종료 후 회원 리포트가 없거나 멈춘 회차를 재큐잉한다(멱등 — 완료분은 건너뜀).
            _requeue_missing_reports(db)
            return len(affected)
        finally:
            db.close()

    @celery_app.task(
        bind=True,
        name="tasks.generate_reports_for_session",
        autoretry_for=(Exception,),
        retry_backoff=True,
        retry_kwargs={"max_retries": REPORT_TASK_MAX_RETRIES},
        # SDD-212 TD3: 정체 스윕 기준(30분, report_progress_service.REPORT_GENERATION_TIMEOUT_SECONDS)
        #   안쪽에서 끝나도록 상한을 둔다. 상한이 없으면 대규모 클래스가 일꾼을 무기한 점유한다.
        soft_time_limit=25 * 60,
        time_limit=28 * 60,
    )
    def generate_reports_for_session(self, session_id: str) -> None:
        """세션 종료 후 counselor+client 리포트를 생성한다 (STT/요약 완료 후 chain에서 호출).

        CEL-CHAIN-01: 중간 단계 실패를 조용히 유실하지 않도록 Celery 자동 재시도(backoff,
        max_retries=3)를 걸고, 최종 실패 시 리포트/세션 기록에 실패를 마킹한다.
        """
        from app.core.database import SessionLocal
        from app.models.session import Session
        from app.services import report_service

        db = SessionLocal()
        try:
            s = db.query(Session).filter(Session.id == UUID(session_id)).first()
            if not s:
                return
            try:
                report_service.generate_report(str(s.id), str(s.host_id), "counselor", db)
                report_service.generate_client_reports_for_session(str(s.id), db)
                # SDD-095: 세션의 모든 리포트 생성이 끝난 뒤 최종 진행 상태를 1회 push 한다.
                # (개별 리포트 생성 중 발생한 이벤트를 최종 집계값으로 확정)
                _emit_report_progress(str(s.id), db)
            except SoftTimeLimitExceeded:
                # SDD-212 TD3: 시간 초과는 중간 재시도에서 마킹하지 않는다 — 마킹하면 이미 만든
                # 회원 리포트(pending_review)까지 error 로 되돌아가 재시도가 전부 다시 생성한다.
                # 재시도는 완료분을 건너뛰고 남은 건만 이어서 처리(멱등). 소진된 마지막 시도만 마킹한다.
                if self.request.retries >= REPORT_TASK_MAX_RETRIES:
                    _mark_pipeline_failure(session_id, db, SoftTimeLimitExceeded("report_time_limit"))
                raise
            except Exception as exc:  # noqa: BLE001
                # 재시도 전에 실패를 기록하고 재전파한다(autoretry 가 재시도).
                # 재시도가 모두 소진되면 마지막 시도의 실패 마킹이 남아 유실되지 않는다.
                _mark_pipeline_failure(session_id, db, exc)
                raise
        finally:
            db.close()
except Exception:  # noqa: BLE001
    # MB-ERR-001: 등록 예외를 삼키면 리포트 태스크가 미등록된 채 조용히 유실된다.
    logger.exception("[report_task] Celery 태스크 등록 실패 — 리포트 태스크 미등록 가능")
