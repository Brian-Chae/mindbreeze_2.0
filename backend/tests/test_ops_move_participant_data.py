"""[MB261209][OPS] 임시 참가자 → 실제 참가자 측정 데이터 이관 스크립트 로컬 시험(SQLite, 합성 데이터)."""
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base
import app.models  # noqa: F401
from app.models.biosignal import (
    BiosignalArtifact, BiosignalCloseIntent, BiosignalGapEvent, BiosignalManifestCurrent,
    BiosignalManifestRevision, BiosignalStream, DisplaySnapshot,
)
from app.models.eeg_feature import EEGFeatureWindow
from app.models.live_state import CaptureStream
from app.models.record import EEGRawChunk, EEGRecord, Report
from app.models.research import ResearchConsent
from app.models.session import Session, SessionBandDevice, SessionParticipant
from app.models.session_ingest_expected import SessionIngestExpected
from app.models.user import User
from scripts import ops_move_participant_data as mv

NOW = datetime(2026, 12, 9, 5, 50, tzinfo=timezone.utc)


@pytest.fixture()
def db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(bind=engine)
    s = sessionmaker(bind=engine)()
    yield s
    s.close()
    Base.metadata.drop_all(bind=engine)


def _user(db, name):
    u = User(email=f"{name}@example.test", password_hash="x", name=name, role="client")
    db.add(u)
    db.flush()
    return u


def _artifact(db, sid, pid, alias, seq, stream="s1"):
    a = BiosignalArtifact(
        session_id=sid, participant_id=pid, artifact_alias=alias, artifact_kind="feature", stream_id=stream,
        sequence=seq, row_count=1, schema_version="v", checksum="c", size_bytes=10, retention_class="feature",
        object_key=f"biosignal-art/{sid}/{pid}/{alias}.bin", upload_status="uploaded")
    db.add(a)
    db.flush()
    return a


