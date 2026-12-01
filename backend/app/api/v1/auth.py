"""Auth API Router — Register, Login, Refresh, Logout, OTP"""

import logging
import uuid
from datetime import date

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from jose import JWTError, jwt
from redis.asyncio import Redis
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import settings
from app.api.deps import get_current_user
from app.core.database import get_db
from app.core.redis import get_redis
from app.core.security import (
    create_access_token,
    decode_token,
    hash_password,
    verify_password,
)
from app.models.client_profile import ClientProfile
from app.models.consent import Consent
from app.models.onboarding_progress import OnboardingProgress
from app.models.refresh_token import RefreshToken
from app.models.user import User
from app.schemas.auth import (
    AppleAuthRequest,
    AppleChallengeResponse,
    ClientProfileResponse,
    ClientProfileUpdate,
    ConsentRequest,
    CounselorCodeCheckRequest,
    CounselorCodeCheckResponse,
    EmailVerifyTokenResponse,
    GoogleAuthRequest,
    LoginRequest,
    LoginResponse,
    LogoutRequest,
    OtpRequestPayload,
    OtpVerifyPayload,
    PasswordForgotRequest,
    PasswordResetRequest,
    RefreshRequest,
    RegisterClientRequest,
    RegisterRequest,
    SetPasswordRequest,
    TokenResponse,
    UpdateUserMeRequest,
    UserResponse,
)
from app.schemas.counselor_info import CounselorInfoResponse, CounselorInfoUpdate
from app.services import (
    admin_password_reset_service,
    counselor_info_service,
    email_verify_service,
    login_attempt_service,
    onboarding_service,
    org_invite_service,
    otp_service,
    password_reset_service,
    refresh_token_service,
    signup_policy_service,
)
from app.services import apple_auth_service
from app.tasks.email import send_otp_email

router = APIRouter(prefix="/auth", tags=["auth"])

logger = logging.getLogger(__name__)


async def _safe_broadcast_profile_updated(user_id, new_name: str) -> None:
    """MB-ERR-006: 이름 변경 WS 브로드캐스트 실패를 격리한다(프로필 저장 성공 유지).

    프로필 수정은 이미 커밋된 뒤이므로 브로드캐스트 실패가 요청 전체를 500 으로
    만들면 클라이언트는 성공한 저장을 실패로 오인하고 중복 재시도하게 된다.
    """
    try:
        from app.ws.chat_namespace import broadcast_profile_updated

        await broadcast_profile_updated(str(user_id), new_name)
    except Exception as exc:  # noqa: BLE001 — best-effort 실패 격리
        logger.warning("[auth] broadcast_profile_updated failed user=%s: %s", user_id, exc)


# ── refresh 토큰 httpOnly cookie (XSS 탈취 방지) ──────────────────────────────
REFRESH_COOKIE_NAME = "mb_refresh_token"
REFRESH_COOKIE_PATH = "/api/v1/auth"


def _request_is_https(request: Request | None) -> bool:
    """요청이 HTTPS 로 들어왔는지 판별한다 (리버스 프록시 헤더 포함).

    - scheme 이 https 이거나, 프록시가 붙인 ``X-Forwarded-Proto`` 첫 값이 https 이면 True.
    - request 가 없으면(내부 호출) 기존과 같이 environment 로 폴백한다.
    """
    if request is None:
        return settings.environment == "production"
    scheme = request.url.scheme
    forwarded = request.headers.get("x-forwarded-proto")
    if forwarded:
        scheme = forwarded.split(",")[0].strip()
    return scheme.lower() == "https"


def _set_refresh_cookie(
    response: Response,
    refresh_token: str,
    remember_me: bool = True,
    request: Request | None = None,
) -> None:
    """refresh 토큰 httpOnly 쿠키를 설정한다.

    - ``remember_me=True``: ``max_age`` 를 지정해 14일 지속 쿠키 → 자동 로그인.
    - ``remember_me=False``: ``max_age`` 를 생략해 세션 쿠키로 저장 → 창을 닫으면 로그아웃.
    - ``secure``: 요청 scheme 이 https 일 때만 True. ``environment`` 문자열은 프록시
      뒤 실제 접속 프로토콜과 어긋날 수 있어(예: 운영 프록시 뒤 http 프론트, 로컬 https),
      요청 scheme 기준으로 판단해 http 로컬 개발에서 쿠키가 조용히 버려지는 문제를 막는다.
    """
    # 네이티브 앱(Capacitor)은 앱 오리진이 달라 쿠키가 전송되지 않는다 → 앱 헤더가 있을 때만
    # 응답 헤더로도 전달한다(웹 응답에는 노출하지 않음).
    if request is not None and request.headers.get("x-mb-native") == "capacitor":
        response.headers["X-MB-Refresh-Token"] = refresh_token
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=refresh_token,
        httponly=True,
        secure=_request_is_https(request),
        samesite="lax",
        max_age=settings.refresh_token_expire_days * 24 * 60 * 60 if remember_me else None,
        path=REFRESH_COOKIE_PATH,
    )


def _clear_refresh_cookie(response: Response) -> None:
    response.delete_cookie(key=REFRESH_COOKIE_NAME, path=REFRESH_COOKIE_PATH)


def _ensure_login_role(user: User, requested_role: str | None) -> None:
    if requested_role is not None and user.role != requested_role:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="선택한 로그인 유형과 계정 유형이 다릅니다. 올바른 탭에서 다시 로그인해 주세요.",
        )


def _ensure_account_active(user: User) -> None:
    """SDD-020: 인증 상태 강제 — suspended/pending 계정의 세션 발급을 차단한다.

    - suspended: 관리자가 비활성화한 계정 → 403.
    - pending: 초대 수락(비밀번호 설정) 전 계정 → 403.
    이번 범위에서는 suspended/pending 만 차단한다(SDD-018 inactive/deleted 미도입).
    """
    if user.status == "deleted" or user.temp_access_expired:
        # SDD-209(B1): 삭제된 계정은 존재 여부를 드러내지 않는 동일 문구로 거부한다.
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="이메일 또는 비밀번호가 일치하지 않습니다")
    if user.status == "suspended":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="정지된 계정입니다. 관리자에게 문의하세요.",
        )
    if user.status == "pending":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="초대 수락(비밀번호 설정)이 완료되지 않은 계정입니다.",
        )


def _to_user_response(user: User) -> UserResponse:
    from app.services.auth_profile_service import to_user_response

    return to_user_response(user)


# ---------------------------------------------------------------------------
# 기존 (하위 호환) Register / Login
# ---------------------------------------------------------------------------

