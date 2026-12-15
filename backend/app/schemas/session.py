"""세션 관리 Pydantic 스키마"""

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from app.schemas.eeg import HRVMotionFeatures

from pydantic import BaseModel, EmailStr, Field, field_validator, model_validator

SessionType = Literal["clinical", "hypnosis", "meditation", "custom"]
# SDD-015: 일정 없는 즉석 클래스의 대기 상태 "ready" 추가 (기존 "scheduled" 유지)
# SDD-088: 오픈/대기 상태 "open" 추가 — 상담사가 클래스를 열어 회원 입장을 받는 단계
SessionStatus = Literal["ready", "scheduled", "open", "in_progress", "completed", "cancelled"]
LocationType = Literal["online", "offline"]
ParticipantMode = Literal["one_on_one", "group"]
LinkbandMode = Literal["none", "required", "optional"]

class SessionCreateRequest(BaseModel):
    type: SessionType
    custom_type_name: str | None = Field(None, max_length=30)
    # SDD-015: 즉석 클래스는 일정 없이 생성 가능 (None 이면 status=ready)
    scheduled_at: datetime | None = None
    duration_min: int = Field(..., ge=1, le=600)
    # VB-01: DB 컬럼이 String(200) — 초과 입력은 422 로 거른다(무가공 저장 500 방지).
    title: str | None = Field(None, max_length=200)
    notes: str | None = None
    max_participants: int = Field(10, ge=1, le=100)
    location_type: LocationType = "offline"
    # SDD-188(D8): 오프라인 클래스 방문 주소. 미지정이면 서버가 기관 주소 → 상담사 주소 순으로
    # 기본값을 채운다. 온라인 클래스에서는 무시되고 null 로 저장된다.
    location_address: str | None = Field(None, max_length=300)
    participant_mode: ParticipantMode = "one_on_one"
    linkband_mode: LinkbandMode = "none"
    sfu_enabled: bool = False
    # AI 클래스 분석 — 영상/음성 녹화 여부(기본 On). Off 시 해당 미디어 리포트 미생성
    record_audio: bool = True
    record_video: bool = True
    participant_ids: list[str] = Field(default_factory=list)
    force: bool = False
    # SDD-095: 템플릿으로 저장 — true 면 일정·참여자·코드 없이 설정만 보관한다.
    is_template: bool = False
    # SDD-097: 예약 클래스 사전 안내(리마인더) 시점 — 시작 N분 전 정수 목록(예: [1440, 60]).
    # 빈 배열([])이면 끔. 일정 없는 즉시 클래스에서는 저장만 되고 발송되지 않는다.
    reminder_offsets: list[int] = Field(default_factory=list)

    @field_validator("reminder_offsets")
    @classmethod
    def _normalize_reminder_offsets(cls, value: list[int]) -> list[int]:
        # 5분~14일 범위만 허용하고, 중복 제거 후 큰 간격(이른 안내) 우선으로 정렬한다.
        cleaned = {
            int(v) for v in (value or [])
            if isinstance(v, int) and 5 <= v <= 60 * 24 * 14
        }
        return sorted(cleaned, reverse=True)[:5]

    @model_validator(mode="after")
    def _validate_custom_type(self) -> "SessionCreateRequest":
        # type=custom 일 때 custom_type_name 필수
        if self.type == "custom" and not (self.custom_type_name and self.custom_type_name.strip()):
            raise ValueError("기타 유형 선택 시 유형 이름을 입력해야 합니다")
        return self

    @model_validator(mode="after")
    def _validate_online_group_capacity(self) -> "SessionCreateRequest":
        # 온라인 그룹 클래스는 양방향 영상 품질 보호를 위해 최대 50명까지 허용한다.
        if (
            self.location_type == "online"
            and self.participant_mode == "group"
            and self.max_participants > 50
        ):
            raise ValueError("온라인 그룹 클래스는 최대 50명까지 설정할 수 있습니다")
        return self


