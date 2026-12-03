"""SDD-338: AI 대화형 맞춤 명상 서비스.

- 상태·동의·무료 횟수, 세션 생성, 임시 토큰 발급, 전사 저장 + 위기 감지, 글 대화, 계획 생성.
- 외부 호출은 모두 Gemini REST(httpx). API 키는 헤더 `x-goog-api-key` 로만 보내고 로그·예외에 남기지 않는다
  (예외 문자열에는 URL·키가 섞일 수 있어 `_failure_reason` 의 클래스·상태만 기록한다).
- HTTP 계약(spec §4)상 글 대화 응답과 계획 요약은 요청 안에서 짧게 호출한다. 긴 작업(명상 문장·TTS)은 Celery 태스크.
"""

from __future__ import annotations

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
from app.services import agent_guard, agent_risk, ai_meditation_prompts as prompts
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

MAX_UTTERANCE_ITEMS = 20
MAX_UTTERANCE_CHARS = 2000

CRISIS_NOTICE = f"지금 많이 힘드시군요. {prompts.CRISIS_LINE}에 바로 연락해 보세요. 언제든 이어서 이야기할 수 있어요."
CHAT_FALLBACK = "그랬군요. 조금 더 이야기해 줄래요?"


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
    if row is None:
        raise AiMeditationError(404, "AI_MED_SESSION_NOT_FOUND", "세션을 찾을 수 없습니다.")
    return row