@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def register(req: RegisterRequest, db: Session = Depends(get_db)):
    """회원가입 (하위 호환). 신규 플로우는 /register/counselor, /register/client 사용.

    SDD-016: 이 경로로는 상담사를 만들 수 없다. 상담사는 반드시 기관에 소속되어야 하므로
    기관 코드를 검증하는 /register/counselor 만 허용한다.

    SEC-11: 이 경로가 OTP 이메일 검증과 약관/민감정보 동의를 우회해 client 계정을
    생성할 수 있었다. 신규 /register/client 와 동일하게 email_verify_token·consents 를
    필수로 요구하고 같은 검증(_create_user_with_role)을 거치게 한다.
    """
    if req.role == "counselor":
        # SDD-017: 상담사는 직접 가입하지 않고 기관 담당자의 초대로 계정이 생성된다.
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="코치는 직접 가입할 수 없습니다. 소속 기관 담당자에게 초대를 요청하세요",
        )

    # SEC-11: 이메일 OTP 검증 토큰 필수 — 없으면 우회 가입으로 간주해 차단.
    if not req.email_verify_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="이메일 검증 토큰이 필요합니다",
        )
    # SEC-11: 약관·민감정보 동의 필수 — 신규 /register/client 와 동일 정책.
    if req.consents is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="서비스 이용약관/개인정보 처리방침 동의는 필수입니다",
        )

    if req.gender is None:
        raise signup_policy_service.api_error(422, "GENDER_REQUIRED", "성별을 선택해 주세요")
    user, _access_token, _refresh_token = _create_user_with_role(
        role="client",
        email_verify_token=req.email_verify_token,
        request_email=req.email,
        password=req.password,
        name=req.name,
        consents=req.consents,
        db=db,
        remember_me=req.remember_me,
        birth_date=req.birth_date,
        commit=False,
    )
    db.add(ClientProfile(user_id=user.id, gender=req.gender, birth_date=user.birth_date))
    db.commit()
    db.refresh(user)
    return _to_user_response(user)


@router.post("/login", response_model=LoginResponse)
async def login(
    request: Request,
    req: LoginRequest,
    db: Session = Depends(get_db),
    redis: Redis = Depends(get_redis),
):
    """로그인 → JWT 발급. 5회 실패 시 15분 잠금(이메일+IP 복합 키, AUTHZ-04)."""
    client_ip = request.client.host if request.client else None
    await login_attempt_service.check_login_lock(req.email, redis, client_ip)

    # MB2-AUTH-02: 이메일 대소문자 정규화 — 'John@x.com' 과 'john@x.com' 을 같은 계정으로 취급.
    email_norm = req.email.strip().lower()
    user = db.query(User).filter(func.lower(User.email) == email_norm).first()
    # SDD-337: 임시 회원은 이메일·비밀번호 로그인 대상이 아니다(자리표시 이메일+무작위 해시, 이중 방어).
    if user is not None and user.is_temp_member:
        user = None
    if not user or not verify_password(req.password, user.password_hash):
        await login_attempt_service.record_failed_attempt(req.email, redis, client_ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="이메일 또는 비밀번호가 일치하지 않습니다",
        )

    await login_attempt_service.reset_attempts(req.email, redis, client_ip)

    # SDD-020: 비활성화 실효성 — suspended/pending 계정은 비밀번호가 맞아도 로그인 차단.
    # (비밀번호 검증 이후에 확인해 계정 존재 여부를 노출하지 않는다.)
    _ensure_account_active(user)

    _ensure_login_role(user, req.role)
    access_token = create_access_token(subject=str(user.id))
    refresh_token = refresh_token_service.issue_refresh_token(
        str(user.id), db, remember=req.remember_me
    )
    response = JSONResponse(
        content=LoginResponse(
            user=_to_user_response(user),
            access_token=access_token,
        ).model_dump(mode="json"),
    )
    _set_refresh_cookie(
        response, refresh_token, remember_me=req.remember_me, request=request
    )
    return response


# ---------------------------------------------------------------------------
# B1: OTP + 이메일 검증
# ---------------------------------------------------------------------------

@router.post("/email/request-otp", status_code=status.HTTP_204_NO_CONTENT)
async def request_email_otp(
    req: OtpRequestPayload,
    redis: Redis = Depends(get_redis),
):
    """이메일로 6자리 OTP 발송 (60초 쿨다운)"""
    code = await otp_service.generate_otp(req.email, redis)
    send_otp_email(req.email, code)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/email/verify-otp", response_model=EmailVerifyTokenResponse)
async def verify_email_otp(
    req: OtpVerifyPayload,
    redis: Redis = Depends(get_redis),
):
    """OTP 검증 통과 시 15분 유효 email_verify_token 발급"""
    ok = await otp_service.verify_otp(req.email, req.code, redis)
    if not ok:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="OTP가 일치하지 않거나 만료되었습니다",
        )
    token = email_verify_service.generate_email_verify_token(req.email)
    return EmailVerifyTokenResponse(email_verify_token=token)


# ---------------------------------------------------------------------------
# B2: 역할별 가입 (상담사 / 내담자)
# ---------------------------------------------------------------------------

def _create_user_with_role(
    *,
    role: str,
    email_verify_token: str,
    request_email: str,
    password: str,
    name: str,
    consents: ConsentRequest,
    db: Session,
    remember_me: bool = True,
    commit: bool = True,
    birth_date: str | None = None,
) -> tuple[User, str, str]:
    """공통 가입 처리 — User + Consent(필수 3종 + 선택 2종) 생성, 토큰 발급.

    SDD-220: 만 14세 확인·필수 동의·탈퇴 처리 중 이메일(F2)을 서버에서 공통 검증한다.

    DATA-03: commit=False 이면 User/Consent/RefreshToken 을 flush 만 하고,
    호출부(register_client)가 나머지 가입 단계와 함께 단일 트랜잭션으로 커밋한다.
    """
    if not email_verify_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="이메일 검증 토큰이 필요합니다",
        )
    verified_email = email_verify_service.verify_email_token(email_verify_token)
    # MB2-AUTH-02: 대소문자·공백 정규화 후 비교·저장 — 'John@x.com' == 'john@x.com'.
    verified_email = verified_email.strip().lower()
    if verified_email != (request_email or "").strip().lower():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="이메일 검증 토큰과 가입 이메일이 일치하지 않습니다",
        )

    birth = signup_policy_service.validate_new_account(
        db, email=verified_email, birth_date=birth_date, consents=consents
    )

    existing = db.query(User).filter(func.lower(User.email) == verified_email).first()
    if existing:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="이미 등록된 이메일입니다")

    user = User(
        email=verified_email,
        password_hash=hash_password(password),
        name=name,
        role=role,
        verified_tier="email",
        birth_date=birth,
    )
    db.add(user)
    db.flush()

    signup_policy_service.record_consents(db, user.id, consents)

    if commit:
        db.commit()
        db.refresh(user)
    else:
        # DATA-03: 커밋을 상위 요청으로 위임 — 여기서는 flush 만.
        db.flush()

    access_token = create_access_token(subject=str(user.id))
    refresh_token = refresh_token_service.issue_refresh_token(
        str(user.id), db, remember=remember_me, commit=commit
    )
    return user, access_token, refresh_token


@router.post("/register/counselor", status_code=status.HTTP_403_FORBIDDEN)
async def register_counselor():
    """상담사 직접 가입 차단 (SDD-073).

    기존 org_code 직접 가입 경로는 플랫폼 관리자 등록 정책의 우회로였다.
    상담사 계정은 기관 담당자의 초대(SDD-017) 또는 개인 상담사 신청
    (/signup-applications/individual-counselor) 승인으로만 생성된다.
    """
    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=(
            "코치 직접 가입은 지원하지 않습니다. 기관 담당자의 초대를 받거나 "
            "개인 코치 신청을 이용해 주세요."
        ),
    )


