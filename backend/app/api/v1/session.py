"""세션 관리 API"""

import logging
import time
from typing import Annotated, Any
from uuid import UUID

from fastapi.responses import HTMLResponse
from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session as DBSession

from app.api.deps import archive_upload_slot, get_current_user, get_current_user_optional, require_roles
from app.api.v1.onboarding import _parse_date
from app.core import ingest_metrics
from app.core.database import get_db
from app.models.session import Session as SessionModel, SessionParticipant
from app.core.redis import get_redis
from app.schemas.class_scheduling import TransitionConfirmation
from app.schemas.ingest_expected import IngestExpectedResponse
from app.schemas.session import (
    FeatureBatchResponse,
    FeatureSummaryResponse,
    RawSummaryResponse,
    RecordingConsentRequest,
    ReportEmailRequest,
    ReportEmailResponse,
    EnterRequest,
    EnterResponse,
    EnterVerifyRequest,
    EegCollectionConsentRequest,
    EnterVerifyResponse,
    EntryConsentBody,
    EntryConsentState,
    EntryStateResponse,
    InviteEmailListResponse,
    InviteEmailRequest,
    InviteEmailResponse,
    InviteParticipantRequest,
    InviteRemindRequest,
    InviteRemindResponse,
    MemberLiveKitTokenResponse,
    ReportChoiceRequest,
    ReportChoiceSummaryResponse,
    ReportChoiceResponse,
    ResearchConsentRequest,
    ResearchConsentResponse,
    ResearchConsentSummaryResponse,
    WaitlistCancelResponse,
    SessionChatEnabledRequest,
    SessionChatRoomResponse,
    SessionLiveMetricsResponse,
    MarkerRequest,
    SessionCreateRequest,
    SessionDuplicateRequest,
    SessionListResponse,
    SessionResponse,
    SessionTemplateSaveRequest,
    SessionUpdateRequest,
    SpeakingRequest,
    SpeakingStateResponse,
)
from app.schemas.eeg import (
    EEGRollupResponse,
    RawAckRequest,
    RawAckResponse,
    RawPresignRequest,
    RawPresignResponse,
)
from app.schemas import biosignal as biosignal_schema
from app.services import entry_queue
from app.services import (
    biosignal_artifact_service,
    biosignal_manifest_service,
    biosignal_service,
    class_read_service,
    eeg_raw_service,
    eeg_rollup_service,
    recording_consent_service,
    report_email_service,
    research_consent_service,
    session_email_invite_service,
    session_invite_service,
    session_service,
)
from app.services.session_authz import SessionAction, get_session_authorized
from app.schemas.band_device import BandDeviceReportRequest, BandDeviceReportResponse
from app.services import band_device_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/sessions", tags=["sessions"])


# ---------------------------------------------------------------------------
# SDD-246 T05 — v1 REST → T10 어댑터 연결.
# 기능 플래그가 꺼져 있거나 회차가 v2 로 고정되지 않았으면 None 을 돌려 기존 경로를 그대로 탄다(회귀 0).
# v2 회차에서는 구 REST 호출도 apply_command 한 경로(execute_v1)를 거쳐 WS·REST 가 같은 ledger 를 공유한다.
# ---------------------------------------------------------------------------
def _hello_from_header(value: str | None):
    """REST 에는 live:hello 가 없다. v2 를 지원하는 신규 클라이언트는 `X-Live-Protocol: 1,2` 로 능력을 알린다(없으면 구 클라이언트)."""
    from app.services.session_live_legacy import ClientHello

    if not value:
        return None
    try:
        versions = frozenset(int(v) for v in value.split(",") if v.strip())
    except ValueError:
        return None
    return ClientHello(versions, frozenset()) if versions else None


def _v1_via_live(db, session_id: str, op: str, params: dict, current_user, entry_credential=None, live_protocol: str | None = None):
    from app.schemas.session_live_v2 import live_protocol_v2_enabled

    if not live_protocol_v2_enabled():
        return None
    from app.services import class_participation_service as cps
    from app.services.session_live_legacy import PROTOCOL_V2, LegacyError, execute_v1, get_session_protocol

    try:
        sid = UUID(session_id)
    except ValueError:
        return None
    pin = get_session_protocol(db, sid)
    if pin is None or pin.protocol != PROTOCOL_V2:
        return None
    actor = cps.resolve_live_actor(db, sid, current_user["id"] if current_user else None, entry_credential)
    if actor is None:
        return None  # 인증 실패는 기존 경로가 기존 오류 형식으로 거절한다
    try:
        outcome = execute_v1(db, actor, op, sid, params, hello=_hello_from_header(live_protocol))
    except LegacyError as exc:
        # 일정 겹침은 기존 경로만 확인용 지문(409 schedule_conflict)을 줄 수 있다 — 화면이 확인 후 force 로 재요청한다.
        # command 는 거절로 끝나 상태 변화가 없으므로 기존 경로로 넘겨 같은 규칙으로 다시 판정받는다.
        if exc.code == "schedule_conflict":
            db.rollback()
            return None
        from fastapi import HTTPException as _HE

        raise _HE(status_code=exc.status_code, detail=exc.detail)
    try:
        from app.ws import session_live_namespace as ns

        ns.schedule_publish(sid)
    except Exception:  # noqa: BLE001 — 방송은 응답을 막지 않는다(heartbeat self-heal)
        pass
    return outcome


def _pin_new_run(db, session_id) -> None:
    """POST /sessions 직후 v2 고정(플래그 off 면 no-op). 서비스 계층 pin 이 이미 했으면 멱등으로 기존 값을 유지한다."""
    from app.services.session_live_legacy import pin_new_run_if_enabled

    pin_new_run_if_enabled(db, UUID(str(session_id)))
    db.commit()


# 세션 생성·수정·복제·템플릿 저장·새 실행 — client 만 차단한다(platform_admin 은 현행 보존, SDD-211 U4).
SESSION_MANAGE_ROLES = ("counselor", "org_admin", "platform_admin")


