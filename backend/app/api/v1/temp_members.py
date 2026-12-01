"""SDD-337 — 코드로 바로 입장(임시 회원) API. 서버 스위치가 꺼져 있으면 모든 경로가 404 다."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from redis.asyncio import Redis
from sqlalchemy.orm import Session as DBSession
from starlette.concurrency import run_in_threadpool

from app.api.deps import get_current_user
from app.api.v1.auth import _set_refresh_cookie
from app.config import settings
from app.core.database import get_db
from app.core.redis import get_redis
from app.core.security import create_access_token
from app.schemas.temp_member import (
    TempEnterRequest, TempEnterResponse, TempMeResponse, TempMergeRequest, TempMergeResponse,
    TempPromoteRequest, TempReportEmailRequest, TempReportEmailResponse,
)
from app.services import refresh_token_service, temp_member_service
from app.services.auth_profile_service import to_user_response


def _switch_on() -> None:
    if not settings.temp_member_entry_enabled:
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(prefix="/temp-members", tags=["temp-members"], dependencies=[Depends(_switch_on)])


def _login_payload(user, access_token: str):
    from app.schemas.auth import LoginResponse

    return LoginResponse(user=to_user_response(user), access_token=access_token)


@router.post("/enter", response_model=TempEnterResponse)
async def enter(
    payload: TempEnterRequest,
    request: Request,
    db: DBSession = Depends(get_db),
    redis: Redis = Depends(get_redis),
):
    """코드 + 이름·성별·생년월로 임시 회원을 만들거나(재입장이면 재사용) 회차에 입장한다."""
    from app.api.v1.session import _client_ip
    from app.services import class_code_attempt_service as attempts, class_code_service

    ip = _client_ip(request)
    await attempts.check_allowed(redis, ip)
    await attempts.note_code_request(redis, class_code_service.normalize_class_code(payload.code))
    try:
        result = await run_in_threadpool(temp_member_service.enter, db, payload)
    except HTTPException as exc:
        if exc.status_code == 404:
            await attempts.record_failure(redis, ip)
        raise
    user = result["user"]
    access_token = create_access_token(subject=str(user.id), expires_by=user.temp_access_deadline)
    refresh_token = refresh_token_service.issue_refresh_token(str(user.id), db, remember=True)
    body = TempEnterResponse(
        **_login_payload(user, access_token).model_dump(),
        device_token=result["device_token"],
        temp_expires_at=user.temp_expires_at,
        enter=result["enter"],
    )
    response = JSONResponse(content=body.model_dump(mode="json"), status_code=201 if result["created"] else 200)
    _set_refresh_cookie(response, refresh_token, remember_me=True, request=request)
    return response


@router.get("/me", response_model=TempMeResponse)
def me(current_user: dict = Depends(get_current_user), db: DBSession = Depends(get_db)):
    return temp_member_service.me(db, current_user["id"])


@router.post("/report-email", response_model=TempReportEmailResponse, status_code=202)
def report_email(
    payload: TempReportEmailRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    return temp_member_service.request_report_email(db, current_user["id"], payload.session_id, str(payload.email), payload.email_verify_token)


@router.post("/promote")
def promote(
    payload: TempPromoteRequest,
    request: Request,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    user = temp_member_service.promote(
        db, current_user["id"], email=str(payload.email), password=payload.password,
        email_verify_token=payload.email_verify_token, consents=payload.consents, birth_date=payload.birth_date,
    )
    access_token = create_access_token(subject=str(user.id))
    refresh_token = refresh_token_service.issue_refresh_token(str(user.id), db, remember=payload.remember_me)
    response = JSONResponse(content=_login_payload(user, access_token).model_dump(mode="json"))
    _set_refresh_cookie(response, refresh_token, remember_me=payload.remember_me, request=request)
    return response


@router.post("/merge", response_model=TempMergeResponse)
def merge(
    payload: TempMergeRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    return temp_member_service.merge(db, current_user["id"], payload.temp_access_token, payload.session_id)
