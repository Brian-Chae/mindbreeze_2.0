"""V5~V8, V10 — 이메일 리포트·승격·합치기·만료·기관 목록·연구 동의."""
from datetime import datetime, timedelta, timezone
from unittest.mock import Mock

import pytest

from app.config import settings
from app.core.security import create_access_token
from app.models.client_profile import ClientProfile
from app.models.record import Report
from app.models.session import Session, SessionParticipant
from app.models.user import User
from app.services.email_verify_service import generate_email_verify_token
from tests.sdd337.helpers import TOKEN_A, TOKEN_B, db, open_class, temp_enter
from tests.test_sdd015_class_code import VALID_PASSWORD, _register


def _auth(token):
    return {"Authorization": f"Bearer {token}"}


def _enter(client, code, token=TOKEN_A, **over):
    r = temp_enter(client, code, device_token=token, **over)
    assert r.status_code in (200, 201), r.text
    return r.json()


def _record_research(client, entered):
    result = client.put(f"/api/v1/sessions/{entered['enter']['session']['id']}/research-consent",
                        headers=_auth(entered["access_token"]),
                        json={"participant_id": entered["enter"]["participant_id"], "consented": True,
                              "notice_version": "r5-2-temp-1"})
    assert result.status_code == 200, result.text


def _assert_research_history(session, entered):
    from app.models.research import ResearchConsent, ResearchConsentEvent

    pid = entered["enter"]["participant_id"]
    assert session.query(ResearchConsent).filter_by(participant_id=pid).one().consented
    assert session.query(ResearchConsentEvent).filter_by(participant_id=pid).one().event_type == "consented"


def _complete(session_id):
    d = db()
    try:
        s = d.get(Session, session_id)
        s.status = "completed"
        for p in d.query(SessionParticipant).filter_by(session_id=s.id).all():
            p.report_included = True
        d.commit()
    finally:
        d.close()


def _consents():
    return {"tos": True, "privacy": True, "sensitive": True}


# ── V5 ──
def test_v5_report_email_saved_separately_and_queued(client, switch_on, monkeypatch):
    from app.services import report_email_service as svc
    monkeypatch.setattr(svc, "enqueue_report_generation", Mock())
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    _complete(cls["id"])
    denied = client.post("/api/v1/temp-members/report-email", headers=_auth(me["access_token"]),
                         json={"session_id": cls["id"], "email": "Mine@Example.com"})
    assert denied.status_code == 401
    r = client.post("/api/v1/temp-members/report-email", headers=_auth(me["access_token"]),
                    json={"session_id": cls["id"], "email": "Mine@Example.com", "email_verify_token": generate_email_verify_token("Mine@Example.com")})
    assert r.status_code == 202, r.text
    assert r.json()["status"] in ("generating", "queued", "sent", "pending_review")
    d = db()
    try:
        u = d.get(User, me["user"]["id"])
        assert u.temp_report_email.lower() == "mine@example.com"
        assert u.email.endswith("@temp.invalid")  # 로그인 ID 로 바뀌지 않는다
        p = d.query(SessionParticipant).filter_by(user_id=u.id).one()
        assert p.report_email.lower() == "mine@example.com"
        assert d.query(Report).filter_by(participant_id=p.id, type="client").count() == 1
    finally:
        d.close()
    assert client.get("/api/v1/temp-members/me", headers=_auth(me["access_token"])).json()["report_email_masked"].lower().endswith("@example.com")


def test_v5_other_temp_member_cannot_request_for_session_they_are_not_in(client, switch_on):
    _, cls = open_class(client)
    _, cls2 = open_class(client, "host337b@example.com")
    a = _enter(client, cls["access_code"], TOKEN_A)
    b = _enter(client, cls2["access_code"], TOKEN_B)
    _complete(cls["id"])
    r = client.post("/api/v1/temp-members/report-email", headers=_auth(b["access_token"]),
                    json={"session_id": cls["id"], "email": "x@example.com"})
    assert r.status_code == 403
    assert client.post("/api/v1/temp-members/report-email",
                       json={"session_id": cls["id"], "email": "x@example.com"}).status_code == 401
    assert a["user"]["id"] != b["user"]["id"]


def test_v5_regular_member_gets_403_on_temp_endpoints(client, switch_on):
    _, cls = open_class(client)
    m = _register(client, "reg337@example.com", role="client")
    r = client.post("/api/v1/temp-members/report-email", headers=m["h"],
                    json={"session_id": cls["id"], "email": "x@example.com"})
    assert r.status_code == 403


