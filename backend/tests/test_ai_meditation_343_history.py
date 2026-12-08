"""SDD-343 — AI 명상 내 명상 기록(목록·삭제) 테스트 (S3 모킹). ID: QA343-NN (verify.md B1~B9)."""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest

from app.config import settings
from app.models.ai_meditation import AiMeditationSession
from tests import agent_helpers as H

BASE = "/api/v1/ai-meditation"
T0 = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)


@pytest.fixture(autouse=True)
def _flag_on(monkeypatch):
    monkeypatch.setattr(settings, "ai_meditation_enabled", True)
    monkeypatch.setattr(settings, "ai_meditation_free_sessions", 10)


def _row(user_id: str, *, status: str = "done", minutes: int = 10, title: str = "머리를 비우는 시간", n: int = 0, audio: bool = True, plan: bool = True) -> str:
    conn = H.db()
    try:
        row = AiMeditationSession(
            id=uuid.uuid4(),
            user_id=uuid.UUID(user_id),
            mode="text",
            status=status,
            turn_count=4,
            transcript=[{"role": "user", "text": "회의가 많았어요", "at": "x"}],
            summary={"tags": ["회의", "머리 비우기", "호흡", "넷째"], "line": "회의가 이어진 하루, 쉬고 싶다고 했어요.", "technique": "breath"},
            plan={"minutes": minutes, "title": title, "gen": 1} if plan else None,
            segments=[
                {"index": i, "text": f"숨 {i}", "pause_after_s": 3, **({"s3_key": f"ai-meditation/{user_id}/{'x'}/{i}.mp3"} if audio else {})}
                for i in range(3)
            ],
            started_at=T0 + timedelta(hours=n),
        )
        conn.add(row)
        conn.commit()
        return str(row.id)
    finally:
        conn.close()


def _member(client, email: str) -> dict:
    return H.register_client(client, email)


def test_QA343_B1_목록은_완료된_내_기록만_최신순(client):
    m = _member(client, "aim343-b1@test.com")
    old = _row(m["id"], n=0, title="첫 명상", minutes=5)
    new = _row(m["id"], status="ready", n=2, title="둘째 명상")
    _row(m["id"], status="talking", n=3)
    r = client.get(f"{BASE}/sessions", headers=m["h"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert [i["id"] for i in body["items"]] == [new, old]
    item = body["items"][1]
    assert set(item) == {"id", "started_at", "minutes", "title", "line", "tags"}
    assert item["minutes"] == 5 and item["title"] == "첫 명상" and item["tags"] == ["회의", "머리 비우기", "호흡"]
    assert body["next_cursor"] is None
    assert "audio_url" not in r.text and "transcript" not in r.text and "s3_key" not in r.text


def test_QA343_B2_남의_기록은_보이지도_지워지지도_않는다(client):
    a = _member(client, "aim343-b2a@test.com")
    b = _member(client, "aim343-b2b@test.com")
    sid = _row(a["id"])
    assert client.get(f"{BASE}/sessions", headers=b["h"]).json()["items"] == []
    with patch("app.services.storage_service.delete_prefix_everywhere") as s3:
        r = client.delete(f"{BASE}/sessions/{sid}", headers=b["h"])
    assert r.status_code == 404
    s3.assert_not_called()
    assert len(client.get(f"{BASE}/sessions", headers=a["h"]).json()["items"]) == 1


def test_QA343_B3_오디오_없는_세션과_계획_없는_세션은_제외(client):
    m = _member(client, "aim343-b3@test.com")
    _row(m["id"], audio=False, n=0)
    _row(m["id"], plan=False, n=1)
    ok = _row(m["id"], n=2)
    ids = [i["id"] for i in client.get(f"{BASE}/sessions", headers=m["h"]).json()["items"]]
    assert ids == [ok]


def test_QA343_B4_커서_페이지네이션은_겹침과_누락이_없다(client):
    m = _member(client, "aim343-b4@test.com")
    made = [_row(m["id"], n=i, title=f"명상 {i}") for i in range(5)]
    _row(m["id"], audio=False, n=9)  # 중간에 끼는 제외 대상
    got: list[str] = []
    cursor = None
    pages = 0
    while True:
        url = f"{BASE}/sessions?limit=2" + (f"&cursor={cursor}" if cursor else "")
        body = client.get(url, headers=m["h"]).json()
        got += [i["id"] for i in body["items"]]
        pages += 1
        cursor = body["next_cursor"]
        if not cursor:
            break
        assert pages < 10
    assert got == list(reversed(made)) and pages == 3


def test_QA343_B4b_잘못된_커서와_한도(client):
    m = _member(client, "aim343-b4b@test.com")
    assert client.get(f"{BASE}/sessions?cursor=garbage", headers=m["h"]).status_code == 400
    assert client.get(f"{BASE}/sessions?limit=0", headers=m["h"]).status_code == 422
    assert client.get(f"{BASE}/sessions?limit=51", headers=m["h"]).status_code == 422


def test_QA343_B5_삭제는_오디오를_지우고_내용을_비우며_무료_횟수는_그대로(client):
    m = _member(client, "aim343-b5@test.com")
    sid = _row(m["id"])
    before = client.get(f"{BASE}/status", headers=m["h"]).json()["free_used"]
    with patch("app.services.storage_service.delete_prefix_everywhere", return_value=3) as s3:
        r = client.delete(f"{BASE}/sessions/{sid}", headers=m["h"])
    assert r.status_code == 200 and r.json() == {"deleted": True}, r.text
    s3.assert_called_once_with(f"ai-meditation/{m['id']}/{sid}/")
    assert client.get(f"{BASE}/sessions", headers=m["h"]).json()["items"] == []
    assert client.get(f"{BASE}/sessions/{sid}", headers=m["h"]).status_code == 404
    assert client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "안녕"}, headers=m["h"]).status_code == 404
    assert client.post(f"{BASE}/sessions/{sid}/plan", json={}, headers=m["h"]).status_code == 404
    assert client.get(f"{BASE}/status", headers=m["h"]).json()["free_used"] == before  # 지워도 횟수는 돌아가지 않는다
    conn = H.db()
    try:
        row = conn.get(AiMeditationSession, uuid.UUID(sid))
        assert row.status == "deleted" and row.transcript == [] and row.summary is None and row.plan is None and row.segments == []
    finally:
        conn.close()


