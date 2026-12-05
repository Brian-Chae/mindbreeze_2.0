"""SDD-340: 개별 생성 경로(tasks.report)도 세션 일괄 경로와 같은 자동 승인 규칙을 적용한다.

재현: 세션 일괄 생성과 개별 생성이 같은 리포트에서 겹치면 늦은 쪽은 생성 락에 막혀 건너뛰고,
개별 경로가 생성을 마치면 자동 승인 없이 pending_review 로 방치됐다(12/4 운영 1건).
"""

import pytest

from app.models.record import Report
from app.services import report_comment_service, report_email_service, report_service
from app.tasks import report_task
from tests.sdd237_helpers import build_class_world


@pytest.fixture
def db(app_client):
    from app.core.database import get_db
    from app.main import app

    session = next(app.dependency_overrides[get_db]())
    try:
        yield session
    finally:
        session.rollback()
        session.close()


@pytest.fixture
def world(client, db, monkeypatch):
    w = build_class_world(db, members=2, host_extra={"auto_approve_report": True})
    for r in w["client_reports"]:
        r.status = "pending_analysis"
        r.generation_status = "processing"
        r.content = {}
    monkeypatch.setattr(report_email_service, "enqueue_report_email", lambda *a, **k: None)
    monkeypatch.setattr(report_comment_service, "_call_gemini", lambda *a, **k: None)  # 실제 AI 호출 금지
    db.commit()
    return w


def _fake_generate(db, content):
    """생성 완료를 흉내 낸다 — 승인 게이트(pending_review)까지 진행."""

    def fake(report_id, d):
        r = d.get(Report, __import__("uuid").UUID(report_id))
        r.status = "pending_review"
        r.generation_status = "ready"
        r.content = content
        d.commit()
        return r

    return fake


def test_개별_생성이_끝나면_자동_승인한다(world, db, monkeypatch):
    a = world["client_reports"][0]
    monkeypatch.setattr(report_task, "generate_report_inline",
                        _fake_generate(db, {"eeg": {"status": "valid"}}))
    report_task.generate_and_auto_approve(str(a.id), db)
    db.expire_all()
    r = db.get(Report, a.id)
    assert r.status == "completed"
    assert r.approval_source == "auto"
    assert r.sent_at is not None
    assert isinstance(r.content.get("counselor_comment"), str) and r.content["counselor_comment"].strip()


def test_생성_락에_막혀_건너뛰면_승인하지_않는다(world, db, monkeypatch):
    """락을 잡은 쪽(세션 일괄 경로)이 승인한다 — 건너뛴 쪽은 생성 중 상태를 건드리지 않는다."""
    a = world["client_reports"][0]
    monkeypatch.setattr(report_task, "generate_report_inline", lambda rid, d: d.get(Report, a.id))
    report_task.generate_and_auto_approve(str(a.id), db)
    db.expire_all()
    assert db.get(Report, a.id).status == "pending_analysis"


def test_자동_승인_꺼짐이면_검토_대기로_남는다(world, db, monkeypatch):
    world["host"].auto_approve_report = False
    db.commit()
    a = world["client_reports"][0]
    monkeypatch.setattr(report_task, "generate_report_inline",
                        _fake_generate(db, {"eeg": {"status": "valid"}}))
    report_task.generate_and_auto_approve(str(a.id), db)
    db.expire_all()
    assert db.get(Report, a.id).status == "pending_review"


def test_명상_무데이터_리포트는_개별_경로에서도_검토_대기(world, db, monkeypatch):
    a = world["client_reports"][0]
    monkeypatch.setattr(report_task, "generate_report_inline",
                        _fake_generate(db, {"eeg": {"status": "not_measured"}}))
    report_task.generate_and_auto_approve(str(a.id), db)
    db.expire_all()
    assert db.get(Report, a.id).status == "pending_review"


def test_그룹_기록_리포트는_측정_없어도_자동_승인(world, db, monkeypatch):
    a = world["client_reports"][0]
    monkeypatch.setattr(report_task, "generate_report_inline", _fake_generate(
        db, {"eeg": {"status": "not_measured"}, "member_report": {"group_story": {"title": "x"}}}))
    report_task.generate_and_auto_approve(str(a.id), db)
    db.expire_all()
    assert db.get(Report, a.id).status == "completed"


def test_이미_승인된_리포트는_다시_승인하지_않는다(world, db, monkeypatch):
    a = world["client_reports"][0]
    a.status = "completed"
    db.commit()
    calls = []
    monkeypatch.setattr(report_service, "_approve_auto", lambda *x: calls.append(x))
    monkeypatch.setattr(report_task, "generate_report_inline", lambda rid, d: d.get(Report, a.id))
    report_task.generate_and_auto_approve(str(a.id), db)
    assert calls == []


def test_승인_실패는_생성_결과를_되돌리지_않는다(world, db, monkeypatch):
    a = world["client_reports"][0]
    monkeypatch.setattr(report_task, "generate_report_inline",
                        _fake_generate(db, {"eeg": {"status": "valid"}}))

    def boom(*_):
        raise RuntimeError("승인 실패")

    monkeypatch.setattr(report_service, "_approve_auto", boom)
    out = report_task.generate_and_auto_approve(str(a.id), db)
    assert out is not None
    db.expire_all()
    assert db.get(Report, a.id).status == "pending_review"
