"""현재 수집 스트림별 센서 상태. 원본 측정과 독립된 Redis 최신값이다."""

from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import select

from app.models.live_state import CaptureStream
from app.models.session import Session, SessionParticipant
from app.schemas.session import SensorHealth
from app.schemas import session_live_v2 as wire
from app.services import class_participation_service as cps
from app.services.live_redis.client import LiveRedisUnavailable


def _streams(session_id):
    return (
        select(CaptureStream.participant_id, CaptureStream.id, CaptureStream.generation)
        .join(SessionParticipant, SessionParticipant.id == CaptureStream.participant_id)
        .join(Session, Session.id == CaptureStream.session_id)
        .where(CaptureStream.session_id == session_id, CaptureStream.status == "active",
               SessionParticipant.session_id == session_id, Session.status == "in_progress",
               Session.linkband_mode != "none", SessionParticipant.eeg_collection_consented.is_(True),
               SessionParticipant.is_waitlisted.is_(False), SessionParticipant.removed_at.is_(None),
               SessionParticipant.waitlist_cancelled_at.is_(None))
    )


def _key(live, session_id, row):
    return f"{live.base(session_id)}:sensor_health:{row.participant_id}:{row.id}:{row.generation}"


def store(db, live, conn, data):
    if (conn.state != "READY" or conn.expired() or conn.actor.role != "member"
            or conn.instance_id != data.get("instance_id") or not wire.is_uuid(data.get("stream_id"))):
        return
    try:
        health = SensorHealth.model_validate(data["sensor_health"])
        generation = wire.parse_u64(data.get("owner_generation"), "owner_generation")
    except (ValidationError, wire.WireError):
        return
    actor = cps.resolve_live_actor(db, conn.session_id, conn.user_id, conn.entry_credential)
    if actor is None or actor.role != "member" or actor.participant_id != conn.actor.participant_id:
        return
    row = db.execute(_streams(conn.session_id).where(
        CaptureStream.participant_id == actor.participant_id, CaptureStream.owner_actor_id == conn.actor.actor_id,
        CaptureStream.owner_actor_id == actor.actor_id, CaptureStream.id == UUID(data["stream_id"]),
        CaptureStream.generation == generation,
    )).one_or_none()
    if row is None:
        return
    key = _key(live, conn.session_id, row)

    def update(pipe):
        previous = pipe.get(key)
        if previous and SensorHealth.model_validate_json(previous).seq >= health.seq:
            return
        pipe.multi()
        pipe.set(key, health.model_dump_json(), ex=86400)

    live._wrap(live.r.transaction, update, key)


def load(db, session, participant_ids):
    if session.status != "in_progress" or session.linkband_mode == "none" or not participant_ids:
        return {}
    rows = db.execute(_streams(session.id).where(CaptureStream.participant_id.in_(participant_ids))).all()
    if not rows:
        return {}
    try:
        live = cps.get_live_redis()
        values = live._wrap(live.r.mget, [_key(live, session.id, row) for row in rows])
    except LiveRedisUnavailable:
        return {}
    return {row.participant_id: SensorHealth.model_validate_json(value).model_dump()
            for row, value in zip(rows, values) if value}
