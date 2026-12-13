import uuid
from types import SimpleNamespace
from unittest.mock import Mock, call

import pytest

from app.services.member_report_v2_builder import ReportInputs
from scripts.rebuild_member_report_v2_dry_run import DryRunError, builder, rebuild_preview


@pytest.fixture
def db():
    connection = Mock()
    connection.exec_driver_sql.return_value.scalar_one.return_value = "on"
    db = Mock()
    db.connection.return_value = connection
    db.execute.return_value.one_or_none.return_value = SimpleNamespace(
        session_id=uuid.uuid4(), participant_id=uuid.uuid4()
    )
    return db


def test_read_only_preview_redacts_labels_before_assembly(db, monkeypatch):
    report_id = uuid.uuid4()
    inputs = ReportInputs("실제 프로그램", "실제 회차", "실제 회원", "2026-06-13",
                          "21:35", "2026-06-15", {}, [])
    load = Mock(return_value=inputs)
    assemble = Mock(return_value={"schema_version": "member_report.v2"})
    monkeypatch.setattr(builder, "load_member_report_v2_inputs", load)
    monkeypatch.setattr(builder, "assemble_member_report_v2", assemble)

    report = rebuild_preview(db, report_id, 30)

    assert db.mock_calls[:3] == [
        call.connection(),
        call.connection().exec_driver_sql("SET TRANSACTION READ ONLY"),
        call.connection().exec_driver_sql("SHOW transaction_read_only"),
    ]
    assert report["schema_version"] == "member_report.v2"
    load.assert_called_once()
    args, kwargs = load.call_args
    identity = db.execute.return_value.one_or_none.return_value
    assert args == (db, identity.session_id, identity.participant_id)
    assert kwargs["raw_reader"]("unused-object-key") is None
    anonymized = assemble.call_args.args[0]
    assert anonymized.program_label == "30분 시험 수업"
    assert (anonymized.member_code, anonymized.session_date, anonymized.start_clock) == (
        "QA-30", "2026-01-01", "12:00",
    )
    assert inputs.program_label == "실제 회차"
    db.commit.assert_not_called()
    db.flush.assert_not_called()


def test_unconfirmed_read_only_mode_stops_before_lookup(db, monkeypatch):
    db.connection.return_value.exec_driver_sql.return_value.scalar_one.return_value = "off"
    load = Mock()
    monkeypatch.setattr(builder, "load_member_report_v2_inputs", load)

    with pytest.raises(DryRunError, match="읽기 전용"):
        rebuild_preview(db, uuid.uuid4(), 10)

    db.execute.assert_not_called()
    load.assert_not_called()


def test_missing_or_non_member_report_stops_before_builder(db, monkeypatch):
    db.execute.return_value.one_or_none.return_value = None
    load = Mock()
    monkeypatch.setattr(builder, "load_member_report_v2_inputs", load)

    with pytest.raises(DryRunError, match="대상 회원 리포트"):
        rebuild_preview(db, uuid.uuid4(), 60)

    load.assert_not_called()
