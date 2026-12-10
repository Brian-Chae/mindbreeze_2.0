"""SDD-337 — 임시 회원 30일 만료 정리.

- 기준은 최초 생성일(``temp_expires_at = temp_created_at + 보관일``). 재입장·메일 수신으로 늘리지 않는다.
- 기본은 dry-run(보고만, DB 쓰기·외부 호출 0). ``execute=True`` 일 때만 삭제한다.
- 승격(가입)된 계정(is_temp_member=False)은 후보에서 빠지고, 실행 직전 행 잠금 아래에서 한 번 더 확인한다.
- 동의 회차의 연구 측정 원본·파생값은 개인 연결을 끊고 보존한다. 다른 개인 데이터는 정리한다. 참가자 행은 식별 정보만 비운 채 남겨
  기관 출석 집계를 보존하고, 공동 녹음·전사·동의 증빙은 삭제하지 않는다(개인 연결만 해제).
- 삭제 로직은 탈퇴 영구삭제 스위프(account_deletion_sweep_service)의 검증된 분류표를 그대로 재사용한다.
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from sqlalchemy import exists
from sqlalchemy.orm import Session as DBSession

from app.config import settings
from app.models.research import ResearchConsent, ResearchWithdrawalRequest
from app.models.session import SessionParticipant
from app.models.user import User
from app.services import account_deletion_sweep_service as sweep
from app.services.research_consent_service import STATE_BLOCKED_WITHDRAWN, TEMP_NOTICE_VERSION

logger = logging.getLogger(__name__)

TOMBSTONE_NAME = "만료된 임시 회원"


def _as_utc(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def due_candidates(db: DBSession, now: datetime, limit: int) -> list[User]:
    rows = (
        db.query(User)
        .filter(User.is_temp_member.is_(True), User.status != "deleted", User.temp_expires_at.isnot(None))
        .order_by(User.temp_expires_at)
        .all()
    )
    return [u for u in rows if _as_utc(u.temp_expires_at) <= now][:limit]


def _research_participants(db: DBSession, uid: uuid.UUID) -> tuple[uuid.UUID, ...]:
    return tuple(row[0] for row in db.query(ResearchConsent.participant_id)
                 .join(SessionParticipant, SessionParticipant.id == ResearchConsent.participant_id)
                 .filter(SessionParticipant.user_id == uid, ResearchConsent.consented.is_(True),
                         ResearchConsent.withdrawn_at.is_(None), ResearchConsent.notice_version == TEMP_NOTICE_VERSION,
                         ResearchConsent.export_state != STATE_BLOCKED_WITHDRAWN,
                         ~exists().where(ResearchWithdrawalRequest.research_subject_id == ResearchConsent.research_subject_id,
                                         ResearchWithdrawalRequest.key_version == ResearchConsent.key_version))
                 .execution_options(include_removed=True)
                 .all())


def _finalize(db: DBSession, user: User, report: dict[str, Any]) -> None:
    """남은 참조가 없으면 users 행을 지운다. 있으면 식별 정보가 없는 tombstone(로그인 불가)로 남긴다."""
    if sweep._remaining_references(db, user.id) == 0:
        db.delete(user)
        return
    report["retained"][sweep.REASON_TOMBSTONE] = 1
    user.name = TOMBSTONE_NAME
    user.phone = user.profile_image = user.bio = None
    user.org_id = None
    user.birth_date = None
    user.notification_preferences = None
    user.temp_report_email = None
    user.temp_device_token_hash = None
    user.status = "deleted"  # 토큰이 남아 있어도 get_current_user 가 차단한다. is_temp_member 는 유지해 집계에서 계속 제외한다.


def run(
    db: DBSession,
    now: datetime | None = None,
    execute: bool = False,
    *,
    limit: int = 100,
    deleter: Callable[[str, str], None] | None = None,
) -> dict[str, Any]:
    moment = _as_utc(now) if now else datetime.now(timezone.utc)
    delete_object = deleter or sweep._default_deleter
    report: dict[str, Any] = {
        "candidates": 0, "executed": bool(execute), "purged": 0, "failed": 0, "skipped": 0, "users": [],
    }
    if not settings.temp_member_entry_enabled:
        return {**report, "disabled": True, "executed": False}
    users = due_candidates(db, moment, limit)
    report["candidates"] = len(users)
    for user in users:
        uid = user.id
        entry: dict[str, Any] = {"user_id": str(uid)}
        if not execute:
            research_pids = _research_participants(db, uid)
            entry["research_participants_retained"] = len(research_pids)
            entry["would_delete"] = sweep._dry_run_plan(db, uid, preserve_consents=True, research_pids=research_pids)
            entry["objects"] = len(sweep.collect_objects(db, uid, research_pids=research_pids))
            report["users"].append(entry)
            continue

        locked = db.query(User).filter(User.id == uid).with_for_update(skip_locked=True).first()
        db.refresh(locked) if locked is not None else None
        # 승격 보호: 잠금 아래에서 상태를 다시 확인한다(가입과 겹치면 가입이 이긴다).
        if locked is None or not locked.is_temp_member or locked.status == "deleted":
            report["skipped"] += 1
            continue
        research_pids = _research_participants(db, uid)
        entry["research_participants_retained"] = len(research_pids)
        failed_objects = 0
        for kind, key in sweep.collect_objects(db, uid, research_pids=research_pids):
            try:
                delete_object(kind, key)
            except PermissionError:
                continue  # 허용 루트 밖 경로는 건드리지 않는다
            except Exception as exc:  # noqa: BLE001 — 키·응답 본문 없이 종류만 기록
                failed_objects += 1
                logger.warning("[temp-expiry] 객체 삭제 실패 user=%s kind=%s err=%s", uid, kind, type(exc).__name__)
        if failed_objects:
            entry["status"] = "failed"
            entry["failed_objects"] = failed_objects
            report["failed"] += 1
            report["users"].append(entry)
            continue
        try:
            cleanup = sweep.cleanup_database(db, uid, moment, preserve_consents=True, research_pids=research_pids)
            target = db.query(User).filter(User.id == uid).first()
            _finalize(db, target, cleanup)
            db.commit()
            entry.update(status="purged", **{k: cleanup[k] for k in ("deleted", "scrubbed", "retained")})
            report["purged"] += 1
        except Exception as exc:  # noqa: BLE001
            db.rollback()
            entry["status"] = "failed"
            report["failed"] += 1
            logger.exception("[temp-expiry] DB 정리 실패 user=%s err=%s", uid, type(exc).__name__)
        report["users"].append(entry)
    return report
