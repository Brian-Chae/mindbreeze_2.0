"""SDD-338: AI 맞춤 명상 생성 태스크.

문장 JSON 생성 → 구간 먼저 저장(오디오 없이) → 구간별 TTS(동시 4, index 순서 우선) → 구간 음량 맞춤 →
WAV→MP3(ffmpeg, 없으면 WAV 그대로) → S3 업로드 → 구간 준비될 때마다 커밋. 앱은 GET 폴링으로 준비된 구간부터 재생한다.
쉼(침묵)은 오디오에 굽지 않고 `pause_after_s` 데이터로만 보낸다(D7).
"""

from __future__ import annotations

import base64
import hashlib
import io
import logging
import math
import re
import subprocess
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass
from datetime import datetime, timezone

import numpy as np
from celery.exceptions import SoftTimeLimitExceeded

from app.config import settings
from app.core.celery_app import celery_app
from app.services import agent_guard, ai_meditation_length as length, ai_meditation_prompts as prompts
from app.services import ai_meditation_situation as situations
from app.services.agent_llm import LLMUnavailableError, _failure_reason

logger = logging.getLogger(__name__)


def _log_id(session_id: object) -> str:
    """로그용 세션 식별자 — sha256 앞 8자(SDD-339 L1-23, UUID 원문은 남기지 않는다)."""
    return hashlib.sha256(str(session_id).encode("utf-8")).hexdigest()[:8]

TTS_CONCURRENCY = 4
TTS_TIMEOUT_SEC = 60.0
FFMPEG_TIMEOUT_SEC = 30
SCRIPT_TIMEOUT_SEC = 60.0
SOFT_TIME_LIMIT_SEC = 900
TIME_LIMIT_SEC = 960
SHORT_BUNDLE = 3  # 10분 이하: 이 구간까지 실패하면 전체 실패, 뒤는 침묵 대체
DEGRADED_RATIO = 0.3
SYLLABLES_PER_SEC = 4.0  # 한국어 낭독 속도(초당 음절) — 길이 추정용
LENGTH_TOLERANCE = 0.15
MIN_PAUSE_S = 1.0
MAX_PAUSE_S = 30.0
TARGET_RMS_DBFS = -21.0  # 구간 낭독 음량 목표(발화부 RMS)
PEAK_LIMIT_DBFS = -1.0
MAX_GAIN_DB = 12.0  # 잡음만 있는 음원이 과증폭되지 않게
GATE_DB = 30.0  # 가장 큰 프레임보다 이만큼 작은 프레임은 쉼으로 보고 측정에서 뺀다

ERR_TTS_FAILED = "TTS_FAILED"
ERR_SCRIPT_FAILED = "SCRIPT_FAILED"
ERR_DISABLED = "DISABLED"


# ---------------------------------------------------------------------------
# 길이 계산 (순수 함수)
# ---------------------------------------------------------------------------

_NON_SPEECH = re.compile(r"[\s.,!?…·\"'“”‘’()\[\]{}<>:;~\-–—/]+")


def estimate_speech_s(text: str) -> float:
    """낭독 시간 추정 — 공백·부호를 뺀 글자 수 ÷ 초당 음절."""
    return len(_NON_SPEECH.sub("", text)) / SYLLABLES_PER_SEC


def total_estimated_s(segments: list[dict]) -> float:
    return sum(estimate_speech_s(s["text"]) + float(s["pause_after_s"]) for s in segments)


def fit_pauses(segments: list[dict], minutes: int) -> list[dict]:
    """쉼 합 + 낭독 추정이 목표 ±15% 를 벗어나면 쉼 초를 비례 조정한 새 목록을 돌려준다(LLM 재호출 없음)."""
    target = minutes * 60.0
    speech = sum(estimate_speech_s(s["text"]) for s in segments)
    pauses = sum(float(s["pause_after_s"]) for s in segments)
    total = speech + pauses
    if total <= 0 or abs(total - target) <= target * LENGTH_TOLERANCE or pauses <= 0:
        return [dict(s) for s in segments]
    want_pauses = max(target - speech, len(segments) * MIN_PAUSE_S)
    ratio = want_pauses / pauses
    return [
        {**s, "pause_after_s": round(min(MAX_PAUSE_S, max(MIN_PAUSE_S, float(s["pause_after_s"]) * ratio)), 1)}
        for s in segments
    ]