def _parse_birth_date(value: str | None) -> date | None:
    """생년월일 검증 — 존재하는 날짜이며 미래 날짜는 불가."""
    if not value:
        return None
    try:
        parsed = date.fromisoformat(value)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="생년월일 형식이 올바르지 않습니다 (YYYY-MM-DD)",
        )
    if parsed > date.today():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="생년월일은 미래 날짜일 수 없습니다",
        )
    return parsed


@router.post("/register/client", response_model=LoginResponse, status_code=status.HTTP_201_CREATED)
async def register_client(
    request: Request, req: RegisterClientRequest, db: Session = Depends(get_db)
):
    """내담자(회원) 가입.

    SDD-073: 가입 시점에 성별·생년월일·전화번호(선택)와 초대 상담사 코드를 함께 받는다.
    - invite_token 이 있으면 코드 대신 초대 상담사를 확정한다(기존 경로 유지).
    - counselor_code 는 사용자 생성 전에 검증해 잘못된 코드로 불완전한 가입을 남기지 않는다.
    가입 이메일은 _create_user_with_role에서 email_verify_token으로 이미 검증되므로,
    link_invited_client의 이메일 일치 검증 기준(user.email)으로 안전하게 쓸 수 있다.
    """
    from app.services import client_service, onboarding_service, signup_application_service

    if req.gender is None:
        raise signup_policy_service.api_error(422, "GENDER_REQUIRED", "성별을 선택해 주세요")
    # 사용자 생성 전에 실패 가능한 입력을 먼저 검증한다 (불완전 가입 방지)
    matched_counselor = None
    if not req.invite_token and req.counselor_code:
        matched_counselor, _, _ = signup_application_service.validate_counselor_code(
            req.counselor_code, db
        )

    # DATA-03: User·Consent·RefreshToken 생성도 커밋하지 않고 flush 로만 참여시켜
    # 가입 전체를 단일 트랜잭션으로 묶는다(중간 실패 시 부분 상태 방지).
    user, access, refresh = _create_user_with_role(
        role="client",
        email_verify_token=req.email_verify_token,
        request_email=req.email,
        password=req.password,
        name=req.name,
        consents=req.consents,
        db=db,
        remember_me=req.remember_me,
        commit=False,
        birth_date=req.birth_date,
    )
    # SDD-220: 연령·동의 검증은 _create_user_with_role 가 끝냈다. 프로필 동기화에는 검증된 값을 쓴다.
    birth = user.birth_date

    # SDD-073: 가입 정보 저장 — User.phone + ClientProfile(gender/birth_date)
    phone = (req.phone or "").strip() or None
    if phone:
        user.phone = phone
    if req.gender or birth:
        profile = ClientProfile(user_id=user.id, concerns=[], interests=[])
        profile.gender = req.gender
        profile.birth_date = birth
        db.add(profile)

    # 온보딩 중복 입력 제거 — 가입에서 받은 값으로 step1·2를 미리 마킹한다 (flush)
    onboarding_service.save_step(str(user.id), 1, {"name": user.name, "phone": phone}, db)
    if req.gender or birth:
        onboarding_service.save_step(
            str(user.id),
            2,
            {"gender": req.gender, "birth_date": birth.isoformat() if birth else None, "concerns": [], "interests": []},
            db,
        )

    # 초대 토큰이 있으면 상담사 자동 연결(링크만 flush, 채팅방은 커밋 이후 생성).
    # 이메일 불일치/만료/무효 토큰이면 조용히 스킵되고(가입은 성공),
    # 내담자는 온보딩에서 상담사 코드를 수동 입력하는 폴백을 따른다.
    room_counselor_id = None
    if req.invite_token:
        invite = client_service.link_invited_client(
            req.invite_token, user, db, create_room=False
        )
        if invite is not None:
            room_counselor_id = invite.counselor_id
    elif matched_counselor is not None:
        # 최종 가입 시 코드 재검증 후 연결 (중복 방지·재활성화 공용 규칙 재사용)
        matched_counselor, matched_profile, _ = signup_application_service.validate_counselor_code(
            req.counselor_code, db
        )
        client_service.assign_counselor(user.id, matched_counselor.id, db, create_room=False)
        onboarding_service.save_step(
            str(user.id),
            4,
            {
                "counselor_code": matched_profile.counselor_code,
                "counselor_id": str(matched_counselor.id),
            },
            db,
        )
        room_counselor_id = matched_counselor.id

    # 온보딩 재개 지점 보정 — save_step 은 current_step 을 최대값으로 올리므로
    # (예: 가입에서 step1·2·4 저장 시 4), 첫 미완료 단계(step3 프로필)로 되돌려
    # 온보딩 완료 게이트(step1~4 필수)에 걸리지 않게 한다.
    progress = onboarding_service.get_progress(user.id, db)
    saved_steps = progress.steps or {}
    for n in (1, 2, 3, 4):
        if f"step{n}" not in saved_steps:
            progress.current_step = n
            break

    # DATA-03: 가입 전체를 단일 트랜잭션으로 커밋 — 여기까지 실패하면 전부 롤백된다.
    db.commit()
    db.refresh(user)

    # 커밋 이후 외부 부수효과 분리 — 1:1 채팅방 생성(실패해도 가입은 유지).
    if room_counselor_id is not None:
        from app.services.chat_service import get_or_create_direct_room

        get_or_create_direct_room(room_counselor_id, user.id, db)

    response = JSONResponse(
        content=LoginResponse(
            user=_to_user_response(user),
            access_token=access,
        ).model_dump(mode="json"),
        status_code=status.HTTP_201_CREATED,
    )
    _set_refresh_cookie(response, refresh, remember_me=req.remember_me, request=request)
    return response


@router.post("/counselor-code/check", response_model=CounselorCodeCheckResponse)
async def check_counselor_code(
    req: CounselorCodeCheckRequest,
    db: Session = Depends(get_db),
):
    """가입 전 상담사 코드 확인 (SDD-073).

    OTP 검증을 통과한 사용자(email_verify_token 보유)만 조회할 수 있게 해
    코드 무차별 조회를 제한한다. 응답에는 표시명·기관명만 담는다.
    """
    email_verify_service.verify_email_token(req.email_verify_token)
    from app.services import signup_application_service

    counselor, _, org_name = signup_application_service.validate_counselor_code(
        req.counselor_code, db
    )
    return CounselorCodeCheckResponse(counselor_name=counselor.name, organization_name=org_name)


# ---------------------------------------------------------------------------
# B3: Refresh / Logout
# ---------------------------------------------------------------------------

def _decode_refresh(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])
    except JWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="리프레시 토큰이 만료되었거나 유효하지 않습니다",
        )
    if payload.get("type") != "refresh":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="리프레시 토큰 형식이 올바르지 않습니다",
        )
    if not payload.get("jti") or not payload.get("sub"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="리프레시 토큰에 필수 클레임이 없습니다",
        )
    return payload


