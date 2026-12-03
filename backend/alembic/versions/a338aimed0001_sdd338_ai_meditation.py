"""SDD-338 AI 대화형 맞춤 명상: ai_meditation_sessions 표 신설(가산형)

Revision ID: a338aimed0001
Revises: a337temp0001
Create Date: 2026-12-03 12:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "a338aimed0001"
down_revision: Union[str, Sequence[str], None] = "a337temp0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ai_meditation_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("mode", sa.String(8), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="talking"),
        sa.Column("turn_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("live_token_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("transcript", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("summary", postgresql.JSONB(), nullable=True),
        sa.Column("plan", postgresql.JSONB(), nullable=True),
        sa.Column("segments", postgresql.JSONB(), nullable=False, server_default=sa.text("'[]'::jsonb")),
        sa.Column("error", sa.String(40), nullable=True),
        sa.Column("feeling", sa.String(40), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_ai_meditation_sessions_user_id", "ai_meditation_sessions", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_ai_meditation_sessions_user_id", table_name="ai_meditation_sessions")
    op.drop_table("ai_meditation_sessions")