def test_v5_temp_account_cannot_login_or_reset_password(client, switch_on, monkeypatch):
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    d = db()
    try:
        placeholder = d.get(User, me["user"]["id"]).email
    finally:
        d.close()
    for pw in ("Passw0rd!", VALID_PASSWORD, ""):
        r = client.post("/api/v1/auth/login", json={"email": placeholder, "password": pw})
        assert r.status_code in (401, 422)
    # 비밀번호 재설정: 자리표시 도메인은 요청 단계에서 거부되고, 서비스 계층도 임시 계정에는 메일을 보내지 않는다
    from app.services import password_reset_service as prs
    sent = Mock()
    monkeypatch.setattr(prs, "send_password_reset_email", sent)
    r = client.post("/api/v1/auth/password/forgot", json={"email": placeholder})
    assert r.status_code in (200, 202, 204, 404, 422)
    import asyncio
    import fakeredis.aioredis
    d = db()
    try:
        asyncio.run(prs.initiate_reset(placeholder, d, fakeredis.aioredis.FakeRedis(decode_responses=True)))
    finally:
        d.close()
    sent.assert_not_called()


def test_v5_temp_report_address_is_not_a_login_id(client, switch_on, monkeypatch):
    from app.services import report_email_service as svc
    monkeypatch.setattr(svc, "enqueue_report_generation", Mock())
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    _complete(cls["id"])
    client.post("/api/v1/temp-members/report-email", headers=_auth(me["access_token"]),
                json={"session_id": cls["id"], "email": "recv337@example.com", "email_verify_token": generate_email_verify_token("recv337@example.com")})
    r = client.post("/api/v1/auth/login", json={"email": "recv337@example.com", "password": VALID_PASSWORD})
    assert r.status_code == 401


# ── V6 ──
def test_v6_promote_keeps_user_id_and_links(client, switch_on):
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    _record_research(client, me)
    uid = me["user"]["id"]
    body = {"email": "new337@example.com", "password": VALID_PASSWORD, "consents": _consents(),
            "email_verify_token": generate_email_verify_token("new337@example.com")}
    r = client.post("/api/v1/temp-members/promote", headers=_auth(me["access_token"]), json=body)
    assert r.status_code == 200, r.text
    assert r.json()["user"]["id"] == uid and r.json()["user"]["is_temp_member"] is False
    assert r.json()["user"]["email"] == "new337@example.com"
    d = db()
    try:
        _assert_research_history(d, me)
        u = d.get(User, uid)
        assert u.is_temp_member is False and u.temp_device_token_hash is None and u.org_id is not None
        assert d.query(SessionParticipant).filter_by(user_id=u.id).count() == 1
    finally:
        d.close()
    login = client.post("/api/v1/auth/login", json={"email": "new337@example.com", "password": VALID_PASSWORD})
    assert login.status_code == 200 and login.json()["user"]["id"] == uid


def test_v6_promote_existing_email_409(client, switch_on):
    _, cls = open_class(client)
    _register(client, "taken337@example.com", role="client")
    me = _enter(client, cls["access_code"])
    body = {"email": "taken337@example.com", "password": VALID_PASSWORD, "consents": _consents(),
            "email_verify_token": generate_email_verify_token("taken337@example.com")}
    r = client.post("/api/v1/temp-members/promote", headers=_auth(me["access_token"]), json=body)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "EMAIL_EXISTS"
    d = db()
    try:
        assert d.get(User, me["user"]["id"]).is_temp_member is True
    finally:
        d.close()


def test_v6_promote_requires_matching_verify_token(client, switch_on):
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    body = {"email": "a337@example.com", "password": VALID_PASSWORD, "consents": _consents(),
            "email_verify_token": generate_email_verify_token("other337@example.com")}
    assert client.post("/api/v1/temp-members/promote", headers=_auth(me["access_token"]), json=body).status_code == 401


# ── V7 ──
def _two_sessions(client):
    """같은 기관 상담사 1명의 클래스 2개 — 임시 회원이 2회차 모두 참여."""
    host, cls1 = open_class(client)
    from tests.test_sdd015_class_code import _create_class, _open_class
    cls2 = _create_class(client, host["h"])
    _open_class(client, cls2, host["h"])
    return host, cls1, cls2