def _refresh_caller(request: Request) -> str:
    """갱신 호출 경로 분류(비밀 아님). 기기·토큰 식별자는 쓰지 않는다."""
    if request.headers.get("x-mb-native") == "capacitor":
        src = (request.headers.get("x-mb-refresh-source") or "").strip().lower()
        return f"native:{src}" if src in {"webview", "native", "audio", "sweeper"} else "native"
    return "web"


def _log_refresh_outcome(outcome: str, caller: str, reason: str) -> None:
    """SDD-305: refresh_outcome(rotated/duplicate/reuse/invalid) 관측 로그 — 토큰·기기 값 없이 구분만."""
    logger.info("[auth] refresh_outcome=%s caller=%s reason=%s", outcome, caller, reason)


@router.post("/refresh", response_model=TokenResponse)
async def refresh(
    request: Request,
    db: Session = Depends(get_db),
    req: RefreshRequest | None = None,
):
    """Refresh 토큰 회전. 재사용 감지 시 사용자 전체 토큰 폐기."""
    # refresh token: body(하위 호환) → httpOnly cookie 우선
    refresh_token = (req.refresh_token if req and req.refresh_token else None) or request.cookies.get(REFRESH_COOKIE_NAME)
    if not refresh_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="리프레시 토큰이 없습니다",
        )
    payload = _decode_refresh(refresh_token)
    jti = payload["jti"]
    user_id = payload["sub"]
    # 로그인 시 "로그인 상태 유지" 선택을 remember 클레임으로 이어받는다.
    # 클레임이 없는 기존 토큰은 True(기존 동작 = 14일 지속)로 폴백한다.
    remember = bool(payload.get("remember", True))

    caller = _refresh_caller(request)
    record = db.query(RefreshToken).filter(RefreshToken.jti == jti).first()
    if record is None:
        _log_refresh_outcome("invalid", caller, "unknown_jti")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="알 수 없는 리프레시 토큰입니다",
        )

    # SDD-020: 비활성화 실효성 — 발급 시점엔 active 였더라도 이후 suspended/pending 이
    # 되면 토큰 회전을 차단한다. (탈취/정지 계정의 세션 연장 방지)
    user = db.query(User).filter(User.id == uuid.UUID(user_id)).first()
    if user is None:
        _log_refresh_outcome("invalid", caller, "user_missing")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="사용자를 찾을 수 없습니다",
        )

    def _duplicate_response(dup: dict) -> JSONResponse:
        # SDD-305: 유예 안의 중복 요청 → 첫 회전이 만든 같은 새 토큰 쌍을 그대로 돌려준다(추가 회전 없음).
        _ensure_account_active(user)
        _log_refresh_outcome("duplicate", caller, "idempotent")
        resp = JSONResponse(content={"access_token": dup["access_token"], "token_type": "bearer"})
        _set_refresh_cookie(resp, dup["refresh_token"], remember_me=dup["remember"], request=request)
        return resp

    if record.revoked_at is not None:
        dup = refresh_token_service.load_duplicate_result(jti, db)
        if dup is not None:
            return _duplicate_response(dup)
        # 결과 암호문이 없는 구(舊) 행: 기존 유예 후속 회전 경로를 유지한다.
        successor = refresh_token_service.find_grace_successor(record, db)
        if successor is None:
            # 재사용 감지 → 사용자 전체 토큰 폐기
            refresh_token_service.revoke_all_user_tokens(user_id, db)
            _log_refresh_outcome("reuse", caller, "revoked_all")
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="토큰이 재사용되었습니다. 모든 기기를 로그아웃합니다.",
            )
        jti = successor.jti

    _ensure_account_active(user)

    new_access = create_access_token(subject=user_id, expires_by=user.temp_access_deadline)
    new_refresh = refresh_token_service.rotate_refresh_token_with_result(
        jti, user_id, db, new_access, remember=remember
    )
    if new_refresh is None:
        # 동시 요청 경쟁에서 졌다 — 승자가 커밋한 결과가 있으면 그것을 받는다.
        dup = refresh_token_service.load_duplicate_result(jti, db)
        if dup is not None:
            return _duplicate_response(dup)
        refresh_token_service.revoke_all_user_tokens(user_id, db)
        _log_refresh_outcome("reuse", caller, "race_lost_no_result")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="토큰이 재사용되었습니다. 모든 기기를 로그아웃합니다.",
        )
    _log_refresh_outcome("rotated", caller, "ok")
    response = JSONResponse(content={"access_token": new_access, "token_type": "bearer"})
    # 회전 시에도 최초 로그인의 "로그인 상태 유지" 선택을 유지한다.
    _set_refresh_cookie(response, new_refresh, remember_me=remember, request=request)
    return response


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    db: Session = Depends(get_db),
    req: LogoutRequest | None = None,
    authorization: str | None = Header(default=None),
):
    """Access + Refresh 토큰 폐기"""
    # Refresh 토큰 폐기 — body(하위 호환) → httpOnly cookie
    refresh_token = (req.refresh_token if req and req.refresh_token else None) or request.cookies.get(REFRESH_COOKIE_NAME)
    if refresh_token:
        try:
            payload = jwt.decode(
                refresh_token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm]
            )
            jti = payload.get("jti")
            if jti:
                refresh_token_service.revoke_token(jti, db)
        except JWTError:
            # 이미 만료/위조여도 로그아웃은 성공 처리
            pass

    # Access 토큰의 jti는 현재 토큰 구조에 포함되지 않음 → 식별만 검증
    if authorization and authorization.lower().startswith("bearer "):
        access = authorization.split(" ", 1)[1].strip()
        try:
            decode_token(access)
        except JWTError:
            pass

    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    _clear_refresh_cookie(response)
    return response


# ---------------------------------------------------------------------------
# B5: 비밀번호 재설정
# ---------------------------------------------------------------------------

@router.post("/password/forgot", status_code=status.HTTP_204_NO_CONTENT)
async def password_forgot(
    req: PasswordForgotRequest,
    db: Session = Depends(get_db),
    redis: Redis = Depends(get_redis),
):
    """비밀번호 재설정 링크 발송 (사용자 존재 노출 방지 위해 항상 204)"""
    await password_reset_service.initiate_reset(req.email, db, redis)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/password/reset", status_code=status.HTTP_200_OK)
async def password_reset(
    req: PasswordResetRequest,
    db: Session = Depends(get_db),
    redis: Redis = Depends(get_redis),
):
    """재설정 토큰 검증 + 새 비밀번호 적용"""
    await password_reset_service.complete_reset(req.token, req.new_password, db, redis)
    return {"detail": "비밀번호가 변경되었습니다"}