@pytest.mark.parametrize("status", ["talking", "preparing"])
def test_QA343_B6_진행_중인_명상은_지울_수_없다(client, status):
    m = _member(client, f"aim343-b6-{status}@test.com")
    sid = _row(m["id"], status=status)
    with patch("app.services.storage_service.delete_prefix_everywhere") as s3:
        r = client.delete(f"{BASE}/sessions/{sid}", headers=m["h"])
    assert r.status_code == 409
    s3.assert_not_called()


def test_QA343_B7_오디오_삭제가_실패하면_DB를_바꾸지_않는다(client):
    m = _member(client, "aim343-b7@test.com")
    sid = _row(m["id"])
    with patch("app.services.storage_service.delete_prefix_everywhere", side_effect=RuntimeError("boom")):
        r = client.delete(f"{BASE}/sessions/{sid}", headers=m["h"])
    assert r.status_code == 502 and r.json()["detail"]["code"] == "AI_MED_DELETE_FAILED"
    assert len(client.get(f"{BASE}/sessions", headers=m["h"]).json()["items"]) == 1  # 그대로 남아 재시도 가능
    with patch("app.services.storage_service.delete_prefix_everywhere", return_value=1):
        assert client.delete(f"{BASE}/sessions/{sid}", headers=m["h"]).status_code == 200


def test_QA343_B8_회원이_아니면_거절되고_기능이_꺼지면_404(client, monkeypatch):
    assert client.get(f"{BASE}/sessions").status_code in (401, 403)
    m = _member(client, "aim343-b8@test.com")
    monkeypatch.setattr(settings, "ai_meditation_enabled", False)
    r = client.get(f"{BASE}/sessions", headers=m["h"])
    assert r.status_code == 404 and r.json()["detail"]["code"] == "AI_MEDITATION_DISABLED"


def test_QA343_B9_이미_지운_기록을_또_지우면_404(client):
    m = _member(client, "aim343-b9@test.com")
    sid = _row(m["id"])
    with patch("app.services.storage_service.delete_prefix_everywhere", return_value=0):
        assert client.delete(f"{BASE}/sessions/{sid}", headers=m["h"]).status_code == 200
        assert client.delete(f"{BASE}/sessions/{sid}", headers=m["h"]).status_code == 404