class SessionUpdateRequest(BaseModel):
    type: SessionType | None = None
    custom_type_name: str | None = Field(None, max_length=30)
    scheduled_at: datetime | None = None
    duration_min: int | None = Field(None, ge=1, le=600)
    # VB-01: DB 컬럼 String(200) — 수정 시에도 상한을 적용한다.
    title: str | None = Field(None, max_length=200)
    notes: str | None = None
    max_participants: int | None = Field(None, ge=1, le=100)
    location_type: LocationType | None = None
    # SDD-188(D8): 장소 주소 수정. 빈 문자열을 주면 주소를 비운다(None).
    location_address: str | None = Field(None, max_length=300)
    participant_mode: ParticipantMode | None = None
    linkband_mode: LinkbandMode | None = None
    sfu_enabled: bool | None = None
    record_audio: bool | None = None
    record_video: bool | None = None
    # 클래스 실시간 채팅 on/off — host 상담사만 변경 가능(세션 채팅방은 자동 개설 유지)
    chat_enabled: bool | None = None
    force: bool = False
    # SDD-097: 리마인더 시점 재설정 — 주어졌을 때만 교체하고 ETA 를 다시 예약한다(None 이면 기존 유지).
    reminder_offsets: list[int] | None = None

    @field_validator("reminder_offsets")
    @classmethod
    def _normalize_reminder_offsets(cls, value: list[int] | None) -> list[int] | None:
        if value is None:
            return None
        cleaned = {
            int(v) for v in value
            if isinstance(v, int) and 5 <= v <= 60 * 24 * 14
        }
        return sorted(cleaned, reverse=True)[:5]

    @model_validator(mode="after")
    def _validate_online_group_capacity(self) -> "SessionUpdateRequest":
        # 온라인 그룹 클래스는 최대 50명 — 부분 수정이므로 max_participants 가 주어졌을 때만 검사한다.
        if (
            self.max_participants is not None
            and self.location_type == "online"
            and self.participant_mode == "group"
            and self.max_participants > 50
        ):
            raise ValueError("온라인 그룹 클래스는 최대 50명까지 설정할 수 있습니다")
        return self


class ParticipantInfo(BaseModel):
    # SDD-094: 게스트/회원 공통 식별자 — 상담사 UI가 참가자별 상태를 매핑하는 데 사용
    participant_id: str
    # SDD-015: 게스트 참여자는 user_id가 없고 guest_name만 갖는다
    user_id: str | None = None
    guest_name: str | None = None
    # SDD-209(B8): 표시 이름(회원=계정 이름, 비회원=입력한 이름) — 모든 뷰에 공개.
    user_name: str | None = None
    # 이메일·성별·생년월일은 호스트 뷰에서만 채워진다(비호스트는 null).
    user_email: str | None = None
    gender: str | None = None
    birth_date: date | None = None
    is_guest: bool = False
    band_connected: bool = False
    linkband_device_id: str | None = None
    webrtc_peer_id: str | None = None
    consent_audio: bool = False
    consent_eeg: bool = False
    is_waitlisted: bool = False
    waitlist_position: int | None = None
    # SDD-094: 발언권 관리 — 손들기/발언권 부여 상태(상담사 UI 표시용)
    raise_hand: bool = False
    speaking: bool = False
    # SDD-209(B14): 비회원 리포트 메일 발송 결과(호스트 뷰 전용). sent / failed / None(미발송·해당 없음)
    report_email_status: str | None = None
    # SDD-209(B9/BE-11): 최초 입장 시각(호스트 뷰 전용). 초대만 받고 들어오지 않았거나 기록 도입 전이면 null.
    entered_at: datetime | None = None

    model_config = {"from_attributes": True}