@pytest.fixture()
def world(db):
    host = _user(db, "host")
    sess = Session(type="meditation", host_id=host.id, duration_min=60)
    db.add(sess)
    db.flush()
    real_u, temp_u = _user(db, "real"), _user(db, "temp")
    real = SessionParticipant(session_id=sess.id, user_id=real_u.id)
    temp = SessionParticipant(session_id=sess.id, user_id=temp_u.id, linkband_device_id="LXB-TEMP", band_connected=True)
    other = SessionParticipant(session_id=sess.id, user_id=_user(db, "other").id)  # 무관한 제3자
    db.add_all([real, temp, other])
    db.flush()
    sid, T, R, O = sess.id, temp.id, real.id, other.id

    # 임시 쪽 측정 데이터
    for i in range(30):
        db.add(EEGFeatureWindow(session_id=sid, participant_id=T, user_id=temp_u.id, window_index=i, play_group_id="g1",
                                focus_index=0.5, created_at=NOW + timedelta(seconds=i)))
    for i in range(5):  # play_group NULL 부분 유니크 경로
        db.add(EEGFeatureWindow(session_id=sid, participant_id=T, user_id=temp_u.id, window_index=100 + i))
    for i in range(4):
        db.add(EEGRawChunk(session_id=sid, participant_id=T, user_id=temp_u.id, stream_id=f"eeg:{sid}:{T}", chunk_index=i,
                           object_key=f"biosignal-raw/{sid}/{T}/s/seg/eeg/{i:08d}.bin", chunk_alias=f"ca{i}"))
    db.add(EEGRecord(session_id=sid, participant_id=T, user_id=temp_u.id, s3_key="k"))
    art_t = _artifact(db, sid, T, "tA", 0)
    for i in range(3):
        db.add(DisplaySnapshot(session_id=sid, participant_id=T, artifact_pk=art_t.id, stream_alias="st", view_instance_alias="v",
                               view_kind="x", second_index=i, t_rel_ms=i * 1000.0, render_status="ok", source="s", display_match="true"))
    db.add(BiosignalStream(session_id=sid, participant_id=T, stream_id="sT"))
    db.add(BiosignalManifestRevision(session_id=sid, participant_id=T, revision=1, close_state="complete", content={"participant_alias": "P-x"},
                                     content_sha256="h"))
    db.add(BiosignalManifestCurrent(session_id=sid, participant_id=T, revision=1))
    db.add(BiosignalGapEvent(session_id=sid, participant_id=T, event_id="e1", sequence=1, signal="eeg", stream_id="sT", segment_id="g",
                             start_us=0, discovered_at_us=1, reason="r", observed_or_estimated="observed", payload_hash="h"))
    db.add(BiosignalCloseIntent(session_id=sid, participant_id=T, intent_id="i1", payload={}, payload_hash="h"))
    db.add(CaptureStream(session_id=sid, participant_id=T, owner_actor_id=temp_u.id, generation=1, status="active", device_profile="d",
                         algorithm_version="a", model_version="m", opened_at=NOW))
    db.add(SessionBandDevice(session_id=sid, participant_id=T, serial="LXB-01420039"))
    db.add(SessionIngestExpected(session_id=sid, participant_id=T, feature=35))
    db.add(Report(session_id=sid, participant_id=T, user_id=temp_u.id, type="client", content={"temp": True}))
    db.add(ResearchConsent(session_id=sid, participant_id=T, consented=True))

    # 실제 쪽 "데이터 없는 실패 시도" (실제 데이터와 닮은 제약 상황)
    for g in (1, 2, 3, 4):
        db.add(CaptureStream(session_id=sid, participant_id=R, owner_actor_id=real_u.id, generation=g,
                             status="active" if g == 4 else "closed", device_profile="d", algorithm_version="a", model_version="m", opened_at=NOW))
    _artifact(db, sid, R, "rA", 0, stream="sR")  # 임시와 다른 alias/stream
    art_r = _artifact(db, sid, R, "rB", 1, stream="sR")
    for i in range(2):
        db.add(DisplaySnapshot(session_id=sid, participant_id=R, artifact_pk=art_r.id, stream_alias="stR", view_instance_alias="v",
                               view_kind="x", second_index=i, t_rel_ms=i * 1000.0, render_status="ok", source="s", display_match="true"))
    db.add(SessionBandDevice(session_id=sid, participant_id=R, serial="LXB-PHONE-REAL"))
    db.add(SessionIngestExpected(session_id=sid, participant_id=R, feature=999))
    db.add(Report(session_id=sid, participant_id=R, user_id=real_u.id, type="client", content={"real": True}))
    db.add(ResearchConsent(session_id=sid, participant_id=R, consented=False))
    # 제3자 데이터(건드리면 안 됨)
    db.add(EEGFeatureWindow(session_id=sid, participant_id=O, window_index=0, play_group_id="g1"))
    db.commit()
    return dict(sid=sid, T=T, R=R, O=O, real_u=real_u.id, temp_u=temp_u.id)


def _cnt(db, model, pid):
    return db.scalar(select(func.count()).select_from(model).where(model.participant_id == pid))


def test_dry_run_changes_nothing(db, world):
    w = world
    out = []
    res = mv.run(db, w["sid"], w["T"], w["R"], apply=False, out=out.append)
    assert res["applied"] is False and not res["conflicts"]
    assert res["counts"]["eeg_feature_windows"] == (35, 0)
    assert res["counts"]["biosignal_artifacts"] == (1, 2)
    assert _cnt(db, EEGFeatureWindow, w["T"]) == 35 and _cnt(db, EEGFeatureWindow, w["R"]) == 0
    text = "\n".join(out)
    assert "LXB-01420039" in text and "capture_stream gen=4" in text  # 사람이 보는 판단 정보