def create_session(db: DBSession, user_id: str | uuid.UUID, mode: str) -> AiMeditationSession:
    uid = _to_uuid(user_id)
    if not has_consent(db, uid):
        raise AiMeditationError(403, "AI_MED_CONSENT_REQUIRED", "AI 대화 동의가 필요합니다.")
    if _used_count(db, uid) >= max(0, int(settings.ai_meditation_free_sessions)):
        raise AiMeditationError(402, "AI_MED_FREE_LIMIT", "무료 체험을 모두 쓰셨어요.")
    row = AiMeditationSession(
        id=uuid.uuid4(),
        user_id=uid,
        mode=mode,
        status=STATUS_TALKING,
        turn_count=0,
        live_token_count=0,
        transcript=[],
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
    data = _post_json(url, body)
    try:
        parts = data["candidates"][0]["content"]["parts"]
        text = "".join(p.get("text", "") for p in parts).strip()
    except (KeyError, IndexError, TypeError):
        raise LLMUnavailableError("bad_response")
    if not text:
        raise LLMUnavailableError("empty")
    return text


def generate_json(system: str, user_text: str, *, max_tokens: int = 4096, temperature: float = 0.7) -> dict:
    """JSON 모드 텍스트 생성 — 파싱 실패 시 1회 재시도."""
    last_exc: BaseException | None = None
    for _ in (1, 2):
        text = _generate_text(
            system,
            [{"role": "user", "parts": [{"text": user_text}]}],
            json_mode=True,
            temperature=temperature,
            max_tokens=max_tokens,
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
    "description": "회원이 직전 명상 제안에 동의한 경우 맞춤 명상 생성으로 전환한다. 동의했을 때만 호출한다.",
    "parameters": {"type": "OBJECT", "properties": {}},
}


def build_token_request_body(now: datetime | None = None) -> tuple[dict, datetime]:
    """spec §4 임시 토큰 요청 바디 + 만료 시각."""
    now = (now or _now()).astimezone(timezone.utc)
    expire = now + timedelta(minutes=SESSION_TOKEN_TTL_MIN)
    new_session = now + timedelta(minutes=NEW_SESSION_TTL_MIN)
    system = (
        prompts.CHAT_SYSTEM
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
    body, expire = build_token_request_body()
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


_OFFER_HINTS = ("명상",)
_OFFER_ASKS = ("볼까요", "할까요", "해볼래", "해 볼래", "해볼까", "해 볼까", "어때요", "어떠세요")


def _looks_like_offer(text: str) -> bool:
    """AI 문장이 명상을 권하는 말인지 — 제안 노출 턴 기록용(결정적 규칙)."""
    return any(h in text for h in _OFFER_HINTS) and any(a in text for a in _OFFER_ASKS)


_PUNCT = re.compile(r"[\s.,!?…~·\"'“”‘’()\[\]{}<>:;\-–—/^ㅎㅋㅠㅜ]+")
# 완결 동의에 쓰이는 낱말 — 문장의 모든 낱말이 여기에 속할 때만 동의로 본다.
_AFFIRM_WORDS = frozenset(
    {
        "좋아", "좋아요", "좋죠", "좋습니다", "좋아좋아", "응", "응응", "웅", "네", "넵", "넹", "예", "어", "그래", "그래요",
        "그러자", "그럼", "시작하자", "시작해", "시작해요", "시작해줘", "시작할래", "시작할게", "시작해볼래", "시작해볼게",
        "해볼래", "해볼래요", "해볼게", "해볼게요", "해보자", "해봐요", "해요", "해줘", "해주세요", "하자", "할래", "할래요",
        "할게", "할게요", "부탁해", "부탁해요", "오케이", "ok", "okay", "콜", "물론", "물론이죠", "당연하지", "당연하죠",
        "명상", "명상을", "명상해", "명상할래", "명상하자", "지금", "바로", "이제", "한번", "한", "번", "같이", "그렇게", "좋은데",
    }
)
# 거절·보류 표지 — 하나라도 있으면 동의가 아니다.
_REFUSE_MARKERS = (
    "아니", "싫", "말고", "안할", "안 할", "안해", "안 해", "더 얘기", "더 이야기", "얘기 더", "이야기 더", "나중", "다음에",
    "그만", "잠깐", "잠시", "아직", "괜찮", "됐", "별로", "못", "no",
)


def is_clear_consent(text: str) -> bool:
    """직전 명상 제안에 대한 완결 동의인지 — 정규화 후 사전 규칙. 애매하면 False(되묻기)."""
    raw = (text or "").strip().lower()
    if not raw or len(raw) > 30:
        return False
    if any(m in raw for m in _REFUSE_MARKERS):
        return False
    words = [w for w in _PUNCT.sub(" ", raw).split() if w]
    return bool(words) and all(w in _AFFIRM_WORDS for w in words)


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


def _chat_contents(transcript: list[dict], new_text: str) -> list[dict]:
    """Gemini 턴 목록 — 첫 턴은 사용자여야 하므로 AI 첫 인사는 가상 시작 턴 뒤에 둔다."""
    contents: list[dict] = [
        {"role": "user", "parts": [{"text": "(대화 시작)"}]},
        {"role": "model", "parts": [{"text": prompts.OPENING_LINE}]},
    ]
    for item in transcript:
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

    # SDD-339: 안전 검사 통과 후, 직전에 명상 제안이 노출됐고 완결 동의면 LLM 없이 고정 문구로 전환한다.
    if _last_ai_offer(row) and is_clear_consent(text):
        _append_transcript(row, [{"role": "user", "text": text}, {"role": "ai", "text": prompts.TRANSITION_LINE}])
        row.turn_count = (row.turn_count or 0) + 1
        db.commit()
        logger.info("[ai_meditation] 전환 동의 수락(글) session=%s", row.id)
        return {
            "reply": prompts.TRANSITION_LINE,
            "stop": False,
            "crisis": False,
            "suggest_meditation": False,
            "action": "start_meditation",
        }

    try:
        reply = _generate_text(
            prompts.CHAT_SYSTEM,
            _chat_contents(list(row.transcript or []), text),
            temperature=0.8,
            max_tokens=512,
        )
    except LLMUnavailableError:
        db.rollback()
        raise AiMeditationError(503, "AI_MED_LLM_UNAVAILABLE", "지금은 대답하기 어려워요. 잠시 뒤 다시 시도해 주세요.")

    reply = agent_guard.sanitize(reply, fallback=CHAT_FALLBACK)
    suggest = (row.turn_count or 0) + 1 >= prompts.SUGGEST_AFTER_TURNS
    ai_item: dict = {"role": "ai", "text": reply}
    if suggest:
        ai_item["offer"] = True  # 제안 카드가 노출된 턴 — 다음 회원 턴의 동의 판정 대상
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
    chosen = minutes if minutes in (5, 10) else (llm_minutes if llm_minutes in (5, 10) else 5)
    line = agent_guard.sanitize(str(llm_out.get("line") or ""), fallback=_DEFAULT_SUMMARY["line"])[:60]
    title = agent_guard.sanitize(str(llm_out.get("title") or ""), fallback="오늘의 맞춤 명상")[:40]
    summary = {"tags": _clean_tags(llm_out.get("tags")), "line": line, "technique": technique}
    plan = {"minutes": chosen, "title": title}
    return summary, plan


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
    row = get_owned_session(db, user_id, session_id)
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
    if last_turn_id and not any(i.get("turn_id") == last_turn_id for i in user_items):
        raise AiMeditationError(409, "AI_MED_TURN_PENDING", "마지막 이야기를 저장하는 중이에요. 잠시 뒤 다시 시도해 주세요.")
    if any(agent_risk.detect(str(i.get("text", ""))) for i in user_items):
        _stop_for_safety(db, row)
        raise _crisis_error()

    observed_status = row.status
    observed_gen = int(prev_plan.get("gen", 0))
    try:
        llm_out = generate_json(
            prompts.PLAN_SYSTEM, prompts.plan_user_prompt(transcript, minutes), max_tokens=512, temperature=0.5
        )
    except LLMUnavailableError:
        logger.warning("[ai_meditation] 계획 LLM 실패 — 기본 계획 사용")
        llm_out = {}
    summary, plan = build_plan(llm_out, minutes)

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
    logger.info("[ai_meditation] 생성 시작 session=%s gen=%d minutes=%d", locked.id, plan["gen"], plan["minutes"])
    return locked


def finish(db: DBSession, user_id: str | uuid.UUID, session_id: str, feeling: str | None) -> AiMeditationSession:
    row = get_owned_session(db, user_id, session_id)
    if row.status in (STATUS_STOPPED, STATUS_FAILED):
        raise AiMeditationError(409, "AI_MED_SESSION_CLOSED", "이미 끝난 대화예요.")
    row.status = STATUS_DONE
    row.feeling = (feeling or "").strip()[:40] or None
    row.finished_at = _now()
    db.commit()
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
    segments = []
    ready = 0
    for seg in row.segments or []:
        key = seg.get("s3_key")
        url = presign_audio(key) if key else None
        if url:
            ready += 1
        segments.append(
            {
                "index": seg.get("index"),
                "text": seg.get("text", ""),
                "pause_after_s": seg.get("pause_after_s", 0),
                "audio_url": url,
                "duration_s": seg.get("duration_s") if url else None,
            }
        )
    plan = row.plan or None
    return {
        "id": str(row.id),
        "mode": row.mode,
        "status": row.status,
        "started_at": row.started_at,
        "turn_count": row.turn_count or 0,
        "summary": row.summary or None,
        "plan": ({"minutes": plan.get("minutes"), "title": plan.get("title")} if plan else None),
        "generation": int((plan or {}).get("gen", 0)),
        "segments": segments,
        "segments_total": len(segments),
        "segments_ready": ready,
        "feeling": row.feeling,
    }