@router.post("/set-password")
async def set_password(
    request: Request,
    req: SetPasswordRequest,
    db: Session = Depends(get_db),
    redis: Redis = Depends(get_redis),
):
    """SDD-016 — 기관 담당자 초대 토큰으로 최초 비밀번호 설정 + 계정 활성화.

    토큰은 일회용이며 7일 후 만료된다. 성공 시 곧바로 로그인 상태로 진입할 수 있도록
    로그인 응답(access_token/refresh_token)을 반환한다.

    SDD-078 — 단일 제출 경로 유지: 관리자 비밀번호 재설정 토큰(admin_password_reset)도
    이 경로로 소비하되, 초대 수락 로직(status 강제 전환)과 격리된 별도 함수로 처리한다.
    재설정은 전 세션을 무효화하므로 자동 로그인 없이 성공 여부만 반환한다.
    """
    token_type = admin_password_reset_service.peek_token_type(req.token)
    if token_type == admin_password_reset_service.TOKEN_TYPE:
        await admin_password_reset_service.complete_admin_reset(
            req.token, req.new_password, db, redis
        )
        return {"success": True, "flow": "password_reset"}

    user = await org_invite_service.consume_invite(req.token, req.new_password, db, redis)
    access_token = create_access_token(subject=str(user.id))
    refresh_token = refresh_token_service.issue_refresh_token(str(user.id), db)
    response = JSONResponse(
        content=LoginResponse(
            user=_to_user_response(user),
            access_token=access_token,
        ).model_dump(mode="json"),
    )
    _set_refresh_cookie(response, refresh_token, request=request)
    return response


def _require_social_counselor(invite_token: str | None, counselor_code: str | None, db: Session):
    """SDD-309 — 소셜 신규 가입의 초대 코치 확인. 사용자 생성 전에 호출한다.

    - 초대 토큰이 있으면 면제(None 반환): 연결은 기존 초대 경로가 처리한다.
    - 코드가 없으면 422 COUNSELOR_CODE_REQUIRED (이메일 가입과 같은 문구).
    - 코드가 있으면 이메일 가입과 같은 validate_counselor_code 로 검증하고 (상담사, 프로필)을 돌려준다.
    """
    from app.services import signup_application_service

    if invite_token:
        return None
    code = (counselor_code or "").strip()
    if not code:
        if not settings.social_signup_requires_counselor_code:
            return None
        raise signup_policy_service.api_error(
            422,
            "COUNSELOR_CODE_REQUIRED",
            "코치 코드를 확인해주세요. 코드가 없다면 초대한 코치에게 요청해 주세요.",
        )
    counselor, profile, _ = signup_application_service.validate_counselor_code(code, db)
    return counselor, profile


def _link_social_counselor(user: User, matched, db: Session) -> None:
    """SDD-309 — 소셜 신규 가입 직후 코치 연결(이메일 가입 코드 경로와 같은 규칙).

    링크 + 온보딩 step4 마킹 후 커밋하고, 커밋 이후 1:1 채팅방을 만든다(실패해도 가입은 유지).
    """
    from app.services import client_service

    counselor, profile = matched
    client_service.assign_counselor(user.id, counselor.id, db, create_room=False)
    onboarding_service.save_step(
        str(user.id),
        4,
        {"counselor_code": profile.counselor_code, "counselor_id": str(counselor.id)},
        db,
    )
    progress = onboarding_service.get_progress(str(user.id), db)
    saved_steps = progress.steps or {}
    for n in (1, 2, 3, 4):
        if f"step{n}" not in saved_steps:
            progress.current_step = n
            break
    db.commit()
    try:
        from app.services.chat_service import get_or_create_direct_room

        get_or_create_direct_room(counselor.id, user.id, db)
    except Exception:  # noqa: BLE001 — 채팅방 생성 실패는 가입을 되돌리지 않는다
        logger.exception("[auth] 소셜 가입 코치 채팅방 생성 실패 user=%s", user.id)


# ---------------------------------------------------------------------------
# Google OAuth
# ---------------------------------------------------------------------------

async def verify_google_credentials(req: GoogleAuthRequest) -> tuple[str, str, bool]:
    """앱 audience를 검증하고 정규화된 이메일·이름·인증 여부를 반환한다."""
    import httpx

    # 1. Google 토큰 검증 + 사용자 정보 획득
    #    - 웹: access_token → userinfo + tokeninfo(aud)
    #    - 네이티브 앱(Capacitor): id_token → tokeninfo(aud·email_verified)
    try:
        async with httpx.AsyncClient() as client:
            # SDD-136: audience 검증 — 토큰이 우리 앱(client_id)용인지 확인.
            # config 에 google_client_id 가 없으면 OAuth 를 신뢰할 수 없으므로 차단.
            if not settings.google_client_id:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Google OAuth 설정이 누락되었습니다",
                )
            if req.id_token:
                tok = await client.get(
                    "https://oauth2.googleapis.com/tokeninfo",
                    params={"id_token": req.id_token},
                )
                info = tok.json() if tok.status_code == 200 else {}
                allowed_aud = {settings.google_client_id, *[a.strip() for a in settings.google_extra_client_ids.split(",") if a.strip()]}
                if tok.status_code != 200 or info.get("aud") not in allowed_aud:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="유효하지 않은 Google 인증 토큰입니다",
                    )
                if str(info.get("email_verified")).lower() != "true":
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="이메일이 확인되지 않은 Google 계정입니다",
                    )
                user_info = info
            else:
                resp = await client.get(
                    "https://www.googleapis.com/oauth2/v3/userinfo",
                    headers={"Authorization": f"Bearer {req.access_token}"},
                )
                if resp.status_code != 200:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="유효하지 않은 Google 인증 토큰입니다",
                    )
                user_info = resp.json()
                tok = await client.get(
                    "https://oauth2.googleapis.com/tokeninfo",
                    params={"access_token": req.access_token},
                )
                if tok.status_code != 200 or tok.json().get("aud") != settings.google_client_id:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Google 토큰의 대상(앱)이 일치하지 않습니다",
                    )
    except HTTPException:
        raise
    except httpx.TimeoutException as exc:
        # MB-ERR-008: 서버측 지연은 401(인증 실패)이 아니라 503(일시 장애)로 구분한다.
        logger.warning("[auth] Google OAuth 타임아웃: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google 인증 서버 응답이 지연되고 있습니다. 잠시 후 다시 시도하세요",
        )
    except httpx.HTTPError as exc:
        # MB-ERR-008: 네트워크/HTTP 오류는 502(게이트웨이 오류)로 — 인증 실패와 구분.
        logger.exception("[auth] Google OAuth 통신 오류: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Google 인증 서버와 통신할 수 없습니다",
        )
    except Exception as exc:
        # MB-ERR-008: 응답 파싱 등 예기치 못한 서버측 오류도 4xx 인증 실패로 위장하지 않는다.
        logger.exception("[auth] Google OAuth 응답 처리 실패: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Google 인증 서버 응답을 처리할 수 없습니다",
        )

    raw_email = user_info.get("email")
    if not raw_email:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Google 계정에서 이메일을 확인할 수 없습니다",
        )
    # MB2-AUTH-02: Google 이메일도 대소문자·공백 정규화 — 기존 계정과 동일 취급.
    email = raw_email.strip().lower()
    name = user_info.get("name", email.split("@")[0])

    return email, name, str(user_info.get("email_verified")).lower() == "true"


