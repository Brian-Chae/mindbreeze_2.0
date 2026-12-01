import pytest

from app.config import settings


@pytest.fixture
def switch_on(monkeypatch):
    monkeypatch.setattr(settings, "temp_member_entry_enabled", True)


@pytest.fixture
def switch_off(monkeypatch):
    monkeypatch.setattr(settings, "temp_member_entry_enabled", False)


@pytest.fixture
def social_apple_key(monkeypatch):
    """시험 전후 JWKS 캐시를 비우고 같은 시험의 Apple 재인증에 한 서명키를 쓴다."""
    from unittest.mock import AsyncMock

    from app.services import apple_auth_service
    from tests.sdd220_helpers import APPLE_AUD, AppleKey

    key = AppleKey()
    apple_auth_service.reset_cache()
    monkeypatch.setattr(settings, "apple_client_ids", APPLE_AUD)
    monkeypatch.setattr(apple_auth_service, "fetch_jwks", AsyncMock(return_value={"keys": [key.public_jwk]}))
    try:
        yield key
    finally:
        apple_auth_service.reset_cache()
