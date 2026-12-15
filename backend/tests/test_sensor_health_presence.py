import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import UUID, uuid4

import fakeredis
import socketio

from app.models.live_state import CaptureStream
from app.models.session import Session, SessionParticipant
from app.services import class_participation_service as cps
from app.services.live_redis.client import LiveRedis
from app.ws import session_live_namespace as ws
from tests.test_sdd015_class_code import _db
from tests.test_sdd021_session_class_flow import _create_group_class, _register


def test_presence_to_coach(client, monkeypatch):
    host = _register(client, "health-host@test.com")
    session = _create_group_class(client, host["h"], linkband_mode="optional")
    member = _register(client, "health-member@test.com", role="client")
    joined = client.post("/api/v1/sessions/enter", json={"code": session["access_code"]}, headers=member["h"])
    pid = UUID(joined.json()["participant_id"])
    sid, uid, stream_id = UUID(session["id"]), UUID(member["id"]), uuid4()
    with _db() as db:
        db.get(Session, sid).status = "in_progress"
        db.get(SessionParticipant, pid).eeg_collection_consented = True
        db.add(CaptureStream(id=stream_id, session_id=sid, participant_id=pid, owner_actor_id=uid,
                             generation=1, status="active", device_profile="band", algorithm_version="1",
                             model_version="1", opened_at=datetime.now(timezone.utc)))
        db.commit()
    live = LiveRedis(fakeredis.FakeRedis(decode_responses=True))
    monkeypatch.setattr(cps, "_LIVE_REDIS", live)
    monkeypatch.setattr(ws, "_open_db", _db)
    server = socketio.AsyncServer()
    ws.register_v2_handlers(server, "/test")
    instance = str(uuid4())
    actor = SimpleNamespace(role="member", actor_id=uid, participant_id=pid)
    conn = ws.V2Conn("socket", user_id=uid, instance_id=instance, state="READY", session_id=sid, actor=actor)
    monkeypatch.setitem(ws._v2_conns, conn.sid, conn)
    base = dict(instance_id=instance, visibility="foreground", lease_generation="1",
                stream_id=str(stream_id), owner_generation="1")
    partial = dict(seq=1, missing=["acc"], reason="partial", attempts=2)
    recovered = dict(seq=2, missing=[], reason="recovered", attempts=0)
    url = f"/api/v1/sessions/{sid}/live-metrics"

    def send(**changes):
        result = asyncio.run(server.handlers["/test"]["live:presence"](conn.sid, {**base, **changes}))
        assert result["ok"] and live.r.ttl(f"{live.prefix}:conn:{instance}") > 0

    def health():
        return client.get(url, headers=host["h"]).json()["metrics"][0]["sensor_health"]

    send(sensor_health=partial)
    assert health() == partial
    for changes in [
        {}, {"seq": True}, {"seq": 2**53}, {"attempts": 3}, {"attempts": False},
        {"missing": ["acc", "acc"]}, {"missing": ["ACC"]}, {"reason": "offline"},
        {"missing": []}, {"device_address": "forbidden"},
    ]:
        send(sensor_health={**partial, "seq": 3, **changes} if changes else partial)
        assert health() == partial
    send(sensor_health=recovered, owner_generation="2")
    actor.actor_id = uuid4()
    send(sensor_health=recovered)
    actor.actor_id = uid
    assert health() == partial
    send(sensor_health=recovered)
    send(sensor_health={**partial, "seq": 2})
    send(sensor_health=partial)
    send()
    assert health() == recovered
    assert client.get(url, headers=member["h"]).status_code in (403, 404)
    other_host = _register(client, "health-other-host@test.com")
    assert client.get(url, headers=other_host["h"]).status_code in (403, 404)
    with _db() as db:
        db.get(SessionParticipant, pid).eeg_collection_consented = False
        db.commit()
    assert health() is None
    offline = dict(seq=3, missing=["acc", "eeg", "ppg"], reason="offline", attempts=2)
    send(sensor_health=offline)
    with _db() as db:
        db.get(SessionParticipant, pid).eeg_collection_consented = True
        db.commit()
    assert health() == recovered
    with _db() as db:
        db.get(CaptureStream, stream_id).status = "superseded"
        db.flush()
        new_id = uuid4()
        db.add(CaptureStream(id=new_id, session_id=sid, participant_id=pid, owner_actor_id=uid,
                             generation=2, status="active", device_profile="band", algorithm_version="1",
                             model_version="1", opened_at=datetime.now(timezone.utc)))
        db.commit()
    send(sensor_health=offline)
    assert health() is None
    base.update(stream_id=str(new_id), owner_generation="2")
    send(sensor_health=offline)
    assert health() == offline
    with _db() as db:
        db.get(Session, sid).status = "completed"
        db.commit()
    send(sensor_health={**recovered, "seq": 4})
    assert health() is None