class SessionResponse(BaseModel):
    id: str
    # SDD-028: 실행 회차 식별자(경량 SessionRun). 미설정 시 서비스가 session_id 를 채운다.
    run_id: str | None = None
    type: SessionType
    custom_type_name: str | None = None
    status: SessionStatus
    host_id: str | None
    host_state: Literal["assigned", "pending_ack", "needs_reassign"] | None = None
    # SDD-209(B8): 진행자(상담사) 표시 이름 — 참가자 화면에서 호스트 id 대신 이름을 보여준다.
    host_name: str | None = None
    scheduled_at: datetime | None = None
    access_code: str | None = None
    # SDD-088: 클래스 오픈(대기실 개방) 시각
    opened_at: datetime | None = None
    started_at: datetime | None = None
    ended_at: datetime | None = None
    duration_min: int
    title: str | None = None
    notes: str | None = None
    max_participants: int
    location_type: LocationType
    # SDD-188(D8): 오프라인 클래스 방문 주소. 온라인이면 항상 null.
    location_address: str | None = None
    participant_mode: ParticipantMode
    linkband_mode: LinkbandMode
    webrtc_room_id: str | None = None
    sfu_enabled: bool = False
    record_audio: bool = True
    record_video: bool = True
    # 클래스 실시간 채팅 사용 여부(상담사가 켠다) + 세션 채팅방 ID(프론트 실시간 채팅 연결용)
    chat_enabled: bool = False
    chat_room_id: str | None = None
    # SDD-095: 클래스 템플릿 여부 — true 면 실제 진행 대상이 아니라 "유형 설정 저장본"이다.
    is_template: bool = False
    # SDD-097: 예약 클래스 사전 안내(리마인더) 시점 — 시작 N분 전 정수 목록. 빈 배열이면 끔.
    reminder_offsets: list[int] = []
    created_at: datetime
    participants: list[ParticipantInfo] = []
    waitlist_count: int = 0
    # SDD-209(B7): 초대 응답에서만 채워진다 — 참여자 등록 성공과 알림 요청 결과를 분리.
    invite_result: "InviteResult | None" = None
    # SDD-214: 세션의 상위(클래스·상담 관계) 정보. 부모가 없는 세션(템플릿 등)은 모두 null.
    class_id: str | None = None
    class_title: str | None = None
    seq: int | None = None
    area: Literal["meditation", "counseling"] | None = None

    model_config = {"from_attributes": True}


class SessionListResponse(BaseModel):
    sessions: list[SessionResponse]
    total: int


class InviteParticipantRequest(BaseModel):
    user_id: str


# ---------------------------------------------------------------------------
# SDD-095: 클래스 템플릿 · 복제
# ---------------------------------------------------------------------------


class SessionDuplicateRequest(BaseModel):
    """클래스 복제 요청 — 유형 설정은 원본에서 복사하고 일정/제목만 선택적으로 덮어쓴다.

    scheduled_at 을 주면 그 일정으로 새 예약 클래스를 만든다(미지정 시 즉석 클래스 ready).
    """

    scheduled_at: datetime | None = None
    title: str | None = Field(None, max_length=200)
    force: bool = False


class SessionTemplateSaveRequest(BaseModel):
    """현재 클래스 설정을 템플릿으로 저장할 때의 선택 제목."""

    title: str | None = Field(None, max_length=200)


class MarkerRequest(BaseModel):
    timestamp_sec: float = Field(..., ge=0)
    note: str = Field(..., min_length=1, max_length=500)


# ---------------------------------------------------------------------------
# SDD-015: 클래스 코드 기반 조회 · 참여
# ---------------------------------------------------------------------------


# ---------------------------------------------------------------------------
# 클래스 실시간 채팅 (세션 채팅방 · on/off 토글)
# ---------------------------------------------------------------------------


class SessionChatEnabledRequest(BaseModel):
    """클래스 채팅 켜기/끄기 요청 — host(상담사) 전용."""

    enabled: bool


class SessionChatRoomResponse(BaseModel):
    """세션 채팅방 정보 — 프론트가 room_id 로 실시간 채팅(/chat 네임스페이스)에 연결한다."""

    session_id: str
    chat_enabled: bool = False
    room_id: str | None = None
    room_type: str = "session"


class EnterVerifyRequest(BaseModel):
    """SDD-209(B5a): 코드 확인 — 형식 검증은 서비스가 한다(틀린 형식도 없는 코드와 같은 404)."""

    code: str = Field(..., max_length=64)


