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
from datetime import datetime, timedelta, timezone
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
from app.models.record import Report
from app.models.session import Session, SessionParticipant
from app.models.user import User
from app.schemas.temp_member import TempEnterRequest
from app.services import session_service, signup_policy_service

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


def request_report_email(db: DBSession, user_id: str, session_id: uuid.UUID, email: str) -> dict[str, str]:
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
    if participant.report_email and participant.report_email.casefold() != clean.casefold():
        if participant.report_email_sent_at is not None:
            raise HTTPException(status_code=409, detail={"code": "REPORT_EMAIL_ALREADY_SENT"})
        # 아직 발송 전이면 주소 정정을 허용한다(이전 주소로 만든 열람 링크는 주소 불일치로 열리지 않는다).
        participant.report_email = None
        participant.report_email_status = None
    user.temp_report_email = clean
    db.commit()
    # 본인 JWT 로 인증된 요청이므로 기존 서비스가 요구하는 수신 주소 증빙은 서버가 같은 주소로 발급해 통과시킨다.
    payload = SimpleNamespace(
        participant_id=participant.id,
        participant_token=None,
        email=clean,
        email_verify_token=email_verify_service.generate_email_verify_token(clean),
    )
    return report_email_service.request_report_email(session_id, payload, db, str(user.id))


# ───────────────────────── 승격 ─────────────────────────


def promote(db: DBSession, user_id: str, *, email: str, password: str, email_verify_token: str,
            consents: Any, birth_date: str | None) -> User:
    """같은 user id 를 정식 회원으로 승격한다. 참가자·리포트·기관 소속 연결은 그대로 유지된다."""
    from app.services import email_verify_service

    uid = uuid.UUID(str(user_id))
    user = db.query(User).filter(User.id == uid).with_for_update().first()
    if user is None or not user.is_temp_member:
        raise HTTPException(status_code=409, detail={"code": "NOT_TEMP_MEMBER"})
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
    try:
        user.email = normalized
        user.password_hash = hash_password(password)
        user.verified_tier = "email"
        user.birth_date = birth
        user.is_temp_member = False
        user.temp_expires_at = None
        user.temp_device_token_hash = None
        user.temp_report_email = None
        profile = db.query(ClientProfile).filter(ClientProfile.user_id == user.id).first()
        if profile is not None:
            profile.birth_date = birth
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
    target_id = uuid.UUID(str(target_user_id))
    if temp_id == target_id:
        raise HTTPException(status_code=400, detail={"code": "SAME_ACCOUNT"})
    temp = db.query(User).filter(User.id == temp_id).with_for_update().first()
    target = db.get(User, target_id)
    if temp is None or not temp.is_temp_member:
        raise HTTPException(status_code=409, detail={"code": "NOT_TEMP_MEMBER"})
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
                for rep in db.query(Report).filter(Report.participant_id == p.id).all():
                    taken = db.query(Report.id).filter(
                        Report.session_id == rep.session_id, Report.participant_id == keep.id, Report.type == rep.type
                    ).first()
                    if taken is None:
                        rep.participant_id = keep.id
                        rep.user_id = target.id
                p.superseded_by_participant_id = keep.id
                deduped += 1
        db.flush()
        if moved_pids:
            for name in _USER_ID_CHILD_TABLES:
                table = Base.metadata.tables.get(name)
                if table is None or "participant_id" not in table.c or "user_id" not in table.c:
                    continue
                db.execute(sa.update(table).where(table.c.participant_id.in_(moved_pids)).values(user_id=target.id))
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"merged_sessions": merged, "deduped": deduped}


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
