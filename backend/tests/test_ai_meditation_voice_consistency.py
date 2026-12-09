"""[FIX] AI 명상 음성 톤 일관성 — 화자 고정 스타일 · 구간 음량 맞춤 (verify V1~V9)."""

from __future__ import annotations

import io
import wave
from unittest.mock import patch

import numpy as np
import pytest

from app.config import settings
from app.services import ai_meditation_prompts as prompts
from app.tasks import ai_meditation_task as task

RATE = 24000


def _wav(samples: np.ndarray, width: int = 2) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(width)
        w.setframerate(RATE)
        w.writeframes(samples.astype("<i2" if width == 2 else "u1").tobytes())
    return buf.getvalue()


def _tone(dbfs: float, seconds: float = 1.0) -> np.ndarray:
    t = np.arange(int(RATE * seconds)) / RATE
    return np.round(np.sin(2 * np.pi * 220 * t) * 10 ** (dbfs / 20) * np.sqrt(2) * 32767)


def _samples(wav: bytes) -> np.ndarray:
    with wave.open(io.BytesIO(wav), "rb") as w:
        return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float64)


def _db(x: np.ndarray) -> float:
    return float(20 * np.log10(np.sqrt(np.mean(np.square(x))) / 32768))


def _style(body: dict) -> str:
    return body["input"][0]["content"][0]["annotations"][0]["style"]


@pytest.mark.parametrize(
    ("voice", "prefix"),
    [
        ("Achird", "Same consistent mature male voice throughout, "),
        ("Gacrux", "Same consistent mature female voice throughout, "),
        ("NewVoice", "Same consistent voice throughout, "),
    ],
)
def test_V1_V2_스타일에_화자를_고정(voice, prefix):
    with patch.object(settings, "ai_meditation_voice", voice):
        assert _style(task.tts_request_body("안녕하세요")) == prefix + prompts.TTS_STYLE


def test_V3_V4_본문만_다르고_설정은_동일():
    a, b = task.tts_request_body("첫 문장이에요."), task.tts_request_body("둘째 문장이에요.")
    assert a["input"][0]["content"][0].pop("text") == "첫 문장이에요."
    assert b["input"][0]["content"][0].pop("text") == "둘째 문장이에요."
    assert a == b


def test_V5_크기가_다른_구간을_같은_음량으로():
    quiet, loud = task.normalize_loudness(_wav(_tone(-30))), task.normalize_loudness(_wav(_tone(-12)))
    assert abs(_db(_samples(quiet)) - _db(_samples(loud))) < 0.5
    assert abs(_db(_samples(quiet)) - task.TARGET_RMS_DBFS) < 0.5


def test_V6_무음은_측정에서_제외하고_길이는_유지():
    voice = _tone(-28)
    padded = np.concatenate([np.zeros(RATE * 2), voice, np.zeros(RATE)])
    out = _samples(task.normalize_loudness(_wav(padded)))
    assert len(out) == len(padded)
    assert abs(_db(out[RATE * 2 : RATE * 3]) - task.TARGET_RMS_DBFS) < 0.5


@pytest.mark.parametrize(
    "wav",
    [_wav(np.zeros(RATE)), _wav(np.zeros(0)), _wav(np.full(100, 128), width=1), b"RIFFbroken", b""],
    ids=["silence", "empty", "8bit", "broken", "nothing"],
)
def test_V7_처리할_수_없으면_원본_그대로(wav):
    assert task.normalize_loudness(wav) == wav


def test_V8_피크와_게인_상한():
    spiky = _tone(-35)
    spiky[100] = 20000  # 튀는 샘플 하나
    assert np.max(np.abs(_samples(task.normalize_loudness(_wav(spiky))))) <= 32768 * 10 ** (-1 / 20) + 1
    faint = _tone(-45)
    gain = _db(_samples(task.normalize_loudness(_wav(faint)))) - _db(faint)
    assert gain == pytest.approx(task.MAX_GAIN_DB, abs=0.2)


def test_V9_업로드_음원은_음량을_맞춘_것():
    source = _wav(_tone(-30))
    seen: list[bytes] = []
    with patch.object(task, "call_tts", return_value=source), patch.object(
        task, "wav_to_mp3", return_value=None
    ), patch("app.services.storage_service.upload_bytes", side_effect=lambda k, c, **kw: seen.append(c) or True):
        audio = task.synthesize_and_upload(0, "안녕하세요", "p")
    assert abs(_db(_samples(seen[0])) - task.TARGET_RMS_DBFS) < 0.5
    assert audio.duration_s == 1.0


def test_V7b_길이_미기재_스트리밍_헤더도_처리():
    wav = bytearray(_wav(_tone(-30)))
    at = wav.index(b"data") + 4
    wav[at : at + 4] = b"\xff\xff\xff\xff"
    out = task.normalize_loudness(bytes(wav))
    assert task.wav_duration_s(out) == 1.0
    assert abs(_db(_samples(out)) - task.TARGET_RMS_DBFS) < 0.5
