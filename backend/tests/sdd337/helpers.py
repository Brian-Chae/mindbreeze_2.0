"""SDD-337 테스트 공통 헬퍼 — 기관 소속 상담사 + 열린 클래스 + 임시 입장 요청."""
from __future__ import annotations

from tests.test_sdd015_class_code import _create_class, _db, _open_class, _register

TEMP_BODY = {
    "name": "임시참여", "gender": "female", "birth_ym": "1990-05",
    "recording_consent": True, "recording_notice_version": "rec-1", "eeg_collection_consent": False,
}
TOKEN_A = "a" * 40
TOKEN_B = "b" * 40


def open_class(client, email="host337@example.com"):
    host = _register(client, email)
    cls = _create_class(client, host["h"])
    _open_class(client, cls, host["h"])
    return host, cls


def temp_enter(client, code, **over):
    return client.post("/api/v1/temp-members/enter", json={**TEMP_BODY, "code": code, **over},
                       headers={"X-Test-Strict-Recording": "1"})


def db():
    return _db()