def parse_script(raw: dict) -> tuple[str, list[dict]]:
    """LLM 출력 → (title, 검증된 구간 목록). 금지 문장은 제거하고 빈 구간은 버린다."""
    title = agent_guard.sanitize(str(raw.get("title") or ""), fallback="오늘의 맞춤 명상")[:40]
    out: list[dict] = []
    items = raw.get("segments")
    if not isinstance(items, list):
        return title, out
    for item in items:
        if not isinstance(item, dict):
            continue
        text = agent_guard.sanitize(str(item.get("text") or ""), fallback="").strip()
        if not text:
            continue
        try:
            pause = float(item.get("pause_after_s", 5))
        except (TypeError, ValueError):
            pause = 5.0
        pause = min(MAX_PAUSE_S, max(MIN_PAUSE_S, pause))
        out.append({"index": len(out), "text": text, "pause_after_s": round(pause, 1)})
    return title, out


def generate_segments(transcript: list[dict], summary: dict, plan: dict) -> list[dict]:
    """명상 문장 생성 + 상황 충돌 검증. 충돌하면 1회만 다시 만들고, 남은 충돌은 문장 단위로 보정한다."""
    from app.services import ai_meditation_service as svc

    situation = situations.rule_key(plan)
    system = prompts.build_script_system(situation)
    user = prompts.script_user_prompt(transcript, summary, plan)

    def _once(user_text: str) -> list[dict]:
        raw = svc.generate_json(system, user_text, max_tokens=8192, temperature=0.7)
        return parse_script(raw)[1]

    segments = _once(user)
    hits = situations.script_conflicts(segments, situation)
    if hits:
        logger.info("[ai_meditation] 상황 충돌 %d건 — 재생성 situation=%s", len(hits), situation)
        found = ", ".join(sorted(set(hits)))
        try:
            retry = _once(f"{user}\n(방금 쓴 안내문에 이 상황에서 할 수 없는 표현이 있었다: {found}. 모두 빼고 다시 쓴다.)")
        except LLMUnavailableError as exc:
            logger.warning("[ai_meditation] 재생성 실패 — 첫 결과를 보정: %s", exc)
            retry = []
        if retry and len(situations.script_conflicts(retry, situation)) < len(hits):
            segments = retry
    return situations.repair_segments(segments, situation)


# ---------------------------------------------------------------------------
# 오디오 변환
# ---------------------------------------------------------------------------