class EnterVerifyResponse(BaseModel):
    """코드 확인 성공 응답 — 클래스 제목·시각·진행자명 외에는 노출하지 않는다."""

    title: str | None = None
    scheduled_at: datetime | None = None
    host_name: str | None = None


class EnterRequest(BaseModel):
    """SDD-209(B5a): 코드 + 개인정보로 입장. 비로그인은 이름·성별·생년월·이메일 필수, 로그인 회원은 생략 가능. 이전 생년월일 요청도 호환."""

    code: str = Field(..., max_length=64)
    name: str | None = Field(None, min_length=1, max_length=100)
    gender: Literal["male", "female", "other"] | None = None
    birth_date: str | None = None  # 이전 클라이언트 요청 호환
    birth_year_month: str | None = None
    email: EmailStr | None = None
    # 복귀: 이전에 받은 입장 자격(헤더 X-Entry-Credential 로도 전달 가능). 이름 일치로는 인계하지 않는다.
    entry_credential: str | None = None
    # SDD-220(F1): 회차별 녹음·녹화 필수 동의. 누락·거부면 403 RECORDING_CONSENT_REQUIRED 로 입장 자격을 내주지 않는다.
    recording_consent: bool | None = None
    recording_notice_version: str | None = Field(None, min_length=1, max_length=20)
    # SDD-220: 뇌파 수집 선택(밴드 연결 사전 선택). 생략하면 회원은 계정 동의값, 비회원은 미동의로 둔다.
    eeg_collection_consent: bool | None = None
    eeg_notice_version: str | None = Field(None, min_length=1, max_length=20)

    @model_validator(mode="after")
    def normalize_guest_birth(self) -> "EnterRequest":
        if self.birth_year_month is not None:
            from app.schemas.guest_birth import parse_guest_birth_year_month
            self.birth_date = parse_guest_birth_year_month(self.birth_year_month).isoformat()
        return self


class EntryConsentBody(BaseModel):
    """초대 회원 편의 입장(POST /{id}/enter)의 선택 본문 — F1 동의."""

    recording_consent: bool | None = None
    recording_notice_version: str | None = Field(None, min_length=1, max_length=20)
    eeg_collection_consent: bool | None = None
    eeg_notice_version: str | None = Field(None, min_length=1, max_length=20)


class RecordingConsentRequest(BaseModel):
    """회차 녹음·녹화 동의 저장. consented=false 는 거부 기록이며 입장은 열리지 않는다."""

    consented: bool
    notice_version: str | None = Field(None, min_length=1, max_length=20)


class EegCollectionConsentRequest(BaseModel):
    consented: bool
    notice_version: str | None = Field(None, min_length=1, max_length=20)


class EntryConsentState(BaseModel):
    participant_id: str
    recording_consented: bool
    recording_notice_version: str | None = None
    recording_consent_at: datetime | None = None
    eeg_collection_consented: bool | None = None
    eeg_notice_version: str | None = None


class EnterResponse(BaseModel):
    entry_credential: str | None = None
    expires_at: datetime | None = None
    participant_id: str | None = None
    is_guest: bool = False
    is_waitlisted: bool = False
    # SDD-220: 뇌파 수집 선택 현황(True 동의 / False 거부 / None 미확인). 밴드 연결 사전 선택 화면 표시 판단용.
    eeg_collection_consented: bool | None = None
    session: SessionResponse


class MemberLiveKitTokenResponse(BaseModel):
    livekit_token: str
    webrtc_room_id: str
    # 온라인 양방향 영상 규칙에 따른 송신 가능 여부 — 프론트가 마이크/카메라 UI 제어에 사용.
    can_publish: bool = False


# ---------------------------------------------------------------------------
# SDD-094: 발언권 관리 (손들기 → 부여/해제)
# ---------------------------------------------------------------------------


class SpeakingRequest(BaseModel):
    """상담사 발언권 부여(granted=True)/해제(False) 요청."""

    granted: bool


class ReportChoiceRequest(BaseModel):
    """SDD-209(B2): 리포트 반영 선택 — 본인 참여자만(회원 로그인 또는 입장 자격 헤더 X-Entry-Credential)."""

    participant_id: str
    report_included: bool
    # 고지를 실제로 확인했을 때만 true. 증빙(시각/버전)은 선택 이력과 분리 저장된다.
    notice_acknowledged: bool = False
    notice_version: str | None = Field(None, max_length=20)


