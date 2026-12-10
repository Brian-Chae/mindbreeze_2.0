"""SDD-337 — 코드로 바로 입장하는 임시 회원(users 행 + is_temp_member).

설계 요약:
- 임시 계정은 실제 users 행이다(role=client, org_id=클래스 기관). email/password_hash 는 NOT NULL 유지를 위해
  ``temp-<uuid>@temp.invalid`` 자리표시 + 무작위 argon2 해시로 채워 어떤 경로로도 로그인되지 않는다.
- 참가자 행은 회원과 같은 경로(session_service._enter_resolved user_id 경로)로 만든다.
- 같은 기기 토큰(해시 저장)은 같은 계정·같은 참가자 행을 재사용한다. 보관 기한은 최초 생성일 기준이며 연장하지 않는다.
- 이 모듈의 공개 API 는 서버 스위치(``settings.temp_member_entry_enabled``) 뒤의 라우터에서만 호출한다.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import math
import secrets
import uuid
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

import sqlalchemy as sa
from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DBSession

from app.config import settings
from app.core.database import Base
from app.core.security import hash_password
from app.models.class_program import Class, ClassMember
from app.models.client_profile import ClientProfile
from app.models.live_state import CaptureStream
from app.models.session import Session, SessionParticipant
from app.models.user import User
from app.schemas.auth import ConsentRequest
from app.schemas.temp_member import TempEnterRequest
from app.services import membership_service, session_service, signup_policy_service

logger = logging.getLogger(__name__)

PLACEHOLDER_DOMAIN = "temp.invalid"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def is_placeholder_email(email: str | None) -> bool:
    return bool(email) and email.strip().lower().endswith("@" + PLACEHOLDER_DOMAIN)


def hash_device_token(token: str) -> str:
    """기기 토큰 원문은 저장하지 않는다 — 서버 키 HMAC-SHA256 만 보관한다."""
    return hmac.new(settings.jwt_secret_key.encode(), token.encode(), hashlib.sha256).hexdigest()


def mask_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return None
    local, domain = email.split("@", 1)
    head = local[:2] if len(local) > 2 else local[:1]
    return f"{head}{'*' * max(len(local) - len(head), 1)}@{domain}"


def retention_delta() -> timedelta:
    return timedelta(days=max(int(settings.temp_member_retention_days), 1))


# ───────────────────────── 입장 ─────────────────────────


def _session_org_id(db: DBSession, s: Session) -> uuid.UUID | None:
    if s.organization_id is not None:
        return s.organization_id
    if s.class_id:
        return db.query(Class.organization_id).filter(Class.id == s.class_id).scalar()
    return None


def _advisory_lock(db: DBSession, key: str) -> None:
    """같은 기기 토큰의 동시 입장을 직렬화한다(PostgreSQL). 다른 DB 는 유니크 제약+재조회가 대신한다."""
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        db.execute(sa.text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": key})


def _usable_temp_user(user: User | None, org_id: uuid.UUID | None, now: datetime) -> bool:
    if user is None or not user.is_temp_member or user.status != "active":
        return False
    expires = _as_utc(user.temp_expires_at)
    if expires is not None and expires <= now:
        return False
    return user.org_id == org_id


def _release_token(db: DBSession, token_hash: str) -> None:
    """토큰을 가진 기존 행에서 토큰 연결만 끊는다(계정·기록은 그대로)."""
    old = db.query(User).filter(User.temp_device_token_hash == token_hash).first()
    if old is not None:
        old.temp_device_token_hash = None
        db.flush()


def _build_temp_user(payload: TempEnterRequest, org_id: uuid.UUID | None, token_hash: str, now: datetime) -> User:
    uid = uuid.uuid4()
    return User(
        id=uid,
        email=f"temp-{uid}@{PLACEHOLDER_DOMAIN}",
        password_hash=hash_password(secrets.token_urlsafe(48)),  # 아무도 모르는 값 — 로그인 불가
        name=payload.name,
        role="client",
        verified_tier="unverified",
        status="active",
        org_id=org_id,
        auth_provider="email",
        birth_date=payload.birth_date,
        is_temp_member=True,
        temp_created_at=now,
        temp_expires_at=now + retention_delta(),
        temp_device_token_hash=token_hash,
    )


@session_service._retry_on_lock_conflict
def enter(db: DBSession, payload: TempEnterRequest, *, now: datetime | None = None) -> dict[str, Any]:
    """코드 검증 → 임시 계정 확보(재사용 또는 생성) → 회원과 같은 경로로 참가자 입장.

    한 트랜잭션이다. 어느 단계에서든 실패하면 계정도 남기지 않는다(예: 녹음 동의 누락 403).
    """
    moment = _as_utc(now) or _now()
    s = session_service._get_session_by_code(payload.code, db)  # 없는/닫힌 코드는 기존과 같은 404
    birth = payload.birth_date
    if not signup_policy_service.is_age_eligible(birth, signup_policy_service.today_kst(moment)):
        raise signup_policy_service.api_error(403, "UNDER_AGE", "만 14세 이상만 참여할 수 있어요. 기관 담당자에게 문의해 주세요")
    org_id = _session_org_id(db, s)

    created = False
    try:
        user: User | None = None
        if payload.new_person:
            # 공용 기기 '다른 사람으로 참여' — 이전 토큰은 폐기하고 서버가 새 토큰을 만든다(요청 토큰은 무시).
            if payload.device_token:
                _release_token(db, hash_device_token(payload.device_token))
            token = secrets.token_urlsafe(32)
        else:
            token = payload.device_token or secrets.token_urlsafe(32)
        token_hash = hash_device_token(token)

        if not payload.new_person:
            _advisory_lock(db, token_hash)
            user = db.query(User).filter(User.temp_device_token_hash == token_hash).first()
            if user is not None and not _usable_temp_user(user, org_id, moment):
                _release_token(db, token_hash)  # 만료·승격·다른 기관 — 새 계정으로 넘어간다
                user = None

        if user is None:
            # 신규 계정은 녹음·녹화 동의가 있어야만 만든다 — 동의 없이는 어떤 행도 쓰지 않는다.
            session_service._precheck_recording_consent(
                s, db, member_uid=None, entry_credential=None, granted=bool(payload.recording_consent)
            )
            candidate = _build_temp_user(payload, org_id, token_hash, moment)
            try:
                with db.begin_nested():
                    db.add(candidate)
                    db.flush()
                    db.add(ClientProfile(user_id=candidate.id, gender=payload.gender, birth_date=birth))
                user, created = candidate, True
            except IntegrityError:  # 동시 요청 — 먼저 만들어진 행을 재사용
                existing = db.query(User).filter(User.temp_device_token_hash == token_hash).first()
                if not _usable_temp_user(existing, org_id, moment):
                    raise
                user = existing

        result = session_service._enter_resolved(
            s, db, user_id=str(user.id),
            recording_consent=payload.recording_consent,
            recording_notice_version=payload.recording_notice_version,
            eeg_collection_consent=payload.eeg_collection_consent,
            eeg_notice_version=payload.eeg_notice_version,
            defer_temp_eeg_choice=True,
        )
    except Exception:
        db.rollback()
        raise
    db.refresh(user)
    return {"user": user, "device_token": token, "enter": result, "created": created}


# ───────────────────────── 조회·리포트 메일 ─────────────────────────


def require_temp_user(db: DBSession, user_id: str) -> User:
    user = db.get(User, uuid.UUID(str(user_id)))
    if user is None or not user.is_temp_member:
        raise HTTPException(status_code=403, detail={"code": "NOT_TEMP_MEMBER"})
    return user


def me(db: DBSession, user_id: str, *, now: datetime | None = None) -> dict[str, Any]:
    moment = _as_utc(now) or _now()
    user = db.get(User, uuid.UUID(str(user_id)))
    if user is None:
        raise HTTPException(status_code=404, detail="사용자를 찾을 수 없습니다")
    if not user.is_temp_member:
        return {"is_temp_member": False, "temp_expires_at": None, "days_left": None, "report_email_masked": None, "promoted": True}
    expires = _as_utc(user.temp_expires_at)
    days_left = max(math.ceil((expires - moment).total_seconds() / 86400), 0) if expires else None
    return {
        "is_temp_member": True,
        "temp_expires_at": expires,
        "days_left": days_left,
        "report_email_masked": mask_email(user.temp_report_email),
        "promoted": False,
    }


def request_report_email(db: DBSession, user_id: str, session_id: uuid.UUID, email: str, email_verify_token: str | None) -> dict[str, str]:
    """이번 회차 리포트를 수신 주소로 보낸다(본인 참가자만). 수신 주소는 로그인 ID 가 아니다."""
    from app.services import email_verify_service, report_email_service

    user = require_temp_user(db, user_id)
    participant = (
        db.query(SessionParticipant)
        .filter(SessionParticipant.session_id == session_id, SessionParticipant.user_id == user.id)
        .first()
    )
    if participant is None:
        raise HTTPException(status_code=403, detail="해당 세션의 참가자가 아닙니다")
    clean = email.strip()
    if not email_verify_token or email_verify_service.verify_email_token(email_verify_token).casefold() != clean.casefold():
        raise HTTPException(status_code=401, detail="수신 이메일 인증이 필요합니다")
    payload = SimpleNamespace(
        participant_id=participant.id, participant_token=None, email=clean, email_verify_token=email_verify_token,
    )
    result = report_email_service.request_report_email(session_id, payload, db, str(user.id))
    user.temp_report_email = clean
    db.commit()
    return result


# ───────────────────────── 승격 ─────────────────────────


def lock_promotable_user(db: DBSession, user_id: str) -> User:
    uid = uuid.UUID(str(user_id))
    user = db.query(User).filter(User.id == uid).populate_existing().with_for_update().first()
    if user is None or not user.is_temp_member:
        raise HTTPException(status_code=409, detail={"code": "NOT_TEMP_MEMBER"})
    if user.temp_access_expired or user.status != "active":
        raise HTTPException(status_code=401, detail="임시 계정 인증이 만료되었습니다")
    return user


def promote(db: DBSession, user_id: str, *, email: str, password: str, email_verify_token: str,
            consents: Any, birth_date: str | None) -> User:
    """같은 user id 를 정식 회원으로 승격한다. 참가자·리포트·기관 소속 연결은 그대로 유지된다."""
    from app.services import email_verify_service

    user = lock_promotable_user(db, user_id)
    verified = email_verify_service.verify_email_token(email_verify_token).strip().lower()
    normalized = signup_policy_service.normalize_email(email)
    if verified != normalized:
        raise HTTPException(status_code=401, detail="이메일 검증 토큰과 가입 이메일이 일치하지 않습니다")
    if is_placeholder_email(normalized):
        raise HTTPException(status_code=422, detail="사용할 수 없는 이메일입니다")
    birth = signup_policy_service.validate_new_account(
        db, email=normalized, birth_date=birth_date or user.birth_date, consents=consents
    )
    clash = db.query(User.id).filter(sa.func.lower(User.email) == normalized, User.id != user.id).first()
    if clash is not None:
        raise HTTPException(status_code=409, detail={"code": "EMAIL_EXISTS"})
    user.password_hash = hash_password(password)
    return finish_promotion(db, user, email=normalized, birth=birth, consents=consents, provider="email")


def finish_promotion(db: DBSession, user: User, *, email: str, birth: date,
                     consents: ConsentRequest, provider: str) -> User:
    """인증을 마친 임시 행에 가입 정보와 기관·동의 이력을 한 트랜잭션으로 저장한다."""
    try:
        user.email = email
        user.auth_provider = provider
        user.verified_tier = "email"
        user.birth_date = birth
        user.is_temp_member = False
        user.temp_expires_at = None
        user.temp_device_token_hash = None
        user.temp_report_email = None
        profile = db.query(ClientProfile).filter(ClientProfile.user_id == user.id).first()
        if profile is not None:
            profile.birth_date = birth
        _attach_client_org(db, user, user.org_id)
        signup_policy_service.record_consents(db, user.id, consents)
        db.flush()
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail={"code": "EMAIL_EXISTS"})
    db.refresh(user)
    return user


# ───────────────────────── 합치기 ─────────────────────────

_USER_ID_CHILD_TABLES = ("eeg_records", "eeg_raw_chunks", "eeg_feature_windows", "reports")


def merge(db: DBSession, target_user_id: str, temp_access_token: str, session_id: uuid.UUID | None) -> dict[str, int]:
    """기존 계정(target)에 임시 계정의 참가 기록을 합친다. 양쪽 인증 필수·멱등·실패 시 원상.

    - 임시 쪽 증명은 임시 계정의 access JWT 뿐이다(이름·생일·주소 일치로는 합치지 않는다).
    - 같은 회차에 양쪽이 모두 있으면 target 의 행을 남기고 임시 쪽 행은 superseded 로 표시해 출석을 1건으로 센다.
    """
    from jose import JWTError

    from app.core.security import decode_token

    try:
        claims = decode_token(temp_access_token)
        if claims.get("type") != "access" or not claims.get("sub"):
            raise JWTError("bad type")
        temp_id = uuid.UUID(str(claims["sub"]))
    except (JWTError, ValueError):
        raise HTTPException(status_code=401, detail="임시 계정 인증이 유효하지 않습니다")
    return merge_authenticated(db, target_user_id, temp_id, session_id)


def merge_authenticated(db: DBSession, target_user_id: str, temp_id: uuid.UUID,
                        session_id: uuid.UUID | None = None) -> dict[str, int]:
    """양쪽 계정 인증을 마친 요청의 회차·리포트·동의를 이전한다."""
    target_id = uuid.UUID(str(target_user_id))
    if temp_id == target_id:
        raise HTTPException(status_code=400, detail={"code": "SAME_ACCOUNT"})
    temp = db.query(User).filter(User.id == temp_id).populate_existing().with_for_update().first()
    target = db.query(User).filter(User.id == target_id).populate_existing().with_for_update().first()
    if temp is None or not temp.is_temp_member:
        raise HTTPException(status_code=409, detail={"code": "NOT_TEMP_MEMBER"})
    if temp.status != "active" or temp.temp_access_expired:
        raise HTTPException(status_code=401, detail="임시 계정 인증이 만료되었습니다")
    if target is None or target.is_temp_member or target.role != "client" or target.status != "active":
        raise HTTPException(status_code=403, detail={"code": "TARGET_NOT_ELIGIBLE"})

    merged = deduped = 0
    moved_pids: list[uuid.UUID] = []
    try:
        query = db.query(SessionParticipant).filter(
            SessionParticipant.user_id == temp.id, SessionParticipant.superseded_by_participant_id.is_(None)
        ).execution_options(include_removed=True)
        if session_id is not None:
            query = query.filter(SessionParticipant.session_id == session_id)
        for p in query.all():
            db.execute(sa.update(CaptureStream).where(
                CaptureStream.participant_id == p.id, CaptureStream.owner_actor_id == temp.id,
            ).values(owner_actor_id=target.id))
            keep = (
                db.query(SessionParticipant)
                .filter(SessionParticipant.session_id == p.session_id, SessionParticipant.user_id == target.id)
                .execution_options(include_removed=True)
                .first()
            )
            if keep is None:
                p.user_id = target.id
                moved_pids.append(p.id)
                merged += 1
                _repoint_member(db, p, temp.id, target.id)
            else:
                _transfer_duplicate_records(db, p, keep, target.id)
                p.superseded_by_participant_id = keep.id
                deduped += 1
        db.flush()
        if moved_pids:
            for name in _USER_ID_CHILD_TABLES:
                table = Base.metadata.tables.get(name)
                if table is None or "participant_id" not in table.c or "user_id" not in table.c:
                    continue
                db.execute(sa.update(table).where(table.c.participant_id.in_(moved_pids)).values(user_id=target.id))
        if merged or deduped:
            _attach_client_org(db, target, temp.org_id)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail={"code": "MERGE_RECORD_CONFLICT"}) from exc
    except Exception:
        db.rollback()
        raise
    return {"merged_sessions": merged, "deduped": deduped}


def _attach_client_org(db: DBSession, user: User, org_id: uuid.UUID | None) -> None:
    if org_id is None:
        return
    # 예전 계정의 주 기관을 먼저 보존한다. 새 기관에 부여하는 역할은 회원으로 제한한다.
    for organization in dict.fromkeys((user.org_id, org_id)):
        if organization is None:
            continue
        membership = membership_service.get_membership(db, user.id, organization)
        if membership is None:
            membership_service.add_membership(db, user, organization, role="client", status_="active")
        elif membership.role == "client" and membership.status == "invited":
            membership_service.activate_membership(db, membership, user)


def _transfer_duplicate_records(
    db: DBSession, source: SessionParticipant, target: SessionParticipant, user_id: uuid.UUID
) -> None:
    """원본 객체 키와 이력 ID는 유지하고 같은 회차의 대표 참가자에 측정·리포트를 연결한다."""
    from app.models.research import ResearchConsent
    from app.services.account_deletion_sweep_service import RESEARCH_MEASUREMENTS

    # 원래 동의 범위가 다른 측정값을 대표 참가자의 연구 선택으로 내보내지 않는다.
    def notice(participant_id):
        return db.query(ResearchConsent.notice_version).filter_by(
            participant_id=participant_id, consented=True, withdrawn_at=None
        ).scalar()

    if notice(source.id) != notice(target.id):
        for name in RESEARCH_MEASUREMENTS:
            table = Base.metadata.tables[name]
            if db.scalar(sa.select(sa.exists().where(table.c.participant_id == source.id))):
                raise HTTPException(status_code=409, detail={"code": "MERGE_RECORD_CONFLICT"})

    if source.report_email and not target.report_email:
        target.report_email = source.report_email
        target.report_email_status = source.report_email_status
        target.report_email_sent_at = source.report_email_sent_at

    for name in (
        *_USER_ID_CHILD_TABLES, "capture_stream", "session_ingest_expected", "biosignal_streams",
        "biosignal_gap_events", "biosignal_close_intents", "biosignal_manifest_revisions",
        "biosignal_manifest_current", "biosignal_artifacts", "biosignal_feature_aliases",
        "display_snapshots", "session_band_devices",
    ):
        table = Base.metadata.tables[name]
        values = {"participant_id": target.id}
        if "user_id" in table.c:
            values["user_id"] = user_id
        db.execute(sa.update(table).where(table.c.participant_id == source.id).values(**values))


def _repoint_member(db: DBSession, participant: SessionParticipant, temp_id: uuid.UUID, target_id: uuid.UUID) -> None:
    """참가자의 클래스 멤버십을 target 쪽으로 옮긴다(target 이 이미 같은 클래스 멤버면 그 행에 붙인다)."""
    if participant.member_id is None:
        return
    member = db.get(ClassMember, participant.member_id)
    if member is None or member.user_id != temp_id:
        return
    existing = db.query(ClassMember).filter(ClassMember.class_id == member.class_id, ClassMember.user_id == target_id).first()
    if existing is None:
        member.user_id = target_id
    else:
        participant.member_id = existing.id