def pcm_to_wav(pcm: bytes, rate: int = 24000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


def wav_duration_s(wav_bytes: bytes) -> float:
    with wave.open(io.BytesIO(wav_bytes), "rb") as w:
        return round(w.getnframes() / float(w.getframerate()), 2)


def normalize_audio_to_wav(data: bytes, mime: str) -> bytes:
    """응답 오디오를 WAV 로 통일한다 — RIFF 면 그대로, 아니면 PCM16 으로 보고 헤더를 씌운다."""
    if data[:4] == b"RIFF" or "wav" in mime.lower():
        return data
    m = re.search(r"rate=(\d+)", mime)
    return pcm_to_wav(data, int(m.group(1)) if m else 24000)


def normalize_loudness(wav_bytes: bytes) -> bytes:
    """구간마다 다른 낭독 크기를 목표 음량으로 맞춘다 — 16bit PCM WAV 만, 그 밖·무음은 원본 그대로.

    게인 = 목표 − 발화부 RMS(20ms 프레임, 무음 제외). ±MAX_GAIN_DB, 피크는 PEAK_LIMIT_DBFS 이내.
    구간은 병렬 생성되고 준비되는 대로 재생되므로, 서로 비교하지 않고 고정 목표를 쓴다.
    """
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as w:
            params = w.getparams()
            frames = w.readframes(w.getnframes())
        if params.sampwidth != 2:
            return wav_bytes
        x = np.frombuffer(frames, dtype="<i2").astype(np.float64) / 32768.0
        size = max(1, int(params.framerate * 0.02) * params.nchannels)
        power = np.array([np.mean(np.square(x[i : i + size])) for i in range(0, len(x), size)])
        if power.size == 0 or power.max() <= 0:
            return wav_bytes
        rms_db = 10 * np.log10(np.mean(power[power >= power.max() * 10 ** (-GATE_DB / 10)]))
        gain_db = min(MAX_GAIN_DB, max(-MAX_GAIN_DB, TARGET_RMS_DBFS - rms_db))
        gain_db = min(gain_db, PEAK_LIMIT_DBFS - 20 * np.log10(np.max(np.abs(x))))
        y = np.clip(np.round(x * 10 ** (gain_db / 20) * 32768.0), -32768, 32767).astype("<i2")
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            # 원본 nframes 는 옮기지 않는다 — 스트리밍 WAV 는 길이 자리에 0xFFFFFFFF 를 둔다
            w.setnchannels(params.nchannels)
            w.setsampwidth(params.sampwidth)
            w.setframerate(params.framerate)
            w.writeframes(y.tobytes())
        return buf.getvalue()
    except (wave.Error, EOFError, ValueError):
        return wav_bytes


def wav_to_mp3(wav_bytes: bytes) -> bytes | None:
    """ffmpeg 로 MP3(64k mono) 변환 — 실패·미설치면 None(호출부가 WAV 를 그대로 올린다)."""
    try:
        proc = subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", "pipe:0", "-ac", "1", "-b:a", "64k", "-f", "mp3", "pipe:1"],
            input=wav_bytes,
            capture_output=True,
            timeout=FFMPEG_TIMEOUT_SEC,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0 or not proc.stdout:
        return None
    return proc.stdout


# ---------------------------------------------------------------------------
# TTS
# ---------------------------------------------------------------------------


TTS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"


def tts_request_body(text: str) -> dict:
    """Interactions API 바디 — 낭독 스타일은 본문에 섞지 않고 annotations 로 분리한다.

    본문 앞에 지시문을 붙이면 TTS 가 지시문까지 소리 내어 읽는다(2026-12-03 통합 시험 실측,
    Chatbank tts.py 와 같은 결론). 이 형식은 지시문 미낭독·mime audio/wav 로 실측 확인.
    """
    return {
        "model": settings.ai_meditation_tts_model,
        "input": [{
            "type": "user_input",
            "content": [{
                "type": "text",
                "text": text,
                "annotations": [{"type": "speech_metadata", "style": prompts.tts_style(settings.ai_meditation_voice)}],
            }],
        }],
        "response_format": {"type": "audio"},
        "generation_config": {"speech_config": [{"voice": settings.ai_meditation_voice}]},
    }


def _find_audio(obj: object) -> dict | None:
    """응답 JSON 에서 base64 오디오 `data` 를 가진 dict 를 찾는다(steps[].content[] 구조)."""
    if isinstance(obj, dict):
        if isinstance(obj.get("data"), str) and len(obj["data"]) > 1000:
            return obj
        for v in obj.values():
            found = _find_audio(v)
            if found:
                return found
    elif isinstance(obj, list):
        for v in obj:
            found = _find_audio(v)
            if found:
                return found
    return None


def call_tts(text: str) -> bytes:
    """Gemini TTS 1회 호출 → WAV 바이트. 키는 헤더로만 보내고 예외 문자열은 밖으로 내보내지 않는다."""
    import httpx

    try:
        res = httpx.post(
            TTS_URL,
            headers={"x-goog-api-key": settings.gemini_api_key, "Content-Type": "application/json"},
            json=tts_request_body(text),
            timeout=TTS_TIMEOUT_SEC,
        )
        res.raise_for_status()
        found = _find_audio(res.json())
        if not found:
            raise ValueError("오디오 없음")
        data = base64.b64decode(found["data"])
        mime = str(found.get("mime_type") or found.get("mimeType") or "")
        return normalize_audio_to_wav(data, mime)
    except Exception as exc:  # noqa: BLE001
        raise LLMUnavailableError(_failure_reason(exc)) from None


@dataclass(frozen=True)
class SegmentAudio:
    index: int
    s3_key: str
    duration_s: float


def synthesize_and_upload(index: int, text: str, key_prefix: str) -> SegmentAudio:
    """구간 1개 — TTS(1회 재시도) → 음량 맞춤 → MP3 변환(실패 시 WAV) → S3 업로드. 스레드에서 실행(DB 접근 없음)."""
    from app.services import storage_service

    last: BaseException | None = None
    wav: bytes | None = None
    for attempt in (1, 2):
        try:
            wav = call_tts(text)
            break
        except LLMUnavailableError as exc:
            last = exc
            logger.warning("[ai_meditation] TTS 실패 index=%d (%d/2): %s", index, attempt, exc)
    if wav is None:
        raise LLMUnavailableError(str(last))
    wav = normalize_loudness(wav)
    duration = wav_duration_s(wav)
    mp3 = wav_to_mp3(wav)
    if mp3 is not None:
        key, body, ctype = f"{key_prefix}/{index}.mp3", mp3, "audio/mpeg"
    else:
        key, body, ctype = f"{key_prefix}/{index}.wav", wav, "audio/wav"
    if not storage_service.upload_bytes(key, body, content_type=ctype):
        raise LLMUnavailableError("upload_failed")
    return SegmentAudio(index=index, s3_key=key, duration_s=duration)


# ---------------------------------------------------------------------------
# 태스크
# ---------------------------------------------------------------------------


def _load(db, session_id: str, gen: int | None, *, lock: bool = False):
    """아직 이 세대(gen)가 유효한 preparing 세션이면 행을, 아니면 None."""
    from app.models.ai_meditation import AiMeditationSession

    query = db.query(AiMeditationSession).filter(AiMeditationSession.id == session_id)
    if lock:
        query = query.populate_existing().with_for_update()
    row = query.first()
    if row is None or row.status != "preparing":
        return None
    if gen is not None and (row.plan or {}).get("gen") != gen:
        return None
    return row


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _claim(db, session_id: str, gen: int | None, key: str = "claimed_gen"):
    """(session, gen) 을 원자적으로 한 번만 획득한다 — 중복 배달된 같은 세대는 건너뛴다.

    행 잠금(SELECT … FOR UPDATE) 아래에서 plan[key] 를 확인·기록한다. gen 이 없는(구형) 호출은 획득 없이 통과.
    """
    row = _load(db, session_id, None, lock=True)
    if row is None:
        return None
    plan = dict(row.plan or {})
    if gen is not None:
        if plan.get("gen") != gen or plan.get(key) == gen:
            return None
        plan[key] = gen
        plan["heartbeat"] = _now_iso()
        row.plan = plan
        db.commit()
        db.refresh(row)
    return row


def _fail(session_id: str, gen: int | None, code: str) -> None:
    from app.core.database import SessionLocal

    with SessionLocal() as db:
        row = _load(db, session_id, gen)
        if row is not None:
            row.status = "failed"
            row.error = code
            db.commit()


def _update(session_id: str, gen: int | None, change) -> bool:
    """행 잠금 아래에서 change(row) 를 적용하고 heartbeat 를 남긴다. 세대가 무효면 False."""
    from app.core.database import SessionLocal

    with SessionLocal() as db:
        row = _load(db, session_id, gen, lock=True)
        if row is None:
            return False
        row.plan = {**(row.plan or {}), "heartbeat": _now_iso()}
        change(row)
        db.commit()
        return True


def _snapshot(session_id: str, gen: int | None):
    from app.core.database import SessionLocal

    with SessionLocal() as db:
        row = _load(db, session_id, gen)
        if row is None:
            return None
        return (
            list(row.transcript or []),
            dict(row.summary or {}),
            dict(row.plan or {}),
            [dict(s) for s in row.segments or []],
            str(row.user_id),
        )


def _done(segment: dict) -> bool:
    return bool(segment.get("s3_key")) or segment.get("state") == "silent"


def progress_of(
    segments: list[dict], *, minutes: int, status: str, head_done: bool = False, degraded: bool = False
) -> dict:
    """생성 진행 상태 — 0번부터 이어진 준비분으로 재생 가능 여부를 정한다."""
    prefix = 0
    prefix_s = 0.0
    for segment in segments:
        if not _done(segment):
            break
        prefix += 1
        prefix_s += float(segment.get("duration_s") or 0) + float(segment.get("pause_after_s") or 0)
    total = len(segments)
    if status in ("ready", "done"):
        playable = total > 0
    elif length.is_long(minutes):
        playable = prefix > 0 and (head_done or prefix_s >= length.BUNDLE_SECONDS or prefix == total)
    else:
        playable = prefix > 0
    return {
        "total": total,
        "ready": sum(1 for s in segments if _done(s)),
        "ready_prefix": prefix,
        "ready_prefix_s": round(prefix_s, 1),
        "playable": playable,
        "degraded": degraded,
    }


# ---------------------------------------------------------------------------
# 긴 명상 대본 · 배치
# ---------------------------------------------------------------------------


def _clean_part(items: object, key: str | None, *, additions: bool = False) -> list[dict]:
    segments = parse_script({"segments": items})[1]
    return situations.repair_segments(segments, key, additions=additions)


def generate_head(transcript: list[dict], summary: dict, plan: dict) -> tuple[list, list, list]:
    """1차 대본 (도입, 앵커, 마무리). 부족하면 1회 다시 만들고 그래도 부족하면 실패."""
    from app.services import ai_meditation_service as svc

    key = situations.rule_key(plan)
    shape = length.shape(int(plan["minutes"]))
    request = f"intro {shape.intro}개, anchors {shape.anchors}개, closing {shape.closing}개."
    system = prompts.build_long_system(prompts.HEAD_SCRIPT_SYSTEM, key)
    user = prompts.long_user_prompt(transcript, summary, plan, request)
    for _ in (1, 2):
        raw = svc.generate_json(system, user, max_tokens=8192, temperature=0.7, timeout=SCRIPT_TIMEOUT_SEC)
        intro = parse_script({"segments": raw.get("intro")})[1][: shape.intro]
        closing = parse_script({"segments": raw.get("closing")})[1][-shape.closing :]
        anchors = _clean_part(raw.get("anchors"), key)[: shape.anchors]
        if len(intro) >= 3 and len(closing) >= 2 and len(anchors) >= 3:
            joined = situations.repair_segments(intro + closing, key)
            safety = situations.RULES[key].safety_line if key else ""
            texts = [a["text"] for a in anchors] + ([safety] if safety else [])
            return joined[: len(intro)], texts, joined[len(intro) :]
    raise LLMUnavailableError("script_too_short")


def layout_long(intro: list[dict], anchors: list[str], closing: list[dict], plan: dict) -> list[dict]:
    """구간 자리를 확정한다 — 이후 개수·순서는 바뀌지 않는다. 본문 자리는 비워 두고 앵커 자리는 바로 채운다."""
    minutes = int(plan["minutes"])
    shape = length.shape(minutes)
    cap = length.pause_cap(situations.rule_key(plan))
    head = [{**s, "section": "intro"} for s in intro]
    # 도입만으로 재생 시작 분량(3분)을 넘기도록 짧은 쉼을 늘린다.
    short_by = length.BUNDLE_SECONDS + 20 - total_estimated_s(head)
    if short_by > 0:
        head = [{**s, "pause_after_s": round(min(MAX_PAUSE_S, s["pause_after_s"] + short_by / len(head)), 1)} for s in head]
    tail = [{**s, "section": "closing"} for s in closing]
    tail[-1] = {**tail[-1], "pause_after_s": 7.0}

    remaining = minutes * 60 - total_estimated_s(head) - total_estimated_s(tail)
    anchor_s = sum(estimate_speech_s(a) for a in anchors) / len(anchors)
    need = (remaining - shape.body * (length.BODY_SPEECH_S - anchor_s)) / (cap * 0.9 + anchor_s)
    count = max(shape.slots - len(head) - len(tail), math.ceil(need))
    body_at = {int((k + 0.5) * count / shape.body) for k in range(shape.body)}
    middle: list[dict] = []
    used = 0
    for i in range(count):
        if i in body_at:
            middle.append({"text": "", "section": "middle", "kind": "body"})
        else:
            middle.append({"text": anchors[used % len(anchors)], "section": "middle", "kind": "anchor"})
            used += 1
    segments = head + _fit_middle(middle, remaining, cap) + tail
    return [{**s, "index": i} for i, s in enumerate(segments)]


def _fit_middle(middle: list[dict], remaining: float, cap: float) -> list[dict]:
    """가운데 구간의 쉼을 고르게 나눠 목표 길이를 맞춘다."""
    speech = sum(estimate_speech_s(s["text"]) if s["text"] else length.BODY_SPEECH_S for s in middle)
    pause = round(min(cap, max(MIN_PAUSE_S, (remaining - speech) / max(1, len(middle)))), 1)
    return [{**s, "pause_after_s": pause} for s in middle]


def fill_body(segments: list[dict], texts: list[str], plan: dict) -> list[dict]:
    """본문 자리에 2차 대본을 넣는다. 모자란 자리는 앵커로 채우고(남는 문장은 버림) 쉼을 다시 맞춘다."""
    anchors = list(dict.fromkeys(s["text"] for s in segments if s.get("kind") == "anchor"))
    queue = iter(texts)
    out: list[dict] = []
    filled = 0
    for s in segments:
        if s.get("kind") == "body" and not s["text"] and not _done(s):
            text = next(queue, None)
            if text is None:
                text = anchors[filled % len(anchors)]
                filled += 1
            s = {**s, "text": text}
        out.append(s)
    outer = [s for s in out if s.get("section") != "middle"]
    middle = [s for s in out if s.get("section") == "middle"]
    fitted = iter(_fit_middle(middle, int(plan["minutes"]) * 60 - total_estimated_s(outer), length.pause_cap(situations.rule_key(plan))))
    return [next(fitted) if s.get("section") == "middle" else s for s in out]


def generate_body(transcript: list[dict], summary: dict, plan: dict, segments: list[dict]) -> list[str]:
    """2차 대본(본문 문장). 실패해도 명상은 이어져야 하므로 빈 목록을 돌려준다."""
    from app.services import ai_meditation_service as svc

    key = situations.rule_key(plan)
    count = sum(1 for s in segments if s.get("kind") == "body" and not s["text"])
    if not count:
        return []
    intro = " ".join(s["text"] for s in segments if s.get("section") == "intro")
    request = f"앞에서 이렇게 시작했다: {intro}\n이어지는 본문 segments {count}개."
    try:
        raw = svc.generate_json(
            prompts.build_long_system(prompts.MIDDLE_SCRIPT_SYSTEM, key),
            prompts.long_user_prompt(transcript, summary, plan, request),
            max_tokens=8192,
            temperature=0.7,
            timeout=SCRIPT_TIMEOUT_SEC,
        )
    except LLMUnavailableError as exc:
        logger.warning("[ai_meditation] 본문 생성 실패 — 앵커로 채움: %s", exc)
        return []
    return [s["text"] for s in _clean_part(raw.get("segments"), key)]


# ---------------------------------------------------------------------------
# 합성
# ---------------------------------------------------------------------------


class _Stale(Exception):
    """재생성·삭제로 이 세대가 무효가 됐다."""


def _synthesize(session_id: str, gen: int | None, segments: list[dict], prefix: str, *, must: set[int]) -> bool:
    """음원이 없는 구간을 순서대로 합성한다. 같은 문장은 한 번만, 실패분은 마지막에 한 번 더.

    must 에 든 구간이 끝내 실패하면 False(호출부가 전체 실패 처리).
    """
    wanted: dict[str, list[int]] = {}
    for s in segments:
        if s["text"] and not _done(s):
            wanted.setdefault(s["text"], []).append(s["index"])
    pending = list(wanted)
    for _ in (1, 2):
        failed: list[str] = []
        pool = ThreadPoolExecutor(max_workers=TTS_CONCURRENCY, thread_name_prefix="ai-med-tts")
        try:
            futures = {pool.submit(synthesize_and_upload, wanted[text][0], text, prefix): text for text in pending}
            for fut in as_completed(futures):
                text = futures[fut]
                try:
                    audio = fut.result()
                except SoftTimeLimitExceeded:
                    raise
                except Exception as exc:  # noqa: BLE001
                    logger.warning("[ai_meditation] 구간 실패 index=%d: %s", wanted[text][0], _failure_reason(exc))
                    failed.append(text)
                    continue
                indexes = set(wanted[text])

                def _store(row, audio=audio, indexes=indexes) -> None:
                    row.segments = [
                        {**s, "s3_key": audio.s3_key, "duration_s": audio.duration_s} if s.get("index") in indexes else s
                        for s in (row.segments or [])
                    ]

                if not _update(session_id, gen, _store):
                    raise _Stale()
        finally:
            pool.shutdown(wait=True, cancel_futures=True)
        pending = [t for t in pending if t in failed]
        if not pending:
            break
    return not any(must & set(wanted[text]) for text in pending)


def finalize(session_id: str, gen: int | None) -> int:
    """음원이 없는 자리를 앵커 → 침묵 순으로 메우고 완성 처리한다. 구간 수는 바꾸지 않는다."""
    counted = {"total": 0}

    def _apply(row) -> None:
        segments = list(row.segments or [])
        spare = [s for s in segments if s.get("kind") == "anchor" and s.get("s3_key")]
        out: list[dict] = []
        replaced = 0
        for s in segments:
            if not _done(s):
                if spare:
                    src = spare[replaced % len(spare)]
                    s = {**s, "text": src["text"], "s3_key": src["s3_key"], "duration_s": src.get("duration_s")}
                else:
                    speech = estimate_speech_s(s["text"]) if s["text"] else length.BODY_SPEECH_S
                    s = {**s, "text": "", "state": "silent", "pause_after_s": round(speech + float(s["pause_after_s"]), 1)}
                replaced += 1
            out.append(s)
        row.segments = out
        plan = {**row.plan, "heartbeat": None}
        if out and replaced / len(out) > DEGRADED_RATIO:
            plan["degraded"] = True
        row.plan = plan
        row.status = "done" if plan.get("finished") else "ready"
        counted["total"] = len(out)

    if _update(session_id, gen, _apply):
        logger.info("[ai_meditation] 생성 완료 session=%s gen=%s segments=%d", _log_id(session_id), gen, counted["total"])
    return counted["total"]


def _bundle(segments: list[dict]) -> list[dict]:
    """재생을 시작하려면 반드시 있어야 하는 앞부분."""
    intro = [s for s in segments if s.get("section") == "intro"]
    return intro or segments[:SHORT_BUNDLE]


def finalize_or_fail(session_id: str, gen: int | None) -> None:
    snap = _snapshot(session_id, gen)
    if snap is None:
        return
    segments = snap[3]
    if segments and all(s.get("s3_key") for s in _bundle(segments)):
        finalize(session_id, gen)
    else:
        _fail(session_id, gen, ERR_TTS_FAILED)


def _prefix(user_id: str, session_id: str, gen: int | None) -> str:
    # 세대별 prefix — 구세대의 늦은 업로드가 신세대 파일을 덮어쓰지 못한다(기존 저장 키는 s3_key 그대로 읽힘).
    return f"ai-meditation/{user_id}/{session_id}" + (f"/g{gen}" if gen else "")


def _failed(session_id: str, gen: int | None, code: str) -> dict:
    logger.info("[ai_meditation] 생성 실패 session=%s gen=%s code=%s", _log_id(session_id), gen, code)
    _fail(session_id, gen, code)
    return {"status": "failed", "error": code}


def run_generation(session_id: str, gen: int | None = None) -> dict:
    """첫 태스크 — 10분 이하는 끝까지, 11분 이상은 도입·앵커·마무리까지 만들고 fill 을 발행한다."""
    from app.core.database import SessionLocal

    if not settings.ai_meditation_enabled:
        _failed(session_id, gen, ERR_DISABLED)
        return {"status": "disabled"}

    with SessionLocal() as db:
        if _claim(db, session_id, gen) is None:
            return {"status": "skipped"}
    snap = _snapshot(session_id, gen)
    if snap is None:
        return {"status": "skipped"}
    transcript, summary, plan, segments, user_id = snap
    long = length.is_long(int(plan.get("minutes", 5)))

    if not segments:  # 이어 만들기라면 저장된 자리를 그대로 쓴다
        try:
            if long:
                segments = layout_long(*generate_head(transcript, summary, plan), plan)
            else:
                segments = fit_pauses(generate_segments(transcript, summary, plan), int(plan.get("minutes", 5)))
        except LLMUnavailableError as exc:
            logger.warning("[ai_meditation] 문장 생성 실패: %s", exc)
            return _failed(session_id, gen, ERR_SCRIPT_FAILED)
        if not segments:
            return _failed(session_id, gen, ERR_SCRIPT_FAILED)
        if not _update(session_id, gen, lambda row: setattr(row, "segments", segments)):
            return {"status": "skipped"}

    # 합성 순서: 도입 → 앵커 → 마무리 (10분 이하는 index 순)
    order = {"intro": 0, "middle": 1, "closing": 2}
    queue = sorted(segments, key=lambda s: (order.get(s.get("section"), 0), s["index"]))
    try:
        ok = _synthesize(session_id, gen, queue, _prefix(user_id, session_id, gen), must={s["index"] for s in _bundle(segments)})
    except _Stale:
        return {"status": "skipped"}
    if not ok:
        return _failed(session_id, gen, ERR_TTS_FAILED)
    if not long:
        return {"status": "ready", "segments": finalize(session_id, gen)}

    def _to_fill(row) -> None:
        # heartbeat 를 비운다 — 줄에서 기다리는 동안은 끊김으로 보지 않는다.
        row.plan = {**row.plan, "stage": "fill", "heartbeat": None}

    if not _update(session_id, gen, _to_fill):
        return {"status": "skipped"}
    try:
        fill_ai_meditation.apply_async(args=[session_id, gen])
    except Exception as exc:  # noqa: BLE001
        logger.warning("[ai_meditation] fill 발행 실패: %s", _failure_reason(exc))
        finalize(session_id, gen)
    return {"status": "partial"}


def run_fill(session_id: str, gen: int | None = None) -> dict:
    """긴 명상의 두 번째 태스크 — 본문 대본·합성 후 완성 처리."""
    from app.core.database import SessionLocal

    with SessionLocal() as db:
        if _claim(db, session_id, gen, "filled_gen") is None:
            return {"status": "skipped"}
    snap = _snapshot(session_id, gen)
    if snap is None:
        return {"status": "skipped"}
    transcript, summary, plan, segments, user_id = snap
    segments = fill_body(segments, generate_body(transcript, summary, plan, segments), plan)

    def _store(row) -> None:
        row.segments = segments

    if not _update(session_id, gen, _store):
        return {"status": "skipped"}
    try:
        _synthesize(session_id, gen, segments, _prefix(user_id, session_id, gen), must=set())
    except _Stale:
        return {"status": "skipped"}
    return {"status": "ready", "segments": finalize(session_id, gen)}


@celery_app.task(name="tasks.generate_ai_meditation", soft_time_limit=SOFT_TIME_LIMIT_SEC, time_limit=TIME_LIMIT_SEC)
def generate_ai_meditation(session_id: str, gen: int | None = None) -> dict:
    """맞춤 명상 문장·음성 생성. 자동 재시도는 걸지 않는다(유료 TTS 중복 호출 방지)."""
    try:
        return run_generation(session_id, gen)
    except SoftTimeLimitExceeded:
        finalize_or_fail(session_id, gen)
        return {"status": "time_limit"}


@celery_app.task(name="tasks.fill_ai_meditation", soft_time_limit=SOFT_TIME_LIMIT_SEC, time_limit=TIME_LIMIT_SEC)
def fill_ai_meditation(session_id: str, gen: int | None = None) -> dict:
    try:
        return run_fill(session_id, gen)
    except SoftTimeLimitExceeded:
        finalize_or_fail(session_id, gen)
        return {"status": "time_limit"}