def test_v7_merge_requires_both_auth_and_is_idempotent(client, switch_on):
    _, c1, c2 = _two_sessions(client)
    me = _enter(client, c1["access_code"])
    other = _enter(client, c2["access_code"])  # 같은 기기 토큰 — 같은 임시 계정, 회차 2개
    _record_research(client, me)
    _record_research(client, other)
    reg = _register(client, "exist337@example.com", role="client")
    # 기존 계정은 c1 에 이미 참여 → 중복 통합 대상
    client.post("/api/v1/sessions/enter", json={"code": c1["access_code"]}, headers=reg["h"])
    # 한쪽 인증 없음
    assert client.post("/api/v1/temp-members/merge", json={"temp_access_token": me["access_token"]}).status_code == 401
    assert client.post("/api/v1/temp-members/merge", headers=reg["h"], json={"temp_access_token": "x.y.z"}).status_code == 401
    # 이름·생일 일치만으로는 불가(임시 토큰 없이 id 만 주는 시도)
    assert client.post("/api/v1/temp-members/merge", headers=reg["h"],
                       json={"temp_access_token": me["user"]["id"]}).status_code == 401
    r = client.post("/api/v1/temp-members/merge", headers=reg["h"], json={"temp_access_token": me["access_token"]})
    assert r.status_code == 200, r.text
    assert r.json() == {"merged_sessions": 1, "deduped": 1}
    d = db()
    try:
        _assert_research_history(d, me)
        _assert_research_history(d, other)
        mine = d.query(SessionParticipant).filter_by(user_id=reg["id"]).execution_options(include_removed=True).all()
        assert {str(p.session_id) for p in mine} == {c1["id"], c2["id"]}
        dup = d.query(SessionParticipant).filter_by(user_id=me["user"]["id"]).execution_options(include_removed=True).one()
        assert dup.superseded_by_participant_id is not None
    finally:
        d.close()
    again = client.post("/api/v1/temp-members/merge", headers=reg["h"], json={"temp_access_token": me["access_token"]})
    assert again.status_code == 200 and again.json() == {"merged_sessions": 0, "deduped": 0}


def test_v7_merge_target_must_be_regular_client(client, switch_on):
    _, cls = open_class(client)
    a = _enter(client, cls["access_code"], TOKEN_A)
    b = _enter(client, cls["access_code"], TOKEN_B)
    r = client.post("/api/v1/temp-members/merge", headers=_auth(a["access_token"]),
                    json={"temp_access_token": b["access_token"]})
    assert r.status_code == 403


def test_v7_merge_failure_rolls_back(client, switch_on, monkeypatch):
    from app.services import temp_member_service as svc
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    reg = _register(client, "rb337@example.com", role="client")
    monkeypatch.setattr(svc, "_repoint_member", Mock(side_effect=RuntimeError("boom")))
    with pytest.raises(RuntimeError):
        client.post("/api/v1/temp-members/merge", headers=reg["h"], json={"temp_access_token": me["access_token"]})
    d = db()
    try:
        assert d.query(SessionParticipant).filter_by(user_id=me["user"]["id"]).count() == 1
        assert d.query(SessionParticipant).filter_by(user_id=reg["id"]).count() == 0
    finally:
        d.close()


# ── V8 ──
def _expiry_setup(client):
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    return cls, me


def test_v8_dry_run_writes_nothing_and_respects_30_days(client, switch_on):
    from app.services import temp_member_expiry_service as exp
    cls, me = _expiry_setup(client)
    d = db()
    try:
        before = d.query(User).count()
        now = datetime.now(timezone.utc)
        assert exp.run(d, now=now + timedelta(days=29))["candidates"] == 0
        r = exp.run(d, now=now + timedelta(days=31))  # dry-run 기본
        assert r["candidates"] == 1 and r["executed"] is False
        assert d.query(User).count() == before
        assert d.get(User, me["user"]["id"]).is_temp_member is True
        assert d.query(SessionParticipant).filter_by(user_id=me["user"]["id"]).count() == 1
    finally:
        d.close()


def test_v8_reentry_does_not_extend_expiry(client, switch_on):
    cls, me = _expiry_setup(client)
    again = _enter(client, cls["access_code"])
    assert again["temp_expires_at"] == me["temp_expires_at"]
    d = db()
    try:
        u = d.get(User, me["user"]["id"])
        assert (u.temp_expires_at - u.temp_created_at) == timedelta(days=settings.temp_member_retention_days)
    finally:
        d.close()