class ReportChoiceResponse(BaseModel):
    participant_id: str
    report_included: bool
    report_notice_ack_at: datetime | None = None
    report_notice_version: str | None = None
    # 이번 요청으로 선택 값이 실제로 바뀌었는지(멱등 재요청은 False)
    changed: bool = False


class InviteChannelResults(BaseModel):
    """알림 **요청** 결과 — queued/skipped/failed/not_requested. 전달·수신 확인이 아니다(SDD-209 B7)."""

    in_app: str
    email: str


class InviteResult(BaseModel):
    registered: bool
    user_id: str
    channels: InviteChannelResults


class InviteRemindRequest(BaseModel):
    """재발송 대상 — 생략하면 호스트를 제외한 모든 참여자. 입장 여부는 서버가 알지 못하므로(BE-11 전)
    호스트 클라이언트가 아직 입장하지 않은 참여자 id 만 보낼 수 있다."""

    participant_ids: list[str] | None = None


class InviteRemindResult(BaseModel):
    participant_id: str
    user_id: str | None = None
    # queued / skipped_cooldown / skipped_no_account / skipped_waitlisted / skipped_entered / skipped_notification_off / not_found / failed
    status: str
    channels: InviteChannelResults | None = None


class InviteRemindResponse(BaseModel):
    session_id: str
    cooldown_sec: int
    results: list[InviteRemindResult]
    summary: dict[str, int]


class InviteEmailRequest(BaseModel):
    """비회원 이메일 초대 — 형식 검증·중복 제거는 서비스가 주소별 결과로 돌려준다."""

    emails: list[str] = Field(min_length=1, max_length=50)


class InviteEmailResult(BaseModel):
    email: str
    # 등록 여부(새 초대 행 생성). 재요청은 False.
    registered: bool
    # 발송 요청 결과: queued / skipped_cooldown / skipped_pending / enqueue_failed / invalid_email /
    # duplicate_in_request / limit_exceeded — 전달·수신 확인이 아니다.
    request: str
    invite_id: str | None = None


class InviteEmailResponse(BaseModel):
    session_id: str
    cooldown_sec: int
    results: list[InviteEmailResult]
    summary: dict[str, int]


class InviteEmailItem(BaseModel):
    invite_id: str
    email: str | None = None
    # queued / requested(Resend 접수) / failed
    status: str
    stale: bool = False
    request_count: int = 0
    queued_at: datetime | None = None
    requested_at: datetime | None = None
    pii_scrubbed: bool = False


class InviteEmailListResponse(BaseModel):
    session_id: str
    invites: list[InviteEmailItem]
    summary: dict[str, int]


SessionResponse.model_rebuild()


class ResearchConsentRequest(BaseModel):
    """SDD-209(B11): 연구 목적 데이터 활용 동의 — 기본 미동의. 리포트 반영 선택과 독립."""

    consented: bool
    # 동의 화면에 표시한 고지 문구 버전(생략하면 서버 기본 버전을 기록)
    notice_version: str | None = Field(None, max_length=20)
    # 선택 — 지정하면 본인 참여자와 같아야 한다(대리 요청 403)
    participant_id: str | None = None


class ResearchConsentResponse(BaseModel):
    participant_id: str
    consented: bool = False
    changed: bool = False
    notice_version: str | None = None
    consented_at: datetime | None = None
    # not_applicable | pending | blocked_key_missing | blocked_identity_missing | blocked_withdrawn | withdrawn | exported | acked
    export_state: str = "not_applicable"
    export_block_reason: str | None = None


class ResearchConsentSummaryResponse(BaseModel):
    """상담사용 익명 집계 — 인원 수만(개별 상태·가명 ID 없음)."""

    consented: int
    total: int


