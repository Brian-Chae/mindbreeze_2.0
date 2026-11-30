"""SDD-337 임시 회원: users 에 임시 상태 컬럼 추가(가산형)

- is_temp_member: NOT NULL 이지만 server_default false 라 기존 행·기존 INSERT 에 영향 없다.
- 나머지는 nullable. email/password_hash 의 NOT NULL 은 건드리지 않는다.

Revision ID: a337temp0001
Revises: e332appbuild01
Create Date: 2026-11-30 12:00:00.000000
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a337temp0001"
down_revision: Union[str, Sequence[str], None] = "e332appbuild01"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("is_temp_member", sa.Boolean(), nullable=False, server_default=sa.text("false")))
    op.add_column("users", sa.Column("temp_created_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("temp_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("users", sa.Column("temp_report_email", sa.String(320), nullable=True))
    op.add_column("users", sa.Column("temp_device_token_hash", sa.String(64), nullable=True))
    op.create_index("ix_users_temp_device_token_hash", "users", ["temp_device_token_hash"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_users_temp_device_token_hash", table_name="users")
    for name in ("temp_device_token_hash", "temp_report_email", "temp_expires_at", "temp_created_at", "is_temp_member"):
        op.drop_column("users", name)