def test_v8_execute_scrubs_personal_keeps_aggregate_and_protects_promoted(client, switch_on):
    from app.services import temp_member_expiry_service as exp
    _, c1 = open_class(client)
    gone = _enter(client, c1["access_code"], TOKEN_A, name="지울사람")
    kept = _enter(client, c1["access_code"], TOKEN_B, name="가입할사람")
    body = {"email": "keep337@example.com", "password": VALID_PASSWORD, "consents": _consents(),
            "email_verify_token": generate_email_verify_token("keep337@example.com")}
    assert client.post("/api/v1/temp-members/promote", headers=_auth(kept["access_token"]), json=body).status_code == 200
    d = db()
    try:
        deleted = Mock()
        far = datetime.now(timezone.utc) + timedelta(days=31)
        r = exp.run(d, now=far, execute=True, deleter=deleted)
        assert r["executed"] is True and r["candidates"] == 1 and r["purged"] == 1, r
        d.expire_all()
        # 승격 계정 보호
        k = d.get(User, kept["user"]["id"])
        assert k is not None and k.is_temp_member is False and k.name == "가입할사람"
        # 만료 계정: 식별 정보 제거, 참가자 행은 집계용으로 남고 개인 연결만 해제
        p_rows = d.query(SessionParticipant).filter(SessionParticipant.session_id == c1["id"]).all()
        assert len(p_rows) == 2
        scrubbed = [p for p in p_rows if p.user_id is None]
        assert len(scrubbed) == 1 and scrubbed[0].pii_scrubbed_at is not None
        assert scrubbed[0].guest_name is None and scrubbed[0].report_email is None
        g = d.get(User, gone["user"]["id"])
        assert g is None or (g.name != "지울사람" and g.status == "deleted" and g.temp_device_token_hash is None)
        # 세션(공동 녹음·전사의 소유자)은 삭제되지 않는다
        assert d.get(Session, c1["id"]) is not None
        # 재실행은 후보 0 (이미 정리됨)
        assert exp.run(d, now=far, execute=True, deleter=deleted)["purged"] == 0
    finally:
        d.close()


def test_v8_expiry_preserves_account_and_session_consents(client, switch_on):
    from app.models.consent import Consent
    from app.services import temp_member_expiry_service as expiry

    cls, entered = _expiry_setup(client)
    with db() as session:
        user = session.get(User, entered["user"]["id"])
        evidence = Consent(user_id=user.id, type="sensitive", version="1.0", agreed=True)
        session.add(evidence)
        session.commit()
        evidence_id = evidence.id
        participant = session.query(SessionParticipant).filter_by(user_id=user.id).one()
        consent_at = participant.recording_consent_at
        assert consent_at is not None
        far = datetime.now(timezone.utc) + timedelta(days=31)
        preview = expiry.run(session, now=far)
        assert "consents" not in preview["users"][0]["would_delete"]
        result = expiry.run(session, now=far, execute=True, deleter=Mock())
        assert result["purged"] == 1
        assert result["users"][0]["retained"]["consents"] == 1
        session.expire_all()
        assert session.get(Consent, evidence_id).agreed
        assert user.status == "deleted" and user.temp_report_email is None and user.org_id is None
        assert participant.user_id is None and participant.recording_consent_at == consent_at


def test_v8_switch_off_expiry_does_not_scan_or_purge(switch_off):
    from app.services import temp_member_expiry_service as expiry

    session = Mock()
    result = expiry.run(session, execute=True)
    assert result["disabled"] and not result["executed"]
    assert result["candidates"] == 0
    assert not session.mock_calls


def test_v8_expired_account_token_no_longer_works(client, switch_on):
    from app.services import temp_member_expiry_service as exp
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"], name="만료예정")
    d = db()
    try:
        exp.run(d, now=datetime.now(timezone.utc) + timedelta(days=31), execute=True, deleter=Mock())
    finally:
        d.close()
    r = client.get("/api/v1/temp-members/me", headers=_auth(me["access_token"]))
    assert r.status_code == 401 or r.json().get("is_temp_member") is False


