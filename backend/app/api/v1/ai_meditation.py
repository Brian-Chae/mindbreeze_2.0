"""SDD-338: AI 대화형 맞춤 명상 API — 회원(client) 전용.

플래그(AI_MEDITATION_ENABLED)가 꺼져 있으면 모든 엔드포인트가 404 `AI_MEDITATION_DISABLED`.
남의 세션 id 는 404(존재 숨김). 오류는 `{"detail": {"code", "message"}}`.
"""

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.orm import Session as DBSession

from app.api.deps import require_roles
from app.config import settings
from app.core.database import get_db
from app.schemas.ai_meditation import (
    AiMedSessionResponse,
    ConsentRequest,
    ConsentResponse,
    CreateSessionRequest,
    DeleteResponse,
    FinishRequest,
    HistoryListResponse,
    LiveTokenResponse,
    MessageRequest,
    MessageResponse,
    PlanRequest,
    StatusResponse,
    UtterancesRequest,
    UtterancesResponse,
)
from app.services import ai_meditation_service as svc
from app.services.ai_meditation_service import AiMeditationError

DISABLED_CODE = "AI_MEDITATION_DISABLED"


def require_ai_meditation_enabled() -> None:
    """호출 시점마다 설정을 읽는다(import 시 캐싱 금지)."""
    if settings.ai_meditation_enabled is not True:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": DISABLED_CODE, "message": "제공되지 않는 기능입니다."},
        )


router = APIRouter(
    prefix="/ai-meditation",
    tags=["ai-meditation"],
    dependencies=[Depends(require_ai_meditation_enabled)],
)

_client_only = require_roles("client")


def _raise(exc: AiMeditationError) -> None:
    raise HTTPException(status_code=exc.status_code, detail={"code": exc.code, "message": exc.message})


@router.get("/status", response_model=StatusResponse)
def get_status(current_user: dict = Depends(_client_only), db: DBSession = Depends(get_db)):
    return svc.get_status(db, current_user["id"])


@router.post("/consent", response_model=ConsentResponse)
def post_consent(
    payload: ConsentRequest,
    current_user: dict = Depends(_client_only),
    db: DBSession = Depends(get_db),
):
    if not payload.agree:
        return {"consented": svc.has_consent(db, current_user["id"])}
    return svc.grant_consent(db, current_user["id"])


@router.post("/sessions", response_model=AiMedSessionResponse, status_code=status.HTTP_201_CREATED)
def create_session(
    request: Request,
    payload: CreateSessionRequest,
    current_user: dict = Depends(_client_only),
    db: DBSession = Depends(get_db),
):
    try:
        # 클라이언트 IP 는 지역 추정에만 쓰고 저장·로그하지 않는다(다른 엔드포인트와 같은 방식).
        client_ip = request.client.host if request.client else None
        return svc.serialize_session(svc.create_session(db, current_user["id"], payload.mode, payload.context, client_ip))
    except AiMeditationError as exc:
        _raise(exc)


@router.post("/sessions/{session_id}/live-token", response_model=LiveTokenResponse)
def live_token(session_id: str, current_user: dict = Depends(_client_only), db: DBSession = Depends(get_db)):
    try:
        return svc.issue_live_token(db, current_user["id"], session_id)
    except AiMeditationError as exc:
        _raise(exc)


@router.post("/sessions/{session_id}/utterances", response_model=UtterancesResponse)
def utterances(
    session_id: str,
    payload: UtterancesRequest,
    current_user: dict = Depends(_client_only),
    db: DBSession = Depends(get_db),
):
    try:
        return svc.add_utterances(
            db,
            current_user["id"],
            session_id,
            [i.model_dump() for i in payload.items],
            turn_id=payload.turn_id,
        )
    except AiMeditationError as exc:
        _raise(exc)


@router.post("/sessions/{session_id}/messages", response_model=MessageResponse)
def messages(
    session_id: str,
    payload: MessageRequest,
    current_user: dict = Depends(_client_only),
    db: DBSession = Depends(get_db),
):
    try:
        return svc.send_message(db, current_user["id"], session_id, payload.text)
    except AiMeditationError as exc:
        _raise(exc)


@router.post("/sessions/{session_id}/plan", response_model=AiMedSessionResponse)
def plan(
    session_id: str,
    payload: PlanRequest | None = None,
    current_user: dict = Depends(_client_only),
    db: DBSession = Depends(get_db),
):
    try:
        row = svc.make_plan(
            db,
            current_user["id"],
            session_id,
            payload.minutes if payload else None,
            last_turn_id=payload.last_turn_id if payload else None,
        )
        return svc.serialize_session(row)
    except AiMeditationError as exc:
        _raise(exc)


@router.get("/sessions", response_model=HistoryListResponse)
def list_sessions(
    limit: int = Query(20, ge=1, le=svc.HISTORY_MAX_LIMIT),
    cursor: str | None = Query(None, max_length=80),
    current_user: dict = Depends(_client_only),
    db: DBSession = Depends(get_db),
):
    """SDD-343: 내 명상 기록(완료·재생 가능한 것만, 최신순)."""
    try:
        return svc.list_history(db, current_user["id"], limit, cursor)
    except AiMeditationError as exc:
        _raise(exc)


@router.delete("/sessions/{session_id}", response_model=DeleteResponse)
def delete_session(session_id: str, current_user: dict = Depends(_client_only), db: DBSession = Depends(get_db)):
    """SDD-343: 내 기록 삭제 — 대화·요약·오디오를 모두 지운다."""
    try:
        svc.delete_history_session(db, current_user["id"], session_id)
        return {"deleted": True}
    except AiMeditationError as exc:
        _raise(exc)


@router.get("/sessions/{session_id}", response_model=AiMedSessionResponse)
def get_session(session_id: str, current_user: dict = Depends(_client_only), db: DBSession = Depends(get_db)):
    try:
        return svc.serialize_session(svc.recover_stalled(db, svc.get_owned_session(db, current_user["id"], session_id)))
    except AiMeditationError as exc:
        _raise(exc)


@router.post("/sessions/{session_id}/finish", response_model=AiMedSessionResponse)
def finish(
    session_id: str,
    payload: FinishRequest | None = None,
    current_user: dict = Depends(_client_only),
    db: DBSession = Depends(get_db),
):
    try:
        row = svc.finish(db, current_user["id"], session_id, payload.feeling if payload else None)
        return svc.serialize_session(row)
    except AiMeditationError as exc:
        _raise(exc)
