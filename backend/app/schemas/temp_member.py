"""SDD-337 — 코드로 바로 입장(임시 회원) 요청·응답 스키마. 정본: specs/sdd-337-guest-temp-member/api-contract.md"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator

from app.schemas.auth import ConsentRequest, LoginResponse
from app.schemas.guest_birth import parse_guest_birth_year_month
from app.schemas.session import EnterResponse


class TempEnterRequest(BaseModel):
    code: str = Field(..., max_length=64)
    name: str = Field(..., min_length=1, max_length=100)
    gender: Literal["male", "female", "other"]
    birth_ym: str  # YYYY-MM — 서버는 해당 월 1일로 저장한다.
    # 기기 보관 토큰. 앱이 처음 입장할 때 직접 만든 값(32자 이상 무작위)을 보내면 연타·재시도에도 계정이 1개만 만들어진다.
    device_token: str | None = Field(None, min_length=32, max_length=128, pattern=r"^[A-Za-z0-9_\-]+$")
    recording_consent: bool | None = None
    recording_notice_version: str | None = Field(None, min_length=1, max_length=20)
    eeg_collection_consent: bool | None = None
    eeg_notice_version: str | None = Field(None, min_length=1, max_length=20)
    # 공용 기기 '다른 사람으로 참여' — device_token 으로 기존 계정을 찾지 않고 그 토큰을 폐기한다.
    new_person: bool = False

    @field_validator("name")
    @classmethod
    def _strip_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("이름을 입력해 주세요")
        return v

    @model_validator(mode="after")
    def _check_birth(self) -> "TempEnterRequest":
        parse_guest_birth_year_month(self.birth_ym)  # 형식·미래 검증(ValueError → 422)
        return self

    @property
    def birth_date(self) -> date:
        return parse_guest_birth_year_month(self.birth_ym)


class TempEnterResponse(LoginResponse):
    device_token: str
    temp_expires_at: datetime | None = None
    enter: EnterResponse


class TempMeResponse(BaseModel):
    is_temp_member: bool
    temp_expires_at: datetime | None = None
    days_left: int | None = None
    report_email_masked: str | None = None
    promoted: bool = False


class TempReportEmailRequest(BaseModel):
    email_verify_token: str | None = None
    session_id: UUID
    email: EmailStr


class TempReportEmailResponse(BaseModel):
    status: str
    message: str


class TempPromoteRequest(BaseModel):
    email: EmailStr
    password: str
    email_verify_token: str
    consents: ConsentRequest
    birth_date: str | None = None
    remember_me: bool = True

    @field_validator("password")
    @classmethod
    def _check_password(cls, v: str) -> str:
        from app.schemas.auth import _validate_password

        return _validate_password(v)


class TempMergeRequest(BaseModel):
    temp_access_token: str
    session_id: UUID | None = None


class TempMergeResponse(BaseModel):
    merged_sessions: int
    deduped: int