def test_v8_expired_device_token_starts_new_account(client, switch_on):
    _, cls = open_class(client)
    first = _enter(client, cls["access_code"])
    d = db()
    try:
        u = d.get(User, first["user"]["id"])
        u.temp_expires_at = datetime.now(timezone.utc) - timedelta(days=1)
        d.commit()
    finally:
        d.close()
    second = _enter(client, cls["access_code"])
    assert second["user"]["id"] != first["user"]["id"]


def test_v8_celery_task_helper_defaults_to_dry_run(client, switch_on):
    from app.tasks.temp_member_task import run_temp_member_expiry
    _expiry_setup(client)
    d = db()
    try:
        assert run_temp_member_expiry(d)["executed"] is False
    finally:
        d.close()


# ── V10 ──
def test_v10_org_member_list_kind_and_filter(client, switch_on):
    from tests.test_sdd015_class_code import _promote
    host, cls = open_class(client)
    _enter(client, cls["access_code"])
    d = db()
    try:
        h = d.get(User, host["id"])
        # 기관관리자 계정을 같은 기관에 만든다
        admin = User(email="orgadmin337@example.com", password_hash="x", name="관리자", role="org_admin",
                     status="active", org_id=h.org_id)
        d.add(admin)
        from app.models.user_org_membership import UserOrgMembership
        d.flush()
        d.add(UserOrgMembership(user_id=admin.id, org_id=h.org_id, role="org_admin", status="active"))
        d.commit()
        token = create_access_token(subject=str(admin.id))
    finally:
        d.close()
    base = "/api/v1/clients?size=50"
    allr = client.get(base + "&member_kind=all", headers=_auth(token))
    assert allr.status_code == 200, allr.text
    tempr = client.get(base + "&member_kind=temp", headers=_auth(token)).json()
    regr = client.get(base + "&member_kind=regular", headers=_auth(token)).json()
    assert tempr["total"] == 1 and tempr["clients"][0]["member_kind"] == "temp"
    assert tempr["clients"][0]["temp_expires_at"] and tempr["clients"][0]["email"] == ""
    assert all(c["member_kind"] == "regular" for c in regr["clients"])
    assert client.get(base + "&member_kind=bogus", headers=_auth(token)).status_code == 422


def test_v10_other_org_cannot_see_temp_members(client, switch_on):
    host, cls = open_class(client)
    _enter(client, cls["access_code"])
    other = _register(client, "otherhost337@example.com")  # 다른 기관의 상담사
    r = client.get("/api/v1/clients?size=50&member_kind=temp", headers=other["h"])
    assert r.status_code == 200 and r.json()["total"] == 0


def test_temp_consent_choices_and_research_export(client, switch_on, monkeypatch):
    from app.services import research_export_service as export
    from app.models.research import ResearchConsent, ResearchConsentEvent

    monkeypatch.setattr(settings, "research_id_key_v1", "local-test-key")
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"], eeg_collection_consent=None)
    headers = {"X-Entry-Credential": me["enter"]["entry_credential"]}
    base = f"/api/v1/sessions/{cls['id']}"
    initial = client.get(base + "/entry/consents", headers=headers).json()
    assert initial["eeg_collection_consented"] is False and initial["eeg_notice_version"] is None
    assert client.get(base + "/entry-state", headers=headers).json()["report_choice_acknowledged"] is False

    def research(choice):
        response = client.put(base + "/research-consent", headers=headers,
                              json={"consented": choice, "notice_version": "r5-2-temp-1"})
        assert response.status_code == 200, response.text
        assert response.json()["consented"] is choice
        return response.json()

    assert client.put(base + "/research-consent", headers=headers,
                      json={"consented": True, "notice_version": "r5-2"}).status_code == 422
    assert research(False)["notice_version"] == "r5-2-temp-1"
    assert research(False)["changed"] is False
    assert research(True)["changed"] is True
    with db() as session:
        row = session.query(ResearchConsent).one()
        assert export._pending_consents(session, row.session_id) == [row]
        row.export_state = "not_applicable"
        session.commit()
        assert export.queue_session(row.session_id, session) == 1
    research(False)
    with db() as session:
        row = session.query(ResearchConsent).one()
        assert not export._pending_consents(session, row.session_id)
        assert session.query(ResearchConsentEvent).count() == 3


