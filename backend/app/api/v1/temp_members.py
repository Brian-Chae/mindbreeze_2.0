"""SDD-337 — 코드로 바로 입장(임시 회원) API. 서버 스위치가 꺼져 있으면 모든 경로가 404 다."""

from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from redis.asyncio import Redis
from sqlalchemy import func
from sqlalchemy.orm import Session as DBSession
from starlette.concurrency import run_in_threadpool

from app.api.deps import get_current_user
from app.api.v1.auth import (
    _set_refresh_cookie, invalid_apple_token, verify_apple_credentials, verify_google_credentials,
)
from app.config import settings
from app.core.database import get_db
from app.core.redis import get_redis
from app.core.security import create_access_token
from app.models.account_deletion import SocialIdentity
from app.models.user import User
from app.schemas.auth import AppleAuthRequest, GoogleAuthRequest, LoginResponse
from app.schemas.temp_member import (
    TempEnterRequest, TempEnterResponse, TempMeResponse, TempMergeRequest, TempMergeResponse,
    TempPromoteRequest, TempReportEmailRequest, TempReportEmailResponse,
)
from app.services import apple_auth_service, refresh_token_service, signup_policy_service, temp_member_service
from app.services.auth_profile_service import to_user_response


def _switch_on() -> None:
    if not settings.temp_member_entry_enabled:
        raise HTTPException(status_code=404, detail="Not Found")


router = APIRouter(prefix="/temp-members", tags=["temp-members"], dependencies=[Depends(_switch_on)])


def _login_payload(user, access_token: str):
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
    return _promotion_login(user, request, db, payload.remember_me)


def _promotion_login(user: User, request: Request, db: DBSession, remember_me: bool) -> JSONResponse:
    access_token = create_access_token(subject=str(user.id))
    refresh_token = refresh_token_service.issue_refresh_token(str(user.id), db, remember=remember_me)
    response = JSONResponse(content=_login_payload(user, access_token).model_dump(mode="json"))
    _set_refresh_cookie(response, refresh_token, remember_me=remember_me, request=request)
    return response


def _promotion_birth(db: DBSession, user: User, email: str, payload: GoogleAuthRequest | AppleAuthRequest) -> date:
    if temp_member_service.is_placeholder_email(email):
        raise HTTPException(status_code=422, detail="사용할 수 없는 이메일입니다")
    try:
        return signup_policy_service.validate_new_account(
            db, email=email, birth_date=payload.birth_date or user.birth_date, consents=payload.consents,
        )
    except HTTPException as exc:
        if (exc.headers or {}).get("X-Error-Code") == "CONSENT_REQUIRED":
            raise signup_policy_service.api_error(422, "CONSENT_REQUIRED", str(exc.detail)) from exc
        raise


@router.post("/promote/google", response_model=LoginResponse)
async def promote_google(
    payload: GoogleAuthRequest, request: Request, current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    email, _, verified = await verify_google_credentials(payload)
    if not verified:
        raise HTTPException(status_code=401, detail="이메일이 확인되지 않은 Google 계정입니다")
    temp = temp_member_service.lock_promotable_user(db, current_user["id"])
    target = db.query(User).filter(func.lower(User.email) == email).first()
    if target is None:
        birth = _promotion_birth(db, temp, email, payload)
        user = temp_member_service.finish_promotion(
            db, temp, email=email, birth=birth, consents=payload.consents, provider="google",
        )
    else:
        temp_member_service.merge_authenticated(db, str(target.id), temp.id)
        user = target
    return _promotion_login(user, request, db, payload.remember_me)


@router.post("/promote/apple", response_model=LoginResponse)
async def promote_apple(
    payload: AppleAuthRequest, request: Request, current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db), redis: Redis = Depends(get_redis),
):
    claims = await verify_apple_credentials(payload)
    temp = temp_member_service.lock_promotable_user(db, current_user["id"])
    identity = db.query(SocialIdentity).filter_by(provider="apple", subject=claims["sub"]).first()
    if identity is None:
        email = (claims.get("email") or "").strip().lower()
        if not email:
            raise signup_policy_service.api_error(422, "APPLE_EMAIL_REQUIRED", "Apple 계정에서 이메일을 확인할 수 없어요")
        if db.query(User.id).filter(func.lower(User.email) == email).first():
            raise signup_policy_service.api_error(
                409, "ACCOUNT_LINK_REQUIRED", "이미 같은 이메일로 가입된 계정이 있어요. 기존 방법으로 로그인해 주세요",
            )
        birth = _promotion_birth(db, temp, email, payload)

    # 동의 화면에서 422 후 같은 Apple 자격으로 다시 제출할 수 있어야 한다.
    if not await apple_auth_service.consume_challenge(redis, payload.nonce):
        raise invalid_apple_token()
    if identity is not None:
        temp_member_service.merge_authenticated(db, str(identity.user_id), temp.id)
        user = db.get(User, identity.user_id)
    else:
        client_id = claims["_client_id"]
        refresh = None
        if payload.authorization_code:
            refresh = await apple_auth_service.exchange_authorization_code(payload.authorization_code, client_id)
        db.add(SocialIdentity(
            user_id=temp.id, provider="apple", subject=claims["sub"], email=email, client_id=client_id,
            encrypted_refresh_token=apple_auth_service.encrypt_token(refresh),
        ))
        user = temp_member_service.finish_promotion(
            db, temp, email=email, birth=birth, consents=payload.consents, provider="apple",
        )
    return _promotion_login(user, request, db, payload.remember_me)


@router.post("/merge", response_model=TempMergeResponse)
def merge(
    payload: TempMergeRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    return temp_member_service.merge(db, current_user["id"], payload.temp_access_token, payload.session_id)