def test_QA343_S3_prefix_삭제는_슬래시로_끝나는_prefix만_받는다():
    from app.services import storage_service

    with pytest.raises(ValueError):
        storage_service.delete_prefix_everywhere("ai-meditation/u/s")  # 형제 prefix(s2…) 오삭제 방지
    with pytest.raises(ValueError):
        storage_service.delete_prefix_everywhere("")
    with patch.object(storage_service, "_s3_client", return_value=None):
        assert storage_service.delete_prefix_everywhere("ai-meditation/u/s/") == 0  # 자격증명 없음 → 멱등


def test_QA343_S3_prefix_삭제_버전과_현재_객체_모두(monkeypatch):
    from app.services import storage_service

    calls: list[tuple] = []

    class FakeS3:
        def list_object_versions(self, **kw):
            calls.append(("versions", kw["Prefix"]))
            return {
                "Versions": [{"Key": "p/a/0.mp3", "VersionId": "v1"}, {"Key": "p/ab/0.mp3", "VersionId": "vx"}],
                "DeleteMarkers": [{"Key": "p/a/1.mp3", "VersionId": "v2"}],
                "IsTruncated": False,
            }

        def list_objects_v2(self, **kw):
            return {"Contents": [{"Key": "p/a/2.mp3"}], "IsTruncated": False}

        def delete_objects(self, Bucket, Delete):  # noqa: N803
            calls.append(("delete", sorted(o["Key"] for o in Delete["Objects"])))
            return {}

    monkeypatch.setattr(storage_service, "_s3_client", lambda: FakeS3())
    n = storage_service.delete_prefix_everywhere("p/a/")
    assert n == 3  # 버전 2(같은 prefix 만) + 현재 1 — 'p/ab/' 는 건드리지 않는다
    assert ("delete", ["p/a/0.mp3", "p/a/1.mp3"]) in calls and ("delete", ["p/a/2.mp3"]) in calls


def test_QA344_S3_과거_버전_권한이_없어도_현재_객체는_지운다(monkeypatch):
    """dev IAM(mindbreeze-dev-s3)은 ListBucketVersions 가 없어 AccessDenied — 현재 객체 삭제는 성공해야 한다."""
    from botocore.exceptions import ClientError

    from app.services import storage_service

    deleted: list[list[str]] = []

    class DeniedVersions:
        def list_objects_v2(self, **kw):
            return {"Contents": [{"Key": "p/a/0.mp3"}, {"Key": "p/a/1.mp3"}], "IsTruncated": False}

        def list_object_versions(self, **kw):
            raise ClientError({"Error": {"Code": "AccessDenied", "Message": "denied"}}, "ListObjectVersions")

        def delete_objects(self, Bucket, Delete):  # noqa: N803
            deleted.append(sorted(o["Key"] for o in Delete["Objects"]))
            return {}

    monkeypatch.setattr(storage_service, "_s3_client", lambda: DeniedVersions())
    assert storage_service.delete_prefix_everywhere("p/a/") == 2
    assert deleted == [["p/a/0.mp3", "p/a/1.mp3"]]


def test_QA344_S3_현재_객체_삭제_실패나_다른_버전_오류는_예외(monkeypatch):
    from botocore.exceptions import ClientError

    from app.services import storage_service

    class DeleteDenied:
        def list_objects_v2(self, **kw):
            return {"Contents": [{"Key": "p/a/0.mp3"}], "IsTruncated": False}

        def delete_objects(self, Bucket, Delete):  # noqa: N803
            raise ClientError({"Error": {"Code": "AccessDenied"}}, "DeleteObjects")

    monkeypatch.setattr(storage_service, "_s3_client", lambda: DeleteDenied())
    with pytest.raises(ClientError):
        storage_service.delete_prefix_everywhere("p/a/")

    class VersionsBroken:
        def list_objects_v2(self, **kw):
            return {"Contents": [], "IsTruncated": False}

        def list_object_versions(self, **kw):
            raise ClientError({"Error": {"Code": "InternalError"}}, "ListObjectVersions")

    monkeypatch.setattr(storage_service, "_s3_client", lambda: VersionsBroken())
    with pytest.raises(ClientError):
        storage_service.delete_prefix_everywhere("p/a/")  # AccessDenied 외 오류는 숨기지 않는다