def test_detached_temp_consent_remains_available_to_export(client, switch_on, monkeypatch):
    from app.models.research import ResearchConsent
    from app.models.research_export import ResearchExportBatch, ResearchExportItem
    from app.services import research_export_service as export, temp_member_expiry_service as expiry

    monkeypatch.setattr(settings, "research_id_key_v1", "local-test-key")
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    response = client.put(f"/api/v1/sessions/{cls['id']}/research-consent", headers=_auth(me["access_token"]),
                          json={"consented": True, "notice_version": "r5-2-temp-1"})
    assert response.status_code == 200
    with db() as session:
        row = session.query(ResearchConsent).one()
        batch = ResearchExportBatch(session_id=row.session_id, status="uploaded", prefix="test/")
        session.add(batch)
        session.flush()
        session.add(ResearchExportItem(batch_id=batch.id, consent_id=row.id, research_subject_id=row.research_subject_id,
                                       content_sha256="1" * 64))
        session.commit()
        when = datetime.now(timezone.utc) + timedelta(days=31)
        assert expiry.run(session, now=when, execute=True, deleter=Mock())["purged"] == 1
        session.expire_all()
        assert session.get(SessionParticipant, row.participant_id).user_id is None
        assert export._pending_consents(session, row.session_id) == [row]
        assert export.signal_consent_status(session, row, "eeg", "raw") == "consented"
        assert [item["batch_id"] for item in export.list_uploaded_batches(session)] == [str(batch.id)]
        # 기존 익명 게스트의 과거 동의는 임시 회원의 만료 고지 증빙이 없다.
        row.notice_version = "r5-2"
        session.commit()
        assert not export._pending_consents(session, row.session_id)
        assert export.signal_consent_status(session, row, "eeg", "raw") == "not_consented"
        assert export.list_uploaded_batches(session) == []


def test_v10_user_response_hides_placeholder_email_and_flags_temp(client, switch_on):
    _, cls = open_class(client)
    me = _enter(client, cls["access_code"])
    r = client.get("/api/v1/auth/me", headers=_auth(me["access_token"]))
    if r.status_code == 200:
        assert r.json()["is_temp_member"] is True and "temp.invalid" not in r.text


def test_v10_live_participants_payload_has_is_temp_member(client, switch_on):
    host, cls = open_class(client)
    _enter(client, cls["access_code"])
    d = db()
    try:
        from app.services import session_service
        s = d.get(Session, cls["id"])
        ids = session_service._temp_member_ids(d, [p.user_id for p in s.participants])
        assert len(ids) == 1
    finally:
        d.close()


def test_v8_deadline_blocks_access_before_cleanup(client, switch_on):
    from fastapi import HTTPException
    from app.services import refresh_token_service, report_email_service

    _, cls = open_class(client)
    reg = _register(client, "existing-expiry@example.com", role="client")
    entered = _enter(client, cls["access_code"])
    with db() as session:
        user = session.get(User, entered["user"]["id"])
        participant = session.query(SessionParticipant).filter_by(user_id=user.id).one()
        participant.report_included = True
        participant.report_email = "report337@example.com"
        report = Report(session_id=participant.session_id, participant_id=participant.id, user_id=user.id,
                        type="client", status="completed", content={})
        session.add(report)
        refresh = refresh_token_service.issue_refresh_token(str(user.id), session)
        user.temp_expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
        session.commit()
        token = report_email_service._token("report_view", str(report.id), str(report.session_id),
                                           email=participant.report_email)
        with pytest.raises(HTTPException) as exc:
            report_email_service.get_report_view_content(token, session)
        assert exc.value.status_code == 403
        with pytest.raises(HTTPException) as exc:
            report_email_service.view_report_email(report.session_id, token, session)
        assert exc.value.status_code == 403

    assert client.get("/api/v1/temp-members/me", headers=_auth(entered["access_token"])).status_code == 401
    result = client.post("/api/v1/auth/refresh", json={"refresh_token": refresh})
    assert result.status_code == 401 and "일치하지 않습니다" in result.json()["detail"]
    result = client.post("/api/v1/temp-members/merge", headers=reg["h"],
                         json={"temp_access_token": entered["access_token"]})
    assert result.status_code == 401