class ReportChoiceSummaryResponse(BaseModel):
    """상담사용 익명 집계(SDD-209 B9/BE-12) — 인원 수만(개별 선택·이름 비노출). 시작 확인 시트의 `리포트 제외 N명`."""

    included: int
    excluded: int
    total: int


class WaitlistCancelResponse(BaseModel):
    """SDD-209(B6): 대기 취소 결과 — 멱등 재요청은 changed=False."""

    participant_id: str
    cancelled: bool = True
    changed: bool = False


class SpeakingStateResponse(BaseModel):
    """손들기/발언권 상태 응답 — 변경 결과를 호스트/회원 UI 에 되돌려준다."""

    participant_id: str
    raise_hand: bool = False
    speaking: bool = False
    # 부여 시 raise_hand 는 자동 해제된다(한 흐름) — 클라이언트 정합용으로 함께 내린다.
    can_publish: bool = False

    # SDD-235: lower-hand 에서만 채움 — 누가 내렸는지(self=본인, host=진행자). 그 외 null.
    lowered_by: Literal["self", "host"] | None = None


# ---------------------------------------------------------------------------
# SDD-021: 클래스 시작 프로세스 1.0 패리티
# ---------------------------------------------------------------------------

# 접촉/기기 상태 — Phase 2 EEG 연동 전까지는 placeholder("unknown")로 내려온다
DeviceStatus = Literal["ok", "lead_off", "disconnected", "unsupported", "unknown"]
# 데이터 업로드 현황 — 실제 EEG 스트리밍 연동 전까지는 "idle"
UploadStatus = Literal["idle", "streaming", "delayed", "failed", "completed"]
# 참가자별 진행 상태 (1.0 SessionLog 상태 대응)
ParticipantLogState = Literal["READY", "STARTED", "COMPLETED"]
# SDD-026: 신호품질(SQI) 상태 — 접촉(device_status)과 분리한 별도 축. null SQI 는 unknown(valid 승격 금지).
SignalQualityState = Literal["valid", "degraded", "invalid", "unknown"]


class SensorHealth(BaseModel, extra="forbid", strict=True):
    seq: int = Field(ge=1, le=2**53 - 1)
    missing: list[Literal["eeg", "ppg", "acc"]] = Field(max_length=3)
    reason: Literal["partial", "offline", "recovered"]
    attempts: int = Field(ge=0, le=2)

    @model_validator(mode="after")
    def check_missing(self):
        count = len(self.missing)
        expected = ("recovered", "partial", "partial", "offline")[count]
        if len(set(self.missing)) != count or self.reason != expected:
            raise ValueError("누락 센서 목록과 사유가 일치해야 합니다")
        return self


class SessionLiveMetric(BaseModel):
    """호스트 모니터링 테이블의 참가자 1행.

    뇌파 값(battery/efficiency 등)은 이번 단계에서 null placeholder 다.
    실제 EEG 연동은 Phase 2 에서 채운다.
    """

    participant_id: str
    user_id: str | None = None
    is_guest: bool = False
    is_temp_member: bool = False  # SDD-337
    display_name: str
    gender: str | None = None
    birth_date: date | None = None
    concerns: list[str] = []
    # 자리번호: 기본 생략, 운영자 장비 배정용으로 nullable 만 선반영 (현재 항상 None)
    seat_number: int | None = None
    consent_eeg: bool = False
    session_log_state: ParticipantLogState = "READY"
    band_connected: bool = False
    # SDD-026: device_status 는 접촉/연결 축(ok/lead_off/disconnected/unknown).
    # 신호품질(SQI)은 아래 signal_quality/signal_state 로 분리 표시한다.
    device_status: DeviceStatus = "unknown"
    band_battery: int | None = None
    # SDD-026: 신호품질 원시값(0~1)·상태 — WS/REST 동일 계약. null 보존(unknown, valid 승격 금지).
    signal_quality: float | None = None
    signal_state: SignalQualityState = "unknown"
    avg_efficiency: float | None = None
    current_efficiency: float | None = None
    upload_status: UploadStatus = "idle"
    last_eeg_at: datetime | None = None
    # SDD-xxx: 몸 지표(BPM·호흡수·HRV) 최신값 — 호스트 4초 폴링이 WS 패치를 덮지 않도록 포함.
    heart_rate: float | None = None
    respiratory_rate: float | None = None
    rmssd: float | None = None
    sdnn: float | None = None
    # SDD-334: 입장 후 90초가 지나도록 측정 데이터(feature·raw)가 한 번도 없는 회원. 데이터가 들어오면 즉시 false.
    measure_not_started: bool = False
    measure_not_started_since: datetime | None = None
    # SDD-336: 측정 미시작 원인(app_update_required|consent_declined|app_not_in_class|not_started). 해당 없으면 None.
    measure_issue_reason: str | None = None
    sensor_health: SensorHealth | None = None


