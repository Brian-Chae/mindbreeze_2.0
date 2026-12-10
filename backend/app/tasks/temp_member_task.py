"""SDD-337 — 임시 회원 30일 만료 정리 Celery 태스크. 기본 dry-run(보고만)."""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session as DBSession

logger = logging.getLogger(__name__)


def run_temp_member_expiry(db: DBSession, *, execute: bool = False, now=None) -> dict:
    """동기 실행 헬퍼 — Celery 비활성 환경/테스트에서 직접 호출."""
    from app.services import temp_member_expiry_service

    result = temp_member_expiry_service.run(db, now=now, execute=execute)
    logger.info(
        "[temp_member_task] executed=%s candidates=%s purged=%s failed=%s",
        result["executed"], result["candidates"], result["purged"], result["failed"],
    )
    return result


try:
    from app.core.celery_app import celery_app

    @celery_app.task(name="tasks.temp_member_expiry")
    def temp_member_expiry_task(execute: bool = False) -> dict:
        from app.core.database import SessionLocal

        db = SessionLocal()
        try:
            return run_temp_member_expiry(db, execute=execute)
        finally:
            db.close()
except Exception:  # noqa: BLE001 — celery 미설치 환경에서도 동기 헬퍼는 쓸 수 있다
    pass