def test_v7_duplicate_merge_keeps_measurement_and_organization_after_expiry(client, switch_on):
    from app.models.eeg_feature import EEGFeatureWindow
    from app.services import client_overview_service, temp_member_expiry_service

    _, cls = open_class(client)
    entered = _enter(client, cls["access_code"])
    reg = _register(client, "merge-organization@example.com", role="client")
    target_entry = client.post("/api/v1/sessions/enter", json={"code": cls["access_code"]}, headers=reg["h"])
    assert target_entry.status_code == 200
    with db() as session:
        temp = session.get(User, entered["user"]["id"])
        org_id = temp.org_id
        source = session.query(SessionParticipant).filter_by(user_id=temp.id).one()
        feature = EEGFeatureWindow(session_id=source.session_id, participant_id=source.id, user_id=temp.id,
                                   window_index=42, focus_index=0.5)
        session.add(feature)
        session.commit()
        feature_id = feature.id
    result = client.post("/api/v1/temp-members/merge", headers=reg["h"],
                         json={"temp_access_token": entered["access_token"]})
    assert result.status_code == 200 and result.json()["deduped"] == 1, result.text
    with db() as session:
        expiry = temp_member_expiry_service.run(session, now=datetime.now(timezone.utc) + timedelta(days=31),
                                               execute=True, deleter=Mock())
        assert expiry["purged"] == 1
        feature = session.get(EEGFeatureWindow, feature_id)
        target = session.get(User, reg["id"])
        assert target.id in client_overview_service.org_member_ids(session, [org_id])
        assert feature.user_id == target.id and str(feature.participant_id) == target_entry.json()["participant_id"]
        assert feature.focus_index == 0.5


def test_v7_conflicting_measurements_preserve_both_accounts(client, switch_on):
    from app.models.record import EEGRecord

    _, cls = open_class(client)
    entered = _enter(client, cls["access_code"])
    reg = _register(client, "merge-conflict@example.com", role="client")
    result = client.post("/api/v1/sessions/enter", json={"code": cls["access_code"]}, headers=reg["h"])
    assert result.status_code == 200
    with db() as session:
        rows = session.query(SessionParticipant).filter_by(session_id=cls["id"]).all()
        assert len(rows) == 2
        for participant in rows:
            session.add(EEGRecord(session_id=participant.session_id, user_id=participant.user_id,
                                  participant_id=participant.id, s3_key="synthetic-object"))
        session.commit()
        previous = {(row.user_id, row.participant_id) for row in session.query(EEGRecord).all()}

    result = client.post("/api/v1/temp-members/merge", headers=reg["h"],
                         json={"temp_access_token": entered["access_token"]})
    assert result.status_code == 409 and result.json()["detail"]["code"] == "MERGE_RECORD_CONFLICT"
    with db() as session:
        assert {(row.user_id, row.participant_id) for row in session.query(EEGRecord).all()} == previous
        assert session.query(SessionParticipant).filter_by(superseded_by_participant_id=None).count() == 2


def test_expiry_keeps_only_research_consented_session_measurements(client, switch_on):
    from app.models.eeg_feature import EEGFeatureWindow
    from app.models.record import EEGRawChunk
    from app.models.research import ResearchConsent, ResearchConsentEvent
    from app.services import temp_member_expiry_service as expiry

    _, first, second = _two_sessions(client)
    yes = _enter(client, first["access_code"])
    no = _enter(client, second["access_code"])
    assert yes["user"]["id"] == no["user"]["id"]
    _record_research(client, yes)
    with db() as session:
        for member, key in [(yes, "keep"), (no, "purge")]:
            owner = dict(user_id=member["user"]["id"], participant_id=member["enter"]["participant_id"],
                         session_id=member["enter"]["session"]["id"])
            session.add(EEGFeatureWindow(**owner, window_index=0, focus_index=0.6))
            session.add(EEGRawChunk(**owner, object_key=key, chunk_index=0))
        session.commit()
        when = datetime.now(timezone.utc) + timedelta(days=31)
        preview = expiry.run(session, now=when)["users"][0]
        assert preview["research_participants_retained"] == 1 and preview["objects"] == 1
        assert preview["would_delete"]["eeg_feature_windows"] == preview["would_delete"]["eeg_raw_chunks"] == 1
        deleter = Mock()
        result = expiry.run(session, now=when, execute=True, deleter=deleter)
        assert result["purged"] == 1
        deleter.assert_called_once_with("s3", "purge")
        feature = session.query(EEGFeatureWindow).one()
        raw = session.query(EEGRawChunk).one()
        assert feature.user_id is raw.user_id is None
        assert feature.focus_index == 0.6 and raw.object_key == "keep"
        pid = feature.participant_id
        assert pid == raw.participant_id
        participant = session.get(SessionParticipant, pid)
        assert participant.user_id is participant.guest_name is participant.report_email is None
        assert session.query(ResearchConsent).filter_by(participant_id=pid).one().consented
        assert session.query(ResearchConsentEvent).filter_by(participant_id=pid).one().actor_user_id is None


