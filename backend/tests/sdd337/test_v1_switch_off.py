"""V1/운영 불변 — 스위치 off 에서 /temp-members/* 404, 이전 비회원 경로는 기존 그대로."""
from tests.entry_helpers import guest_body
from tests.sdd337.helpers import TEMP_BODY, db, open_class


def test_switch_off_temp_member_routes_404(client, switch_off):
    _, cls = open_class(client)
    r = client.post("/api/v1/temp-members/enter", json={**TEMP_BODY, "code": cls["access_code"]})
    assert r.status_code == 404
    assert client.get("/api/v1/temp-members/me").status_code == 404
    assert client.post("/api/v1/temp-members/promote", json={}).status_code == 404
    assert client.post("/api/v1/temp-members/merge", json={}).status_code == 404
    assert client.post("/api/v1/temp-members/report-email", json={}).status_code == 404


def test_switch_off_guest_enter_unchanged(client, switch_off):
    _, cls = open_class(client)
    r = client.post("/api/v1/sessions/enter", json=guest_body(cls["access_code"], "비회원A"))
    assert r.status_code == 200, r.text
    assert r.json()["is_guest"] is True and r.json()["participant_id"]
    from app.models.session import SessionParticipant
    d = db()
    try:
        assert d.query(SessionParticipant).filter(SessionParticipant.user_id.is_(None)).count() == 1
    finally:
        d.close()


def test_switch_off_no_temp_user_created_by_guest_enter(client, switch_off):
    from app.models.user import User
    _, cls = open_class(client)
    client.post("/api/v1/sessions/enter", json=guest_body(cls["access_code"], "비회원B"))
    d = db()
    try:
        assert d.query(User).filter(User.is_temp_member.is_(True)).count() == 0
    finally:
        d.close()


def test_switch_off_guest_memberships_not_blocked(client, switch_off, monkeypatch):
    """스위치 off 면 guest-memberships 서비스가 USE_APP_TEMP_ENTRY 를 던지지 않는다(기존 흐름 진입)."""
    from uuid import uuid4
    from fastapi import HTTPException
    from app.services import class_guest_service as svc
    try:
        svc.join_guest(db(), uuid4(), {})
    except HTTPException as exc:
        assert not (isinstance(exc.detail, dict) and exc.detail.get("code") == "USE_APP_TEMP_ENTRY")


def test_switch_off_login_unchanged_for_regular_user(client, switch_off):
    from tests.test_sdd015_class_code import _register
    _register(client, "regular337@example.com", role="client")
    from tests.test_sdd015_class_code import VALID_PASSWORD
    r = client.post("/api/v1/auth/login", json={"email": "regular337@example.com", "password": VALID_PASSWORD})
    assert r.status_code == 200
    assert r.json()["user"]["is_temp_member"] is False