class SessionLiveMetricsSummary(BaseModel):
    """DashboardBox 4종 대응 집계 — placeholder 단계에서는 0."""

    participant_count: int = 0
    contact_fail_count: int = 0
    device_fail_count: int = 0
    band_low_count: int = 0


class SessionLiveMetricsResponse(BaseModel):
    """호스트 전용 실시간 모니터링 응답 (일반 상세/목록과 분리)."""

    session_id: str
    status: SessionStatus
    # SDD-026: 상태 계약 버전 + 시작 시각 — join snapshot/이벤트 순서 판정용
    version: int = 0
    started_at: datetime | None = None
    access_code: str | None = None
    metrics: list[SessionLiveMetric] = []
    summary: SessionLiveMetricsSummary


class GuestSessionStateResponse(BaseModel):
    """참여자 본인 상태의 공통 필드 — EntryStateResponse 의 기반.

    민감한 참가자 목록은 포함하지 않는다.
    SDD-023: 게스트 명상 화면 실데이터(최신 윈도우) 필드를 추가한다. 미착용/미수집 시 null.
    """

    session_id: str
    status: SessionStatus
    guest_state: Literal["waiting", "meditation", "complete", "cancelled"] = "waiting"
    in_progress: bool = False
    ended: bool = False
    participant_state: ParticipantLogState | None = None
    # SDD-026: 상태 계약 버전 (게스트도 폴백 중단/역순 판정에 사용)
    version: int = 0
    # SDD-023: 본인(participant_id)의 최신 EEG feature 윈도우 실값 (없으면 null)
    band_connected: bool = False
    # SDD-026: 접촉/연결 축(device_status)과 신호품질 축(signal_state) 분리 + 배터리
    device_status: DeviceStatus = "unknown"
    signal_state: SignalQualityState = "unknown"
    band_battery: int | None = None
    relaxation_index: float | None = None
    focus_index: float | None = None
    stress_index: float | None = None
    signal_quality: float | None = None
    last_eeg_at: datetime | None = None
    # 클래스 실시간 채팅 활성 여부 — 로그인 회원이 대기/명상 화면에서 채팅 가능 여부 판단용
    chat_enabled: bool = False


# ---------------------------------------------------------------------------
# SDD-023: LINK BAND 실연동 — EEG feature ingestion
# ---------------------------------------------------------------------------


class EEGFeatureItem(HRVMotionFeatures):
    """1초 단위 EEG feature. 산출 불가 값은 null 로 보낸다(0 치환 금지)."""

    # 세션 내 0-based 초 인덱스 (윈도우 순서)
    second_offset: int = Field(..., ge=0)
    # 디바이스 원시 타임스탬프(ms epoch) — 선택
    timestamp: float | None = None
    # 밴드파워
    delta_power: float | None = None
    theta_power: float | None = None
    alpha_power: float | None = None
    beta_power: float | None = None
    gamma_power: float | None = None
    total_power: float | None = None
    # 지표
    focus_index: float | None = None
    relaxation_index: float | None = None
    stress_index: float | None = None
    meditation_level: float | None = None
    attention_level: float | None = None
    cognitive_load: float | None = None
    emotional_stability: float | None = None
    hemispheric_balance: float | None = None
    # SDD-244: 기존에 서버로 전달되지 않던 컬럼(모델에는 존재) — null 보존
    total_neural_activity: float | None = None
    faa: float | None = None
    # SDD-244: 상세 feature(JSONL) 원천 추적 — 이 1Hz 값이 나온 emit 의 feature_id_alias / 알고리즘 버전
    source_feature_alias: str | None = Field(default=None, max_length=64)
    algorithm_version: str | None = Field(default=None, max_length=40)
    # 신호 품질 원시값(0~1)
    signal_quality: float | None = None
    # SDD-026: 실행 세그먼트 식별자(play/resume 마다 새 값). pause/resume window_index 충돌 방지.
    play_group_id: str | None = None
    # SDD-026: 밴드 배터리(%) — 프레임에 실릴 때만. null 보존(0 치환 금지).
    band_battery: int | None = Field(default=None, ge=0, le=100)


