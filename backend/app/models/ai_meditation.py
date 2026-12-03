"""SDD-338: AI 대화형 맞춤 명상 세션 모델.

대화(전사)·요약·계획·구간 오디오 메타를 한 행에 JSON 으로 담는다. 음성 원본은 저장하지 않는다(D4).
segments 항목의 `s3_key` 는 내부용이며 API 응답에는 presigned `audio_url` 만 노출한다.
"""

import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# 테스트(SQLite)의 JSONB 처리는 tests/conftest.py 가 담당한다. 변경은 항상 새 객체로 재할당한다.
_JsonType = JSONB


class AiMeditationSession(Base):
    __tablename__ = "ai_meditation_sessions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    mode: Mapped[str] = mapped_column(String(8), nullable=False)  # voice | text
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="talking")
    turn_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    live_token_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    transcript: Mapped[list] = mapped_column(_JsonType, nullable=False, default=list)
    summary: Mapped[dict | None] = mapped_column(_JsonType, nullable=True)
    plan: Mapped[dict | None] = mapped_column(_JsonType, nullable=True)
    segments: Mapped[list] = mapped_column(_JsonType, nullable=False, default=list)
    error: Mapped[str | None] = mapped_column(String(40), nullable=True)
    feeling: Mapped[str | None] = mapped_column(String(40), nullable=True)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), onupdate=func.now())