@router.get("", response_model=SessionListResponse)
def list_sessions(
    page: int | None = Query(default=None, ge=1),
    # VB-09: limit 상한(le) 미지정 → 초과 limit 대량 반환 차단.
    limit: int | None = Query(default=None, ge=1, le=100),
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    sessions, total = session_service.list_sessions(
        current_user["id"], db, page=page, limit=limit
    )
    return SessionListResponse(sessions=class_read_service.add_parent_fields(db, sessions), total=total)


@router.post("", response_model=SessionResponse, status_code=status.HTTP_201_CREATED)
def create_session(
    payload: SessionCreateRequest,
    current_user: dict = Depends(require_roles(*SESSION_MANAGE_ROLES)),
    db: DBSession = Depends(get_db),
):
    created = session_service.create_session(current_user["id"], payload, db)
    if not getattr(payload, "is_template", False) and created.get("id"):
        _pin_new_run(db, created["id"])  # SDD-246: 플래그 on 이면 새 회차는 v2 로 고정(off 면 no-op)
    return class_read_service.add_parent_fields(db, created)


# ── SDD-209(B5a): 로그인 없는 4자리 코드 입장 ──
# 주의: "/{session_id}" 라우트보다 먼저 선언해야 "enter"가 세션 ID로 해석되지 않는다.
EntryCredential = Annotated[str | None, Header(alias="X-Entry-Credential")]
LiveProtocolHeader = Annotated[str | None, Header(alias="X-Live-Protocol")]


def _client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


@router.post("/enter/verify", response_model=EnterVerifyResponse)
async def verify_entry_code(
    payload: EnterVerifyRequest,
    request: Request,
    db: DBSession = Depends(get_db),
    redis=Depends(get_redis),
):
    """코드 확인만 — 시도 제한 대상. 없는/틀린/종료 코드는 같은 404, 제한 시 같은 429."""
    from fastapi import HTTPException

    from app.services import class_code_attempt_service as attempts, class_code_service

    ip = _client_ip(request)
    await attempts.check_allowed(redis, ip)
    normalized = class_code_service.normalize_class_code(payload.code)
    await attempts.note_code_request(redis, normalized)
    try:
        return await run_in_threadpool(session_service.verify_entry_code, payload.code, db)
    except HTTPException as exc:
        if exc.status_code == 404:
            await attempts.record_failure(redis, ip)
        raise


@router.post("/enter", response_model=EnterResponse)
async def enter_session(
    payload: EnterRequest,
    request: Request,
    current_user: dict | None = Depends(get_current_user_optional),
    x_entry_credential: EntryCredential = None,
    db: DBSession = Depends(get_db),
    redis=Depends(get_redis),
):
    """코드 + 개인정보로 입장 — 로그인·초대 불요(이메일 OTP 없음). 성공 시 입장 자격 발급."""
    from fastapi import HTTPException

    from app.services import class_code_attempt_service as attempts, class_code_service

    ip = _client_ip(request)
    await attempts.check_allowed(redis, ip)
    normalized = class_code_service.normalize_class_code(payload.code)
    await attempts.note_code_request(redis, normalized)
    try:
        return await run_in_threadpool(
            lambda: session_service.enter_session(
                payload.code,
                db,
                user_id=current_user["id"] if current_user else None,
                name=payload.name,
                gender=payload.gender,
                birth_date=_parse_date(payload.birth_date) if payload.birth_date else None,
                email=payload.email,
                entry_credential=x_entry_credential or payload.entry_credential,
                recording_consent=payload.recording_consent,
                recording_notice_version=payload.recording_notice_version,
                eeg_collection_consent=payload.eeg_collection_consent,
                eeg_notice_version=payload.eeg_notice_version,
            )
        )
    except HTTPException as exc:
        if exc.status_code == 404:
            await attempts.record_failure(redis, ip)
        raise


@router.post("/entry/revoke", status_code=status.HTTP_204_NO_CONTENT)
def revoke_entry_credential(
    x_entry_credential: EntryCredential = None,
    db: DBSession = Depends(get_db),
):
    """입장 자격 폐기(로그아웃) — 이 자격으로 발급된 모든 토큰이 무효가 된다."""
    session_service.revoke_entry_credential(x_entry_credential, db)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ── SDD-095: 클래스 템플릿 (설정 저장본) ──
# 주의: "/{session_id}" 라우트보다 먼저 선언해야 "templates"가 세션 ID로 해석되지 않는다.


@router.get("/templates", response_model=SessionListResponse)
def list_session_templates(
    page: int | None = Query(default=None, ge=1),
    # VB-09: limit 상한(le) 미지정 → 초과 limit 대량 반환 차단.
    limit: int | None = Query(default=None, ge=1, le=100),
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """내 클래스 템플릿 목록 — 생성 폼의 '내 템플릿에서 시작' 드롭다운용."""
    templates, total = session_service.list_templates(
        current_user["id"], db, page=page, limit=limit
    )
    return SessionListResponse(sessions=templates, total=total)


@router.get("/{session_id}", response_model=SessionResponse)
def get_session(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    return class_read_service.add_parent_fields(db, session_service.get_session(session_id, current_user["id"], db))


@router.put("/{session_id}", response_model=SessionResponse)
def update_session(
    session_id: str,
    payload: SessionUpdateRequest,
    current_user: dict = Depends(require_roles(*SESSION_MANAGE_ROLES)),
    db: DBSession = Depends(get_db),
):
    return class_read_service.add_parent_fields(db, session_service.update_session(session_id, current_user["id"], payload, db))


@router.delete("/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_session(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    session_service.delete_session(session_id, current_user["id"], db)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ── 클래스 실시간 채팅 (세션 채팅방 · on/off) ──
# 주의: 아래 상태전이 라우트(POST /{session_id}/{action})보다 먼저 선언해야
# "chat-enabled"가 action 으로 해석되지 않는다.


@router.get("/{session_id}/chat-room", response_model=SessionChatRoomResponse)
def get_session_chat_room(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """세션 채팅방 조회 — host 또는 참여자. 프론트는 room_id 로 /chat WS 에 연결한다."""
    return session_service.get_session_chat_room(session_id, current_user["id"], db)


@router.post("/{session_id}/chat-enabled", response_model=SessionChatRoomResponse)
def set_session_chat_enabled(
    session_id: str,
    payload: SessionChatEnabledRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
    x_live_protocol: LiveProtocolHeader = None,
):
    """클래스 실시간 채팅 켜기/끄기 — host(상담사) 전용. 참여자 호출은 403."""
    outcome = _v1_via_live(db, session_id, "chat_enabled", {"enabled": payload.enabled}, current_user, live_protocol=x_live_protocol)
    if outcome is not None:
        return session_service.get_session_chat_room(session_id, current_user["id"], db)
    return session_service.set_chat_enabled(
        session_id, current_user["id"], payload.enabled, db
    )


def _completed_end_response(db, session_id: str, current_user) -> dict | None:
    """SDD-329 A: 이미 종료(completed)된 회차의 end 재호출은 잠금 없이 현재 상태를 그대로 응답한다.

    권한은 기존 전이와 같은 정책으로 먼저 확인한다(권한 완화 없음). 종료 전이거나 조회 불가면 None(기존 경로).
    """
    from app.services.session_authz import SessionAction, get_session_authorized

    s = get_session_authorized(db, session_id, current_user["id"], SessionAction.SESSION_TRANSITION)
    if s.status != "completed":
        return None
    return class_read_service.add_parent_fields(db, session_service.get_session(session_id, current_user["id"], db))


def _is_lock_unavailable(exc: BaseException) -> bool:
    """lock_timeout(LockNotAvailable, 55P03)·교착·직렬화 실패 같은 일시 경합인지."""
    from sqlalchemy.exc import DBAPIError

    cur: BaseException | None = exc
    while cur is not None:
        if type(cur).__name__ in ("LockNotAvailable", "DeadlockDetected", "SerializationFailure"):
            return True
        if isinstance(cur, DBAPIError) and getattr(getattr(cur, "orig", None), "pgcode", None) in ("55P03", "40P01", "40001"):
            return True
        orig = getattr(cur, "orig", None)
        if orig is not None and type(orig).__name__ in ("LockNotAvailable", "DeadlockDetected", "SerializationFailure"):
            return True
        cur = cur.__cause__ or cur.__context__
    return False


def _make_transition_endpoint(action: str):
    def endpoint(
        session_id: str,
        payload: TransitionConfirmation | None = None,
        current_user: dict = Depends(get_current_user),
        db: DBSession = Depends(get_db),
        x_live_protocol: LiveProtocolHeader = None,
    ):
        # SDD-329 A: 종료 재호출(응답 유실 재시도·동시 2회)은 이미 completed 면 잠금 없이 200 으로 끝낸다.
        if action == "end":
            done = _completed_end_response(db, session_id, current_user)
            if done is not None:
                return done
        try:
            return _run_transition(db, session_id, action, payload, current_user, x_live_protocol)
        except Exception as exc:  # noqa: BLE001 — 종료 경합의 일시 잠금 실패만 상태 재조회로 흡수한다
            lost_race = isinstance(exc, HTTPException) and exc.status_code == 409  # 동시 종료의 CAS 패자
            if action != "end" or not (lost_race or _is_lock_unavailable(exc)):
                raise
            logger.warning("[session-end] 잠금 경합 — 상태 재조회 session=%s", session_id, exc_info=True)
            for attempt in range(4):  # 승자의 커밋이 보일 때까지 짧게 재조회(최대 ~0.6초)
                db.rollback()
                done = _completed_end_response(db, session_id, current_user)
                if done is not None:
                    return done
                time.sleep(0.2)
            raise

    return endpoint


def _run_transition(db, session_id: str, action: str, payload, current_user, x_live_protocol):
    # SDD-246: v2 회차의 전이는 live command 한 경로로 처리하고 응답만 기존 직렬화로 돌려준다.
    # 겹침 확인 후 재요청(force+지문)도 같은 경로로 보내야 회원 화면이 outbox event 로 시작을 받는다.
    params = {"action": action, **(payload.model_dump() if payload else {})}
    if _v1_via_live(db, session_id, "transition", params, current_user, live_protocol=x_live_protocol) is not None:
        return class_read_service.add_parent_fields(db, session_service.get_session(session_id, current_user["id"], db))
    return class_read_service.add_parent_fields(
        db, session_service.transition_status(session_id, current_user["id"], action, db, **(payload.model_dump() if payload else {}))
    )


# SDD-088: "open"(클래스 오픈) 액션 추가 — ready/scheduled → open
for _action in ("open", "start", "end", "cancel"):
    router.add_api_route(
        f"/{{session_id}}/{_action}",
        _make_transition_endpoint(_action),
        methods=["POST"],
        response_model=SessionResponse,
        name=f"session_{_action}",
    )


@router.post("/{session_id}/new-run", response_model=SessionResponse)
def start_new_run(
    session_id: str,
    current_user: dict = Depends(require_roles(*SESSION_MANAGE_ROLES)),
    db: DBSession = Depends(get_db),
):
    """SDD-028: 같은 수업 정의를 "새 실행(명시적)"으로 열어 새 run_id 를 발급한다.

    completed·cancelled 세션은 즉시 재시작할 수 없다(400). host 상담사 전용.
    """
    return class_read_service.add_parent_fields(db, session_service.start_new_run(session_id, current_user["id"], db))


# ── SDD-095: 클래스 복제 · 템플릿 저장 ──


@router.post(
    "/{session_id}/duplicate",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
)
def duplicate_session(
    session_id: str,
    payload: SessionDuplicateRequest | None = None,
    current_user: dict = Depends(require_roles(*SESSION_MANAGE_ROLES)),
    db: DBSession = Depends(get_db),
):
    """클래스 복제 — 유형 설정만 복사해 새 클래스(참여코드/룸/회차 신규)를 만든다.

    원본이 템플릿이어도 결과물은 항상 실제 클래스다. host 상담사 전용.
    """
    body = payload or SessionDuplicateRequest()
    return class_read_service.add_parent_fields(
        db,
        session_service.duplicate_session(
            session_id,
            current_user["id"],
            db,
            scheduled_at=body.scheduled_at,
            title=body.title,
            force=body.force,
        ),
    )


@router.post(
    "/{session_id}/save-as-template",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
)
def save_session_as_template(
    session_id: str,
    payload: SessionTemplateSaveRequest | None = None,
    current_user: dict = Depends(require_roles(*SESSION_MANAGE_ROLES)),
    db: DBSession = Depends(get_db),
):
    """현재 클래스의 유형 설정을 재사용 가능한 템플릿(is_template=True)으로 저장한다."""
    return session_service.save_as_template(
        session_id,
        current_user["id"],
        db,
        title=payload.title if payload else None,
    )


@router.post("/{session_id}/invite", response_model=SessionResponse)
def invite_participant(
    session_id: str,
    payload: InviteParticipantRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    return class_read_service.add_parent_fields(
        db, session_service.invite_participant(session_id, current_user["id"], payload.user_id, db)
    )


@router.post("/{session_id}/invite/remind", response_model=InviteRemindResponse)
def remind_invitees(
    session_id: str,
    payload: InviteRemindRequest | None = None,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B7): 초대 재발송 — 호스트 전용, 쿨다운, 대상별 실제 요청 결과(전달·수신 확정 아님)."""
    return session_invite_service.remind_invitees(
        session_id,
        current_user["id"],
        payload.participant_ids if payload else None,
        db,
    )


@router.post("/{session_id}/invite/email", response_model=InviteEmailResponse)
def invite_by_email(
    session_id: str,
    payload: InviteEmailRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B14): 비회원 이메일 초대 — 호스트 전용. 등록 결과와 발송 요청 결과를 분리해 돌려준다(전달 확인 아님)."""
    return session_email_invite_service.invite_by_email(session_id, current_user["id"], payload.emails, db)


@router.get("/{session_id}/invite/email", response_model=InviteEmailListResponse)
def list_email_invites(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B14): 이메일 초대 현황(요청 상태·적체 여부) — 호스트 전용."""
    return session_email_invite_service.list_email_invites(session_id, current_user["id"], db)


@router.delete("/{session_id}/participants/{user_id}", response_model=SessionResponse)
def remove_participant(
    session_id: str,
    user_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    return class_read_service.add_parent_fields(
        db, session_service.remove_participant(session_id, current_user["id"], user_id, db)
    )


# SDD-094: 발언권 관리 — 회원/게스트 손들기
@router.post(
    "/{session_id}/participants/{participant_id}/raise-hand",
    response_model=SpeakingStateResponse,
)
def raise_hand(
    session_id: str,
    participant_id: str,
    x_entry_credential: EntryCredential = None,
    x_live_protocol: LiveProtocolHeader = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """참여자 손들기 — raise_hand=True 로 표시.

    로그인 회원은 본인 참여자만, 비회원은 입장 자격(X-Entry-Credential)이 필요하다.
    """
    outcome = _v1_via_live(db, session_id, "raise_hand", {"participant_id": participant_id}, current_user, x_entry_credential, x_live_protocol)
    if outcome is not None:
        return outcome.body
    return session_service.raise_hand(
        session_id,
        participant_id,
        db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.post(
    "/{session_id}/participants/{participant_id}/lower-hand",
    response_model=SpeakingStateResponse,
)
def lower_hand(
    session_id: str,
    participant_id: str,
    x_entry_credential: EntryCredential = None,
    x_live_protocol: LiveProtocolHeader = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """손 내리기 — raise_hand=False. 본인(로그인/입장 자격) 또는 진행자(set_speaking 과 같은 인가). 멱등.

    응답 lowered_by: self|host. 타인·비진행자는 403.
    """
    outcome = _v1_via_live(db, session_id, "lower_hand", {"participant_id": participant_id}, current_user, x_entry_credential, x_live_protocol)
    if outcome is not None:
        return outcome.body
    return session_service.lower_hand(
        session_id,
        participant_id,
        db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.get("/{session_id}/entry-state", response_model=EntryStateResponse)
def get_entry_state(
    session_id: str,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """참여자 본인 상태 — 입장 자격(X-Entry-Credential) 또는 로그인 회원만. 코드/식별자 단독은 401."""
    return session_service.get_entry_state(
        session_id,
        db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.post("/{session_id}/entry/livekit-token", response_model=MemberLiveKitTokenResponse)
def get_participant_livekit_token(
    session_id: str,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """참여자 구독/송신 LiveKit 토큰 — 입장 자격 또는 로그인 회원만(대기열·타인 403, 자격 없음 401).

    can_publish 는 온라인 + (1:1 또는 그룹≤20 & 발언권)일 때만 True. 호스트 토큰과 분리된 경로다.
    """
    return session_service.participant_livekit_token(
        session_id,
        db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


# SDD-319: enter_slot 은 데코레이터 의존성이라 get_current_user/get_db 보다 먼저 평가된다 — 대기 중 DB 연결 0
@router.post("/{session_id}/enter", response_model=EnterResponse, dependencies=[Depends(entry_queue.enter_slot)])
def enter_invited_session(
    session_id: str,
    body: EntryConsentBody | None = None,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """초대받은 로그인 회원의 편의 입장 — 초대 행이 있을 때만(없으면 403 + 코드 입장 안내).

    SDD-220(F1): 회차 녹음·녹화 동의(body.recording_consent)가 저장돼야 입장 자격이 나간다.
    """
    consents = body or EntryConsentBody()
    return session_service.enter_session_as_invited(
        session_id,
        current_user["id"],
        db,
        recording_consent=consents.recording_consent,
        recording_notice_version=consents.recording_notice_version,
        eeg_collection_consent=consents.eeg_collection_consent,
        eeg_notice_version=consents.eeg_notice_version,
    )


@router.get("/{session_id}/entry/consents", response_model=EntryConsentState)
def get_entry_consents(
    session_id: str,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-220: 본인 회차 동의 상태(녹음·녹화 필수 / 뇌파 수집 선택)."""
    return recording_consent_service.get_entry_consents(
        session_id, db, entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.put("/{session_id}/entry/recording-consent", response_model=EntryConsentState)
def put_recording_consent(
    session_id: str,
    payload: RecordingConsentRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-220(F1): 입장 후 재접속·구 참여자의 회차 녹음·녹화 동의 저장. 거부(false)는 기록만 하며 LiveKit 토큰은 나가지 않는다."""
    return recording_consent_service.set_recording_consent(
        session_id, payload.consented, payload.notice_version, db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.put("/{session_id}/entry/eeg-consent", response_model=EntryConsentState)
def put_eeg_collection_consent(
    session_id: str,
    payload: EegCollectionConsentRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-220: 밴드 연결 전 뇌파 수집 선택. 리포트 반영/연구 선택과 별개로 저장한다."""
    return recording_consent_service.set_eeg_collection_consent(
        session_id, payload.consented, payload.notice_version, db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.put("/{session_id}/entry/band-device", response_model=BandDeviceReportResponse)
def put_band_device(
    session_id: str,
    payload: BandDeviceReportRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-326: 연결한 LINK BAND 시리얼(+펌웨어) 보고 — 본인 참가자만, 멱등. 구 클라이언트는 호출하지 않는다."""
    return band_device_service.report_band_device(
        session_id, payload, db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.get("/{session_id}/research-consent", response_model=ResearchConsentResponse)
def get_research_consent(
    session_id: str,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B11): 내 연구 동의 상태 — 본인(입장 자격/로그인)만. 기록이 없으면 미동의."""
    return research_consent_service.get_own_consent(
        session_id,
        db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.put("/{session_id}/research-consent", response_model=ResearchConsentResponse)
def set_research_consent(
    session_id: str,
    payload: ResearchConsentRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B11): 연구 목적 데이터 활용 동의 — 본인만, 종료·취소 409, 멱등, 종료 전 변경 가능.

    동의 여부는 입장·업로드·리포트 생성의 게이트가 아니다. 철회(종료 후)는 플랫폼 관리자 경로만.
    """
    return research_consent_service.set_own_consent(
        session_id,
        payload.consented,
        db,
        notice_version=payload.notice_version,
        participant_id=payload.participant_id,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.get("/{session_id}/report-choice/summary", response_model=ReportChoiceSummaryResponse)
def report_choice_summary(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B9): 상담사용 익명 집계 — 리포트 제외 인원 수만(개별 선택 비노출). 호스트 전용, 녹음 시작을 막지 않음."""
    return session_service.report_choice_summary(session_id, current_user["id"], db)


@router.get("/{session_id}/research-consent/summary", response_model=ResearchConsentSummaryResponse)
def research_consent_summary(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """상담사용 익명 집계 — 연구 동의 인원 수만(개별 상태·가명 ID 비노출). 호스트 전용."""
    return research_consent_service.anonymous_summary(session_id, current_user["id"], db)


@router.post("/{session_id}/waitlist/cancel", response_model=WaitlistCancelResponse)
def cancel_waitlist(
    session_id: str,
    x_entry_credential: EntryCredential = None,
    x_live_protocol: LiveProtocolHeader = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B6): 대기 취소 — 본인만(입장 자격/로그인), 멱등, 행 삭제 없음.

    활성 참가자·종료 클래스는 409. 취소자는 자동 승격·토큰·상태 접근에서 제외되고 재대기는 대기열 끝 순번이다.
    """
    outcome = _v1_via_live(db, session_id, "waitlist_cancel", {}, current_user, x_entry_credential, x_live_protocol)
    if outcome is not None:
        return outcome.body
    return session_service.cancel_waitlist(
        session_id,
        db,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


@router.put("/{session_id}/report-choice", response_model=ReportChoiceResponse)
def set_report_choice(
    session_id: str,
    payload: ReportChoiceRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-209(B2): 리포트 반영 선택 — 본인 참여자만, 종료·취소 409, 멱등."""
    return session_service.set_report_choice(
        session_id,
        payload.participant_id,
        payload.report_included,
        db,
        notice_acknowledged=payload.notice_acknowledged,
        notice_version=payload.notice_version,
        entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
    )


# SDD-094: 발언권 관리 — 상담사 부여/해제
@router.post(
    "/{session_id}/participants/{participant_id}/speaking",
    response_model=SpeakingStateResponse,
)
def set_speaking(
    session_id: str,
    participant_id: str,
    payload: SpeakingRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
    x_live_protocol: LiveProtocolHeader = None,
):
    """상담사 발언권 부여/해제 — speaking=granted. 호스트(상담사) 전용.

    부여 시 손들기(raise_hand)는 자동 해제된다.
    """
    outcome = _v1_via_live(db, session_id, "set_speaking", {"participant_id": participant_id, "granted": payload.granted}, current_user, live_protocol=x_live_protocol)
    if outcome is not None:
        return outcome.body
    return session_service.set_speaking(
        session_id, current_user["id"], participant_id, payload.granted, db
    )


@router.post("/{session_id}/markers")
def add_marker(
    session_id: str,
    payload: MarkerRequest,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    return session_service.add_marker(
        session_id, current_user["id"], payload.timestamp_sec, payload.note, db
    )


@router.post("/{session_id}/features/batch", response_model=FeatureBatchResponse, response_model_exclude_none=True)
def ingest_features_batch(
    session_id: str,
    payload: dict = Body(...),
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-260 S1: feature 정본 저장(REST 배치, ≤300창). 소켓 live:metric 은 저장하지 않는다. 계약: contract.md §1."""
    from app.schemas.session_live_ingest import parse_feature_batch
    from app.schemas.session_live_v2 import WireError
    from app.services import live_ingest_service

    sid = UUID(session_id) if _is_uuid_str(session_id) else None
    if sid is None:
        raise _HTTPException(status_code=400, detail="잘못된 ID 형식입니다")
    if db.get(SessionModel, sid) is None:
        raise _HTTPException(status_code=404, detail="세션을 찾을 수 없습니다")
    raw_pid = payload.get("participant_id") if isinstance(payload, dict) else None
    # 인증·소유 확정이 본문 검증보다 먼저다(미인증 401/타인 403 이 422 에 가려지지 않게)
    participant = session_service.resolve_upload_participant(
        sid, raw_pid if isinstance(raw_pid, str) else None, current_user["id"] if current_user else None, db,
        entry_credential=x_entry_credential, allow_completed=True,
    )
    try:
        _, windows = parse_feature_batch(payload)
    except WireError as exc:
        detail: dict[str, Any] = {"code": exc.code}
        if exc.field:
            detail["field"] = exc.field
        raise _HTTPException(status_code=422, detail=detail)
    t0 = time.perf_counter()
    try:
        results = live_ingest_service.store_batch(db, participant, sid, windows)
    except Exception:
        ingest_metrics.record_error()
        raise
    elapsed_ms = (time.perf_counter() - t0) * 1000
    counts = {k: sum(1 for r in results if r["status"] == k) for k in ("accepted", "duplicate", "rejected")}
    ingest_metrics.record_batch(results, elapsed_ms)
    logger.info("[ingest-batch] session=%s participant=%s windows=%d accepted=%d duplicate=%d rejected=%d ms=%.0f codes=%s",
                sid, participant.id, len(results), counts["accepted"], counts["duplicate"], counts["rejected"], elapsed_ms,
                sorted({r["code"] for r in results if r.get("code")}))
    from app.services import ingest_signal_log  # SDD-285 S3: stream 없는 참가자의 업로드 경고(60초 억제)

    ingest_signal_log.warn_if_no_stream(db, sid, participant.id, "features-batch")
    return {"session_id": str(sid), "participant_id": str(participant.id), "results": results, "counts": counts}


@router.put("/{session_id}/ingest-expected", response_model=IngestExpectedResponse)
def put_ingest_expected(
    session_id: str,
    payload: dict = Body(...),
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-264: 폰이 만든 총량(기대량) 보고. 필드별 단조·멱등. 계약: sdd-264 contract.md §1."""
    from app.services import ingest_expected_service

    sid = UUID(session_id) if _is_uuid_str(session_id) else None
    if sid is None:
        raise _HTTPException(status_code=400, detail="잘못된 ID 형식입니다")
    if db.get(SessionModel, sid) is None:
        raise _HTTPException(status_code=404, detail="세션을 찾을 수 없습니다")
    raw_pid = payload.get("participant_id") if isinstance(payload, dict) else None
    # 인증·소유 확정이 본문 검증보다 먼저다(미인증 401/타인 403 이 422 에 가려지지 않게)
    participant = session_service.resolve_upload_participant(
        sid, raw_pid if isinstance(raw_pid, str) else None, current_user["id"] if current_user else None, db,
        entry_credential=x_entry_credential, allow_completed=True,
    )
    report = ingest_expected_service.parse_report(payload)
    return ingest_expected_service.report_expected(db, sid, participant.id, report)


def _is_uuid_str(value: str) -> bool:
    try:
        UUID(str(value))
        return True
    except (TypeError, ValueError):
        return False


def _summary_target(session_id: str, participant_id: str | None, x_entry_credential, current_user, db) -> tuple[UUID, UUID]:
    """summary 조회 대상 확정: 본인(JWT·입장 자격) 또는 세션 호스트(participant_id 필수). 타인 403."""
    if not _is_uuid_str(session_id):
        raise _HTTPException(status_code=400, detail="잘못된 ID 형식입니다")
    sid = UUID(session_id)
    sess = db.get(SessionModel, sid)
    if sess is None:
        raise _HTTPException(status_code=404, detail="세션을 찾을 수 없습니다")
    if participant_id is not None and not _is_uuid_str(participant_id):
        raise _HTTPException(status_code=422, detail={"code": "invalid_message", "field": "participant_id"})
    if current_user is not None and str(sess.host_id) == str(current_user["id"]):
        if participant_id is None:
            raise _HTTPException(status_code=422, detail={"code": "invalid_message", "field": "participant_id"})
        target = db.get(SessionParticipant, UUID(participant_id))
        if target is None or target.session_id != sid:
            raise _HTTPException(status_code=404, detail="참가자를 찾을 수 없습니다")
        return sid, target.id
    me = session_service.resolve_participant_actor(
        sid, db, entry_credential=x_entry_credential,
        current_user_id=current_user["id"] if current_user else None,
        participant_id=participant_id, allow_completed=True,
    )
    return sid, me.id


@router.get("/{session_id}/features/summary", response_model=FeatureSummaryResponse)
def get_features_summary(
    session_id: str,
    participant_id: str | None = Query(None),
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-260 S2: 서버 저장 현황(종료 대조). 본인·호스트만. 계약: contract.md §2."""
    from app.services import live_ingest_service

    sid, pid = _summary_target(session_id, participant_id, x_entry_credential, current_user, db)
    return live_ingest_service.feature_summary(db, sid, pid)


@router.get("/{session_id}/eeg-rollup", response_model=EEGRollupResponse)
def get_eeg_rollup(
    session_id: str,
    participant_id: str | None = None,
    # VB-14: resolution/버킷 범위를 FastAPI 레벨에서 검증한다(서비스의 부분 가드 의존 제거).
    resolution: int = Query(60, ge=1, le=3600),
    start_bucket: int | None = Query(None, ge=0),
    end_bucket: int | None = Query(None, ge=0),
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """SDD-027: 60초 롤업 조회 — host 상담사 전용.

    EEGFeatureWindow(1초 원천) 온디맨드 집계(valid_count/coverage/유효샘플 가중평균).
    SDD-028: start_bucket/end_bucket(batch key)로 필요한 버킷 구간만 조회할 수 있다.
    """
    get_session_authorized(db, session_id, current_user["id"], SessionAction.EEG_ROLLUP_READ)
    return eeg_rollup_service.compute_rollup(
        session_id,
        db,
        participant_id=participant_id,
        resolution_sec=resolution,
        start_bucket=start_bucket,
        end_bucket=end_bucket,
    )


@router.post("/{session_id}/eeg-raw/presign", response_model=RawPresignResponse)
def presign_eeg_raw(
    session_id: str,
    payload: RawPresignRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-027: raw EEG 청크 presigned PUT URL 발급 + manifest 생성.

    비회원은 입장 자격(X-Entry-Credential)으로, 로그인 참가자는 인증 토큰으로 소유 검증
    (자격 없음 401 · 비참가자/타인 403).
    """
    return eeg_raw_service.presign_upload(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.post("/{session_id}/eeg-raw/ack", response_model=RawAckResponse)
def ack_eeg_raw(
    session_id: str,
    payload: RawAckRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-027: raw EEG 청크 업로드 완료 확인(ack) — EEGRecord.file_count 갱신."""
    return eeg_raw_service.ack_upload(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.get("/{session_id}/biosignal-raw/summary", response_model=RawSummaryResponse)
def get_biosignal_raw_summary(
    session_id: str,
    participant_id: str | None = Query(None),
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-260: 원시 업로드 현황(종료 후 대조). 본인·호스트만, 슬롯 비적용. 계약: contract.md §3."""
    sid, pid = _summary_target(session_id, participant_id, x_entry_credential, current_user, db)
    return biosignal_service.raw_summary(db, sid, pid)


@router.post("/{session_id}/biosignal-raw/presign", response_model=biosignal_schema.PresignResponse, dependencies=[Depends(archive_upload_slot)])
def presign_biosignal_raw(
    session_id: str,
    payload: biosignal_schema.PresignRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-244: EEG/PPG/ACC raw v2 청크 presign(내용 주소 key, SHA-256 서명 헤더 바인딩)."""
    return biosignal_service.presign_raw(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.post("/{session_id}/biosignal-raw/ack", response_model=biosignal_schema.AckResponse, dependencies=[Depends(archive_upload_slot)])
def ack_biosignal_raw(
    session_id: str,
    payload: biosignal_schema.AckRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-244: raw v2 검증 ACK — 저장소 존재·크기·SHA-256 확인 항목만 uploaded."""
    t0 = time.perf_counter()
    resp = biosignal_service.ack_raw(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )
    # SDD-285 S3: 신호 로그(동작 변경 없음). 응답 형태(모델/딕셔너리)와 무관하게 건수를 읽는다.
    from app.services import ingest_signal_log

    ingest_signal_log.log_raw_ack(db, session_id, payload.participant_id, resp, chunks=len(payload.chunks),
                                  ms=(time.perf_counter() - t0) * 1000)
    return resp


@router.post("/{session_id}/biosignal-artifacts/presign", response_model=biosignal_schema.ArtifactPresignResponse, dependencies=[Depends(archive_upload_slot)])
def presign_biosignal_artifacts(
    session_id: str,
    payload: biosignal_schema.ArtifactPresignRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-244: feature/raw_derived/indices/normalization/algorithm 객체 presign."""
    return biosignal_artifact_service.presign(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.post("/{session_id}/biosignal-artifacts/ack", response_model=biosignal_schema.ArtifactAckResponse, dependencies=[Depends(archive_upload_slot)])
def ack_biosignal_artifacts(
    session_id: str,
    payload: biosignal_schema.ArtifactAckRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-244: 산출물 검증 ACK(indices/normalization 은 검색 원장 색인 포함)."""
    return biosignal_artifact_service.ack(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.post("/{session_id}/biosignal-events", response_model=biosignal_schema.EventsResponse)
def post_biosignal_events(
    session_id: str,
    payload: biosignal_schema.EventsRequest,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-244: gap 이벤트·close intent 멱등 수신 → 원장 대조 후 manifest revision 판정."""
    return biosignal_manifest_service.record_events(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.post("/{session_id}/native-stage", response_model=biosignal_schema.NativeStageResponse)
def post_native_stage(
    session_id: str,
    payload: biosignal_schema.NativeStageReport,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-347: 앱 측정 시작 단계 보고(시작 시도·스트림 확정·첫 패킷·입장 전 점검). 구조화 로그만 남긴다."""
    return biosignal_service.record_native_stage(
        session_id, payload, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.get("/{session_id}/biosignal-manifest", response_model=biosignal_schema.ManifestResponse)
def get_biosignal_manifest(
    session_id: str,
    participant_id: UUID | None = None,
    revision: int | None = Query(None, ge=1),
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-244: 본인 회차 manifest 의 최신(또는 지정) revision. 공개 alias DTO."""
    return biosignal_manifest_service.manifest_response(
        session_id, participant_id, revision, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.get("/{session_id}/biosignal-capabilities", response_model=biosignal_schema.CapabilityResponse)
def get_biosignal_capabilities(
    session_id: str,
    participant_id: UUID | None = None,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """SDD-244: 클라이언트 v2 수집 가능 여부·신호별 업로드/연구 동의 상태."""
    return biosignal_service.capabilities(
        session_id, participant_id, db,
        current_user_id=current_user["id"] if current_user else None,
        entry_credential=x_entry_credential,
    )


@router.get("/{session_id}/live-metrics", response_model=SessionLiveMetricsResponse)
def get_live_metrics(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """호스트 전용 실시간 참가자 모니터링 데이터 (뇌파 값은 Phase 2 placeholder)."""
    return session_service.get_live_metrics(session_id, current_user["id"], db)


# ── LiveKit WebRTC ──────────────────────────────────────────────

@router.post("/{session_id}/livekit-token")
def get_livekit_token(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """LiveKit 접근 토큰 발급 — host 전용 (SEC-LIVEKIT-PUBLISH-BYPASS).

    일반 참여자(대기열 포함)에게 can_publish=True 토큰이 발급되면 SDD-094 발언권
    게이트(speaking)를 우회해 발언할 수 있다. 참여자용 구독 토큰은
    entry/livekit-token(_compute_can_publish 적용) 경로로만 발급한다.
    """
    from fastapi import HTTPException
    s = get_session_authorized(db, session_id, current_user["id"], SessionAction.LIVEKIT_TOKEN_ISSUE)
    if not s.webrtc_room_id:
        raise HTTPException(status_code=400, detail="WebRTC 룸이 아직 생성되지 않았습니다")
    token = session_service.generate_livekit_token(
        room_name=str(s.webrtc_room_id),
        participant_name=current_user.get("name", "익명"),
        participant_id=current_user["id"],
    )
    return {"livekit_token": token, "webrtc_room_id": str(s.webrtc_room_id)}


@router.post("/{session_id}/join")
def join_session(
    session_id: str,
    current_user: dict = Depends(get_current_user),
    db: DBSession = Depends(get_db),
):
    """세션 입장 처리 — 상태 전이 + LiveKit 토큰 발급"""
    return session_service.join_session(
        session_id=session_id,
        user_id=current_user["id"],
        user_name=current_user.get("name", "익명"),
        db=db,
    )


# SDD-029: 게스트 리포트 메일 요청 및 만료 링크 열람


@router.post("/{session_id}/report-email", response_model=ReportEmailResponse, status_code=202)
def request_report_email(
    session_id: UUID, payload: ReportEmailRequest,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    return report_email_service.request_report_email(
        session_id, payload, db, current_user["id"] if current_user else None,
    )


@router.get("/{session_id}/report-email/view", response_class=HTMLResponse)
def view_report_email(session_id: UUID, token: str, db: DBSession = Depends(get_db)):
    return HTMLResponse(report_email_service.view_report_email(session_id, token, db),
                        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
                                 "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"})


# ===========================================================================
# SDD-246 T05 — v2 REST 폴백 (DEGRADED 상태머신): WS 와 같은 command service / 같은 snapshot 을 쓴다.
# 기능 플래그 live_protocol_v2 가 꺼져 있으면 404(존재하지 않는 경로처럼) — 현행 동작과 동일.
# ===========================================================================
from fastapi import HTTPException as _HTTPException  # noqa: E402
from fastapi.responses import JSONResponse as _JSONResponse  # noqa: E402


def _v2_or_404() -> None:
    from app.schemas.session_live_v2 import live_protocol_v2_enabled

    if not live_protocol_v2_enabled():
        raise _HTTPException(status_code=404, detail="Not Found")


def _live_actor(db, session_id, current_user, entry_credential):
    from app.services import class_participation_service as cps

    try:
        sid = UUID(session_id)
    except ValueError:
        raise _HTTPException(status_code=404, detail="세션을 찾을 수 없습니다")
    actor = cps.resolve_live_actor(db, sid, current_user["id"] if current_user else None, entry_credential)
    if actor is None:
        raise _HTTPException(status_code=403 if current_user else 401, detail="접근 권한이 없습니다")
    return sid, actor


@router.get("/{session_id}/live-v2/snapshot", response_model=dict[str, Any])
def live_v2_snapshot(
    session_id: str,
    request_id: str | None = Query(None),
    generation: str = Query("0"),
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """완전 snapshot(WS live:snapshot 과 같은 서비스). Redis 불가 시 503 — 별도 메모리 상태를 돌려주지 않는다."""
    import uuid as _uuid

    from app.schemas.session_live_v2 import is_uuid, parse_u64, WireError
    from app.services import class_participation_service as cps
    from app.services import session_live_outbox as ob
    from app.services.live_redis.client import LiveNotReady, LiveRedisUnavailable
    from app.services.session_live_state import ScopeStale, SnapshotIncomplete

    _v2_or_404()
    sid, actor = _live_actor(db, session_id, current_user, x_entry_credential)
    try:
        gen = parse_u64(generation, "generation")
    except WireError:
        raise _HTTPException(status_code=400, detail="generation 이 올바르지 않습니다")
    try:
        cps.seed_live_state(db, sid)
        from app.models.live_state import LiveSessionEpoch

        auth_rev = int(db.get(LiveSessionEpoch, sid).auth_revision)
        return ob.snapshot_ready(db, cps.get_live_redis(), sid, cps.scope_of(actor, auth_rev),
                                 request_id=_uuid.UUID(request_id) if is_uuid(request_id) else _uuid.uuid4(), connection_generation=gen)
    except LiveRedisUnavailable:
        return _JSONResponse(status_code=503, content={"code": "live_unavailable", "retryable": True})
    except (LiveNotReady, SnapshotIncomplete):
        return _JSONResponse(status_code=503, content={"code": "not_ready", "retryable": True})
    except ScopeStale:
        return _JSONResponse(status_code=409, content={"code": "scope_stale", "retryable": True})


@router.post("/{session_id}/live-v2/commands", response_model=dict[str, Any])
def live_v2_command(
    session_id: str,
    body: dict,
    x_entry_credential: EntryCredential = None,
    current_user: dict | None = Depends(get_current_user_optional),
    db: DBSession = Depends(get_db),
):
    """WS live:command 와 같은 command service(apply_command). 같은 command_id 면 REST/WS 어느 쪽이든 부작용은 한 번이다."""
    from app.schemas import session_live_v2 as w
    from app.services import class_participation_service as cps

    _v2_or_404()
    sid, actor = _live_actor(db, session_id, current_user, x_entry_credential)
    cid = body.get("command_id") if isinstance(body, dict) and isinstance(body.get("command_id"), str) else None
    try:
        cmd = w.parse_command(body)
    except w.WireError as exc:
        return _JSONResponse(status_code=400, content=w.error_ack(cid, exc.code))
    if cmd.session_id != sid:
        return _JSONResponse(status_code=400, content=w.error_ack(cid, "session_mismatch"))
    outcome = cps.run_live_command(db, actor, cmd)
    if cmd.kind != "capture.renew" and outcome.committed and not outcome.degraded:
        try:
            from app.ws import session_live_namespace as ns

            ns.schedule_publish(sid)
        except Exception:  # noqa: BLE001 — 방송은 ACK 를 막지 않는다
            pass
    status_code = 200
    if outcome.ack.get("code") == w.IDEMPOTENCY_CONFLICT_CODE:
        status_code = 409
    elif outcome.degraded and not outcome.committed:
        status_code = 503
    return _JSONResponse(status_code=status_code, content=outcome.ack)
