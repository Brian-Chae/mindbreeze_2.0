import pytest

from app.config import settings


@pytest.fixture
def switch_on(monkeypatch):
    monkeypatch.setattr(settings, "temp_member_entry_enabled", True)


@pytest.fixture
def switch_off(monkeypatch):
    monkeypatch.setattr(settings, "temp_member_entry_enabled", False)
