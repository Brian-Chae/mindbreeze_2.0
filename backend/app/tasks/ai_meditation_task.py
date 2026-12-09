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
import re
import subprocess
import wave
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass

import numpy as np

from app.config import settings
from app.core.celery_app import celery_app
from app.services import agent_guard, ai_meditation_prompts as prompts
from app.services import ai_meditation_situation as situations
from app.services.agent_llm import LLMUnavailableError, _failure_reason

logger = logging.getLogger(__name__)


def _log_id(session_id: object) -> str:
    """로그용 세션 식별자 — sha256 앞 8자(SDD-339 L1-23, UUID 원문은 남기지 않는다)."""
    return hashlib.sha256(str(session_id).encode("utf-8")).hexdigest()[:8]

TTS_CONCURRENCY = 4
TTS_TIMEOUT_SEC = 60.0
FFMPEG_TIMEOUT_SEC = 30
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

    situation = situations.normalize_situation(plan.get("situation"))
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


def _load(db, session_id: str, gen: int | None):
    """아직 이 세대(gen)가 유효한 preparing 세션이면 행을, 아니면 None."""
    from app.models.ai_meditation import AiMeditationSession

    row = db.query(AiMeditationSession).filter(AiMeditationSession.id == session_id).first()
    if row is None or row.status != "preparing":
        return None
    if gen is not None and (row.plan or {}).get("gen") != gen:
        return None
    return row


def _claim(db, session_id: str, gen: int | None):
    """(session, gen) 을 원자적으로 한 번만 획득한다 — 중복 배달된 같은 세대는 건너뛴다.

    행 잠금(SELECT … FOR UPDATE) 아래에서 plan.claimed_gen 을 확인·기록한다. gen 이 없는(구형) 호출은 획득 없이 통과.
    """
    from app.models.ai_meditation import AiMeditationSession

    row = (
        db.query(AiMeditationSession)
        .filter(AiMeditationSession.id == session_id)
        .populate_existing()
        .with_for_update()
        .first()
    )
    if row is None or row.status != "preparing":
        return None
    plan = dict(row.plan or {})
    if gen is not None:
        if plan.get("gen") != gen or plan.get("claimed_gen") == gen:
            return None
        plan["claimed_gen"] = gen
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


def run_generation(session_id: str, gen: int | None = None) -> dict:
    """태스크 본체 — 테스트에서 직접 호출할 수 있게 분리했다."""
    from app.core.database import SessionLocal

    if not settings.ai_meditation_enabled:
        logger.info("[ai_meditation] 생성 실패 session=%s gen=%s code=%s", _log_id(session_id), gen, ERR_DISABLED)
        _fail(session_id, gen, ERR_DISABLED)
        return {"status": "disabled"}

    # 1) 문장 생성 → 구간(오디오 없음) 먼저 저장
    with SessionLocal() as db:
        row = _claim(db, session_id, gen)
        if row is None:
            return {"status": "skipped"}
        transcript, summary, plan = list(row.transcript or []), dict(row.summary or {}), dict(row.plan or {})
        user_id = str(row.user_id)
    try:
        segments = generate_segments(transcript, summary, plan)
    except LLMUnavailableError as exc:
        logger.warning("[ai_meditation] 문장 생성 실패: %s", exc)
        logger.info("[ai_meditation] 생성 실패 session=%s gen=%s code=%s", _log_id(session_id), gen, ERR_SCRIPT_FAILED)
        _fail(session_id, gen, ERR_SCRIPT_FAILED)
        return {"status": "failed", "error": ERR_SCRIPT_FAILED}
    if not segments:
        _fail(session_id, gen, ERR_SCRIPT_FAILED)
        return {"status": "failed", "error": ERR_SCRIPT_FAILED}
    segments = fit_pauses(segments, int(plan.get("minutes", 5)))

    with SessionLocal() as db:
        row = _load(db, session_id, gen)
        if row is None:
            return {"status": "skipped"}
        row.segments = segments
        db.commit()

    # 2) 구간 TTS — index 순서로 제출, 완료될 때마다 구간별 짧은 트랜잭션으로 저장(메인 스레드가 직렬화)
    # 세대별 prefix — 구세대의 늦은 업로드가 신세대 파일을 덮어쓰지 못한다(기존 저장 키는 s3_key 그대로 읽힘).
    prefix = f"ai-meditation/{user_id}/{session_id}" + (f"/g{gen}" if gen else "")
    failed = False
    with ThreadPoolExecutor(max_workers=TTS_CONCURRENCY, thread_name_prefix="ai-med-tts") as pool:
        futures = {pool.submit(synthesize_and_upload, s["index"], s["text"], prefix): s["index"] for s in segments}
        for fut in as_completed(futures):
            try:
                audio = fut.result()
            except Exception as exc:  # noqa: BLE001
                logger.warning("[ai_meditation] 구간 실패 index=%d: %s", futures[fut], _failure_reason(exc))
                failed = True
                for other in futures:
                    other.cancel()
                break
            with SessionLocal() as db:
                row = _load(db, session_id, gen)
                if row is None:  # 재생성·종료로 이 세대가 무효 — 중단
                    for other in futures:
                        other.cancel()
                    return {"status": "skipped"}
                row.segments = [
                    {**s, "s3_key": audio.s3_key, "duration_s": audio.duration_s} if s.get("index") == audio.index else s
                    for s in (row.segments or [])
                ]
                db.commit()
    if failed:
        logger.info("[ai_meditation] 생성 실패 session=%s gen=%s code=%s", _log_id(session_id), gen, ERR_TTS_FAILED)
        _fail(session_id, gen, ERR_TTS_FAILED)
        return {"status": "failed", "error": ERR_TTS_FAILED}

    with SessionLocal() as db:
        row = _load(db, session_id, gen)
        if row is not None:
            row.status = "ready"
            db.commit()
            logger.info("[ai_meditation] 생성 완료 session=%s gen=%s segments=%d", _log_id(session_id), gen, len(segments))
    return {"status": "ready", "segments": len(segments)}


@celery_app.task(name="tasks.generate_ai_meditation")
def generate_ai_meditation(session_id: str, gen: int | None = None) -> dict:
    """맞춤 명상 문장·음성 생성. 재시도는 걸지 않는다(유료 TTS 중복 호출 방지) — 실패는 세션 failed 로 남긴다."""
    return run_generation(session_id, gen)
