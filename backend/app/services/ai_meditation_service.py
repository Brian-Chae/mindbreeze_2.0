"""SDD-338: AI 대화형 맞춤 명상 서비스.

- 상태·동의·무료 횟수, 세션 생성, 임시 토큰 발급, 전사 저장 + 위기 감지, 글 대화, 계획 생성.
- 외부 호출은 모두 Gemini REST(httpx). API 키는 헤더 `x-goog-api-key` 로만 보내고 로그·예외에 남기지 않는다
  (예외 문자열에는 URL·키가 섞일 수 있어 `_failure_reason` 의 클래스·상태만 기록한다).
- HTTP 계약(spec §4)상 글 대화 응답과 계획 요약은 요청 안에서 짧게 호출한다. 긴 작업(명상 문장·TTS)은 Celery 태스크.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DBSession

from app.config import settings
from app.models.ai_meditation import AiMeditationSession
from app.models.consent import Consent
from app.services import agent_guard, agent_risk, ai_meditation_context as med_context, ai_meditation_prompts as prompts
from app.services import ai_meditation_length as length
from app.services import ai_meditation_situation as situations
from app.services.agent_llm import LLMUnavailableError, _failure_reason

logger = logging.getLogger(__name__)

CONSENT_TYPE = "ai_meditation"
CONSENT_VERSION = "1.0"

GEMINI_BASE = "https://generativelanguage.googleapis.com"
LIVE_WS_URL = (
    "wss://generativelanguage.googleapis.com/ws/"
    "google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained"
)

MAX_LIVE_TOKENS = 3
MAX_GENERATIONS = 4  # 세션당 생성(길이 변경·재시도 포함) 상한 — TTS 비용 방어
STALL_SECONDS = 300  # 실행 중이던 생성이 이만큼 조용하면 끊긴 것으로 본다
SESSION_TOKEN_TTL_MIN = 8
NEW_SESSION_TTL_MIN = 1
HTTP_TIMEOUT_SEC = 30.0
_RETRYABLE_STATUS = frozenset({429, 500, 502, 503, 504})

STATUS_TALKING = "talking"
STATUS_PREPARING = "preparing"
STATUS_READY = "ready"
STATUS_DONE = "done"
STATUS_STOPPED = "stopped_safety"
STATUS_FAILED = "failed"
STATUS_DELETED = "deleted"  # SDD-343: 본인이 지운 기록 — 내용은 비우고 행만 남겨 무료 횟수 집계를 지킨다

MAX_UTTERANCE_ITEMS = 20
MAX_UTTERANCE_CHARS = 2000

CRISIS_NOTICE = f"지금 많이 힘드시군요. {prompts.CRISIS_LINE}에 바로 연락해 보세요. 언제든 이어서 이야기할 수 있어요."
CHAT_FALLBACK = "조금 더 이야기해 줄래요?"


class AiMeditationError(Exception):
    """API 오류 코드를 라우터가 HTTP 응답으로 바꾼다."""

    def __init__(self, status_code: int, code: str, message: str = "") -> None:
        super().__init__(code)
        self.status_code = status_code
        self.code = code
        self.message = message


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _to_uuid(value: str | uuid.UUID) -> uuid.UUID:
    return value if isinstance(value, uuid.UUID) else uuid.UUID(str(value))


# ---------------------------------------------------------------------------
# 상태 · 동의 · 무료 횟수
# ---------------------------------------------------------------------------


def has_consent(db: DBSession, user_id: str | uuid.UUID) -> bool:
    return (
        db.query(Consent.id)
        .filter(
            Consent.user_id == _to_uuid(user_id),
            Consent.type == CONSENT_TYPE,
            Consent.version == CONSENT_VERSION,
            Consent.agreed.is_(True),
        )
        .first()
        is not None
    )


def _used_count(db: DBSession, user_id: uuid.UUID) -> int:
    return (
        db.query(func.count(AiMeditationSession.id))
        .filter(AiMeditationSession.user_id == user_id)
        .scalar()
        or 0
    )


def get_status(db: DBSession, user_id: str | uuid.UUID) -> dict:
    uid = _to_uuid(user_id)
    total = max(0, int(settings.ai_meditation_free_sessions))
    used = _used_count(db, uid)
    return {
        "consented": has_consent(db, uid),
        "free_total": total,
        "free_used": used,
        "free_left": max(0, total - used),
    }


def grant_consent(db: DBSession, user_id: str | uuid.UUID) -> dict:
    """동의 1회 기록 — 이미 있으면 그대로 둔다(멱등)."""
    uid = _to_uuid(user_id)
    existing = (
        db.query(Consent)
        .filter(
            Consent.user_id == uid,
            Consent.type == CONSENT_TYPE,
            Consent.version == CONSENT_VERSION,
        )
        .first()
    )
    if existing is None:
        try:
            with db.begin_nested():
                db.add(Consent(user_id=uid, type=CONSENT_TYPE, version=CONSENT_VERSION, agreed=True))
            db.commit()
        except IntegrityError:
            db.rollback()
    elif not existing.agreed:
        existing.agreed = True
        db.commit()
    return {"consented": True}


# ---------------------------------------------------------------------------
# 세션
# ---------------------------------------------------------------------------


def get_owned_session(db: DBSession, user_id: str | uuid.UUID, session_id: str) -> AiMeditationSession:
    """내 세션만 반환 — 없거나 남의 것이면 404(존재 숨김)."""
    try:
        sid = _to_uuid(session_id)
    except (ValueError, AttributeError):
        raise AiMeditationError(404, "AI_MED_SESSION_NOT_FOUND", "세션을 찾을 수 없습니다.")
    row = (
        db.query(AiMeditationSession)
        .filter(AiMeditationSession.id == sid, AiMeditationSession.user_id == _to_uuid(user_id))
        .first()
    )
    if row is None or row.status == STATUS_DELETED:
        raise AiMeditationError(404, "AI_MED_SESSION_NOT_FOUND", "세션을 찾을 수 없습니다.")
    return row


def _meta_item(row: AiMeditationSession) -> dict:
    for item in row.transcript or []:
        if item.get("role") == "meta":
            return item
    return {}


def session_opening_line(row: AiMeditationSession) -> str:
    """세션에 저장된 맥락 반영 첫인사 — 없으면 고정 인사."""
    return str(_meta_item(row).get("opening_line") or prompts.OPENING_LINE)


def session_context_line(row: AiMeditationSession) -> str | None:
    line = _meta_item(row).get("context_line")
    return str(line) if line else None


def create_session(
    db: DBSession, user_id: str | uuid.UUID, mode: str, context: Any = None, client_ip: str | None = None
) -> AiMeditationSession:
    """세션 생성. context(선택)는 시간·날씨·위치 맥락 — 문자열(context_line·opening_line)만 transcript 첫 meta 항목에 저장한다.

    IP·추정 지역·좌표는 조회에만 쓰고 어디에도 저장·로그하지 않는다(lat/lon 입력은 무시). context 가 이상하거나 없으면 무시(기존 클라이언트 호환).
    """
    uid = _to_uuid(user_id)
    if not has_consent(db, uid):
        raise AiMeditationError(403, "AI_MED_CONSENT_REQUIRED", "AI 대화 동의가 필요합니다.")
    if _used_count(db, uid) >= max(0, int(settings.ai_meditation_free_sessions)):
        raise AiMeditationError(402, "AI_MED_FREE_LIMIT", "무료 체험을 모두 쓰셨어요.")
    # 맥락은 시간만으로 즉시 만든다. 날씨는 캐시 히트일 때만 바로 쓰고, 미스면 백그라운드로 채워 다음 메시지·토큰 때 반영한다(SDD-339 L2-10).
    new_id = uuid.uuid4()
    try:
        built = med_context.build_context(context, client_ip=client_ip, session_key=str(new_id)) if context is not None else None
    except Exception as exc:  # noqa: BLE001 — 맥락은 부가 기능, 어떤 실패도 세션 생성을 막지 않는다.
        logger.info("[ai_meditation] 맥락 생략: %s", type(exc).__name__)
        built = None
    transcript: list[dict] = []
    if built:
        transcript.append({"role": "meta", "context_line": built["context_line"], "opening_line": built["opening_line"], "at": _now().isoformat()})
    row = AiMeditationSession(
        id=new_id,
        user_id=uid,
        mode=mode,
        status=STATUS_TALKING,
        turn_count=0,
        live_token_count=0,
        transcript=transcript,
        segments=[],
        started_at=_now(),
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def _require_talking(row: AiMeditationSession) -> None:
    if row.status != STATUS_TALKING:
        raise AiMeditationError(409, "AI_MED_SESSION_CLOSED", "이미 끝난 대화예요.")


def _append_transcript(row: AiMeditationSession, items: list[dict]) -> None:
    """transcript 는 항상 새 리스트로 재할당한다(JSON 컬럼 변경 감지)."""
    at = _now().isoformat()
    row.transcript = [*(row.transcript or []), *({**i, "at": at} for i in items)]


# ---------------------------------------------------------------------------
# Gemini 호출 (키는 헤더로만)
# ---------------------------------------------------------------------------


def _headers() -> dict[str, str]:
    return {"x-goog-api-key": settings.gemini_api_key, "Content-Type": "application/json"}


def _post_json(url: str, body: dict, *, timeout: float = HTTP_TIMEOUT_SEC) -> dict:
    """Gemini POST — 일시 오류는 1회 재시도. 실패는 LLMUnavailableError(사유 분류만 포함)."""
    import httpx

    if not settings.gemini_api_key:
        raise LLMUnavailableError("no_api_key")
    last: BaseException | None = None
    for attempt in (1, 2):
        try:
            res = httpx.post(url, headers=_headers(), json=body, timeout=timeout)
            res.raise_for_status()
            return res.json()
        except Exception as exc:  # noqa: BLE001
            last = exc
            retryable = (
                isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code in _RETRYABLE_STATUS
            ) or isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout, httpx.ReadTimeout, httpx.RemoteProtocolError))
            logger.warning("[ai_meditation] Gemini 호출 실패(%d/2): %s", attempt, _failure_reason(exc))
            if not retryable:
                break
    raise LLMUnavailableError(_failure_reason(last) if last else "unknown")


def text_model() -> str:
    # 루시 모델(AGENT_LLM_MODEL)로 넘기지 않는다 — pro 계열은 thinkingBudget=0 을 거부한다.
    return settings.ai_meditation_text_model or "gemini-2.5-flash"


def _generate_text(
    system: str,
    contents: list[dict],
    *,
    json_mode: bool = False,
    temperature: float = 0.8,
    max_tokens: int = 1024,
    timeout: float = HTTP_TIMEOUT_SEC,
) -> str:
    gen_config: dict[str, Any] = {
        "temperature": temperature,
        "maxOutputTokens": max_tokens,
        "thinkingConfig": {"thinkingBudget": 0},
    }
    if json_mode:
        gen_config["responseMimeType"] = "application/json"
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": contents,
        "generationConfig": gen_config,
    }
    url = f"{GEMINI_BASE}/v1beta/models/{text_model()}:generateContent"
    data = _post_json(url, body, timeout=timeout)
    try:
        parts = data["candidates"][0]["content"]["parts"]
        text = "".join(p.get("text", "") for p in parts).strip()
    except (KeyError, IndexError, TypeError):
        raise LLMUnavailableError("bad_response")
    if not text:
        raise LLMUnavailableError("empty")
    return text


def generate_json(
    system: str, user_text: str, *, max_tokens: int = 4096, temperature: float = 0.7, timeout: float = HTTP_TIMEOUT_SEC
) -> dict:
    """JSON 모드 텍스트 생성 — 파싱 실패 시 1회 재시도."""
    last_exc: BaseException | None = None
    for _ in (1, 2):
        text = _generate_text(
            system,
            [{"role": "user", "parts": [{"text": user_text}]}],
            json_mode=True,
            temperature=temperature,
            max_tokens=max_tokens,
            timeout=timeout,
        )
        try:
            parsed = json.loads(_strip_fence(text))
            if isinstance(parsed, dict):
                return parsed
            last_exc = ValueError("not_object")
        except ValueError as exc:
            last_exc = exc
        logger.warning("[ai_meditation] JSON 파싱 실패 — 재시도")
    raise LLMUnavailableError(f"bad_json:{type(last_exc).__name__}")


def _strip_fence(text: str) -> str:
    t = text.strip()
    if t.startswith("```"):
        t = t.split("\n", 1)[1] if "\n" in t else t[3:]
        if t.rstrip().endswith("```"):
            t = t.rstrip()[:-3]
    return t.strip()


# ---------------------------------------------------------------------------
# 임시 토큰 (음성 대화)
# ---------------------------------------------------------------------------

_TS_FORMAT = "%Y-%m-%dT%H:%M:%S.%fZ"

START_MEDITATION_DECLARATION: dict = {
    "name": "start_meditation",
    "description": "맞춤 명상 생성으로 전환한다. 회원이 직전 명상 제안에 동의했거나, 제안이 없어도 '명상 만들어줘·해줘·시작해줘'처럼 직접 청했을 때 호출한다.",
    "parameters": {"type": "OBJECT", "properties": {}},
}


def build_token_request_body(
    now: datetime | None = None, *, opening_line: str | None = None, context_line: str | None = None
) -> tuple[dict, datetime]:
    """spec §4 임시 토큰 요청 바디 + 만료 시각. 첫인사·지금 상황(선택)을 systemInstruction 에 넣는다."""
    now = (now or _now()).astimezone(timezone.utc)
    expire = now + timedelta(minutes=SESSION_TOKEN_TTL_MIN)
    new_session = now + timedelta(minutes=NEW_SESSION_TTL_MIN)
    system = (
        prompts.build_chat_system(opening_line, context_line)
        + "\n지금은 음성 대화다. 소리 내어 읽기 편하게 짧게 말하고, 사용자가 말을 시작하면 바로 멈추고 들어라."
    )
    body = {
        "uses": 1,
        "expireTime": expire.strftime(_TS_FORMAT),
        "newSessionExpireTime": new_session.strftime(_TS_FORMAT),
        "bidiGenerateContentSetup": {
            "model": f"models/{settings.ai_meditation_live_model}",
            "generationConfig": {
                "responseModalities": ["AUDIO"],
                "speechConfig": {
                    "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": settings.ai_meditation_voice}},
                    "languageCode": "ko-KR",
                },
            },
            "systemInstruction": {"parts": [{"text": system}]},
            "outputAudioTranscription": {},
            "inputAudioTranscription": {},
            # SDD-339: 동의 시 생성으로 넘기는 도구 — 서버가 잠가서 클라이언트가 바꿀 수 없다.
            "tools": [{"functionDeclarations": [START_MEDITATION_DECLARATION]}],
        },
    }
    return body, expire


def issue_live_token(db: DBSession, user_id: str | uuid.UUID, session_id: str) -> dict:
    row = get_owned_session(db, user_id, session_id)
    if row.mode != "voice":
        raise AiMeditationError(409, "AI_MED_MODE_MISMATCH", "음성 대화 세션이 아니에요.")
    _require_talking(row)
    if (row.live_token_count or 0) >= MAX_LIVE_TOKENS:
        raise AiMeditationError(429, "AI_MED_TOKEN_LIMIT", "다시 연결할 수 있는 횟수를 넘었어요.")
    _merge_pending_weather(db, row)
    body, expire = build_token_request_body(
        opening_line=session_opening_line(row), context_line=session_context_line(row)
    )
    try:
        data = _post_json(f"{GEMINI_BASE}/v1alpha/auth_tokens", body)
    except LLMUnavailableError:
        raise AiMeditationError(503, "AI_MED_LLM_UNAVAILABLE", "지금은 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.")
    token = data.get("name") if isinstance(data, dict) else None
    if not token or not isinstance(token, str):
        raise AiMeditationError(503, "AI_MED_LLM_UNAVAILABLE", "지금은 연결할 수 없어요. 잠시 뒤 다시 시도해 주세요.")
    row.live_token_count = (row.live_token_count or 0) + 1
    db.commit()
    return {
        "token": token,
        "model": settings.ai_meditation_live_model,
        "ws_url": LIVE_WS_URL,
        "expires_at": expire.isoformat(),
        "voice": settings.ai_meditation_voice,
    }


# ---------------------------------------------------------------------------
# 전사 · 글 대화
# ---------------------------------------------------------------------------


def _stop_for_safety(db: DBSession, row: AiMeditationSession) -> None:
    row.status = STATUS_STOPPED
    row.finished_at = _now()
    db.commit()


_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")  # '명상… 해 볼래요?' 처럼 말줄임표 뒤는 같은 문장
def log_id(session_id: Any) -> str:
    """로그용 세션 식별자 — UUID 원문 대신 sha256 앞 8자(SDD-339 L1-23)."""
    return hashlib.sha256(str(session_id).encode("utf-8")).hexdigest()[:8]


_OFFER_HINTS = ("명상",)
_OFFER_ASKS = (
    "볼까요", "할까요", "해볼래", "해 볼래", "해볼까", "해 볼까", "어때요", "어떠세요",
    # 존댓말·제공형(SDD-339 L3b): '해 보시겠어요?', '만들어 드릴까요?', '해 볼래요?', '어떨까요?'
    "볼래요", "보실래요", "보시겠어요", "보실까요", "드릴까요", "드릴게요", "어떨까요", "해보실", "해 보실", "해보시겠", "해 보시겠",
)


# '명상 해 보신 적 있어요?' 같은 경험·취향 질문은 제안이 아니다.
_NOT_OFFER_HINTS = ("보신 적", "해 보셨", "해보셨", "처음이세요", "처음이에요", "처음인가요", "처음이신가요", "처음 해", "해본 적", "해 본 적", "경험", "알고", "뭐예요", "뭔가요")


def _looks_like_offer(text: str) -> bool:
    """AI 문장이 명상을 권하는 말인지 — 제안 노출 턴 기록용(결정적 규칙). 명상 + 권유 어미가 같은 문장 안에 있어야 한다."""
    for sent in _SENTENCE_SPLIT.split(text or ""):
        if any(h in sent for h in _OFFER_HINTS) and any(a in sent for a in _OFFER_ASKS) and not any(n in sent for n in _NOT_OFFER_HINTS):
            return True
    return False


_PUNCT = re.compile(r"[\s.,!?…~·\"'“”‘’()\[\]{}<>:;\-–—/^ㅎㅋㅠㅜ]+")
# 완결 동의에 쓰이는 낱말 — 문장의 모든 낱말이 여기에 속할 때만 동의로 본다.
_AFFIRM_WORDS = frozenset(
    {
        "좋아", "좋아요", "좋죠", "좋습니다", "좋아좋아", "응", "응응", "웅", "네", "넵", "넹", "예", "어", "그래", "그래요",
        "그러자", "그럼", "시작하자", "시작해", "시작해요", "시작해줘", "시작할래", "시작할게", "시작해볼래", "시작해볼게",
        "해볼래", "해볼래요", "해볼게", "해볼게요", "해보자", "해봐요", "해요", "해줘", "해주세요", "하자", "할래", "할래요",
        "할게", "할게요", "부탁해", "부탁해요", "오케이", "ok", "okay", "콜", "물론", "물론이죠", "당연하지", "당연하죠",
        "명상", "명상을", "명상해", "명상할래", "명상하자", "지금", "바로", "이제", "한번", "한", "번", "같이", "그렇게", "좋은데",
        "알겠어요", "알겠습니다", "알겠어", "그럼요", "좋지", "좋지요", "시작", "시작해주세요", "네네", "예예", "넵넵", "ㅇㅇ", "ㅇ", "ㄱㄱ",
        "만들어줘", "만들어주세요", "진행해", "진행해줘", "진행해주세요", "진행해요", "부탁드려요", "부탁드립니다", "준비완료",
    }
)
_AFFIRM_FILLERS = frozenset({"명상", "명상을", "지금", "바로", "이제", "한번", "한", "번", "같이", "그렇게"})
# 거절·보류 표지 — 하나라도 있으면 동의가 아니다.
_REFUSE_MARKERS = (
    "아니", "싫", "말고", "안할", "안 할", "안해", "안 해", "더 얘기", "더 이야기", "얘기 더", "이야기 더", "나중", "다음에",
    "그만", "잠깐", "잠시", "아직", "괜찮", "됐", "별로", "못", "no",
)


# 보조용언 띄어쓰기 정규화('해 볼게요→해볼게요', '해 줘→해줘', '만들어 주세요→만들어주세요') — 낱말 분리 전에 적용한다.
_AUX_SPACE = re.compile(r"(해|만들어)\s+(볼게요|볼게|볼래요|볼래|볼까요|볼까|보자|봐요|봐|줘|주세요|줄래요|줄래)")
# '해 보고 싶어요'·'하고 싶어' 같은 바람 표현도 한 낱말로 붙인다('지금 바로 해보고 싶어요' = 동의).
_WANT_SPACE = re.compile(r"(해\s*보고|하고)\s+(싶어요|싶어|싶습니다)")
# '준비됐어' 의 '됐'은 거절 표지('됐어요')와 겹치므로 한 낱말로 바꿔 둔다.
_READY_RE = re.compile(r"준비\s*됐(어요|어|습니다)?")
_HOWTO_RE = re.compile(r"^어떻게 (하면|해야|하는)( \S+){0,4} (알려줘|알려주세요|알려줄래|알려줄래요|가르쳐줘|가르쳐주세요)$")


def _prep(text: str) -> str:
    """판정 전 정규화 — 소문자화·보조용언 붙이기·'준비됐어'·'괜찮아요 해볼게요' 의 앞 '괜찮아요'(뒤가 동의/행동 낱말일 때만 제거)."""
    raw = _AUX_SPACE.sub(r"\1\2", (text or "").strip().lower())
    raw = _WANT_SPACE.sub(lambda m: re.sub(r"\s+", "", m.group(0)), raw)
    raw = _READY_RE.sub("준비완료", raw)
    head, _, tail = raw.partition(" ")
    if head.strip(".,!~") in ("괜찮아요", "괜찮아", "괜찮습니다") and tail:
        nxt = _PUNCT.sub(" ", tail).split()
        if nxt and (nxt[0] in _AFFIRM_WORDS or nxt[0] in CONSENT_ACTIONS):
            raw = tail
    return raw


def is_clear_consent(text: str) -> bool:
    """직전 명상 제안에 대한 완결 동의인지 — 정규화 후 사전 규칙. 애매하면 False(되묻기)."""
    raw = _prep(text)
    if not raw or len(raw) > 30:
        return False
    if any(m in raw for m in _REFUSE_MARKERS) or "?" in raw or "？" in raw:
        return False  # 되묻기('네?', '지금?')는 동의가 아니다
    words = [w for w in _PUNCT.sub(" ", raw).split() if w]
    # '지금'·'바로' 같은 군더더기 낱말만으로는 동의가 아니다 — 동의 낱말이 하나는 있어야 한다.
    return bool(words) and all(w in _AFFIRM_WORDS for w in words) and any(w not in _AFFIRM_FILLERS for w in words)


# 제안에 대한 답일 때만 쓰는 완화된 동의 — 낱말 단위 판정(SDD-339 L3).
# 부분 문자열 일치는 쓰지 않는다('그래서'⊃'그래', '응급실'⊃'응', '시작이'⊃'시작'). 공백으로 나눈 낱말이 어휘와 정확히 같아야 한다.
# FE `flow.ts` 의 CONSENT_HEADS·ACTION_WORDS·CONSENT_FILLERS 는 아래 세 집합과 같은 목록이다(공용 표 consent-cases.json 으로 고정).
CONSENT_HEADS = frozenset(
    {
        "좋아", "좋아요", "좋죠", "좋습니다", "좋은데", "응", "응응", "웅", "네", "넵", "넹", "예", "어", "그래", "그래요", "그럼", "그러자",
        "오케이", "ok", "okay", "콜", "물론", "물론이죠", "당연하지", "당연하죠", "부탁해", "부탁해요",
        "알겠어요", "알겠습니다", "알겠어", "그럼요", "좋지", "좋지요", "네네", "예예", "넵넵", "ㅇㅇ", "ㅇ",
    }
)
# 첫 낱말 뒤에 '하겠다'는 뜻을 분명히 하는 낱말(요청·청유·의지). '해요'·'해' 처럼 일반 서술에도 쓰이는 낱말은 넣지 않는다.
CONSENT_ACTIONS = frozenset(
    {
        "시작하자", "시작해", "시작해요", "시작해줘", "시작해줄래", "시작할래", "시작할게", "시작할게요", "시작해볼래", "시작해볼게", "시작해볼까",
        "해볼래", "해볼래요", "해볼게", "해볼게요", "해볼까", "해볼까요", "해보자", "해봐요", "해봐", "해줘", "해주세요", "하자", "할래", "할래요",
        "할게", "할게요", "가자", "가볼까", "갈래", "부탁해", "부탁해요", "만들어줘", "만들어줄래", "만들어봐",
        "시작해주세요", "해주세요", "만들어주세요", "만들어줄래요", "진행해", "진행해줘", "진행해주세요", "진행해요", "진행할게요", "ㄱㄱ", "부탁드려요", "부탁드립니다", "준비완료",
        "해보고싶어요", "해보고싶어", "해보고싶습니다", "하고싶어요", "하고싶어",
    }
)
# 동의와 행동 낱말 사이에 끼는 지시어·군더더기.
CONSENT_FILLERS = frozenset({"명상", "명상을", "명상이", "명상도", "그거", "그걸", "그것", "그럼", "지금", "바로", "이제", "한번", "한", "번", "같이", "그렇게", "좀", "일단", "우리", "빨리", "얼른", "어서"})
_CONSENT_LIMIT = 80


def _words(text: str) -> list[str]:
    """소문자화 → 구두점·공백으로 분리한 낱말 목록."""
    return [w for w in _PUNCT.sub(" ", _prep(text)).split() if w]


def _has_blocker(raw: str) -> bool:
    raw = _prep(raw).replace("편안", "편함")  # '편안해졌으면' 의 '안해' 가 거절 표지로 잡히지 않게
    return any(m in raw for m in _REFUSE_MARKERS) or any(m in raw for m in _CONTRAST_MARKERS) or "?" in raw or "？" in raw


_CONTRAST_MARKERS = ("근데", "그런데", "하지만", "그치만", "먼저", "우선", "그전에", "그 전에")


def _head_then_action(words: list[str]) -> bool:
    """첫 낱말이 동의 어휘이고, 군더더기를 건너뛴 다음 낱말이 행동 어휘(또는 끝)인가."""
    if not words or words[0] not in CONSENT_HEADS:
        return False
    rest = words[1:]
    i = 0
    while i < len(rest) and (rest[i] in CONSENT_FILLERS or rest[i] in CONSENT_HEADS):  # '응 좋아요 시작해 주세요' 처럼 동의가 겹쳐도 된다
        i += 1
    if i == len(rest):
        return True  # '네 명상', '응 지금 바로' 처럼 동의 + 군더더기뿐
    if rest[i] == "시작":
        return i == len(rest) - 1  # '좋아 시작' 은 동의, '응 시작 전에 물 좀' 은 아니다
    return rest[i] in CONSENT_ACTIONS


def is_consent_to_pending_offer(text: str) -> bool:
    """직전 AI 턴이 명상 제안일 때, 회원 답이 동의인지 — 낱말 단위. 거절·되묻기·조건·잡담은 아님.

    ① 완결 동의(모든 낱말이 동의 어휘) 또는 ② 첫 낱말이 동의 어휘 + 바로 뒤(군더더기 제외)가 행동 어휘('그래, 한번 해볼래. 마음 좀…' 처럼 뒤에 덧붙임 허용).
    """
    if is_clear_consent(text):
        return True
    raw = _prep(text)
    if not raw or len(raw) > _CONSENT_LIMIT or _has_blocker(raw):
        return False
    words = _words(raw)
    if _head_then_action(words):
        return True
    # 제안 직후 '응, 어떻게 하면 되는지 알려줘' — 방법을 묻는 것은 해 보겠다는 뜻이다(앞의 동의 낱말은 있어도 없어도 됨).
    i = 0
    while i < len(words) and words[i] in CONSENT_HEADS:
        i += 1
    return bool(_HOWTO_RE.match(" ".join(words[i:])))


_PROMISE_RE = re.compile(r"(명상[을를]?\s*(만들어\s*(볼게|드릴게|줄게|볼까)|만들게|시작할게|시작해\s*볼게|시작해\s*드릴게|준비할게)|(만들어|시작해)\s*볼게요)")


def _looks_like_transition_promise(reply: str) -> bool:
    """글 LLM 이 '명상을 만들어 볼게요' 같은 전환 약속만 하고 action 이 없는 '죽은 약속'인지."""
    return bool(_PROMISE_RE.search(reply))


# SDD-341: 제안 없이도 분명히 시작을 청하는 말('명상 시작해줘'). 공용 표 specs/sdd-341-*/start-request-cases.json 로 FE 와 차이 0 을 고정한다.
# '명상' 으로 시작하는 낱말이 있어야 하고, 낱말 전체가 행동 어휘와 같아야 한다(부분 문자열 금지: '시작해서'·'해본'·'하자고' 는 제외).
_DIRECT_FUSED = frozenset(
    {
        "명상하자", "명상할래", "명상할래요", "명상할게", "명상할게요", "명상해줘", "명상해주세요", "명상시작", "명상시작해", "명상시작해줘",
        "명상시작해요", "명상시작해주세요", "명상하고싶어", "명상하고싶어요", "명상해볼래", "명상해볼래요", "명상해볼게", "명상해볼게요", "명상만들어줘",
    }
)
_DIRECT_ACTIONS = CONSENT_ACTIONS | frozenset({"넘어가자", "넘어갈래", "넘어가줘", "넘어가요"})
_DIRECT_LIMIT = 40
# 아래는 직접 요청에만 쓰는 어휘·정규화(동의 판정에는 영향 없음). FE `flow.ts` 와 같은 목록이다.
_DIRECT_SOFT_ACTIONS = frozenset({"만들어줘요", "만들어주라", "해줘요", "해주라", "시작해줘요"})
# 문장 끝에서만 요청으로 보는 말('친구가 만들어 달라고 했어' 는 제외)
_DIRECT_TAIL_ACTIONS = frozenset({"만들어", "만들어달라니까", "만들어달라고", "만들어달라고요"})
# '명상' 낱말이 없어도 되는 만들기 요청 — 다른 낱말은 아래 군더더기만 허용('그림 만들어줘' 제외)
_BARE_MAKE = frozenset({"만들어줘", "만들어줘요", "만들어주세요", "만들어줄래", "만들어주라", "만들어달라니까", "만들어달라고요"})
_BARE_FILLERS = CONSENT_HEADS | CONSENT_FILLERS | frozenset({"방금", "그냥", "그걸로", "이걸로", "하나", "다시"})
_MAKE_SPACE = re.compile(r"만들어\s+(주라|달라니까|달라고요|달라고)")
# '만들어 줄래?'·'해 줄 수 있어?' 는 되묻기가 아니라 부탁이다.
_REQUEST_QUESTION = re.compile(r"(줄래요?|줄\s*수\s*있(?:어요?|나요)|주실래요|주겠어요?)\s*[?？]*$")
# 거절 표지와 겹치는 부탁의 군더더기. '잠깐만' 은 보류라 남긴다.
_SOFT_PREFIX = re.compile(r"(?:잠깐|잠시)(?!만)\s*|괜찮(?:으면|다면)\s*|^(?:우선|먼저)\s+(?=명상)")


def is_direct_start_request(text: str) -> bool:
    """제안이 없어도 회원이 명상을 지금 시작해 달라고 분명히 청했는가(글·음성 공통).

    되묻기·거절·조건('시작하기 전에')·과거형·경험 질문은 제외한다. 40자를 넘으면 마지막 문장만 본다.
    """
    raw = (text or "").strip().lower()
    if len(raw) > _DIRECT_LIMIT:
        raw = _SENTENCE_SPLIT.split(raw)[-1]
    raw = _SOFT_PREFIX.sub("", _REQUEST_QUESTION.sub("줘", raw))
    if not raw or len(raw) > _DIRECT_LIMIT or _has_blocker(raw):
        return False
    words = _words(_MAKE_SPACE.sub(r"만들어\1", raw))
    cue = [k for k, w in enumerate(words) if w.startswith("명상")]
    if not cue:
        return bool(words) and words[-1] in _BARE_MAKE and all(w in _BARE_FILLERS or w in _BARE_MAKE for w in words)
    if words[-1] in _DIRECT_TAIL_ACTIONS and not {"안", "어떻게"} & set(words):
        return True
    if any(w in _DIRECT_FUSED for w in words):
        return True
    first = cue[0]
    for k, w in enumerate(words):
        if k == first:
            continue
        if w in _DIRECT_ACTIONS or w in _DIRECT_SOFT_ACTIONS:
            return True
        if w == "시작" and k == len(words) - 1:
            return True
    return False


_EXPLICIT_CUES = frozenset({"명상", "명상을", "명상이", "그거", "그걸", "그럼", "한번"})


def explicit_start_after_offer(items: list[dict], text: str) -> bool:
    """이미 명상을 권한 적이 있는 대화에서 회원이 뒤늦게 '그럼 명상 해볼래'처럼 분명히 시작을 청하는가.

    '명상' 또는 지시어(그거·그럼·한번)가 있고, 첫 낱말이 동의/요청이며, 행동 낱말이 있을 때만(SDD-339 L3: '시작해서·해볼래' 잡담 제외).
    되묻기·거절·조건은 제외.
    """
    if not any(i.get("role") == "ai" and i.get("offer") for i in items):
        return False
    raw = (text or "").strip().lower()
    if not raw or len(raw) > 60 or _has_blocker(raw):
        return False
    words = _words(raw)
    if not words or not any(w in _EXPLICIT_CUES for w in words):
        return False
    if words[0] not in CONSENT_HEADS and words[0] not in CONSENT_ACTIONS and words[0] not in _EXPLICIT_CUES:
        return False
    return any(w in CONSENT_ACTIONS for w in words)


_GUIDE_CUES = ("눈을 감", "눈을 살짝", "숨을 들이", "숨을 깊", "코끝", "호흡에 집중", "숨결", "어깨의 힘", "어깨에 힘", "자세를 편", "편안하게 앉")


def _looks_like_guidance(reply: str) -> bool:
    """모델이 명상 안내 문장을 직접 말하고 있는가 — 글 대화에서는 생성된 명상으로만 안내한다."""
    return any(c in reply for c in _GUIDE_CUES)


def _last_ai_offer(row: AiMeditationSession) -> bool:
    """transcript 의 마지막 항목이 '명상 제안이 노출된 AI 턴'인가 — 거절 뒤 옛 제안은 부활하지 않는다."""
    items = row.transcript or []
    return bool(items) and items[-1].get("role") == "ai" and bool(items[-1].get("offer"))


def add_utterances(
    db: DBSession,
    user_id: str | uuid.UUID,
    session_id: str,
    items: list[dict],
    turn_id: str | None = None,
) -> dict:
    row = get_owned_session(db, user_id, session_id)
    existing = {(i.get("role"), i.get("turn_id")) for i in (row.transcript or []) if i.get("turn_id")}
    if row.status == STATUS_STOPPED and any(
        (i.get("turn_id") or turn_id) and (i["role"], i.get("turn_id") or turn_id) in existing for i in items
    ):
        # 이미 안전 종료된 세션에 같은 턴이 재전송됨 — 같은 결과를 돌려준다(멱등).
        return {"stop": True, "crisis": True}
    _require_talking(row)
    cleaned = []
    for i in items[:MAX_UTTERANCE_ITEMS]:
        text = str(i.get("text", "")).strip()[:MAX_UTTERANCE_CHARS]
        if not text:
            continue
        tid = i.get("turn_id") or turn_id
        if tid and (i["role"], tid) in existing:
            continue  # 같은 턴 재전송 — 저장 1회
        entry: dict = {"role": i["role"], "text": text}
        if tid:
            entry["turn_id"] = str(tid)[:64]
            existing.add((i["role"], tid))
        if i["role"] == "ai" and _looks_like_offer(text):
            entry["offer"] = True
        cleaned.append(entry)
    # 위기 감지는 회원(user) 발화에만 적용한다. AI 문장은 대상이 아니다.
    crisis = any(agent_risk.detect(i["text"]) for i in cleaned if i["role"] == "user")
    _append_transcript(row, cleaned)
    row.turn_count = (row.turn_count or 0) + sum(1 for i in cleaned if i["role"] == "user")
    if crisis:
        _stop_for_safety(db, row)
        return {"stop": True, "crisis": True}
    db.commit()
    return {"stop": False, "crisis": False}


def _chat_contents(transcript: list[dict], new_text: str, opening_line: str | None = None) -> list[dict]:
    """Gemini 턴 목록 — 첫 턴은 사용자여야 하므로 AI 첫 인사는 가상 시작 턴 뒤에 둔다."""
    contents: list[dict] = [
        {"role": "user", "parts": [{"text": "(대화 시작)"}]},
        {"role": "model", "parts": [{"text": opening_line or prompts.OPENING_LINE}]},
    ]
    for item in transcript:
        if item.get("role") == "meta":
            continue
        role = "model" if item.get("role") == "ai" else "user"
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"][0]["text"] += "\n" + item.get("text", "")
        else:
            contents.append({"role": role, "parts": [{"text": item.get("text", "")}]})
    if contents[-1]["role"] == "user":
        contents[-1]["parts"][0]["text"] += "\n" + new_text
    else:
        contents.append({"role": "user", "parts": [{"text": new_text}]})
    return contents


_ASK_VERBS = ("하고 싶", "해보고 싶", "해 보고 싶", "해볼래", "해 볼래", "해볼까", "해 볼까", "할래", "해줘", "해 줘", "하자", "해보자", "해 보자", "해볼게", "해 볼게")


_HELP_CUES = ("뭐 아는 거", "뭐 아는거", "아는 거 있", "아는거 있", "어떻게 하면", "도와줘", "도와 줘", "도와주")


def _asks_for_help(t: str) -> bool:
    """회원이 해결 방법·도움을 청하는 말인가 — '방법'은 물음·요청 맥락일 때만('방법이 없어요' 같은 푸념은 제외)."""
    if any(c in t for c in _HELP_CUES):
        return True
    return "방법" in t and any(k in t for k in ("?", "？", "있을까", "있어", "있나", "알려", "좀", "뭐"))


def user_asks_meditation(text: str) -> bool:
    """회원이 먼저 명상 또는 도움을 청했는가 — 이 경우엔 횟수와 상관없이 제안으로 받아 준다."""
    t = (text or "").strip()
    if any(m in t for m in _REFUSE_MARKERS):
        return False
    return ("명상" in t and any(v in t for v in _ASK_VERBS)) or _asks_for_help(t)


_WRAP_CUES = (
    "피곤", "지치", "지쳤", "지쳐", "졸려", "졸리", "쉬고 싶", "쉬어야", "눕고 싶", "힘들", "뻐근", "뻣뻣", "무겁", "고단", "기운 없", "기운이 없",
    "그래야겠", "그럴게", "그러게요", "이제 그만", "그냥 그래", "별일 없", "마무리",
)
SHORT_ANSWER_CHARS = 8


def wrap_signal(user_texts: list[str]) -> bool:
    """이야기 한 단락이 마무리되는 신호 — 최근 회원 답이 연속으로 짧거나, 피곤·쉬고 싶다·정리하는 말이 있다(결정적 규칙)."""
    if not user_texts:
        return False
    last = user_texts[-1]
    if any(c in last for c in _WRAP_CUES):
        return True
    recent = user_texts[-2:]
    return len(recent) == 2 and all(len(re.sub(r"[\s.,!?~…]+", "", t)) <= SHORT_ANSWER_CHARS for t in recent)


def offer_state(transcript: list[dict], user_text: str = "") -> dict:
    """이번 회원 답을 포함해 명상 제안을 해도 되는지 판정 — {allowed, nudge, force, n}.

    - 처음 제안: 회원 답 3번 이상 + 이야기가 마무리되는 신호(wrap_signal). 신호가 없어도 8번 이상이면 허용·권유 유도, 10번 이상이면 서버가 한 문장을 덧붙인다.
    - 거절 뒤 재제안: 마지막 제안 이후 회원 답(거절 답 포함) 4번째부터. 한 세션 최대 2회.
    """
    items = [i for i in transcript if i.get("role") != "meta"]
    n = sum(1 for i in items if i.get("role") == "user") + 1  # 이번 답 포함
    signal = wrap_signal([str(i.get("text", "")) for i in items if i.get("role") == "user"] + [user_text or ""])
    offer_idx = [k for k, i in enumerate(items) if i.get("role") == "ai" and i.get("offer")]
    if len(offer_idx) >= prompts.MAX_OFFERS:
        return {"allowed": False, "nudge": False, "force": False, "n": n, "promote": False}
    if user_asks_meditation(user_text):
        return {"allowed": True, "nudge": True, "force": True, "n": n, "promote": False}
    if not offer_idx:
        return {
            # 최소 3번 + 마무리 신호가 있을 때만(신호가 없어도 NUDGE_AFTER_TURNS 이후엔 허용)
            "allowed": n >= prompts.MIN_USER_TURNS_BEFORE_OFFER and (signal or n >= prompts.NUDGE_AFTER_TURNS),
            "nudge": n >= prompts.NUDGE_AFTER_TURNS,
            "force": n >= prompts.FORCE_AFTER_TURNS,
            "n": n,
            # 제안 금지 턴(신호 없음)에 모델이 명상을 말했을 때: 최소 턴을 채웠다면 삭제 대신 제안으로 승격한다.
            "promote": n >= prompts.MIN_USER_TURNS_BEFORE_OFFER,
        }
    since = sum(1 for i in items[offer_idx[-1] + 1 :] if i.get("role") == "user") + 1
    gap_ok = since >= prompts.REOFFER_GAP_TURNS + 1
    return {"allowed": gap_ok and signal, "nudge": False, "force": False, "n": n, "promote": False}


_KO_MINUTES = {"오": 5, "십": 10, "십오": 15, "이십": 20, "이십오": 25, "삼십": 30, "사십": 40, "사십오": 45, "오십": 50, "육십": 60}
_KO_HOURS = {"한": 1, "두": 2, "세": 3, "네": 4}
_HOUR_RE = re.compile(r"(?:(\d{1,2})|(?<![가-힣])(한|두|세|네))\s*시간(?:\s*(반)|\s*(\d{1,2}|삼십|십오)\s*분)?|(?<![가-힣])반\s*시간")
_MIN_DIGIT_RE = re.compile(r"(\d{1,3})\s*분")
_MIN_KO_RE = re.compile(r"(?<![가-힣])(이십오|이십|삼십|사십오|사십|오십|육십|십오|십|오)\s*분")
_SHORT_RE = re.compile(r"짧게|짧은")
_LONG_RE = re.compile(r"길게|긴 시간|푹|충분히")
# 지난 일·일정·거절을 말하는 문장 — '명상' 낱말이 없으면 길이 요청으로 보지 않는다.
_NOT_LENGTH_RE = re.compile(r"걸렸|걸려|걸리|기다|늦|거리|회의|(?:분|시간)\s*(?:뒤|후|전)|길어|길다|길었|남았|이나")
_LENGTH_CUE_RE = re.compile(r"명상|짜리|쉬|해\s*줘|해\s*주|부탁|할래|할게|하자|만들|운전|동안|(?:분|시간)\s*(?:만|으로)")
_LENGTH_FILLER_RE = re.compile(r"정도|쯤|이요|요|만|으로|로|이|면|돼|좋아|아니|그냥|약|[\s.,!?~…]")


def _length_hits(text: str) -> list[tuple[int, int, bool]]:
    """(위치, 분, 5·10 인가) — 시간 표현을 먼저 읽고 그 자리는 지워 중복 인식을 막는다."""
    hits: list[tuple[int, int, bool]] = []

    def _hour(m: re.Match) -> str:
        if m.group(1) is None and m.group(2) is None:
            value = 30
        else:
            hours = int(m.group(1)) if m.group(1) else _KO_HOURS[m.group(2)]
            extra = 30 if m.group(3) else 0
            if m.group(4):
                extra = int(m.group(4)) if m.group(4).isdigit() else _KO_MINUTES[m.group(4)]
            value = hours * 60 + extra
        hits.append((m.start(), value, False))
        return " " * len(m.group(0))

    rest = _HOUR_RE.sub(_hour, text)
    for m in _MIN_DIGIT_RE.finditer(rest):
        hits.append((m.start(), int(m.group(1)), int(m.group(1)) in (5, 10)))
    for m in _MIN_KO_RE.finditer(rest):
        value = _KO_MINUTES[m.group(1)]
        hits.append((m.start(), value, value in (5, 10)))
    return hits


def extract_minutes(user_texts: list[str]) -> int | None:
    """회원이 대화에서 말한 명상 길이(분, 범위를 벗어난 원래 값 포함) — 가장 나중에 말한 것.

    5·10분은 그대로 인정하고, 그 밖의 값은 요청 단서가 있거나 길이만 답했을 때만 인정한다(일상 시간 오인식 방지).
    """
    found: int | None = None
    for text in user_texts:
        t = text or ""
        raw = _length_hits(t)
        blocked = bool(_NOT_LENGTH_RE.search(t)) and "명상" not in t
        residue = _LENGTH_FILLER_RE.sub("", _MIN_KO_RE.sub("", _MIN_DIGIT_RE.sub("", _HOUR_RE.sub("", t))))
        asked = bool(_LENGTH_CUE_RE.search(t)) or len(residue) <= 2
        hits = [(pos, value) for pos, value, plain in raw if not blocked and (plain or asked)]
        hits += [(m.start(), 5) for m in _SHORT_RE.finditer(t)]
        hits += [(m.start(), 10) for m in _LONG_RE.finditer(t)]
        if hits:
            found = max(hits)[1]
    return found


def _user_texts(transcript: list[dict], user_text: str = "") -> list[str]:
    texts = [str(i.get("text", "")) for i in transcript if i.get("role") == "user"]
    return texts + ([user_text] if user_text else [])


def nudge_line(transcript: list[dict], user_text: str = "") -> str:
    """제안 문장 — 회원 답 수로 돌려 가며 고른다(템플릿처럼 들리지 않게). 회원이 길이를 말했다면 그 길이를 담는다. 결정적이라 테스트 가능."""
    n = sum(1 for i in transcript if i.get("role") == "user")
    minutes = extract_minutes(_user_texts(transcript, user_text))
    if minutes:
        return prompts.NUDGE_LINES_WITH_MINUTES[n % len(prompts.NUDGE_LINES_WITH_MINUTES)].format(m=length.clamp_minutes(minutes))
    return prompts.NUDGE_LINES[n % len(prompts.NUDGE_LINES)]


SHAPE_MIN_TURNS = 5  # 마무리 신호가 없어도 이 횟수부터는 도출 질문으로 자연스럽게 제안 길을 연다


_SHAPE_ASKED_RE = re.compile(r"[?？]|\d+\s*분|오\s*분|십\s*분|몇\s*분")


def _asked_shape(reply: str) -> bool:
    """모델 답에 도출 질문이 이미 들어 있는가 — 물음표 없이 '~궁금해요'로 끝나도 길이(5분·10분)를 언급했다면 물은 것으로 본다."""
    return bool(_SHAPE_ASKED_RE.search(reply or ""))


def shape_state(transcript: list[dict], user_text: str, state: dict) -> dict:
    """첫 제안 직전의 '도출 질문'(바라는 쉼 + 길이) 단계를 반영한 상태를 돌려준다(SDD-341).

    - 아직 제안 전이고, 길이를 말하지 않았고, 도출 질문도 하지 않았다면: 이번 턴은 제안 대신 도출 질문(ask_shape).
    - 바로 직전 AI 턴이 도출 질문이었다면: 이번 답으로 바로 제안한다(allowed·nudge).
    - 직전 AI 턴이 질문이었다면(제안·도출 제외): 이번 턴은 질문 없이(no_question).
    """
    items = [i for i in transcript if i.get("role") != "meta"]
    out = {**state, "ask_shape": False, "no_question": False}
    offered = any(i.get("role") == "ai" and i.get("offer") for i in items)
    last_ai = next((i for i in reversed(items) if i.get("role") == "ai"), None)
    if not offered and last_ai is not None and last_ai.get("ask") == "shape":
        return {**out, "allowed": True, "nudge": True}
    if not offered and not state["force"] and state["n"] < prompts.NUDGE_AFTER_TURNS:
        asked = any(i.get("role") == "ai" and i.get("ask") == "shape" for i in items)
        minutes = extract_minutes(_user_texts(transcript, user_text))
        ready = state["n"] >= prompts.MIN_USER_TURNS_BEFORE_OFFER and (state["allowed"] or state["n"] >= SHAPE_MIN_TURNS)
        if ready and not asked and minutes is None:
            return {**out, "allowed": False, "ask_shape": True}
    if not state["allowed"] and last_ai is not None and "?" in str(last_ai.get("text", "")) and not last_ai.get("offer"):
        out["no_question"] = True
    return out


def _phase_note(state: dict, nudge: str = prompts.NUDGE_LINE) -> str:
    if state.get("ask_shape"):
        return (
            "(이번 턴 진행 안내: 이야기가 한숨 돌리는 지점이다. 직전 말에 먼저 짧게 반응한 뒤, 오늘 어떤 쪽이 제일 편해지면 좋을지"
            "(몸 풀기·생각 비우기·마음 달래기·잠들기 중 상대 이야기에 맞는 둘쯤)와 몇 분쯤 쉬고 싶은지(5분부터 60분까지)를 "
            "한 번에 편하게, 두 문장 안으로 묻는다. 이번 턴에는 '명상'이라는 낱말을 쓰지 않고 제안도 하지 않는다. 말투 참고: "
            f'"{prompts.SHAPE_ASK_EXAMPLE}" — 그대로 쓰지 말고 지금 이야기에 맞게 새로 말한다.)'
        )
    if state.get("no_question") and not state["allowed"]:
        return (
            "(이번 턴 진행 안내: 방금 내가 질문했으니 이번 턴은 질문하지 않는다. 물음표 없이 짧은 반응 한 줄과 가벼운 관찰이나 "
            "이야기 한 줄로 끝낸다. 명상 이야기는 꺼내지 않는다.)"
        )
    if not state["allowed"]:
        return "(이번 턴 진행 안내: 지금은 명상 이야기를 꺼내지 않는다. 대화를 이어 간다.)"
    if state["nudge"]:
        return (
            f"(이번 턴 진행 안내: 회원 답을 {state['n']}번 들었다. 이번 답에서 직전 말에 먼저 짧게 반응한 뒤, "
            f'부드럽게 "{nudge}" 처럼 명상을 권한다.)'
        )
    early = (
        " 아직 이른 편이다. 기본은 이야기를 이어 가고, 회원의 답이 짧아졌거나 지친 기색이 뚜렷하거나 이야기가 일단락됐을 때만 지금 권한다."
        if state["n"] <= 4
        else ""
    )
    return (
        f"(이번 턴 진행 안내: 회원 답을 {state['n']}번 들었다. 마음·몸 상태가 드러났고 대화가 한숨 돌리는 지점이면 "
        f'"{nudge}" 처럼 자연스럽게 잇는다. 아니면 조금 더 이야기를 나눈다.{early})'
    )


_REASK_RE = re.compile(r"^\s*\S{1,4}\s*[?？]")


def _model_took_consent(row: AiMeditationSession, text: str, reply: str) -> bool:
    """직전 AI 턴이 제안이고, 모델이 회원 답을 동의로 받아 전환 문장(또는 전환 약속·직접 안내)을 말했는가.

    회원 답에 거절·대조·되묻기 표지가 있거나 80자를 넘으면 모델 판단을 따르지 않는다.
    """
    if not _last_ai_offer(row):
        return False
    raw = _prep(text or "").replace("편안", "편함")
    if not raw or len(raw) > _CONSENT_LIMIT:
        return False
    if any(m in raw for m in _REFUSE_MARKERS) or any(m in raw for m in _CONTRAST_MARKERS):
        return False
    if ("?" in raw or "？" in raw) and (not _words(raw) or _words(raw)[0] not in CONSENT_HEADS or _REASK_RE.match(raw)):
        # 물음표는 '좋아요, 어떻게 시작하면 될까요?' 처럼 동의로 시작할 때만 허용한다('네? 무슨 명상이요?' 는 되묻기).
        return False
    said = (reply or "").strip()
    return prompts.TRANSITION_LINE in said or _looks_like_transition_promise(said) or _looks_like_guidance(said)


def _strip_offer_sentences(reply: str) -> str:
    """제안이 허용되지 않는 턴에 모델이 명상을 권했다면 그 문장만 덜어 낸다."""
    kept = [s for s in _SENTENCE_SPLIT.split(reply.strip()) if not _looks_like_offer(s)]
    return " ".join(kept).strip()


def _clean_reply(reply: str, row: AiMeditationSession) -> str:
    """글 대화 모델 답 정리 — 금지어·직접 안내·전환 문구·죽은 약속 제거(SDD-339)."""
    reply = agent_guard.sanitize(reply, fallback=CHAT_FALLBACK)
    if _looks_like_guidance(reply):
        # 글 대화에서 AI 가 명상을 직접 안내하면 안 된다(SDD-339 #3). 안내 문장은 버리고 일상 대화로 돌린다.
        logger.info("[ai_meditation] 글 대화 직접 안내 차단 session=%s", log_id(row.id))
        reply = CHAT_FALLBACK
    if prompts.TRANSITION_LINE in reply:
        # 글 대화에서 모델이 전환 문구를 따라 말해도 제안 없이 생성이 시작되는 것처럼 보이면 안 된다.
        # 모델은 회원이 명상을 원한다고 본 것이므로, 버리지 말고 제안 문장으로 바꿔 다음 '네'에 바로 넘어가게 한다.
        rest = reply.replace(prompts.TRANSITION_LINE, "").strip(" .,\n")
        reply = f"{rest} {prompts.NUDGE_LINE}".strip() if rest else prompts.NUDGE_LINE
    if _looks_like_transition_promise(reply):
        # 전환은 서버가 동의를 판정해서만 한다 — 모델이 약속만 하고 화면이 안 넘어가는 죽은 약속 제거.
        kept = [x for x in _SENTENCE_SPLIT.split(reply) if not _looks_like_transition_promise(x)]
        reply = " ".join(kept).strip(" .,\n") or CHAT_FALLBACK
    return reply


def _merge_pending_weather(db: DBSession, row: AiMeditationSession) -> None:
    """세션 생성 때 캐시 미스였던 날씨가 백그라운드에서 채워졌다면 context_line 에 반영한다(문자열만 저장).

    프로세스 안 메모리에서만 넘겨받는다 — 다른 프로세스가 처리하면 날씨 없이 간다(날씨는 부가 정보).
    """
    weather = med_context.take_pending_weather(str(row.id))
    if not weather:
        return
    items = list(row.transcript or [])
    for k, item in enumerate(items):
        if item.get("role") == "meta" and item.get("context_line"):
            merged = med_context.context_line_with_weather(str(item["context_line"]), weather)
            if merged != item["context_line"]:
                items[k] = {**item, "context_line": merged}
                row.transcript = items
                db.commit()
            return


def send_message(db: DBSession, user_id: str | uuid.UUID, session_id: str, text: str) -> dict:
    row = get_owned_session(db, user_id, session_id)
    _require_talking(row)
    text = text.strip()
    if agent_risk.detect(text):
        _append_transcript(row, [{"role": "user", "text": text}, {"role": "ai", "text": CRISIS_NOTICE}])
        row.turn_count = (row.turn_count or 0) + 1
        _stop_for_safety(db, row)
        return {
            "reply": CRISIS_NOTICE,
            "stop": True,
            "crisis": True,
            "suggest_meditation": False,
            "action": None,
        }

    # SDD-341: 제안이 없어도 회원이 분명히 시작을 청하면('명상 시작해줘') 바로 전환한다. 안전 검사는 위에서 이미 통과했다.
    if is_direct_start_request(text):
        _append_transcript(row, [{"role": "user", "text": text}, {"role": "ai", "text": prompts.TRANSITION_LINE}])
        row.turn_count = (row.turn_count or 0) + 1
        db.commit()
        logger.info("[ai_meditation] 전환 직접 시작 요청(글) session=%s", log_id(row.id))
        return {
            "reply": prompts.TRANSITION_LINE,
            "stop": False,
            "crisis": False,
            "suggest_meditation": False,
            "action": "start_meditation",
        }

    # SDD-339: 안전 검사 통과 후, 직전에 명상 제안이 노출됐고 완결 동의면 LLM 없이 고정 문구로 전환한다.
    if (_last_ai_offer(row) and is_consent_to_pending_offer(text)) or explicit_start_after_offer(list(row.transcript or []), text):
        _append_transcript(row, [{"role": "user", "text": text}, {"role": "ai", "text": prompts.TRANSITION_LINE}])
        row.turn_count = (row.turn_count or 0) + 1
        db.commit()
        logger.info("[ai_meditation] 전환 동의 수락(글) session=%s", log_id(row.id))
        return {
            "reply": prompts.TRANSITION_LINE,
            "stop": False,
            "crisis": False,
            "suggest_meditation": False,
            "action": "start_meditation",
        }

    _merge_pending_weather(db, row)
    transcript_now = list(row.transcript or [])
    nudge = nudge_line(transcript_now, text)
    try:
        state = shape_state(transcript_now, text, offer_state(transcript_now, text))
        system = prompts.build_chat_system(session_opening_line(row), session_context_line(row), _phase_note(state, nudge), live=False)
        contents = _chat_contents(transcript_now, text, session_opening_line(row))
        reply = _generate_text(system, contents, temperature=0.8, max_tokens=512)
        if _model_took_consent(row, text, reply):
            # 낱말 규칙이 놓친 긴 동의('좋아요, 지금 머리를 좀 비우고 싶어요')를 모델이 동의로 받아 전환 문장을 말했다.
            # 음성 경로(모델 도구 호출)와 같이 모델 판단을 따르되, 거절·대조·되묻기 표지가 있으면 따르지 않는다.
            _append_transcript(row, [{"role": "user", "text": text}, {"role": "ai", "text": prompts.TRANSITION_LINE}])
            row.turn_count = (row.turn_count or 0) + 1
            db.commit()
            logger.info("[ai_meditation] 전환 동의 수락(글·모델 판단) session=%s", log_id(row.id))
            return {
                "reply": prompts.TRANSITION_LINE,
                "stop": False,
                "crisis": False,
                "suggest_meditation": False,
                "action": "start_meditation",
            }
        reply = _clean_reply(reply, row)
        if not state["allowed"] and _looks_like_offer(reply):
            if state.get("promote"):
                # 제안 금지 턴이라도 모델이 이미 명상을 권했다면 문장을 지우지 않고 그 턴을 '제안'으로 승격한다
                # (지우면 회원이 '좋아'라고 답해도 전환이 없는 죽은 순간이 된다 — SDD-339 L2-11).
                state = {**state, "allowed": True}
            elif state["n"] < prompts.MIN_USER_TURNS_BEFORE_OFFER:
                # 너무 이른 턴 — 명상 이야기를 빼고 한 번만 다시 만든다.
                retry = _generate_text(
                    prompts.build_chat_system(session_opening_line(row), session_context_line(row), _phase_note({**state, "allowed": False}), live=False)
                    + "\n(방금 답에 명상 이야기가 섞였다. 이번엔 명상을 언급하지 말고 상대 말에만 반응한다.)",
                    contents,
                    temperature=0.8,
                    max_tokens=512,
                )
                reply = _clean_reply(retry, row)
    except LLMUnavailableError:
        db.rollback()
        raise AiMeditationError(503, "AI_MED_LLM_UNAVAILABLE", "지금은 대답하기 어려워요. 잠시 뒤 다시 시도해 주세요.")

    if not state["allowed"] and _looks_like_offer(reply):
        reply = _strip_offer_sentences(reply) or CHAT_FALLBACK
    elif state["force"] and not _looks_like_offer(reply):
        reply = f"{reply} {nudge}"
    if state.get("no_question") and not state["allowed"] and ("?" in reply or "？" in reply):
        # SDD-341: 방금 질문했다면 이번 턴은 질문 없이 — 질문 문장만 덜어 낸다(전부 질문이면 그대로 둔다).
        kept = " ".join(x for x in _SENTENCE_SPLIT.split(reply.strip()) if "?" not in x and "？" not in x).strip()
        reply = kept or reply
    if state.get("ask_shape") and not state["allowed"] and not _asked_shape(reply):
        reply = f"{reply} {prompts.SHAPE_ASK_EXAMPLE}".strip()  # 모델이 도출 질문을 빠뜨렸다면 고정 안내로 보충
    suggest = state["allowed"] and _looks_like_offer(reply)
    ai_item: dict = {"role": "ai", "text": reply}
    if suggest:
        ai_item["offer"] = True  # 제안 카드가 노출된 턴 — 다음 회원 턴의 동의 판정 대상
    elif state.get("ask_shape") and not state["allowed"]:
        ai_item["ask"] = "shape"  # 도출 질문 턴 — 다음 회원 답에서 바로 제안한다
    _append_transcript(row, [{"role": "user", "text": text}, ai_item])
    row.turn_count = (row.turn_count or 0) + 1
    db.commit()
    return {
        "reply": reply,
        "stop": False,
        "crisis": False,
        "suggest_meditation": suggest,
        "action": None,
    }


# ---------------------------------------------------------------------------
# 계획 · 요약
# ---------------------------------------------------------------------------

_DEFAULT_SUMMARY = {
    "tags": ["오늘의 이야기"],
    "line": "오늘 이야기로 만든 명상",
    "technique": "breath",
}


def _clean_tags(raw: Any) -> list[str]:
    tags: list[str] = []
    if isinstance(raw, list):
        for t in raw:
            if isinstance(t, str) and t.strip():
                kept = agent_guard.sanitize(t.strip()[:12], fallback="")
                if kept:
                    tags.append(kept[:12])
            if len(tags) == 3:
                break
    return tags or list(_DEFAULT_SUMMARY["tags"])


def build_plan(llm_out: dict, minutes: int | None) -> tuple[dict, dict]:
    """LLM 출력 → (summary, plan). 값 검증·금지어 정리·요청 minutes 우선."""
    technique = llm_out.get("technique")
    if technique not in prompts.TECHNIQUES:
        technique = "breath"
    llm_minutes = llm_out.get("minutes")
    asked = minutes or (llm_minutes if type(llm_minutes) is int and llm_minutes > 0 else 5)
    chosen = length.clamp_minutes(asked)
    line = agent_guard.sanitize(str(llm_out.get("line") or ""), fallback=_DEFAULT_SUMMARY["line"])[:60]
    title = agent_guard.sanitize(str(llm_out.get("title") or ""), fallback="오늘의 맞춤 명상")[:40]
    summary = {"tags": _clean_tags(llm_out.get("tags")), "line": line, "technique": technique}
    situation = situations.normalize_situation(llm_out.get("situation")) or prompts.DEFAULT_SITUATION
    plan = {"minutes": chosen, "title": title, "situation": situation}
    if asked > length.MAX_MINUTES:
        plan["requested_minutes"] = asked
    if situation == prompts.DEFAULT_SITUATION and llm_out.get("eyes_closed") is False:
        plan["eyes_open"] = True
    return summary, plan


_EYES_STATEMENT_RE = re.compile(r"눈[은을]?\s*(?:못\s*감|감을\s*수\s*(?:가\s*)?없|감으면\s*안|감기\s*(?:힘|어려|곤란))")
_EYES_NO_RE = re.compile(r"^\s*(?:아니|아뇨|안\s*돼|안돼|못|어려|힘들)")


def cannot_close_eyes(transcript: list[dict]) -> bool:
    """회원이 눈을 감을 수 없다고 했는가 — 직접 말했거나, '눈 감고 있을 수 있나' 질문에 아니라고 답했다."""
    asked = False
    for item in transcript:
        role, text = item.get("role"), str(item.get("text", ""))
        if role == "ai":
            asked = "눈" in text and "감" in text and ("?" in text or "？" in text)
        elif role == "user":
            if _EYES_STATEMENT_RE.search(text) or (asked and _EYES_NO_RE.match(text)):
                return True
            asked = False
    return False


def _crisis_error() -> AiMeditationError:
    return AiMeditationError(409, "AI_MED_CRISIS", "안전을 위해 대화를 멈췄어요.")


def make_plan(
    db: DBSession,
    user_id: str | uuid.UUID,
    session_id: str,
    minutes: int | None,
    last_turn_id: str | None = None,
) -> AiMeditationSession:
    """계획 생성 + 명상 생성 태스크 시작.

    talking → preparing. 준비 중/완료(ready) 상태에서 길이를 바꿔 다시 부르면 새 세대(gen)로 재생성한다.
    SDD-339: 안전 우선(위기·미저장 발화가 있으면 거부), 상태·세대 조건부 단일 enqueue, 실패(failed)에서 재시도 가능.
    """
    row = recover_stalled(db, get_owned_session(db, user_id, session_id))
    if row.status == STATUS_STOPPED:
        # 기존 계약 유지 — 안전 종료된 세션의 상태(stopped_safety)는 GET 으로 확인한다.
        raise AiMeditationError(409, "AI_MED_SESSION_CLOSED", "이미 끝난 대화예요.")
    prev_plan = row.plan or {}
    if row.status in (STATUS_PREPARING, STATUS_READY):
        # 같은 요청의 재호출은 그대로 돌려준다(멱등). 길이가 달라질 때만 재생성.
        if minutes is None or minutes == prev_plan.get("minutes"):
            return row
    elif row.status not in (STATUS_TALKING, STATUS_FAILED):
        raise AiMeditationError(409, "AI_MED_SESSION_CLOSED", "이미 끝난 대화예요.")

    transcript = list(row.transcript or [])
    user_items = [i for i in transcript if i.get("role") == "user"]
    if not user_items:
        raise AiMeditationError(422, "AI_MED_EMPTY_TALK", "먼저 오늘 이야기를 들려 주세요.")
    # P0: 마지막 발화의 안전 검사가 끝나기 전에는 만들지 않는다.
    # AI 단독 턴이 마지막이어도 통과한다 — 그 턴이 저장돼 있다면 그 앞의 회원 발화는 이미 모두 저장·안전검사를 마친 것이다(항목은 순서대로 쌓인다).
    if last_turn_id and not any(i.get("turn_id") == last_turn_id for i in transcript if i.get("role") != "meta"):
        raise AiMeditationError(409, "AI_MED_TURN_PENDING", "마지막 이야기를 저장하는 중이에요. 잠시 뒤 다시 시도해 주세요.")
    if any(agent_risk.detect(str(i.get("text", ""))) for i in user_items):
        _stop_for_safety(db, row)
        raise _crisis_error()

    observed_status = row.status
    observed_gen = int(prev_plan.get("gen", 0))
    if observed_gen >= MAX_GENERATIONS:
        raise AiMeditationError(409, "AI_MED_REGEN_LIMIT", "이 대화에서는 더 새로 만들 수 없어요.")
    # SDD-341: 버튼으로 고른 길이가 우선, 없으면 대화에서 회원이 말한 길이(5·10분)를 따른다.
    chosen_minutes = minutes or extract_minutes([str(i.get("text", "")) for i in user_items])
    try:
        llm_out = generate_json(
            prompts.PLAN_SYSTEM, prompts.plan_user_prompt(transcript, length.clamp_minutes(chosen_minutes) if chosen_minutes else None), max_tokens=512, temperature=0.5
        )
    except LLMUnavailableError:
        logger.warning("[ai_meditation] 계획 LLM 실패 — 기본 계획 사용")
        llm_out = {}
    summary, plan = build_plan(llm_out, chosen_minutes)
    # 대화가 끝난 뒤의 재계획(길이 변경·재시도)은 입력이 같다 — 계획 LLM 이 실패·흔들려도 이미 알아낸 상황을 유지한다.
    known = situations.normalize_situation(prev_plan.get("situation"))
    if known:
        plan["situation"] = known
        plan.pop("eyes_open", None)
    if plan["situation"] == prompts.DEFAULT_SITUATION and (prev_plan.get("eyes_open") or cannot_close_eyes(transcript)):
        plan["eyes_open"] = True

    # 조건부 갱신 — LLM 호출 동안 다른 요청이 상태·세대를 바꿨다면 최신 상태만 돌려주고 enqueue 하지 않는다.
    from app.models.ai_meditation import AiMeditationSession as _Row

    locked = db.query(_Row).filter(_Row.id == row.id).populate_existing().with_for_update().first()
    if (
        locked is None
        or locked.status != observed_status
        or int((locked.plan or {}).get("gen", 0)) != observed_gen
    ):
        db.rollback()
        db.refresh(row)
        return row
    plan["gen"] = observed_gen + 1
    locked.summary = summary
    locked.plan = plan
    locked.segments = []
    locked.error = None
    locked.status = STATUS_PREPARING
    db.commit()
    db.refresh(locked)

    from app.tasks.ai_meditation_task import generate_ai_meditation

    try:
        generate_ai_meditation.apply_async(args=[str(locked.id), plan["gen"]])
    except Exception as exc:  # noqa: BLE001
        logger.warning("[ai_meditation] 생성 발행 실패 gen=%d: %s", plan["gen"], _failure_reason(exc))
        again = db.query(_Row).filter(_Row.id == locked.id).populate_existing().with_for_update().first()
        if again is not None and again.status == STATUS_PREPARING and int((again.plan or {}).get("gen", 0)) == plan["gen"]:
            again.status = STATUS_FAILED
            again.error = "ENQUEUE_FAILED"
            db.commit()
            db.refresh(again)
            return again
        db.rollback()
        return locked
    logger.info("[ai_meditation] 생성 시작 session=%s gen=%d minutes=%d", log_id(locked.id), plan["gen"], plan["minutes"])
    return locked


# ---------------------------------------------------------------------------
# SDD-343 — 내 명상 기록(목록·삭제)
# ---------------------------------------------------------------------------

HISTORY_STATUSES = (STATUS_READY, STATUS_DONE)
HISTORY_MAX_LIMIT = 50


def _session_audio_prefix(user_id: uuid.UUID, session_id: uuid.UUID) -> str:
    return f"ai-meditation/{user_id}/{session_id}/"


def _is_history_row(row: AiMeditationSession) -> bool:
    """목록에 보일 기록인가 — 계획이 있고 모든 구간 오디오가 저장된 완료 세션."""
    segments = row.segments or []
    plan = row.plan or {}
    return bool(plan.get("title")) and bool(segments) and all(seg.get("s3_key") or seg.get("state") == "silent" for seg in segments)


def _history_item(row: AiMeditationSession) -> dict:
    plan = row.plan or {}
    summary = row.summary or {}
    return {
        "id": str(row.id),
        "started_at": row.started_at,
        "minutes": int(plan.get("minutes") or 0),
        "title": str(plan.get("title") or ""),
        "line": str(summary.get("line") or ""),
        "tags": [str(t) for t in (summary.get("tags") or [])][:3],
    }


def _encode_cursor(row: AiMeditationSession) -> str:
    return f"{row.started_at.isoformat()}|{row.id}"


def _decode_cursor(cursor: str | None) -> tuple[datetime, uuid.UUID] | None:
    if not cursor:
        return None
    try:
        ts, _, rid = cursor.partition("|")
        return datetime.fromisoformat(ts), _to_uuid(rid)
    except (ValueError, AttributeError):
        raise AiMeditationError(400, "AI_MED_BAD_CURSOR", "목록 위치가 올바르지 않아요.")


def list_history(db: DBSession, user_id: str | uuid.UUID, limit: int = 20, cursor: str | None = None) -> dict:
    """내 완료 기록을 최신순으로. 커서는 (시작 시각, id) 키셋 — 같은 시각이어도 겹침·누락이 없다."""
    uid = _to_uuid(user_id)
    limit = max(1, min(int(limit or 20), HISTORY_MAX_LIMIT))
    after = _decode_cursor(cursor)
    items: list[AiMeditationSession] = []
    has_more = False
    last: tuple[datetime, uuid.UUID] | None = after
    while len(items) <= limit:
        q = db.query(AiMeditationSession).filter(
            AiMeditationSession.user_id == uid,
            AiMeditationSession.status.in_(HISTORY_STATUSES),
            AiMeditationSession.plan.isnot(None),
        )
        if last is not None:
            ts, rid = last
            q = q.filter(
                (AiMeditationSession.started_at < ts)
                | ((AiMeditationSession.started_at == ts) & (AiMeditationSession.id < rid))
            )
        batch = q.order_by(AiMeditationSession.started_at.desc(), AiMeditationSession.id.desc()).limit(limit * 3).all()
        if not batch:
            break
        for row in batch:
            last = (row.started_at, row.id)
            if _is_history_row(row):
                items.append(row)
                if len(items) > limit:
                    has_more = True
                    break
        if has_more or len(batch) < limit * 3:
            break
    page = items[:limit]
    return {
        "items": [_history_item(r) for r in page],
        "next_cursor": _encode_cursor(page[-1]) if has_more and page else None,
    }


def delete_history_session(db: DBSession, user_id: str | uuid.UUID, session_id: str) -> None:
    """본인 기록 삭제 — 저장된 오디오를 먼저 모두 지운 뒤, 대화·요약·계획·구간을 비우고 status=deleted.

    행은 무료 횟수 집계(`_used_count`)를 지키려고 남긴다. S3 삭제가 실패하면 DB 를 바꾸지 않고 502 로 알려 재시도하게 한다.
    """
    from app.services import storage_service

    row = recover_stalled(db, get_owned_session(db, user_id, session_id))
    if row.status in (STATUS_TALKING, STATUS_PREPARING):
        raise AiMeditationError(409, "AI_MED_SESSION_BUSY", "진행 중인 명상은 지울 수 없어요.")
    try:
        storage_service.delete_prefix_everywhere(_session_audio_prefix(row.user_id, row.id))
    except Exception as exc:  # noqa: BLE001
        logger.warning("[ai_meditation] 기록 삭제 중 오디오 삭제 실패 session=%s: %s", log_id(row.id), _failure_reason(exc))
        raise AiMeditationError(502, "AI_MED_DELETE_FAILED", "삭제하지 못했어요. 잠시 뒤에 다시 시도해 주세요.")
    row.status = STATUS_DELETED
    row.transcript = []
    row.summary = None
    row.plan = None
    row.segments = []
    row.feeling = None
    row.error = None
    db.commit()
    logger.info("[ai_meditation] 기록 삭제 session=%s", log_id(row.id))


def finish(db: DBSession, user_id: str | uuid.UUID, session_id: str, feeling: str | None) -> AiMeditationSession:
    row = get_owned_session(db, user_id, session_id)
    if row.status in (STATUS_STOPPED, STATUS_FAILED):
        raise AiMeditationError(409, "AI_MED_SESSION_CLOSED", "이미 끝난 대화예요.")
    if row.status == STATUS_PREPARING and any(s.get("s3_key") for s in row.segments or []):
        # 듣다가 마친 경우 — 다시 들을 수 있게 생성은 끝까지 진행하고, 완성되면 태스크가 done 으로 바꾼다.
        row.plan = {**(row.plan or {}), "finished": True}
    else:
        row.status = STATUS_DONE
    row.feeling = (feeling or "").strip()[:40] or None
    row.finished_at = _now()
    db.commit()
    db.refresh(row)
    return row


# ---------------------------------------------------------------------------
# SDD-345 — 끊긴 생성 복구
# ---------------------------------------------------------------------------


def _stalled(row: AiMeditationSession) -> bool:
    """실행 중이던 태스크가 오래 조용한가. 줄에서 기다리는 중(heartbeat 없음)은 끊김이 아니다."""
    beat = (row.plan or {}).get("heartbeat")
    if row.status != STATUS_PREPARING or not beat:
        return False
    return (_now() - datetime.fromisoformat(beat)).total_seconds() > STALL_SECONDS


def recover_stalled(db: DBSession, row: AiMeditationSession) -> AiMeditationSession:
    """배포 재시작 등으로 죽은 생성 — 한 번만 다시 발행하고, 또 멈추면 만든 만큼으로 마무리한다."""
    if not _stalled(row):
        return row
    from app.tasks import ai_meditation_task as task

    locked = db.query(AiMeditationSession).filter(AiMeditationSession.id == row.id).populate_existing().with_for_update().first()
    if locked is None or not _stalled(locked):
        db.rollback()
        db.refresh(row)
        return row
    plan = {**locked.plan, "heartbeat": None}
    gen = int(plan.get("gen", 0))
    if plan.get("resumed"):
        locked.plan = plan
        db.commit()
        task.finalize_or_fail(str(locked.id), gen)
    else:
        filling = plan.get("stage") == "fill"
        plan["resumed"] = 1
        plan.pop("filled_gen" if filling else "claimed_gen", None)
        locked.plan = plan
        db.commit()
        job = task.fill_ai_meditation if filling else task.generate_ai_meditation
        try:
            job.apply_async(args=[str(locked.id), gen])
        except Exception as exc:  # noqa: BLE001
            logger.warning("[ai_meditation] 생성 재발행 실패: %s", _failure_reason(exc))
            task.finalize_or_fail(str(locked.id), gen)
    db.refresh(row)
    return row


# ---------------------------------------------------------------------------
# 직렬화
# ---------------------------------------------------------------------------

AUDIO_URL_TTL_SEC = 600


def presign_audio(s3_key: str) -> str | None:
    """구간 오디오 presigned GET — 서명만 하므로 네트워크 호출이 없다(10분 유효)."""
    from app.services import storage_service

    if not storage_service.storage_configured():
        return storage_service._stub_url(s3_key)
    try:
        client = storage_service._presign_client()
        content_type = "audio/wav" if s3_key.endswith(".wav") else "audio/mpeg"
        return client.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": settings.s3_bucket,
                "Key": s3_key,
                "ResponseContentType": content_type,
            },
            ExpiresIn=AUDIO_URL_TTL_SEC,
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("[ai_meditation] presign 실패: %s", _failure_reason(exc))
        return None


def serialize_session(row: AiMeditationSession) -> dict:
    from app.tasks.ai_meditation_task import progress_of

    segments = []
    for seg in row.segments or []:
        key = seg.get("s3_key")
        url = presign_audio(key) if key else None
        silent = seg.get("state") == "silent"
        segments.append(
            {
                "index": seg.get("index"),
                "text": seg.get("text", ""),
                "pause_after_s": seg.get("pause_after_s", 0),
                "audio_url": url,
                "duration_s": seg.get("duration_s") if url else None,
                "state": "silent" if silent else "ready" if url else "pending",
                "section": seg.get("section"),
            }
        )
    plan = row.plan or None
    progress = progress_of(
        row.segments or [],
        minutes=int((plan or {}).get("minutes") or 0),
        status=row.status,
        head_done=(plan or {}).get("stage") == "fill",
        degraded=bool((plan or {}).get("degraded")),
    )
    return {
        "id": str(row.id),
        "mode": row.mode,
        "status": row.status,
        "started_at": row.started_at,
        "turn_count": row.turn_count or 0,
        "summary": row.summary or None,
        "plan": (
            {"minutes": plan.get("minutes"), "title": plan.get("title"), "requested_minutes": plan.get("requested_minutes")}
            if plan
            else None
        ),
        "generation": int((plan or {}).get("gen", 0)),
        "opening_line": session_opening_line(row),
        "segments": segments,
        "segments_total": len(segments),
        "segments_ready": progress["ready"],
        "progress": progress,
        "audio_url_ttl_s": AUDIO_URL_TTL_SEC,
        "feeling": row.feeling,
    }