def test_apply_moves_and_keeps_attributes(db, world, tmp_path):
    w = world
    res = mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, expect_serial="LXB-01420039", out=lambda s: None)
    assert res["applied"]
    # 임시 쪽 측정 0건
    for m in (EEGFeatureWindow, EEGRawChunk, EEGRecord, BiosignalArtifact, DisplaySnapshot, BiosignalStream, BiosignalManifestRevision,
              BiosignalManifestCurrent, BiosignalGapEvent, BiosignalCloseIntent, CaptureStream, SessionBandDevice, SessionIngestExpected):
        assert _cnt(db, m, w["T"]) == 0, m.__tablename__
    # 실제 쪽: 이관 + 기존 보존
    assert _cnt(db, EEGFeatureWindow, w["R"]) == 35
    assert _cnt(db, EEGRawChunk, w["R"]) == 4
    assert _cnt(db, BiosignalArtifact, w["R"]) == 3
    assert _cnt(db, DisplaySnapshot, w["R"]) == 5
    assert _cnt(db, CaptureStream, w["R"]) == 5  # 기존 4 + 이관 1 (삭제 없음)
    assert _cnt(db, SessionBandDevice, w["R"]) == 2
    # user_id 소유자 컬럼
    assert {x for x in db.scalars(select(EEGFeatureWindow.user_id).where(EEGFeatureWindow.participant_id == w["R"]))} == {w["real_u"]}
    assert db.scalar(select(EEGRecord.user_id).where(EEGRecord.participant_id == w["R"])) == w["real_u"]
    # capture_stream: 활성 1개 유지, 세대 단조, 이관 stream 이 활성
    streams = db.scalars(select(CaptureStream).where(CaptureStream.participant_id == w["R"]).order_by(CaptureStream.generation)).all()
    assert [s.generation for s in streams] == [1, 2, 3, 4, 5]
    assert [s.status for s in streams].count("active") == 1 and streams[-1].status == "active"
    assert streams[3].status == "superseded" and streams[-1].owner_actor_id == w["real_u"]
    # ingest_expected: 실제 쪽 대체
    assert db.scalar(select(SessionIngestExpected.feature).where(SessionIngestExpected.participant_id == w["R"])) == 35
    # 밴드 정보 반영
    real = db.get(SessionParticipant, w["R"])
    assert real.band_connected is True and real.linkband_device_id == "LXB-01420039"
    # 속성 테이블은 이관 안 함
    assert db.scalar(select(Report.content).where(Report.participant_id == w["R"])) == {"real": True}
    assert db.scalar(select(func.count()).select_from(Report).where(Report.participant_id == w["T"])) == 1
    assert db.scalar(select(ResearchConsent.consented).where(ResearchConsent.participant_id == w["R"])) is False
    # 제3자 무영향
    assert _cnt(db, EEGFeatureWindow, w["O"]) == 1
    # 백업 파일
    data = json.loads(next(tmp_path.glob("ops-move-*.json")).read_text())
    assert len(data["tables"]["eeg_feature_windows"]) == 35 and len(data["tables"]["session_ingest_expected@dst"]) == 1


def test_downstream_report_input_reads_real_participant(db, world, tmp_path):
    """이관 후 리포트 입력(eeg_query 조회)이 실제 참가자 기준으로 나온다."""
    from app.services import eeg_query
    w = world
    mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, out=lambda s: None)
    latest = eeg_query.latest_feature_window(db, w["sid"], w["R"]) if "latest_feature_window" in dir(eeg_query) else None
    assert latest is not None
    assert eeg_query.latest_feature_window(db, w["sid"], w["T"]) is None
    rows = eeg_query.feature_windows_chronological(db, w["sid"], w["R"])
    assert len(rows) == 35


def test_rollback_on_error_leaves_db_untouched(db, world, tmp_path, monkeypatch):
    w = world
    real_verify = mv._verify

    def boom(*a, **k):
        raise mv.MigrationError("강제 실패")

    monkeypatch.setattr(mv, "_verify", boom)
    with pytest.raises(mv.MigrationError):
        mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, out=lambda s: None)
    monkeypatch.setattr(mv, "_verify", real_verify)
    assert _cnt(db, EEGFeatureWindow, w["T"]) == 35 and _cnt(db, EEGFeatureWindow, w["R"]) == 0
    assert _cnt(db, CaptureStream, w["R"]) == 4 and _cnt(db, CaptureStream, w["T"]) == 1
    assert db.scalar(select(SessionIngestExpected.feature).where(SessionIngestExpected.participant_id == w["R"])) == 999
    assert db.get(SessionParticipant, w["R"]).linkband_device_id is None
    assert list(tmp_path.glob("ops-move-*.json"))  # 백업은 롤백과 무관하게 남는다