# SDD-260: 정본 저장 경로 POST /sessions/{id}/features/batch · 현황 조회 응답 (계약: specs/sdd-260-*/contract.md)
class FeatureBatchResult(BaseModel):
    stream_id: str
    sequence: str
    status: str  # accepted | duplicate | rejected
    durable: bool
    code: str | None = None  # rejected: participant_mismatch|stream_not_owned|consent_withdrawn|hash_conflict


class FeatureBatchResponse(BaseModel):
    session_id: str
    participant_id: str
    results: list[FeatureBatchResult]
    counts: dict[str, int]


class FeatureSummaryStream(BaseModel):
    stream_id: str
    count: int
    min_index: int
    max_index: int
    contiguous_through: int
    missing_ranges: list[list[int]]
    truncated: bool


class FeatureSummaryResponse(BaseModel):
    session_id: str
    participant_id: str
    total_count: int
    streams: list[FeatureSummaryStream]
    updated_at: str | None = None


class RawSummaryStream(BaseModel):
    stream_id: str
    segment_id: str
    signal_type: str
    uploaded: int
    pending: int
    failed: int
    min_index: int | None = None
    max_index: int | None = None
    missing_ranges: list[list[int]]
    truncated: bool


class RawSummaryResponse(BaseModel):
    session_id: str
    participant_id: str
    total: int
    uploaded: int
    pending: int
    failed: int
    streams: list[RawSummaryStream]
    aliases_uploaded: list[str]
    aliases_truncated: bool
    receipt_hash: str
    updated_at: str | None = None


# SDD-029: 이메일 OTP 인증 결과와 참가자 소유 증명을 함께 제출한다.
class ReportEmailRequest(BaseModel):
    participant_id: UUID
    email: EmailStr
    email_verify_token: str | None = None
    participant_token: str | None = None


class ReportEmailResponse(BaseModel):
    status: str
    message: str


class EntryStateResponse(GuestSessionStateResponse):
    """SDD-209(B5b/BE-9): 입장 자격(또는 로그인) 기반 본인 상태 — 대기→진행 전이·승격 감지용."""

    participant_id: str
    is_waitlisted: bool = False
    # 본인의 리포트 반영 선택(기본 제외). 타인 선택은 어디에도 내려가지 않는다.
    report_included: bool = False
    report_choice_acknowledged: bool = False
    # 서버 기준 클래스 시작·종료 시각 — 종료 화면의 `함께한 시간`을 클라이언트 관찰 시각으로 근사하지 않기 위함.
    started_at: datetime | None = None
    ended_at: datetime | None = None


# ---------------------------------------------------------------------------
# SDD-246 T03: 실시간 v2 영속 결과 (ledger 조회/명령 결과의 서버 내부·REST 표현)
# ---------------------------------------------------------------------------


class LiveDurableResultResponse(BaseModel):
    """`session_live_commands.DurableResult` 의 직렬화. ACK 매핑(wire)은 T05 가 contracts/session-live-v2 기준으로 한다.

    숫자 U64 는 wire 에서 문자열이므로 여기서도 문자열로 내보낸다.
    """

    command_id: UUID
    status: Literal["applied", "rejected"]
    code: str | None = None
    epoch: str
    revision: str
    entity_version: str | None = None
    result: dict = Field(default_factory=dict)
    duplicate: bool = False
    committed: bool = True
    transient: bool = False
