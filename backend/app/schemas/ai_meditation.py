"""SDD-338: AI 맞춤 명상 API 스키마 — spec §4 계약."""

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class ConsentRequest(BaseModel):
    agree: bool


class ConsentResponse(BaseModel):
    consented: bool


class StatusResponse(BaseModel):
    consented: bool
    free_total: int
    free_used: int
    free_left: int


class CreateSessionRequest(BaseModel):
    mode: Literal["voice", "text"]
    # SDD-339: 선택 맥락 {local_time(ISO8601+offset), tz(IANA), lat?, lon?}. 형태가 이상하면 서버가 무시한다(422 아님).
    context: Any = None


class LiveTokenResponse(BaseModel):
    token: str
    model: str
    ws_url: str
    expires_at: str
    voice: str


class UtteranceItem(BaseModel):
    role: Literal["user", "ai"]
    text: str = Field(..., max_length=2000)
    turn_id: str | None = Field(None, max_length=64)  # SDD-339: 같은 턴 재전송 멱등


class UtterancesRequest(BaseModel):
    items: list[UtteranceItem] = Field(..., min_length=1, max_length=20)
    turn_id: str | None = Field(None, max_length=64)  # 요청 단위 턴 ID(항목별 turn_id 가 우선)


class UtterancesResponse(BaseModel):
    stop: bool
    crisis: bool


class MessageRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)


class MessageResponse(BaseModel):
    reply: str
    stop: bool
    crisis: bool
    suggest_meditation: bool
    action: Literal["start_meditation"] | None = None  # SDD-339: 동의 시 생성 전환


class PlanRequest(BaseModel):
    minutes: int | None = Field(None, ge=5, le=60)
    last_turn_id: str | None = Field(None, max_length=64)  # SDD-339: 마지막 회원 발화 저장 확인용


class FinishRequest(BaseModel):
    feeling: str | None = Field(None, max_length=40)


class SummaryOut(BaseModel):
    tags: list[str]
    line: str
    technique: str


class PlanOut(BaseModel):
    minutes: int
    title: str
    requested_minutes: int | None = None  # SDD-345: 60분을 넘게 말했을 때의 원래 값


class SegmentOut(BaseModel):
    index: int
    text: str
    pause_after_s: float
    audio_url: str | None = None
    duration_s: float | None = None
    state: Literal["pending", "ready", "silent"] = "pending"
    section: str | None = None  # SDD-345: intro | middle | closing


class ProgressOut(BaseModel):
    total: int
    ready: int
    ready_prefix: int
    ready_prefix_s: float
    playable: bool
    degraded: bool


class AiMedSessionResponse(BaseModel):
    id: str
    mode: str
    status: str
    started_at: datetime
    turn_count: int
    summary: SummaryOut | None = None
    plan: PlanOut | None = None
    generation: int = 0
    opening_line: str = ""  # SDD-339: 맥락 반영 첫인사(없으면 고정 인사)
    segments: list[SegmentOut]
    segments_total: int
    segments_ready: int
    progress: ProgressOut | None = None
    audio_url_ttl_s: int = 600
    feeling: str | None = None


class HistoryItem(BaseModel):
    """SDD-343: 내 명상 기록 한 건 — 오디오 URL 은 싣지 않는다(상세 조회 때만 서명)."""

    id: str
    started_at: datetime
    minutes: int
    title: str
    line: str
    tags: list[str]


class HistoryListResponse(BaseModel):
    items: list[HistoryItem]
    next_cursor: str | None = None


class DeleteResponse(BaseModel):
    deleted: bool