@router.post("/google", response_model=LoginResponse)
async def google_auth(
    request: Request,
    req: GoogleAuthRequest,
    db: Session = Depends(get_db),
):
    """Google access token 검증 → User find-or-create → JWT 발급"""
    import secrets

    email, name, _ = await verify_google_credentials(req)
    requested_role = req.role or ""
    wants_platform_admin = requested_role == "platform_admin"

    # 2. User find-or-create
    user = db.query(User).filter(func.lower(User.email) == email).first()
    social_counselor = None

    # platform_admin 은 명시적 지정만 허용 — Google OAuth 로는 자동 승격·신규 생성 금지.
    # 룩시드랩스 소속이라도 상담을 받을 수 있으므로 도메인 기반 승격은 부적절하다.
    if wants_platform_admin and (user is None or user.role != "platform_admin"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="시스템 관리자는 관리자 지정 경로로만 등록할 수 있습니다",
        )

    if user:
        # SDD-220(F2): 탈퇴 처리 중 계정은 소셜로도 복구·재가입할 수 없다.
        if user.status == "deleted":
            raise signup_policy_service.api_error(
                409, "ACCOUNT_DELETION_PENDING", "탈퇴 처리 중인 이메일이에요. 영구 삭제가 끝난 뒤 다시 가입할 수 있어요"
            )
        # MB2-AUTH-01: 기존 계정도 로그인/refresh 와 동일하게 suspended/pending 을 차단한다.
        # (비활성화 실효성 — Google OAuth 로 정지 계정 세션을 발급하지 못하게 한다.)
        _ensure_account_active(user)
        # 역할 의도 검증은 계정 연결 변경과 토큰 발급보다 먼저 수행한다.
        if not wants_platform_admin and req.role is not None and user.role != req.role:
            # 이전에 로그인했던 다른 유형의 구글 계정이 그대로 선택된 경우가 대부분이라,
            # 계정을 바꿔 다시 시도하면 된다는 점을 코드와 함께 안내한다.
            raise signup_policy_service.api_error(
                status.HTTP_403_FORBIDDEN,
                "ROLE_MISMATCH",
                "선택한 Google 계정은 이 로그인 유형의 계정이 아니에요. 다른 Google 계정을 선택하거나 올바른 탭에서 로그인해 주세요.",
            )
        # 기존 사용자 — auth_provider 업데이트
        updated = False
        if user.auth_provider == "email":
            user.auth_provider = "google"
            updated = True
        if updated:
            db.commit()
            db.refresh(user)
    else:
        # 상담사·기관 로그인 요청은 신규 계정 자동 생성 금지 → 403
        if requested_role in ("counselor", "org_admin"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="사전 등록된 계정이 없습니다. 관리자에게 문의하세요.",
            )
        role = "client"
        # SEC-04: 신규 Google 가입은 약관·민감정보 동의를 명시적으로 확인해야 한다.
        #   동의 없이 True 일괄 기록하던 기존 동작은 민감정보 처리 동의(개인정보보호법)를
        #   사용자 확인 없이 취득하는 문제가 있어 차단한다.
        # SDD-220: 만 14세 확인(생년월일)·필수 동의를 이메일 가입과 같은 서버 규칙으로 검증한다(신규 생성만).
        birth = signup_policy_service.validate_new_account(
            db, email=email, birth_date=req.birth_date, consents=req.consents
        )
        if req.gender is None:
            raise signup_policy_service.api_error(422, "GENDER_REQUIRED", "성별을 선택해 주세요")
        # SDD-309: 코치 코드는 사용자 생성 전에 검증한다(잘못된 코드로 불완전한 가입을 남기지 않음).
        social_counselor = _require_social_counselor(req.invite_token, req.counselor_code, db)
        # 신규 Google 사용자 생성 (내담자)
        rand_pw = secrets.token_urlsafe(32)
        user = User(
            email=email,
            password_hash=hash_password(rand_pw),
            name=(req.name or "").strip() or name,
            role=role,
            auth_provider="google",
            verified_tier="email",
            birth_date=birth,
        )
        db.add(user)
        db.flush()

        db.add(ClientProfile(user_id=user.id, gender=req.gender, birth_date=birth))
        # 약관 동의 — 사용자가 명시적으로 동의한 항목만 기록한다(선택 동의는 제출값 그대로).
        signup_policy_service.record_consents(db, user.id, req.consents)
        db.commit()
        db.refresh(user)
        if social_counselor is not None:
            _link_social_counselor(user, social_counselor, db)
            db.refresh(user)

    # 3. 초대 토큰 처리 → ClientCounselorLink 자동 생성 (공통 헬퍼 사용)
    #    이메일 일치 검증 + single-use(accepted 전환) + 만료 처리는
    #    link_invited_client가 담당한다. 이메일 불일치/무효 시 조용히 스킵된다.
    if req.invite_token:
        from app.services import client_service
        client_service.link_invited_client(req.invite_token, user, db)
        db.refresh(user)
        # 초대 링크 가입: step4(상담사 매칭)는 link_invited_client가 미리 마킹하지만,
        # step1~3(기본/상세/프로필) 입력은 필수다. current_step이 step4로 올라가
        # step1~3을 건너뛰는 것을 막기 위해, 첫 미완료 단계(step1)부터 시작하도록 보정.
        progress = onboarding_service.get_progress(str(user.id), db)
        saved_steps = progress.steps or {}
        for n in (1, 2, 3, 4):
            if f"step{n}" not in saved_steps:
                progress.current_step = n
                break
        db.commit()

    # 4. JWT 발급
    access_token = create_access_token(subject=str(user.id))
    refresh_token_str = refresh_token_service.issue_refresh_token(
        str(user.id), db, remember=req.remember_me
    )

    response = JSONResponse(
        content=LoginResponse(
            user=_to_user_response(user),
            access_token=access_token,
        ).model_dump(mode="json"),
    )
    _set_refresh_cookie(
        response, refresh_token_str, remember_me=req.remember_me, request=request
    )
    return response


# ---------------------------------------------------------------------------
# Sign in with Apple (SDD-220)
# ---------------------------------------------------------------------------

@router.post("/apple/challenge", response_model=AppleChallengeResponse)
async def apple_challenge(redis: Redis = Depends(get_redis)):
    """Apple 로그인 시작 — 서버가 일회용 nonce 를 발급한다(클라이언트 임의 nonce 는 신뢰하지 않는다)."""
    nonce = await apple_auth_service.issue_challenge(redis)
    return AppleChallengeResponse(nonce=nonce, expires_in=apple_auth_service.NONCE_TTL_SECONDS)


def _split_apple_name(name: str | None, email: str) -> str:
    clean = " ".join((name or "").split())
    return clean[:100] if clean else email.split("@")[0]


def invalid_apple_token() -> HTTPException:
    return signup_policy_service.api_error(401, "APPLE_TOKEN_INVALID", "Apple 인증 정보가 올바르지 않아요. 다시 시도해 주세요")


