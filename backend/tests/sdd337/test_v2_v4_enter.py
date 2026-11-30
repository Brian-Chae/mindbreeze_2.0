"""V2~V4, V9, V11 — 임시 입장·재입장·동시성·이전 경로 차단·미성년."""

from app.models.client_profile import ClientProfile
from app.models.session import SessionParticipant
from app.models.user import User
from tests.entry_helpers import guest_body
from tests.sdd337.helpers import TOKEN_A, TOKEN_B, db, open_class, temp_enter


def _counts():
    d = db()
    try:
        return (d.query(User).filter(User.is_temp_member.is_(True)).count(),
                d.query(SessionParticipant).filter(SessionParticipant.user_id.isnot(None)).count())
    finally:
        d.close()


def test_v2_enter_creates_temp_user_and_participant(client, switch_on):
    host, cls = open_class(client)
    r = temp_enter(client, cls["access_code"], device_token=TOKEN_A)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["access_token"] and body["device_token"] == TOKEN_A
    assert body["user"]["is_temp_member"] is True and body["user"]["email"] == ""
    assert body["temp_expires_at"]
    assert body["enter"]["participant_id"] and body["enter"]["is_guest"] is False
    d = db()
    try:
        u = d.query(User).filter(User.is_temp_member.is_(True)).one()
        assert u.role == "client" and u.email.endswith("@temp.invalid")
        assert u.org_id is not None and u.birth_date.isoformat() == "1990-05-01"
        host_user = d.get(User, host["id"])
        assert u.org_id == host_user.org_id
        prof = d.query(ClientProfile).filter_by(user_id=u.id).one()
        assert prof.gender == "female" and prof.birth_date.isoformat() == "1990-05-01"
        assert d.query(SessionParticipant).filter_by(user_id=u.id).count() == 1
        assert u.temp_device_token_hash and u.temp_device_token_hash != TOKEN_A
    finally:
        d.close()


def test_v3_same_device_token_reuses_account_and_participant(client, switch_on):
    _, cls = open_class(client)
    first = temp_enter(client, cls["access_code"], device_token=TOKEN_A)
    again = temp_enter(client, cls["access_code"], device_token=TOKEN_A)
    assert first.status_code == 201 and again.status_code == 200
    assert first.json()["user"]["id"] == again.json()["user"]["id"]
    assert first.json()["enter"]["participant_id"] == again.json()["enter"]["participant_id"]
    assert _counts() == (1, 1)
    # 만료일은 최초 생성일 기준 — 재입장으로 늘지 않는다
    assert first.json()["temp_expires_at"] == again.json()["temp_expires_at"]


def test_v3_rapid_repeat_requests_single_row(client, switch_on):
    _, cls = open_class(client)
    for _ in range(5):
        assert temp_enter(client, cls["access_code"], device_token=TOKEN_A).status_code in (200, 201)
    assert _counts() == (1, 1)


def test_v3_race_loser_reuses_winner_row(client, switch_on, monkeypatch):
    """동시 요청 경합: 조회 직후 다른 요청이 같은 토큰으로 먼저 커밋한 상황을 재현한다.

    (SQLite 테스트 DB 는 연결 하나를 공유해 진짜 스레드 경합을 못 만든다 — 유니크 제약 위반 뒤 복구 경로를 직접 검증한다.
     PostgreSQL 에서는 advisory lock 이 같은 토큰 요청을 직렬화하고, 이 경로가 최종 안전망이다.)
    """
    from app.services import temp_member_service as svc
    _, cls = open_class(client)
    winner = {}
    real_build = svc._build_temp_user

    def build_with_competitor(payload, org_id, token_hash, now):
        from app.models.user import User as U
        rival = real_build(payload, org_id, token_hash, now)
        rival_row = U(id=rival.id.__class__(int=rival.id.int ^ 1), email="temp-rival@temp.invalid", password_hash="x",
                      name="경쟁", role="client", status="active", org_id=org_id, is_temp_member=True,
                      temp_created_at=now, temp_expires_at=rival.temp_expires_at, temp_device_token_hash=token_hash)
        d = db()
        try:
            d.add(rival_row)
            d.commit()
            winner["id"] = str(rival_row.id)
        finally:
            d.close()
        return rival

    monkeypatch.setattr(svc, "_build_temp_user", build_with_competitor)
    r = temp_enter(client, cls["access_code"], device_token=TOKEN_A)
    assert r.status_code in (200, 201), r.text
    assert r.json()["user"]["id"] == winner["id"]
    assert _counts() == (1, 1)


