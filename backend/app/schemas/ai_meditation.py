"""SDD-338: AI 맞춤 명상 API 스키마 — spec §4 계약."""

from datetime import datetime
from typing import Literal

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


class LiveTokenResponse(BaseModel):
    token: str
    model: str
    ws_url: str
    expires_at: str
    voice: str


class UtteranceItem(BaseModel):
    role: Literal["user", "ai"]
    text: str = Field(..., max_length=2000)


class UtterancesRequest(BaseModel):
    items: list[UtteranceItem] = Field(..., min_length=1, max_length=20)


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


class PlanRequest(BaseModel):
    minutes: Literal[5, 10] | None = None


class FinishRequest(BaseModel):
    feeling: str | None = Field(None, max_length=40)


class SummaryOut(BaseModel):
    tags: list[str]
    line: str
    technique: str


class PlanOut(BaseModel):
    minutes: int
    title: str


class SegmentOut(BaseModel):
    index: int
    text: str
    pause_after_s: float
    audio_url: str | None = None
    duration_s: float | None = None


class AiMedSessionResponse(BaseModel):
    id: str
    mode: str
    status: str
    started_at: datetime
    turn_count: int
    summary: SummaryOut | None = None
    plan: PlanOut | None = None
    segments: list[SegmentOut]
    segments_total: int
    segments_ready: int
    feeling: str | None = None