async def verify_apple_credentials(req: AppleAuthRequest) -> dict:
    try:
        claims = await apple_auth_service.verify_id_token(req.id_token)
    except apple_auth_service.AppleTokenInvalid:
        raise invalid_apple_token()
    except apple_auth_service.AppleUnavailable:
        raise signup_policy_service.api_error(503, "APPLE_UNAVAILABLE", "Apple 인증 서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요")
    if not apple_auth_service.nonce_claim_matches(claims, req.nonce):
        raise invalid_apple_token()

    return claims


@router.post("/apple", response_model=LoginResponse)
async def apple_auth(
    request: Request,
    req: AppleAuthRequest,
    db: Session = Depends(get_db),
    redis: Redis = Depends(get_redis),
):
    """Apple id_token 검증 → sub 기준 find-or-create → JWT 발급.

    - 위조·만료·claim/nonce 불일치·nonce 재사용: 401 APPLE_TOKEN_INVALID (사용자/토큰 생성 0).
    - 공급자(JWKS) 장애: 503 APPLE_UNAVAILABLE (인증 우회 없음).
    - 같은 sub 재로그인: 200 (생년월일·동의 불필요, 최초 이름 유지).
    - 같은 이메일의 기존 계정이 있고 sub 연결이 없으면 자동 병합하지 않고 409 ACCOUNT_LINK_REQUIRED.
    - 신규 생성에서만 만 14세·필수 동의를 검사한다(422). 검증 실패 시 nonce 는 소비하지 않아 같은 토큰으로 재제출할 수 있다.
    """
    import secrets

    from app.models.account_deletion import SocialIdentity
    from sqlalchemy.exc import IntegrityError

    claims = await verify_apple_credentials(req)
    subject = str(claims["sub"])
    client_id = claims["_client_id"]
    requested_role = req.role or ""
    wants_elevated = requested_role in ("counselor", "org_admin", "platform_admin")

    identity = (
        db.query(SocialIdentity)
        .filter(SocialIdentity.provider == "apple", SocialIdentity.subject == subject)
        .first()
    )
    user: User | None = None
    new_account = False
    social_counselor = None

    if identity is not None:
        user = db.query(User).filter(User.id == identity.user_id).first()
        if user is None:
            raise invalid_apple_token()
        if user.status == "deleted":
            raise signup_policy_service.api_error(
                409, "ACCOUNT_DELETION_PENDING", "탈퇴 처리 중인 계정이에요. 영구 삭제가 끝난 뒤 다시 가입할 수 있어요"
            )
        _ensure_account_active(user)
        _ensure_login_role(user, req.role)
    else:
        raw_email = (claims.get("email") or "").strip().lower()
        if not raw_email:
            raise signup_policy_service.api_error(422, "APPLE_EMAIL_REQUIRED", "Apple 계정에서 이메일을 확인할 수 없어요")
        signup_policy_service.assert_email_not_pending_deletion(db, raw_email)
        existing = db.query(User).filter(func.lower(User.email) == raw_email).first()
        if existing is not None:
            # 이메일만 같다는 이유로 병합·승격하지 않는다 — 기존 방식으로 로그인한 뒤 연결하도록 안내한다.
            raise signup_policy_service.api_error(
                409, "ACCOUNT_LINK_REQUIRED", "이미 같은 이메일로 가입된 계정이 있어요. 기존 방법으로 로그인한 뒤 연결해 주세요"
            )
        if wants_elevated:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="사전 등록된 계정이 없습니다. 관리자에게 문의하세요.",
            )
        birth = signup_policy_service.validate_new_account(
            db, email=raw_email, birth_date=req.birth_date, consents=req.consents
        )
        if req.gender is None:
            raise signup_policy_service.api_error(422, "GENDER_REQUIRED", "성별을 선택해 주세요")
        # SDD-309: nonce 소비 전에 코치 코드를 검증한다 — 실패해도 같은 토큰으로 재제출할 수 있다.
        social_counselor = _require_social_counselor(req.invite_token, req.counselor_code, db)
        new_account = True

    # 검증을 모두 통과한 뒤에만 nonce 를 소비한다(원자적 1회) — 병렬 replay 도 성공은 최대 1건.
    if not await apple_auth_service.consume_challenge(redis, req.nonce):
        raise invalid_apple_token()

    if new_account:
        refresh_plain = None
        if req.authorization_code:
            refresh_plain = await apple_auth_service.exchange_authorization_code(req.authorization_code, client_id)
        user = User(
            email=raw_email,
            password_hash=hash_password(secrets.token_urlsafe(32)),
            name=_split_apple_name(req.name, raw_email),
            role="client",
            auth_provider="apple",
            verified_tier="email",
            birth_date=birth,
        )
        db.add(user)
        try:
            db.flush()
            db.add(
                SocialIdentity(
                    user_id=user.id,
                    provider="apple",
                    subject=subject,
                    email=raw_email,
                    client_id=client_id,
                    encrypted_refresh_token=apple_auth_service.encrypt_token(refresh_plain),
                )
            )
            db.add(ClientProfile(user_id=user.id, gender=req.gender, birth_date=birth))
            signup_policy_service.record_consents(db, user.id, req.consents)
            db.commit()
        except IntegrityError:
            # 같은 sub/이메일의 동시 최초 가입 — 고유 제약이 사용자 1명을 보장하고, 진 쪽은 기존 계정으로 로그인한다.
            db.rollback()
            identity = (
                db.query(SocialIdentity)
                .filter(SocialIdentity.provider == "apple", SocialIdentity.subject == subject)
                .first()
            )
            user = db.query(User).filter(User.id == identity.user_id).first() if identity else None
            if user is None:
                raise signup_policy_service.api_error(
                    409, "ACCOUNT_LINK_REQUIRED", "이미 같은 이메일로 가입된 계정이 있어요. 기존 방법으로 로그인한 뒤 연결해 주세요"
                )
            new_account = False
        else:
            db.refresh(user)

    assert user is not None
    if new_account and req.invite_token:
        _apply_invite_token(req.invite_token, user, db)
    elif new_account and social_counselor is not None:
        _link_social_counselor(user, social_counselor, db)
        db.refresh(user)

    access_token = create_access_token(subject=str(user.id))
    refresh_token_str = refresh_token_service.issue_refresh_token(
        str(user.id), db, remember=req.remember_me
    )
    response = JSONResponse(
        content=LoginResponse(
            user=_to_user_response(user),
            access_token=access_token,
        ).model_dump(mode="json"),
    )
    _set_refresh_cookie(
        response, refresh_token_str, remember_me=req.remember_me, request=request
    )
    return response


def _apply_invite_token(invite_token: str, user: User, db: Session) -> None:
    """초대 링크로 가입한 소셜 신규 사용자를 초대 상담사에 연결한다(Google 과 같은 규칙)."""
    from app.services import client_service

    client_service.link_invited_client(invite_token, user, db)
    db.refresh(user)
    progress = onboarding_service.get_progress(str(user.id), db)
    saved_steps = progress.steps or {}
    for n in (1, 2, 3, 4):
        if f"step{n}" not in saved_steps:
            progress.current_step = n
            break
    db.commit()