def test_v4_other_or_no_token_creates_new_account(client, switch_on):
    _, cls = open_class(client)
    a = temp_enter(client, cls["access_code"], device_token=TOKEN_A)
    b = temp_enter(client, cls["access_code"], device_token=TOKEN_B)
    c = temp_enter(client, cls["access_code"])
    ids = {a.json()["user"]["id"], b.json()["user"]["id"], c.json()["user"]["id"]}
    assert len(ids) == 3
    assert c.json()["device_token"] and len(c.json()["device_token"]) >= 32
    assert _counts() == (3, 3)


def test_v4_new_person_ignores_existing_token(client, switch_on):
    _, cls = open_class(client)
    a = temp_enter(client, cls["access_code"], device_token=TOKEN_A)
    n = temp_enter(client, cls["access_code"], device_token=TOKEN_A, new_person=True, name="다른사람")
    assert n.status_code == 201
    assert n.json()["user"]["id"] != a.json()["user"]["id"]
    assert n.json()["device_token"] != TOKEN_A
    d = db()
    try:  # 이전 사람의 토큰은 폐기 — 같은 토큰으로 다시 들어와도 그 사람 계정이 열리지 않는다
        assert d.query(User).filter(User.id == a.json()["user"]["id"]).one().temp_device_token_hash is None
    finally:
        d.close()
    back = temp_enter(client, cls["access_code"], device_token=TOKEN_A)
    assert back.json()["user"]["id"] not in (a.json()["user"]["id"], n.json()["user"]["id"])


def test_v2_invalid_code_404(client, switch_on):
    open_class(client)
    assert temp_enter(client, "0000").status_code == 404
    assert _counts() == (0, 0)


def test_v2_missing_recording_consent_leaves_no_account(client, switch_on):
    _, cls = open_class(client)
    r = client.post("/api/v1/temp-members/enter", headers={"X-Test-Strict-Recording": "1"},
                    json={"code": cls["access_code"], "name": "무동의", "gender": "male", "birth_ym": "1990-05"})
    assert r.status_code == 403
    assert _counts() == (0, 0)


def test_v11_under_14_rejected(client, switch_on):
    _, cls = open_class(client)
    r = temp_enter(client, cls["access_code"], birth_ym="2020-01")
    assert r.status_code == 403 and r.json()["detail"]["code"] == "UNDER_AGE"
    assert _counts() == (0, 0)


def test_v9_guest_paths_blocked_only_when_switch_on(client, switch_on):
    _, cls = open_class(client)
    r = client.post("/api/v1/sessions/enter", json=guest_body(cls["access_code"], "구비회원"))
    assert r.status_code == 403 and r.json()["detail"]["code"] == "USE_APP_TEMP_ENTRY"
    d = db()
    try:
        assert d.query(SessionParticipant).count() == 0
    finally:
        d.close()


def test_v9_guest_memberships_blocked_when_on(client, switch_on):
    from uuid import uuid4
    r = client.post(f"/api/v1/classes/{uuid4()}/guest-memberships", json={"code": "1234"})
    assert r.status_code in (403, 404, 422)  # scheduling 스위치 등으로 앞단에서 막힐 수 있음
    from fastapi import HTTPException
    import pytest
    from app.services import class_guest_service as svc
    with pytest.raises(HTTPException) as exc:
        svc.join_guest(db(), uuid4(), {})
    assert exc.value.status_code == 403 and exc.value.detail["code"] == "USE_APP_TEMP_ENTRY"


def test_v9_past_guest_rows_kept_and_member_login_enter_unchanged(client, switch_on, switch_off, monkeypatch):
    from app.config import settings
    _, cls = open_class(client)
    monkeypatch.setattr(settings, "temp_member_entry_enabled", False)
    past = client.post("/api/v1/sessions/enter", json=guest_body(cls["access_code"], "과거비회원"))
    assert past.status_code == 200
    monkeypatch.setattr(settings, "temp_member_entry_enabled", True)
    # 켜진 뒤에도 과거 참가자 행은 그대로이고, 기존 자격으로 복귀는 막지 않는다
    back = client.post("/api/v1/sessions/enter", json={**guest_body(cls["access_code"], "과거비회원"),
                       "entry_credential": past.json()["entry_credential"]})
    assert back.status_code == 200 and back.json()["participant_id"] == past.json()["participant_id"]
    from tests.test_sdd015_class_code import _register
    m = _register(client, "member337@example.com", role="client")
    ok = client.post("/api/v1/sessions/enter", json={"code": cls["access_code"]}, headers=m["h"])
    assert ok.status_code == 200 and ok.json()["is_guest"] is False