def test_serial_mismatch_aborts(db, world, tmp_path):
    w = world
    with pytest.raises(mv.MigrationError):
        mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, expect_serial="LXB-OTHER", out=lambda s: None)
    assert _cnt(db, EEGFeatureWindow, w["T"]) == 35


def test_unique_overlap_detected_before_write(db, world, tmp_path):
    w = world
    _artifact(db, w["sid"], w["R"], "tA", 7, stream="sR")  # 실제 쪽에 같은 alias
    db.commit()
    out = []
    res = mv.run(db, w["sid"], w["T"], w["R"], apply=False, out=out.append)
    assert any("biosignal_artifacts" in c for c in res["conflicts"])
    with pytest.raises(mv.MigrationError):
        mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, out=lambda s: None)
    assert _cnt(db, BiosignalArtifact, w["T"]) == 1


def test_unknown_table_safety_net(db, world, tmp_path, monkeypatch):
    """처리표에서 테이블이 빠지면(스키마 갱신 누락 모사) 임시 쪽 행이 있는 한 apply 를 막는다."""
    w = world
    monkeypatch.setattr(mv, "MOVE_SPECS", tuple(s for s in mv.MOVE_SPECS if s.model is not BiosignalGapEvent))
    plan = mv.build_plan(db, w["sid"], w["T"], w["R"])
    assert plan.unknown_tables == {"biosignal_gap_events": 1}
    with pytest.raises(mv.MigrationError):
        mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, out=lambda s: None)
    assert _cnt(db, EEGFeatureWindow, w["T"]) == 35


def test_same_participant_or_other_session_rejected(db, world):
    w = world
    with pytest.raises(mv.MigrationError):
        mv.run(db, w["sid"], w["T"], w["T"], apply=False, out=lambda s: None)
    with pytest.raises(mv.MigrationError):
        mv.run(db, uuid.uuid4(), w["T"], w["R"], apply=False, out=lambda s: None)


def test_regenerate_after_move_uses_real_participant_and_sends_no_mail(db, world, tmp_path, monkeypatch):
    """이관 → 재발행: 같은 reports 행이 실제 참가자 측정으로 채워지고, 메일 예약은 전부 차단된다."""
    from app.services import report_email_service
    from app.tasks import report_task
    from scripts import ops_regenerate_participant_report as rg

    w = world
    mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, out=lambda s: None)
    real = db.get(SessionParticipant, w["R"])
    real.report_email, real.report_included = "realperson@example.test", True
    rep = db.scalar(select(Report).where(Report.participant_id == w["R"]))
    rep.status = "completed"  # 최악 경우: 승인 완료 + 미발송
    db.commit()

    sent = []
    monkeypatch.setattr(report_email_service, "enqueue_report_email", lambda rid: sent.append(rid))  # 원본(차단 전) 감시
    monkeypatch.setattr(report_task, "_acquire_generation_lock", lambda rid: (True, None))
    monkeypatch.setattr(report_task, "_release_generation_lock", lambda rid, tok: None)
    monkeypatch.setattr(report_task, "_emit_report_progress", lambda sid, db: None)
    out = []
    dry = rg.run(db, w["sid"], [w["R"]], apply=False, out=out.append)
    assert dry["applied"] is False and any("re********@example.test" in x for x in out)
    res = rg.run(db, w["sid"], [w["R"]], apply=True, out=out.append)
    assert res["applied"] and res["done"][0]["error"] is None
    assert sent == []  # 원본 함수는 한 번도 불리지 않았다
    assert any(b.startswith("email:") for b in res["blocked"])  # 예약 시도는 차단 기록으로 남음
    db.refresh(rep)
    assert rep.status == "completed" and rep.participant_id == w["R"]
    eeg = rep.content.get("eeg") or {}
    assert eeg.get("status") not in (None, "not_measured"), eeg  # 실제 참가자 측정이 반영됨
    assert real.report_email_sent_at is None
    assert rg.mask_email("realperson@example.test") == "re********@example.test"