def test_duplicate_merge_preserves_source_measurement_consent_scope(client, switch_on):
    from app.models.eeg_feature import EEGFeatureWindow

    _, cls = open_class(client)
    temp = _enter(client, cls["access_code"])
    reg = _register(client, "research-scope@example.com", role="client")
    member = client.post("/api/v1/sessions/enter", json={"code": cls["access_code"]}, headers=reg["h"])
    assert member.status_code == 200
    response = client.put(f"/api/v1/sessions/{cls['id']}/research-consent", headers=reg["h"],
                          json={"participant_id": member.json()["participant_id"], "consented": True,
                                "notice_version": "r5-2"})
    assert response.status_code == 200
    with db() as session:
        session.add(EEGFeatureWindow(session_id=cls["id"], participant_id=temp["enter"]["participant_id"],
                                     user_id=temp["user"]["id"], window_index=1))
        session.commit()
    result = client.post("/api/v1/temp-members/merge", headers=reg["h"],
                         json={"temp_access_token": temp["access_token"]})
    assert result.status_code == 409
    with db() as session:
        feature = session.query(EEGFeatureWindow).one()
        assert str(feature.participant_id) == temp["enter"]["participant_id"]


@pytest.mark.parametrize("duplicate", [False, True])
def test_transfer_stream_owner_after_merge(client, switch_on, duplicate):
    from app.models.live_state import CaptureStream
    from app.services import temp_member_expiry_service as expiry

    _, cls = open_class(client)
    temp = _enter(client, cls['access_code'])
    target = _register(client, 'test-stream-owner@example.com', role='client')
    pid = temp['enter']['participant_id']
    if duplicate:
        target_entry = client.post('/api/v1/sessions/enter', json={'code': cls['access_code']}, headers=target['h'])
        assert target_entry.status_code == 200
        pid = target_entry.json()['participant_id']
    now = datetime.now(timezone.utc)
    with db() as session:
        stream = CaptureStream(session_id=cls['id'], participant_id=temp['enter']['participant_id'], owner_actor_id=temp['user']['id'],
                               generation=1, status='closed', device_profile='test', algorithm_version='test', model_version='test', opened_at=now)
        session.add(stream)
        session.commit()
        stream_id = stream.id
    result = client.post('/api/v1/temp-members/merge', headers=target['h'], json={'temp_access_token':temp['access_token']})
    assert result.status_code == 200
    with db() as session:
        assert expiry.run(session, now=now+timedelta(days=31), execute=True, deleter=Mock())['purged'] == 1
        stream = session.get(CaptureStream, stream_id)
        assert str(stream.participant_id) == pid
        assert str(stream.owner_actor_id) == target['id']


def test_withdrawn_subject_not_retained(client, switch_on, monkeypatch):
    from app.services import temp_member_expiry_service as expiry
    from app.models.eeg_feature import EEGFeatureWindow
    from tests.test_sdd209_b11_research_consent import _admin
    monkeypatch.setattr(settings, 'research_id_key_v1', 'local-review-test')
    admin = _admin(client, 'review-admin@example.com')
    withdrawal = client.post('/api/v1/admin/research-consents/withdraw', headers=admin['h'],
                             json={'name':'임시참여', 'birth_date':'1990-05-01', 'reason':'테스트'})
    assert withdrawal.status_code == 200
    _, cls = open_class(client)
    me = _enter(client, cls['access_code'])
    response = client.put(f"/api/v1/sessions/{cls['id']}/research-consent",
                          headers={'X-Entry-Credential':me['enter']['entry_credential']},
                          json={'consented':True, 'notice_version':'r5-2-temp-1'})
    assert response.status_code == 200 and response.json()['export_state'] == 'blocked_withdrawn'
    with db() as session:
        session.add(EEGFeatureWindow(session_id=cls['id'], participant_id=me['enter']['participant_id'], user_id=me['user']['id'], window_index=1))
        session.commit()
        assert expiry.run(session, now=datetime.now(timezone.utc)+timedelta(days=31), execute=True, deleter=Mock())['purged'] == 1
        assert session.query(EEGFeatureWindow).count() == 0, '연구 철회로 차단된 회원 자료 보존'