# ---------------------------------------------------------------------------
# PATCH /users/me — 사용자 기본정보 업데이트
# ---------------------------------------------------------------------------

@router.get("/users/me", response_model=UserResponse)
def get_user_me(
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """세션 복구 시 최신 본인 필수정보와 선택 프로필 보류 상태를 반환한다."""
    user = db.query(User).filter(User.id == uuid.UUID(current_user["id"])).first()
    if user is None:
        raise HTTPException(status_code=404, detail="사용자를 찾을 수 없습니다")
    return _to_user_response(user)


@router.patch("/users/me", response_model=UserResponse)
async def update_user_me(
    req: UpdateUserMeRequest,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """현재 사용자의 기본정보(name, phone, gender, birth_date)를 업데이트합니다.

    AUTHZ-01: 이 엔드포인트는 온보딩을 완료 처리하지 않는다. 온보딩 완료는
    필수 단계 검증을 수행하는 /onboarding/client/complete · /onboarding/counselor/complete
    전용 엔드포인트로만 가능하다(게이트 우회 차단).
    또한 성별·생년월일(내담자 프로필)은 client 역할만 수정할 수 있다.
    """
    user_id = uuid.UUID(current_user["id"])
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="사용자를 찾을 수 없습니다",
        )

    # AUTHZ-01: 역할별 허용 필드 게이트 — 성별/생년월일은 내담자 전용.
    # 상담사·기관 관리자의 인적사항은 /auth/counselors/me/profile 경로로만 수정한다.
    if (req.gender is not None or req.birth_date is not None) and user.role != "client":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="성별·생년월일은 내담자만 수정할 수 있습니다",
        )

    # User 필드 업데이트
    name_changed = False
    if req.name is not None:
        if user.name != req.name:
            name_changed = True
        user.name = req.name
    if "phone" in req.model_fields_set:
        user.phone = (req.phone or "").strip() or None

    # ClientProfile 필드 업데이트 (gender, birth_date) — client 역할만 도달한다
    if req.gender is not None or req.birth_date is not None:
        profile = db.query(ClientProfile).filter(ClientProfile.user_id == user_id).first()
        if profile is None:
            profile = ClientProfile(user_id=user_id)
            db.add(profile)
            db.flush()
        if req.gender is not None:
            profile.gender = req.gender
        if req.birth_date is not None:
            # MB2-AUTH-04: 가입 경로와 동일하게 미래 날짜를 차단한다 (_parse_birth_date 단일 진실).
            profile.birth_date = _parse_birth_date(req.birth_date)
            # SDD-220: users.birth_date 와 ClientProfile.birth_date 를 한 값으로 유지한다(이중 진실 방지).
            user.birth_date = profile.birth_date

    # AUTHZ-01: 온보딩 완료 플래그는 여기서 세우지 않는다 (전용 완료 엔드포인트로만 처리).
    db.commit()
    db.refresh(user)

    # 이름 변경 시 실시간 브로드캐스트 (모든 채팅방)
    # MB-ERR-006: 커밋 이후의 best-effort 부수효과 — 실패를 격리해 저장 성공을 유지한다.
    if name_changed:
        await _safe_broadcast_profile_updated(user.id, user.name)

    return _to_user_response(user)


# ---------------------------------------------------------------------------
# 상담사 프로필 API
# ---------------------------------------------------------------------------


@router.get("/counselors/me/profile", response_model=CounselorInfoResponse)
async def get_counselor_profile(
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """상담사 프로필 조회 (계정정보 + 프로필정보 + 개인정보/주소/version — SDD-077)"""
    user_id = uuid.UUID(current_user["id"])
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="사용자를 찾을 수 없습니다",
        )
    return counselor_info_service.serialize(user)


@router.patch("/counselors/me/profile", response_model=CounselorInfoResponse)
async def update_counselor_profile(
    req: CounselorInfoUpdate,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """상담사 프로필 수정 — 본인. 이메일/역할/소속 등은 수정 불가(403)."""
    user_id = uuid.UUID(current_user["id"])
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="사용자를 찾을 수 없습니다",
        )

    name_changed = counselor_info_service.update_profile(
        user, req, db, actor_id=user.id, actor_kind="self"
    )

    # 이름 변경 시 실시간 브로드캐스트 (모든 채팅방)
    # MB-ERR-006: 커밋 이후의 best-effort 부수효과 — 실패를 격리해 저장 성공을 유지한다.
    if name_changed:
        await _safe_broadcast_profile_updated(user.id, user.name)

    return counselor_info_service.serialize(user)


# ---------------------------------------------------------------------------
# 내담자 프로필 API
# ---------------------------------------------------------------------------


@router.get("/clients/me/profile", response_model=ClientProfileResponse)
async def get_client_profile(
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """내담자 프로필 조회 (계정정보 + 프로필정보)"""
    user_id = uuid.UUID(current_user["id"])
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="사용자를 찾을 수 없습니다",
        )
    profile = user.client_profile
    return ClientProfileResponse(
        id=str(user.id),
        email=user.email,
        name=user.name,
        role=user.role,
        phone=user.phone,
        profile_image=user.profile_image or (profile.profile_image_url if profile else None),
        bio=user.bio or (profile.bio if profile else None),
        gender=profile.gender if profile else None,
        birth_date=str(profile.birth_date) if profile and profile.birth_date else None,
        concerns=profile.concerns if profile else [],
        interests=profile.interests if profile else [],
    )


@router.patch("/clients/me/profile", response_model=ClientProfileResponse)
async def update_client_profile(
    req: ClientProfileUpdate,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """내담자 프로필 수정"""
    user_id = uuid.UUID(current_user["id"])
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="사용자를 찾을 수 없습니다",
        )

    name_changed = False
    if req.name is not None:
        if user.name != req.name:
            name_changed = True
        user.name = req.name
    if req.phone is not None:
        user.phone = req.phone
    if req.profile_image is not None:
        user.profile_image = req.profile_image
    if req.bio is not None:
        user.bio = req.bio

    # ClientProfile 업데이트
    profile = db.query(ClientProfile).filter(ClientProfile.user_id == user_id).first()
    if profile is None:
        profile = ClientProfile(user_id=user_id, concerns=[], interests=[])
        db.add(profile)
        db.flush()

    if req.gender is not None:
        profile.gender = req.gender
    if req.birth_date is not None:
        # MB2-AUTH-04: 가입 경로와 동일하게 미래 날짜를 차단한다 (_parse_birth_date 단일 진실).
        profile.birth_date = _parse_birth_date(req.birth_date)
        user.birth_date = profile.birth_date  # SDD-220: 이중 진실 방지
    if req.concerns is not None:
        profile.concerns = req.concerns
    if req.interests is not None:
        profile.interests = req.interests

    db.commit()
    db.refresh(user)

    # 이름 변경 시 실시간 브로드캐스트 (모든 채팅방)
    # MB-ERR-006: 커밋 이후의 best-effort 부수효과 — 실패를 격리해 저장 성공을 유지한다.
    if name_changed:
        await _safe_broadcast_profile_updated(user.id, user.name)

    return await get_client_profile(current_user, db)