def _norm(db, sid, pid, checksum="cd99", size=674):
    a = BiosignalArtifact(
        session_id=sid, participant_id=pid, artifact_alias="NORM-C0139513CB64", artifact_kind="normalization", sequence=0,
        row_count=1, schema_version="v", checksum=checksum, size_bytes=size, retention_class="meta",
        object_key="biosignal-art/norm.bin", upload_status="uploaded")
    db.add(a)
    db.commit()
    return a


def test_identical_normalization_duplicate_is_deleted_not_moved(db, world, tmp_path):
    w = world
    t = _norm(db, w["sid"], w["T"])
    _norm(db, w["sid"], w["R"])
    out = []
    dry = mv.run(db, w["sid"], w["T"], w["R"], apply=False, out=out.append)
    assert not dry["conflicts"] and any("중복 normalization 산출물 삭제 예정" in x for x in "\n".join(out).splitlines())
    tid = str(t.id)
    mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, out=lambda s: None)
    assert _cnt(db, BiosignalArtifact, w["T"]) == 0
    assert _cnt(db, BiosignalArtifact, w["R"]) == 4  # 기존 2 + 일반 1 + 실제 normalization 1(중복 임시분은 삭제)
    data = json.loads(next(tmp_path.glob("ops-move-*.json")).read_text())
    assert tid in {r["id"] for r in data["tables"]["biosignal_artifacts"]}  # 삭제분도 백업됨


def test_normalization_with_different_checksum_still_aborts(db, world, tmp_path):
    w = world
    _norm(db, w["sid"], w["T"], checksum="aaaa")
    _norm(db, w["sid"], w["R"])
    with pytest.raises(mv.MigrationError):
        mv.run(db, w["sid"], w["T"], w["R"], apply=True, backup_dir=tmp_path, out=lambda s: None)
    assert _cnt(db, BiosignalArtifact, w["T"]) == 2


def test_rollback_after_runs_everything_then_reverts(db, world, tmp_path):
    w = world
    res = mv.run(db, w["sid"], w["T"], w["R"], apply=True, rollback_after=True, backup_dir=tmp_path, out=lambda s: None)
    assert res["rolled_back"] and res["applied"] is False and res["moved"]["eeg_feature_windows"] == 35
    assert _cnt(db, EEGFeatureWindow, w["T"]) == 35 and _cnt(db, EEGFeatureWindow, w["R"]) == 0
    assert db.scalar(select(SessionIngestExpected.feature).where(SessionIngestExpected.participant_id == w["R"])) == 999
    assert list(tmp_path.glob("ops-move-*.json"))


def test_pg_trigger_disabled_only_around_manifest_update_and_checked(db, world, tmp_path, monkeypatch):
    """PG 분기 모사: DDL 순서(DISABLE → UPDATE → ENABLE)와 말미 tgenabled 검증을 SQL 기록으로 확인한다."""
    w = world
    log = []
    real_execute = db.execute

    def spy(stmt, *a, **k):
        sql = str(stmt)
        if "pg_trigger" in sql:
            log.append("CHECK")
            return type("R", (), {"scalar": lambda self: "O"})()
        if sql.startswith("ALTER TABLE"):
            log.append(sql.split()[4] + " " + sql.split()[5])  # DISABLE/ENABLE TRIGGER name → "DISABLE TRIGGER"
            log[-1] = sql.split()[3] + " " + sql.split()[5]
            return None
        if sql.startswith("UPDATE biosignal_manifest_revisions"):
            log.append("UPDATE-manifest")
        return real_execute(stmt, *a, **k)

    monkeypatch.setattr(mv, "_is_pg", lambda d: True)
    monkeypatch.setattr(db, "execute", spy)
    mv.run(db, w["sid"], w["T"], w["R"], apply=True, rollback_after=True, backup_dir=tmp_path, out=lambda s: None)
    assert log[:3] == ["DISABLE trg_biosignal_manifest_revisions_immutable", "UPDATE-manifest",
                       "ENABLE trg_biosignal_manifest_revisions_immutable"], log
    assert log[-1] == "CHECK"
