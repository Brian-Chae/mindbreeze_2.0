"""임시 가입의 공급자 검증, 같은 행 승격, 기존 계정 합치기 회귀."""
from unittest.mock import AsyncMock, Mock

import pytest

from app.config import settings
from app.models.account_deletion import SocialIdentity
from app.models.record import EEGRecord, Report
from app.models.session import SessionParticipant
from app.models.user import User
from app.services import apple_auth_service
from tests.sdd220_helpers import APPLE_AUD, AppleKey
from tests.sdd337.helpers import db, open_class
from tests.sdd337.test_v5_v8_lifecycle import (
    _assert_research_history, _auth, _consents, _enter, _record_research,
)


@pytest.fixture(params=("google", "apple"))
def provider(request):
    return request.param


def credential(provider, client, monkeypatch, *, valid=True):
    if provider == "google":
        async def fake_get(self, url, **kwargs):
            claims = ({"email": "social337@example.com", "email_verified": True}
                      if "userinfo" in url else {"aud": settings.google_client_id})
            return Mock(status_code=200 if valid else 401, json=lambda: claims)
        monkeypatch.setattr("httpx.AsyncClient.get", fake_get)
        return {"access_token": "google-test"}

    key = AppleKey()
    apple_auth_service.reset_cache()
    monkeypatch.setattr(settings, "apple_client_ids", APPLE_AUD)
    monkeypatch.setattr(apple_auth_service, "fetch_jwks", AsyncMock(return_value={"keys": [key.public_jwk]}))
    nonce = client.post("/api/v1/auth/apple/challenge").json()["nonce"]
    token = key.token(nonce=nonce, sub="social337", email="social337@example.com")
    return {"id_token": token if valid else "invalid-apple-token", "nonce": nonce}


def seed_records(entry):
    with db() as session:
        participant = session.get(SessionParticipant, entry["enter"]["participant_id"])
        owner = {"session_id": participant.session_id, "user_id": participant.user_id, "participant_id": participant.id}
        eeg = EEGRecord(**owner, s3_key="test/synthetic")
        report = Report(**owner, type="client", content={"summary": "시험"})
        session.add_all([eeg, report])
        session.commit()
        return eeg.id, report.id


def assert_records(session, entry, ids, uid):
    for model, row_id in zip((EEGRecord, Report), ids):
        record = session.get(model, row_id)
        assert str(record.user_id) == uid
        assert str(record.participant_id) == entry["enter"]["participant_id"]


def test_social_promote_and_merge(client, switch_on, provider, monkeypatch):
    _, cls = open_class(client)
    first = _enter(client, cls["access_code"])
    _record_research(client, first)
    first_records = seed_records(first)
    url = f"/api/v1/temp-members/promote/{provider}"
    body = credential(provider, client, monkeypatch)
    res = client.post(url, headers=_auth(first["access_token"]), json=body)
    assert res.status_code == 422 and res.json()["detail"]["code"] == "CONSENT_REQUIRED"
    res = client.post(url, headers=_auth(first["access_token"]), json={**body, "consents": _consents()})
    assert res.status_code == 200, res.text
    uid = first["user"]["id"]
    assert res.json()["user"]["id"] == uid
    assert not res.json()["user"]["is_temp_member"]
    with db() as session:
        user = session.get(User, uid)
        assert user.auth_provider == provider and user.email == "social337@example.com"
        assert user.temp_expires_at is None and user.temp_device_token_hash is None and user.org_id
        assert session.get(SessionParticipant, first["enter"]["participant_id"]).user_id == user.id
        assert_records(session, first, first_records, uid)
        _assert_research_history(session, first)
        if provider == "apple":
            assert session.query(SocialIdentity).filter_by(user_id=user.id, subject="social337").one()

    _, second_class = open_class(client, "host2@example.com")
    second = _enter(client, second_class["access_code"])
    _record_research(client, second)
    second_records = seed_records(second)
    body = credential(provider, client, monkeypatch)
    res = client.post(url, headers=_auth(second["access_token"]), json=body)
    assert res.status_code == 200, res.text
    assert res.json()["user"]["id"] == uid
    with db() as session:
        assert str(session.get(SessionParticipant, second["enter"]["participant_id"]).user_id) == uid
        assert_records(session, second, second_records, uid)
        _assert_research_history(session, second)


def test_invalid_social_token(client, switch_on, provider, monkeypatch):
    _, cls = open_class(client)
    first = _enter(client, cls["access_code"])
    res = client.post(f"/api/v1/temp-members/promote/{provider}", headers=_auth(first["access_token"]),
                      json=credential(provider, client, monkeypatch, valid=False))
    assert res.status_code == 401
    with db() as session:
        assert session.get(User, first["user"]["id"]).is_temp_member


def test_switch_off_social(client, switch_off, provider):
    assert client.post(f"/api/v1/temp-members/promote/{provider}", json={}).status_code == 404
