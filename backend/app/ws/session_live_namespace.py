"""클래스별 뇌파 실시간 Socket.IO 네임스페이스 `/session-live` (SDD-024 · SDD-026)

밴드 착용 참가자의 1초 EEG feature 를 WS 로 받아
  (a) EEGFeatureWindow 저장 (SDD-023 ingestion 로직 재사용, 멱등)
  (b) 세션 룸의 호스트에게 실시간 브로드캐스트
한다. REST 5초 배치(`POST /sessions/{id}/features`)는 폴백/오프라인 큐로 유지된다.

SDD-026 P0 안전망:
- connect: 잘못된 토큰이면 연결 거부(예외 무시 금지).
- join: 신원·참여자 검증 후 role 별 room 분리.
    · 호스트 → 전체 수신 룸 `session:{id}`  (모든 참가자 feature 수신)
    · 게스트/회원 → 본인 전용 룸 `session:{id}:self:{participant_id}`  (본인만)
    · 상태 이벤트 공용 룸 `session:{id}:all`  (호스트+참가자 공통)
  게스트는 전체 수신 룸에 들어가지 못하므로 게스트 간 EEG 가 노출되지 않는다.
- join snapshot: status/state_version/started_at + (호스트)참가자 목록·집계 / (게스트)본인 상태.
- 서버 내부 이벤트: session_state_changed / participant_changed / device_status_changed.

클라이언트→서버: join(session_id[, participant_id]), leave(session_id), feature(data),
                 class:signal(data), waiting_room(data),   ← 개선 5 무음 시그널 / 개선 3 대기실
                 class:audio_sync(data)                    ← 개선 10 가이드·BGM 재생 제어(상담사)
서버→클라이언트: joined, join_denied, eeg_feature, class:signal(호스트 전용),
                 class:aggregate(호스트 전용 — 개선 8 그룹 익명 집계),
                 class:group_average(공용 룸 — SDD-124 절대 그룹 평균),
                 class:audio_sync(세션 공용 룸 — 개선 10 동기 재생 타임코드),
                 session_state_changed, participant_changed, device_status_changed,
                 waiting_room_changed(호스트 전용)  ← 개선 3 대기실 입장/퇴장

개선 10(명상 가이드·BGM 동기 재생): 상담사가 트는 가이드 음성·BGM 을 회원 화면에서 같은
소스·같은 위치로 재생한다. 상담사 플레이어가 play/pause/seek/stop 을 올리면 서버가 재생
타임코드(server_ts + position_sec)를 만들어 세션 공용 룸(호스트+참여자)에 브로드캐스트하고,
회원은 서버 시계와의 오차를 보정해 position_sec 기준으로 정렬한다. 볼륨은 회원별 개별
설정이라 payload 에 없다(회원이 각자 조절 — 스피커 뮤트와 무관하게 헤드셋 경유 재생).
마지막 재생 상태는 세션별로 보관해 **늦게 입장한 회원**도 같은 위치로 합류한다.

개선 5(무음 시그널): 기본 뮤트 1:N 수업에서 회원이 발언권(손들기) 없이도 "잘 따라가요 /
조금 어려워요 / 잠시 쉴게요"를 상담사에게만 조용히 전달한다. DB 에 저장하지 않는 휘발성
상태이며 참여자당 최신 1건만 TTL(_QUIET_SIGNAL_TTL_SEC) 동안 집계에 남는다.

개선 8(그룹 익명 집계·적응형 페이싱): 밴드 착용자들의 이완도·집중도를 개인 baseline 대비
상대값으로 익명 집계(평균 + 안정 비율)해 상담사에게만 `class:aggregate` 로 내보낸다.
개인 점수·순위는 payload 에 존재하지 않으며, 착용자가 MIN_WEARERS 미만이면 점수를 만들지 않고
sample_status="insufficient"(표본 적음)로 알린다. 계산은 AGGREGATE_INTERVAL_SEC 주기로 제한한다.

배포 제약 — 단일 워커 전제 (WS-01):
- 이 모듈의 휘발성 세션 상태(_active_signals / _last_aggregate_at / _last_group_average_at /
  _audio_states / _audio_revisions)는 **프로세스 전역 dict** 이며 공유 저장소에 두지 않는다.
  따라서 **단일 워커(프로세스) 배포에서만 정합**하다.
- 수평 확장(uvicorn/gunicorn 다중 워커, 다중 인스턴스)에서는 참가자·호스트가 서로 다른
  워커에 붙으면 상태가 전달되지 않는다(예: 집계 throttle 은 워커별로 따로 누적되고, 늦게
  입장한 회원은 다른 워커에 붙으면 재생 상태 replay 를 못 받는다). room/emit 을 공유하려면
  Socket.IO `AsyncRedisManager` 가 필요하고, 위 휘발성 상태도 Redis 등 외부 저장소로
  옮겨야 한다(현재 미적용 — 단일 워커 전제).
- 메모리 누수 방지: 위 5개 dict 는 세션이 끝나도 세션 키가 남으면 장기 구동 시 누수된다.
  세션 종료(마지막 소켓 disconnect/leave)와 세션 close(완료·취소) 시
  `clear_session_state()` 가 이 프로세스(워커)에 남은 세션 키를 정리한다.
"""

import asyncio
import logging
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any, cast

from socketio.exceptions import ConnectionRefusedError

logger = logging.getLogger(__name__)

_NAMESPACE = "/session-live"

# 개선 5: 무음 시그널 이벤트명(클라이언트→서버 emit / 서버→호스트 브로드캐스트 공용)
QUIET_SIGNAL_EVENT = "class:signal"

# 신호 유형 — "잘 따라가요 / 조금 어려워요 / 잠시 쉴게요"
QUIET_SIGNAL_TYPES: tuple[str, ...] = ("following", "difficult", "resting")

# 활성 신호 유지 시간(초) — 이 시간이 지난 신호는 집계에서 빠진다(카드 표시는 FE 가 더 짧게 처리)
QUIET_SIGNAL_TTL_SEC = 10.0

# 세션별 활성 신호: session_id(str) -> {participant_id(str): (signal_type, monotonic_ts)}
# 참여자가 신호를 보낼 때마다 최신 1건으로 덮어쓴다(참여자당 1표 — 집계 왜곡 방지).
_active_signals: dict[str, dict[str, tuple[str, float]]] = {}

# 개선 8: 그룹 익명 집계 상태 지표(적응형 페이싱) — 상담사 전용 이벤트명
GROUP_AGGREGATE_EVENT = "class:aggregate"

# SDD-124: 절대 그룹 평균(회원 노출용) 이벤트명 — 공용 룸(호스트+전체 참가자) 브로드캐스트
GROUP_AVERAGE_EVENT = "class:group_average"

# 집계 브로드캐스트 주기(초). 참가자가 매초 feature 를 올리므로 그때마다 집계하면 DB 비용이
# 참여자 수 × 초 만큼 늘어난다. 상담사 판단에 5초 지연은 충분히 짧다.
AGGREGATE_INTERVAL_SEC = 5.0

# 세션별 마지막 집계 발행 시각(monotonic) — throttle 상태
_last_aggregate_at: dict[str, float] = {}

# SDD-124: 절대 그룹 평균 전용 throttle 상태(class:aggregate 와 독립 — 동시 발행 보장)
_last_group_average_at: dict[str, float] = {}


def aggregate_due(session_id, *, at: float | None = None) -> bool:
    """세션별 집계 발행 주기 판정(throttle).

    판정과 동시에 발행 시각을 기록하므로, 호출측은 True 일 때만 실제 집계를 계산하면 된다
    (매 feature 마다 그룹 전체를 다시 집계하지 않게 하는 것이 목적).
    at 은 테스트 주입 지점 — 운영 경로에서는 단조 시각을 쓴다.
    """
    sid = str(session_id)
    stamp = time.monotonic() if at is None else at
    last = _last_aggregate_at.get(sid)
    if last is not None and stamp - last < AGGREGATE_INTERVAL_SEC:
        return False
    _last_aggregate_at[sid] = stamp
    return True


def group_average_due(session_id, *, at: float | None = None) -> bool:
    """SDD-124: 절대 그룹 평균 발행 주기 판정(class:aggregate 와 독립 throttle)."""
    sid = str(session_id)
    stamp = time.monotonic() if at is None else at
    last = _last_group_average_at.get(sid)
    if last is not None and stamp - last < AGGREGATE_INTERVAL_SEC:
        return False
    _last_group_average_at[sid] = stamp
    return True


def clear_group_aggregates() -> None:
    """집계 throttle 상태 전역 초기화(테스트/세션 종료 정리용)."""
    _last_aggregate_at.clear()
    _last_group_average_at.clear()
    clear_refresh_state()


# 권한 재검사(_refresh_instructor_rooms) throttle. 고빈도 방송(eeg_feature 매초 등)마다 접속 소켓
# 전원을 DB로 재검증하면 참가자 N명에서 초당 O(N²) 조회가 되어 이벤트 루프가 밀린다.
# 세션별 마지막 실행 시각(monotonic)과 진행 중 여부를 두고, 간격 안 재호출은 생략한다.
REFRESH_MIN_INTERVAL_SEC = 5.0
_last_refresh_at: dict[str, float] = {}
_refresh_in_flight: set[str] = set()


def clear_refresh_state(session_id=None) -> None:
    """권한 재검사 throttle 상태 초기화. session_id 가 있으면 그 세션 키만 제거한다."""
    if session_id is None:
        _last_refresh_at.clear()
        _refresh_in_flight.clear()
        return
    sid = str(session_id)
    _last_refresh_at.pop(sid, None)
    _refresh_in_flight.discard(sid)


# 세션 종료 시 정리해야 하는 프로세스 전역(워커 로컬) 세션 스코프 상태:
#   _active_signals(무음 시그널), _last_aggregate_at / _last_group_average_at(집계 throttle),
#   _audio_states / _audio_revisions(가이드·BGM 재생 상태).
# 세션이 끝나도 세션 키가 남으면 장기 구동 시 메모리 누수이므로 clear_session_state 로 지운다.
# (다중 워커 제약은 모듈 docstring 참고 — 이 dict 들은 프로세스 로컬이다.)
_TERMINAL_SESSION_STATUSES: tuple[str, ...] = ("completed", "cancelled")

# 세션별 활성 소켓 수 — 마지막 소켓 이탈(= 세션 종료) 판정용. join 에서 +1,
# leave/disconnect 에서 -1, 0 이 되면 그 세션의 휘발성 상태를 정리한다.
_session_socket_counts: dict[str, int] = {}

# sid → join 한 session_id(str). 같은 소켓의 leave 후 disconnect 가 중복 감소시키지 않게
# 하는 매핑이며, 세션 상태를 지울 때 대상 session 을 식별하는 데에도 쓴다.
_sid_session_ids: dict[str, str] = {}

def clear_session_state(session_id) -> None:
    """세션 종료 시 해당 세션의 휘발성 상태 키만 정리한다(메모리 누수 방지).

    위 5개 프로세스 전역 dict 에서 session_id 키만 제거하며 다른 세션 상태는 건드리지 않는다.
    (전역 초기화 헬퍼 clear_quiet_signals/clear_group_aggregates/clear_audio_states 와 달리
    세션 스코프다.) 세션 close(완료·취소)와 마지막 소켓 이탈(disconnect/leave)에서 호출한다.
    """
    sid = str(session_id)
    _active_signals.pop(sid, None)
    _last_aggregate_at.pop(sid, None)
    _last_group_average_at.pop(sid, None)
    _audio_states.pop(sid, None)
    _audio_revisions.pop(sid, None)
    clear_refresh_state(sid)


def _release_session_socket(sid) -> str | None:
    """소켓 이탈을 세션 추적에 반영하고, 세션의 마지막 소켓이면 정리할 session_id 를 돌려준다.

    leave/disconnect 양쪽에서 호출되어도 한 소켓은 한 번만 감소한다(멱등) — 이미 반영된
    sid 면 None 을 돌려준다.
    """
    sid_s = str(sid)
    session_id = _sid_session_ids.pop(sid_s, None)
    if session_id is None:
        return None
    count = _session_socket_counts.get(session_id, 0) - 1
    if count <= 0:
        _session_socket_counts.pop(session_id, None)
        return session_id
    _session_socket_counts[session_id] = count
    return None


def _register_session_socket(sid, session_id) -> None:
    """join 한 소켓을 세션 추적에 등록한다(같은 sid 재-join 시 이전 세션은 정리)."""
    sid_s = str(sid)
    sid_session = str(session_id)
    prev = _sid_session_ids.get(sid_s)
    if prev == sid_session:
        return
    if prev is not None:
        _clear_session_if_last_socket(sid_s)
    _sid_session_ids[sid_s] = sid_session
    _session_socket_counts[sid_session] = _session_socket_counts.get(sid_session, 0) + 1


def _clear_session_if_last_socket(sid) -> None:
    """마지막 소켓 이탈이면 세션 상태를 정리하는 공통 훅(disconnect/leave 공용)."""
    ended = _release_session_socket(sid)
    if ended is not None:
        clear_session_state(ended)


# sync(REST) 컨텍스트에서 async 브로드캐스트를 예약하기 위한 이벤트 루프 참조.
# connect 핸들러(루프 안에서 실행)에서 캡처한다. 캡처 전(테스트 등)에는 None → 발행 생략.
_loop: asyncio.AbstractEventLoop | None = None


def _get_sio():
    """circular import 회피용 lazy import (app.ws.__init__)"""
    from app.ws import sio
    return sio


def _open_db():
    """WS 핸들러용 DB 세션 팩토리.

    Socket.IO 핸들러는 FastAPI 의존성 주입을 쓸 수 없으므로 SessionLocal 로 직접 연다.
    테스트에서는 이 함수를 monkeypatch 하여 인메모리 세션을 주입한다.
    """
    from app.core.database import SessionLocal
    return SessionLocal()


def _account_is_active(user_id) -> bool:
    """WS-03: 계정 상태를 확인한다 — active 계정만 WS 기능을 쓸 수 있다.

    Socket.IO connect/join 은 REST 의 get_current_user 상태 게이트를 우회하므로
    정지(suspended)/대기(pending)/삭제 계정을 여기서 직접 차단한다.
    반드시 `asyncio.to_thread` 로 호출해 이벤트 루프를 막지 않는다(WS-08).
    조회가 불가하면(예외) 보수적으로 비활성 취급해 연결을 막는다.
    """
    from app.models.user import User as UserModel

    db = _open_db()
    try:
        user = db.query(UserModel).filter(UserModel.id == user_id).first()
    except Exception:
        logger.warning(
            "[WS /session-live] 계정 상태 조회 실패 — 연결 거부 (user=%s)", user_id, exc_info=True
        )
        return False
    finally:
        db.close()
    return user is not None and user.status == "active"


def _jsonify(value):
    """datetime 등을 JSON 직렬화 가능한 형태로 재귀 변환(WS emit 안전)."""
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: _jsonify(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonify(v) for v in value]
    return value


def _room_all(session_id) -> str:
    """상태 이벤트 공용 룸(호스트+참가자)"""
    return f"session:{session_id}:all"


def _room_host(session_id) -> str:
    """호스트 전체 수신 룸(모든 참가자 EEG)"""
    return f"session:{session_id}"


def _room_self(session_id, participant_id) -> str:
    """참가자 본인 전용 룸"""
    return f"session:{session_id}:self:{participant_id}"


# 개선 3: 대기실 닉네임 표시 상한 — 화면·툴팁에만 쓰이는 값이라 짧게 자른다.
_WAITING_ROOM_NICKNAME_MAX = 20
# SDD-209(B9/BE-10): 밴드 준비 상태 식별자(짧은 소문자 snake_case) — 임의 문자열 중계 차단
_BAND_STATE_RE = re.compile(r"^[a-z][a-z0-9_]{0,23}$")


def _sanitize_nickname(value) -> str | None:
    """대기실 표시용 닉네임을 정리한다(표시 전용 — 신원 판정에는 쓰지 않는다)."""
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split())[:_WAITING_ROOM_NICKNAME_MAX]
    return cleaned or None


# 입장 전 체크인 요약(기분 SAM 2축 + 상담사 전달 메시지) — 대기실 실시간 표시 전용.
# 저장은 REST(/sessions/{id}/checkin)가 하고, WS 는 상담사 화면에 요약만 흘린다.
_WAITING_ROOM_CHECKIN_NOTE_MAX = 200


def _sanitize_checkin(value) -> dict | None:
    """입장 전 체크인 요약을 정리한다(표시 전용 — 신원 판정·저장에는 쓰지 않는다).

    value = {"arousal": 1~5|None, "valence": 1~5|None, "note": str|None}
    세 값이 모두 비면 None 을 돌려 대기실 이벤트에 실리지 않게 한다.
    """
    if not isinstance(value, dict):
        return None

    def _sam(v) -> int | None:
        if isinstance(v, bool) or not isinstance(v, int):
            return None
        return v if 1 <= v <= 5 else None

    arousal = _sam(value.get("arousal"))
    valence = _sam(value.get("valence"))
    emotion = _sam(value.get("emotion"))

    note_raw = value.get("note")
    note: str | None = None
    if isinstance(note_raw, str):
        note = " ".join(note_raw.split())[:_WAITING_ROOM_CHECKIN_NOTE_MAX] or None

    if arousal is None and valence is None and emotion is None and note is None:
        return None
    return {"arousal": arousal, "valence": valence, "emotion": emotion, "note": note}


# ---------------------------------------------------------------------------
# 개선 5: 무음 시그널 — 활성 신호 집계 (DB 저장 없는 휘발성 상태)
# ---------------------------------------------------------------------------


def _prune_active_signals(session_id: str, now: float) -> None:
    """TTL 이 지난 활성 신호를 제거한다(만료 시 세션 키도 정리 — 메모리 누수 방지)."""
    entries = _active_signals.get(session_id)
    if not entries:
        return
    for pid, (_, at) in list(entries.items()):
        if now - at >= QUIET_SIGNAL_TTL_SEC:
            del entries[pid]
    if not entries:
        _active_signals.pop(session_id, None)


def record_quiet_signal(
    session_id, participant_id, signal_type: str, *, at: float | None = None
) -> None:
    """참여자의 최신 무음 시그널을 활성 맵에 기록한다(참여자당 1건으로 덮어씀)."""
    stamp = time.monotonic() if at is None else at
    entries = _active_signals.setdefault(str(session_id), {})
    entries[str(participant_id)] = (signal_type, stamp)


def quiet_signal_counts(session_id, *, now: float | None = None) -> dict:
    """활성(TTL 이내) 신호의 유형별 집계 — {"following", "difficult", "resting", "total"}."""
    sid = str(session_id)
    stamp = time.monotonic() if now is None else now
    _prune_active_signals(sid, stamp)
    entries = _active_signals.get(sid, {})
    counts = {signal_type: 0 for signal_type in QUIET_SIGNAL_TYPES}
    for signal_type, _ in entries.values():
        if signal_type in counts:
            counts[signal_type] += 1
    counts["total"] = len(entries)
    return counts


def clear_quiet_signals() -> None:
    """활성 신호 전역 초기화(테스트/세션 종료 정리용)."""
    _active_signals.clear()


def build_quiet_signal_payload(
    session_id,
    participant_id,
    signal_type: str,
    display_name: str | None = None,
    *,
    at: float | None = None,
) -> dict:
    """무음 시그널 브로드캐스트 payload 를 만든다 (집계 카운트 포함).

    at 은 테스트용 주입 지점(TTL 검증) — 운영 경로에서는 단조 시각을 쓴다.
    """
    stamp = time.monotonic() if at is None else at
    record_quiet_signal(session_id, participant_id, signal_type, at=stamp)
    return {
        "session_id": str(session_id),
        "participant_id": str(participant_id),
        "signal_type": signal_type,
        "display_name": display_name,
        # WS 직렬화 안전을 위해 ISO 문자열로 내보낸다 (datetime 객체 그대로 emit 금지)
        "at": datetime.now(timezone.utc).isoformat(),
        "counts": quiet_signal_counts(session_id, now=stamp),
    }


def register_session_live_namespace(sio):
    """app.ws.__init__ 에서 sio 초기화 후 호출하여 `/session-live` 네임스페이스 등록"""

    expiry_task = None

    @sio.event(namespace=_NAMESPACE)
    async def connect(sid, environ, auth):
        nonlocal expiry_task
        if expiry_task is None or expiry_task.done():
            expiry_task = asyncio.create_task(_participation_expiry_loop())
        # SDD-026: 무토큰은 게스트로 허용하되, 토큰이 있으면 반드시 유효해야 한다.
        # 잘못된 토큰은 예외를 무시하지 않고 연결을 거부(False)한다.
        global _loop
        try:
            _loop = asyncio.get_running_loop()
        except RuntimeError:
            _loop = None

        user_id = None
        token_exp = None
        token = (auth or {}).get("token")
        if token:
            try:
                from app.core.security import decode_token
                payload = decode_token(token)
                user_id = payload.get("sub")
                token_exp = payload.get("exp")
            except Exception:
                logger.warning("[WS /session-live] 잘못된 토큰 — 연결 거부 (sid=%s)", sid)
                raise ConnectionRefusedError("token_expired")
            if not user_id:
                logger.warning("[WS /session-live] 토큰에 sub 없음 — 연결 거부 (sid=%s)", sid)
                raise ConnectionRefusedError("token_expired")
            # WS-02: access 토큰만 인정 — refresh 등 비-access 토큰으로 소켓을 열지 못하게 한다.
            if payload.get("type") != "access":
                logger.warning(
                    "[WS /session-live] 비-access 토큰 — 연결 거부 (sid=%s, type=%s)",
                    sid,
                    payload.get("type"),
                )
                raise ConnectionRefusedError("invalid_token_type")
            # WS-03: 정지/대기/삭제 계정은 토큰이 유효해도 소켓을 열지 못하게 한다.
            try:
                active = await asyncio.to_thread(_account_is_active, user_id)
            except Exception:
                active = False
            if not active:
                logger.warning(
                    "[WS /session-live] 비활성 계정 — 연결 거부 (sid=%s, user=%s)", sid, user_id
                )
                raise ConnectionRefusedError("account_inactive")
            logger.info("[WS /session-live] user %s connected (sid=%s)", user_id, sid)

        await sio.save_session(sid, {"user_id": user_id, "token_exp": token_exp}, namespace=_NAMESPACE)
        return True

    @sio.event(namespace=_NAMESPACE)
    async def disconnect(sid):
        _v2_drop(sid)  # SDD-246: v2 연결 상태·heartbeat 정리 (v1 연결에는 영향 없음)
        try:
            context = await sio.get_session(sid, namespace=_NAMESPACE) or {}
            await asyncio.to_thread(_participation_socket, sid, context, "leave")
        except Exception:
            logger.exception("[session-live] disconnect lease 정리 실패 — TTL로 만료")
        # WS-01: 마지막 소켓이 끊기면(세션 종료) 세션 스코프 휘발성 상태를 정리한다(메모리 누수 방지).
        _clear_session_if_last_socket(sid)

    @sio.on("join", namespace=_NAMESPACE)
    async def on_join(sid, data):
        # 대기실 유실 방지: join 처리 중(세션 컨텍스트가 비어 있는 구간)에 도착한 waiting_room 등이
        # "join 불일치"로 버려지지 않도록, 진행 중임을 표시하고 끝나면 해제한다.
        done = asyncio.Event()
        _join_in_progress[str(sid)] = done
        try:
            await _on_join_impl(sid, data)
        except KeyError:
            # SDD-336: 수업 시작 순간 입장 폭주로 join 처리 중 소켓이 이미 끊긴 경우(engineio 'Session not found').
            #   다시 접속하면 새 sid 로 join 하므로 무해하다 — 트레이스 대신 한 줄만 남긴다.
            logger.info("[WS /session-live] join 처리 중 소켓이 끊겨 건너뜀 (sid=%s)", sid)
        finally:
            _join_in_progress.pop(str(sid), None)
            done.set()

    async def _on_join_impl(sid, data):
        data = data or {}
        session_id = data.get("session_id")
        if not session_id:
            return
        participant_id = data.get("participant_id")
        # SDD-209(B5b): 비회원은 입장 자격으로 증명한다(participant_id 단독 불가).
        entry_credential = data.get("entry_credential")
        session = await sio.get_session(sid, namespace=_NAMESPACE)
        current_user_id = (session or {}).get("user_id")
        # 재인증 실패·같은 회차 역할 변경도 기존 민감 룸을 먼저 제거한다.
        if (session or {}).get("session_id"):
            await asyncio.to_thread(_participation_socket, sid, session, "leave")
        previous=(session or {}).get("session_id")
        previous_pid=(session or {}).get("participant_id")
        if previous:
            for room in (_room_host(previous),_room_all(previous),f"session:{previous}:observer"):
                await sio.leave_room(sid,room,namespace=_NAMESPACE)
            if previous_pid:
                await sio.leave_room(sid,_room_self(previous,previous_pid),namespace=_NAMESPACE)
        await sio.save_session(sid,{"user_id":current_user_id},namespace=_NAMESPACE)
        # WS-03: connect 이후 계정이 정지·대기·삭제로 바뀐 경우에도 join 을 허용하지 않는다
        # (정지 계정이 유효 토큰 소켓으로 세션 room 에 들어오는 것을 막는다).
        if current_user_id:
            try:
                account_active = await asyncio.to_thread(_account_is_active, current_user_id)
            except Exception:
                account_active = False
            if not account_active:
                logger.warning(
                    "[WS /session-live] 비활성 계정 join 거부 (sid=%s, user=%s)",
                    sid,
                    current_user_id,
                )
                await sio.emit(
                    "join_denied", {"session_id": str(session_id)}, to=sid, namespace=_NAMESPACE
                )
                return
        # WS-JOIN-STALE-ROOM: 같은 소켓이 이전에 입장했던 세션 컨텍스트를 미리 보관한다.
        # (아래 save_session 이 덮어쓰기 전에 읽어야 이전 room 을 이탈할 수 있다.)
        prev_session_id = (session or {}).get("session_id")
        prev_participant_id = (session or {}).get("participant_id")

        # WS-JOIN-HOST-EXCEPTION: _resolve_join 이 DB 오류 등으로 예외를 던져도 소켓 join
        #   핸들러 전체가 죽지 않도록 포착한다. 예외 시 resolved=None 으로 강등해 아래에서
        #   join_denied 를 통지하고 room 에 입장시키지 않는다(비인가 join 과 동일 처리).
        try:
            resolved = await asyncio.to_thread(
                _resolve_join, session_id, current_user_id, participant_id, entry_credential
            )
        except Exception:
            logger.exception(
                "[WS /session-live] join 해석 중 예외 (sid=%s, session=%s)", sid, session_id
            )
            resolved = None
        if resolved is None:
            # SDD-026: 비인가 join — 어떤 room 에도 입장시키지 않고 거부를 통지한다.
            logger.warning("[WS /session-live] join 거부 (sid=%s, session=%s)", sid, session_id)
            await sio.emit(
                "join_denied", {"session_id": str(session_id)}, to=sid, namespace=_NAMESPACE
            )
            return

        role = resolved["role"]
        pid = resolved["participant_id"]
        snapshot = _jsonify(resolved["snapshot"])

        # WS-JOIN-STALE-ROOM: 같은 소켓이 다른 세션으로 재-join 하면 이전 세션 룸에 그대로 남아
        # 이전 세션 브로드캐스트(EEG·상태·오디오)를 계속 수신한다. 새 룸 입장 전에 이전 룸을
        # 퇴장시킨다(멱등 — 없으면 무시). 같은 세션 재-join 은 유지한다.
        if prev_session_id and str(prev_session_id) != str(session_id):
            await sio.leave_room(sid, _room_host(prev_session_id), namespace=_NAMESPACE)
            await sio.leave_room(sid, _room_all(prev_session_id), namespace=_NAMESPACE)
            if prev_participant_id:
                await sio.leave_room(
                    sid, _room_self(prev_session_id, prev_participant_id), namespace=_NAMESPACE
                )
            logger.info(
                "[WS /session-live] sid=%s left stale session=%s", sid, prev_session_id
            )

        # leave/feature 판정에 쓰도록 세션 컨텍스트 갱신
        await sio.save_session(
            sid,
            {
                "user_id": current_user_id,
                "role": role,
                "participant_id": pid,
                "session_id": str(session_id),
                # 이후 feature/class:signal 이 매 요청 자격(폐기·만료 포함)을 다시 검증한다(SDD-209 B5b).
                "entry_credential": entry_credential if role == "participant" else None,
            },
            namespace=_NAMESPACE,
        )

        # 상태 이벤트 공용 룸(호스트+참가자)
        if role == "observer":
            await sio.enter_room(sid,f"session:{session_id}:observer",namespace=_NAMESPACE)
        else:
            await sio.enter_room(sid, _room_all(session_id), namespace=_NAMESPACE)
        if role == "host":
            await sio.enter_room(sid, _room_host(session_id), namespace=_NAMESPACE)
        elif role == "participant":
            await sio.enter_room(sid, _room_self(session_id, pid), namespace=_NAMESPACE)

        # WS-01: 세션별 활성 소켓 추적 — 마지막 소켓 이탈(disconnect/leave) 시 세션 상태를 지운다.
        _register_session_socket(sid, session_id)
        await _refresh_instructor_rooms(str(session_id), force=True)
        current_context = await sio.get_session(sid, namespace=_NAMESPACE) or {}
        if not current_context.get("session_id"):
            return

        try:
            participation = await asyncio.to_thread(_participation_socket, sid, current_context, "join")
            if participation:
                fields = {p["participant_id"]:p for p in participation["participants"]}
                metrics = snapshot.get("participants") or []
                merged = [{**p, **fields.get(p["participant_id"], {})} for p in metrics]
                snapshot = {**snapshot, **{k:v for k,v in participation.items() if k != "participants"}, "participants":merged or participation["participants"]}
        except Exception:
            logger.exception("[session-live] DB 참여 join 거부")
            for room in (_room_host(session_id), _room_all(session_id), f"session:{session_id}:observer"):
                await sio.leave_room(sid, room, namespace=_NAMESPACE)
            if pid:
                await sio.leave_room(sid, _room_self(session_id, pid), namespace=_NAMESPACE)
            await sio.save_session(sid, {"user_id":current_user_id}, namespace=_NAMESPACE)
            _clear_session_if_last_socket(sid)
            await sio.emit("join_denied", {"session_id":str(session_id)}, to=sid, namespace=_NAMESPACE)
            return

        logger.info("[WS /session-live] sid=%s joined session=%s as %s", sid, session_id, role)
        await sio.emit(
            "joined",
            {
                "session_id": str(session_id),
                "role": role,
                "participant_id": pid,
                "snapshot": snapshot,
            },
            to=sid,
            namespace=_NAMESPACE,
        )

        # 개선 8: 상담사는 join 즉시 그룹 익명 집계 게이지를 받아야 한다 — throttle 을 건너뛰고
        # 본인 소켓으로만 1건 발행한다(첫 feature 를 기다리면 게이지가 빈 채로 남는다).
        if role == "host":
            await publish_group_aggregate(session_id, force=True, to=sid)
            # 늦게 접속·재접속한 상담사도 이미 대기 중인 회원을 즉시 본다(대기실 명단 replay).
            for waiting in waiting_room_roster(session_id):
                await sio.emit(
                    "waiting_room_changed",
                    {"session_id": str(session_id), **waiting},
                    to=sid,
                    namespace=_NAMESPACE,
                )

        # 개선 10: 늦게 입장한 회원은 진행 중인 가이드·BGM 에 같은 위치로 합류한다.
        # (상담사 본인은 자기 플레이어가 원본이므로 replay 하지 않는다 — 자기 명령을 되받을 필요 없음)
        if role == "participant":
            state = audio_state_for(session_id)
            if state is not None:
                await sio.emit(AUDIO_SYNC_EVENT, state, to=sid, namespace=_NAMESPACE)
                logger.info("[WS /session-live] %s replay → sid=%s", AUDIO_SYNC_EVENT, sid)
            # SDD-124: 늦게 입장한 회원도 즉시 절대 그룹 평균을 받는다(본인 소켓으로 1건).
            await publish_group_average(session_id, force=True, to=sid)

    @sio.on("participation_heartbeat", namespace=_NAMESPACE)
    async def participation_heartbeat(sid, data):
        context = await sio.get_session(sid, namespace=_NAMESPACE) or {}
        try:
            result = await asyncio.to_thread(_participation_socket, sid, context, "heartbeat")
            return {"participation_version":result["participation_version"]} if result else None
        except Exception:
            await _refresh_instructor_rooms(str(context.get("session_id")), force=True)
            await sio.emit("access_revoked", {"session_id":context.get("session_id")}, to=sid, namespace=_NAMESPACE)
            return None

    @sio.on("leave", namespace=_NAMESPACE)
    async def on_leave(sid, data):
        data = data or {}
        session_id = data.get("session_id")
        if not session_id:
            return
        session = await sio.get_session(sid, namespace=_NAMESPACE)
        ctx_session_id = (session or {}).get("session_id")
        # WS-06: payload 의 session_id 를 신뢰하지 않는다 — 이 소켓이 실제로 join 한
        #   세션 컨텍스트와 일치할 때만 퇴장시킨다(임의 session_id 로 타 세션 room 을
        #   조작하거나 room 퇴장을 유발하는 것을 막는다).
        if not ctx_session_id or str(ctx_session_id) != str(session_id):
            logger.warning(
                "[WS /session-live] leave 무시 — join 불일치 (sid=%s, session=%s)",
                sid,
                session_id,
            )
            return
        await asyncio.to_thread(_participation_socket, sid, session, "leave")
        await sio.save_session(sid, {"user_id":session.get("user_id")}, namespace=_NAMESPACE)
        pid = (session or {}).get("participant_id")
        # 입장했을 수 있는 모든 룸에서 퇴장(멱등 — 없으면 무시)
        await sio.leave_room(sid, _room_host(session_id), namespace=_NAMESPACE)
        await sio.leave_room(sid, _room_all(session_id), namespace=_NAMESPACE)
        await sio.leave_room(sid,f"session:{session_id}:observer",namespace=_NAMESPACE)
        if pid:
            await sio.leave_room(sid, _room_self(session_id, pid), namespace=_NAMESPACE)
        logger.info("[WS /session-live] sid=%s left session=%s", sid, session_id)
        # WS-01: 마지막 소켓이 퇴장하면 세션 휘발성 상태를 정리한다(메모리 누수 방지).
        _clear_session_if_last_socket(sid)

    @sio.on("feature", namespace=_NAMESPACE)
    async def on_feature(sid, data):
        """참가자가 보낸 1초 EEG feature → 저장 + 호스트 룸 브로드캐스트 + 발신자 ACK.

        data = {
            "session_id": str,
            "participant_id": str | None,   # 게스트 식별 (로그인 참가자는 connect 토큰의 user_id 사용)
            "stream_id": str,               # 영속 스트림 식별자 (ACK 반환용)
            "sequence": int,                # 스트림 내 단조증가(= second_offset)
            "feature": { second_offset, delta_power, ..., signal_quality, play_group_id, band_battery }
        }

        저장 성공/실패 모두 발신자(sid)에게 `feature_ack`를 돌려준다(SDD-108) —
        참가자가 WS 저장 확정을 알게 해 REST 5초 배치의 상시 중복 재전송을 없앤다.
        """
        data = data or {}
        session_id = data.get("session_id")
        feature = data.get("feature")
        if not session_id or not feature:
            return
        participant_id = data.get("participant_id")
        stream_id = data.get("stream_id")
        sequence = data.get("sequence")
        session = await sio.get_session(sid, namespace=_NAMESPACE)
        current_user_id = (session or {}).get("user_id")
        # SDD-209(B5b): 비회원은 입장 자격으로 증명(페이로드 우선, 없으면 join 컨텍스트).
        entry_credential = data.get("entry_credential") or (session or {}).get("entry_credential")

        # WS-07: 이 소켓이 join 한 세션 컨텍스트와 payload session_id 를 대조한다.
        # 이미 다른 세션에 join 한 소켓이 타 세션으로 feature 를 올리는 것을 막는다.
        # (join 전 feature 는 저장 시 resolve_upload_participant 가 참가자 소유(입장 자격)를 검증하므로
        #  기존 흐름을 유지한다 — 세션 컨텍스트가 있을 때만 불일치를 거부한다.)
        ctx_session_id = (session or {}).get("session_id")
        if ctx_session_id is not None and str(ctx_session_id) != str(session_id):
            logger.warning(
                "[WS /session-live] feature 무시 — join 불일치 (sid=%s, session=%s)",
                sid,
                session_id,
            )
            await sio.emit(
                "feature_ack",
                {
                    "session_id": str(session_id),
                    "stream_id": stream_id,
                    "sequence": sequence,
                    "saved": 0,
                },
                to=sid,
                namespace=_NAMESPACE,
            )
            return

        try:
            saved, resolved_participant_id, feature_out, is_latest = await asyncio.to_thread(
                _store_feature, session_id, participant_id, current_user_id, feature, entry_credential
            )
        except Exception:
            # 비참가자/미식별/대리 업로드/미동의 등 저장 실패 시 브로드캐스트하지 않는다
            logger.warning("[WS /session-live] feature 저장 실패 (sid=%s, session=%s)", sid, session_id, exc_info=True)
            # 저장 실패 ACK — 클라이언트가 REST 폴백을 유지하게 한다.
            await sio.emit(
                "feature_ack",
                {
                    "session_id": str(session_id),
                    "stream_id": stream_id,
                    "sequence": sequence,
                    "saved": 0,
                },
                to=sid,
                namespace=_NAMESPACE,
            )
            return

        # SDD-108: 저장 성공 ACK — 발신자(참가자)에게 WS 저장 확정을 실시간으로 알린다.
        await sio.emit(
            "feature_ack",
            {
                "session_id": str(session_id),
                "stream_id": stream_id,
                "sequence": sequence,
                "participant_id": resolved_participant_id,
                "second_offset": feature_out.get("second_offset"),
                "feature": feature_out,
                "saved": saved,
            },
            to=sid,
            namespace=_NAMESPACE,
        )

        # SDD-026: 전체 참가자 EEG 는 호스트 전체 수신 룸으로만 브로드캐스트한다.
        # 게스트는 이 룸에 없으므로 타 참가자 EEG 가 노출되지 않는다(게스트 간 비노출).
        # WS-FEATURE-DUP: 더 새로운 창이 이미 있으면(is_latest=False) 발행을 생략한다.
        # 재전송·뒤늦은 오프라인 배치가 과거 값으로 화면을 되돌리지 않게 한다
        # (REST ingest_features 의 newer 가드와 동일 규칙).
        if is_latest:
            await broadcast_session_eeg(
                session_id,
                {
                    "participant_id": resolved_participant_id,
                    "feature": feature_out,
                    "saved": saved,
                },
            )

        # 개선 8: 그룹 익명 집계(적응형 페이싱) — 주기(AGGREGATE_INTERVAL_SEC)마다 한 번만 계산해
        # 상담사 룸에 브로드캐스트한다. 개인 점수는 payload 에 담지 않는다.
        await publish_group_aggregate(session_id)

        # SDD-124: 절대 그룹 평균(회원 노출용) — 공용 룸(호스트+전체 참가자)으로 브로드캐스트.
        await publish_group_average(session_id)

    @sio.on("class:signal", namespace=_NAMESPACE)
    async def on_quiet_signal(sid, data):
        """개선 5: 무음 시그널 — 회원/게스트의 비언어 상태 신호를 상담사에게 전달한다.

        data = {
            "session_id": str,
            "participant_id": str | None,   # 게스트 식별(로그인 회원은 connect 토큰의 user_id 사용)
            "signal_type": "following" | "difficult" | "resting",
        }

        - 발언권(손들기/부여)과 독립 — 발언권 없이도 전송할 수 있고 발언권 상태를 바꾸지 않는다.
        - DB 저장 없는 휘발성 신호이며 호스트 룸에만 브로드캐스트한다(다른 참여자에게 비노출).
        - 진행 단계(open/in_progress)에서만 반영하고, 그 외(완료·취소 등)는 무시한다.
        """
        data = data or {}
        session_id = data.get("session_id")
        signal_type = data.get("signal_type")
        if not session_id or signal_type not in QUIET_SIGNAL_TYPES:
            return

        session = await sio.get_session(sid, namespace=_NAMESPACE)
        current_user_id = (session or {}).get("user_id")
        # join 이후에는 세션 컨텍스트의 participant_id 를 신뢰한다(게스트 본인 룸 스코프)
        participant_id = data.get("participant_id") or (session or {}).get("participant_id")
        entry_credential = data.get("entry_credential") or (session or {}).get("entry_credential")

        try:
            sender = await asyncio.to_thread(
                _resolve_quiet_signal_sender, session_id, participant_id, current_user_id,
                entry_credential,
            )
        except Exception:
            # 비참가자/미식별/사칭 → 브로드캐스트하지 않는다
            logger.warning(
                "[WS /session-live] class:signal 발신자 검증 실패 (sid=%s, session=%s)",
                sid,
                session_id,
            )
            return

        from app.services import session_service

        if sender.get("status") not in session_service.QUIET_SIGNAL_SESSION_STATUSES:
            logger.info(
                "[WS /session-live] class:signal 무시 — 진행 단계 아님 (session=%s, status=%s)",
                session_id,
                sender.get("status"),
            )
            return

        payload = build_quiet_signal_payload(
            session_id,
            sender["participant_id"],
            signal_type,
            sender.get("display_name"),
        )
        await broadcast_quiet_signal(session_id, payload)

    @sio.on("waiting_room", namespace=_NAMESPACE)
    async def on_waiting_room(sid, data):
        """개선 3: 대기실 입장/퇴장 알림 → 호스트(상담사) 룸 브로드캐스트.

        data = {"session_id": str, "action": "join" | "leave", "nickname": str | None}

        - 신원은 join 시 저장된 세션 컨텍스트(role/participant_id)로만 판정한다 —
          클라이언트가 보낸 participant_id 를 신뢰하지 않으므로 대기 상태를 위조할 수 없다.
        - 대기 목록은 서버에 저장하지 않는다(휘발성). 호스트 클라이언트가 heartbeat TTL 로
          정리하므로 탭 강제 종료·단절에도 인원이 수렴한다.
        """
        data = data or {}
        session_id = data.get("session_id")
        action = data.get("action")
        if not session_id or action not in ("join", "leave"):
            return

        # join 이 진행 중이면 끝날 때까지 잠시 기다린다(클라이언트가 join 직후 같은 틱에 보낸다).
        pending = _join_in_progress.get(str(sid))
        if pending is not None:
            try:
                await asyncio.wait_for(pending.wait(), timeout=_JOIN_WAIT_TIMEOUT_SEC)
            except asyncio.TimeoutError:
                pass
        session = await sio.get_session(sid, namespace=_NAMESPACE) or {}
        # 이 소켓이 join 한 세션과 일치해야 한다(타 세션 위조 차단)
        if session.get("session_id") != str(session_id):
            logger.warning("[WS /session-live] waiting_room 무시 — join 불일치 (sid=%s)", sid)
            return
        # 참가자(회원/게스트)만 대상 — 호스트(role="host")는 대기 인원이 아니다
        if session.get("role") != "participant" or not session.get("participant_id"):
            logger.warning("[WS /session-live] waiting_room 무시 — 참가자 아님 (sid=%s)", sid)
            return

        readiness = _sanitize_readiness(data.get("readiness"))
        waiting_payload = {
            "participant_id": session["participant_id"],
            "action": action,
            "nickname": _sanitize_nickname(data.get("nickname")),
            "checkin": _sanitize_checkin(data.get("checkin")),
            "readiness": readiness,
        }
        await broadcast_waiting_room(session_id, waiting_payload)
        # SDD-209(B9/BE-12): 회원 대기실용 익명 집계({ready,total}) — 개인 식별 정보 없음, 서버 DB 저장 없음.
        summary = update_waiting_room_presence(
            session_id, session["participant_id"], action, readiness, payload=waiting_payload
        )
        await broadcast_waiting_room_summary(session_id, summary)

    @sio.on("waiting_room_remind", namespace=_NAMESPACE)
    async def on_waiting_room_remind(sid, data):
        if not isinstance(data, dict):
            return {"ok": False, "error": "잘못된 요청입니다."}
        session_id = data.get("session_id")
        session = await sio.get_session(sid, namespace=_NAMESPACE) or {}
        if session.get("role") != "host" or session.get("session_id") != session_id:
            return {"ok": False, "error": "코치만 안내를 보낼 수 있습니다."}
        targets = data.get("participant_ids")
        if not isinstance(targets, list) or not targets or len(targets) > 500 or not all(isinstance(pid, str) for pid in targets):
            return {"ok": False, "error": "대상 참가자를 확인해 주세요."}
        try:
            resolved = await asyncio.to_thread(
                _resolve_join, session_id, session.get("user_id"), None
            )
            if not resolved or resolved.get("role") != "host":
                return {"ok": False, "error": "코치 권한을 확인해 주세요."}
            # LIVE-01: 호스트 join 스냅샷(get_live_metrics)은 'metrics' 키에 참가자 목록을 담는다.
            #   기존 'participants' 키는 존재하지 않아 허용 집합이 항상 비어 리마인드가 100% 실패했다.
            allowed = {
                str(m["participant_id"])
                for m in resolved["snapshot"].get("metrics", [])
                if m.get("participant_id")
            }
            targets = list(dict.fromkeys(targets))
            if not set(targets).issubset(allowed):
                return {"ok": False, "error": "이 세션의 참가자만 선택해 주세요."}
            for participant_id in targets:
                await sio.emit("waiting_room_reminder", {
                    "session_id": session_id,
                    "message": "코치가 준비 상태 확인을 부탁했어요. 설문·링크밴드·기기를 확인해 주세요. 건너뛰어도 괜찮아요.",
                }, room=_room_self(session_id, participant_id), namespace=_NAMESPACE)
            return {"ok": True, "sent": len(targets)}
        except Exception:
            logger.exception("대기실 리마인드 전송 실패")
            return {"ok": False, "error": "안내를 보내지 못했습니다. 다시 시도해 주세요."}

    @sio.on(AUDIO_SYNC_EVENT, namespace=_NAMESPACE)
    async def on_class_audio_sync(sid, data):
        """개선 10: 명상 가이드·BGM 재생 제어 → 세션 공용 룸 브로드캐스트(상담사 전용).

        data = {
            "session_id": str,
            "action": "play" | "pause" | "seek" | "stop",
            "track_id": str | None,        # 재생 소스 식별자(카탈로그 track_id)
            "position_sec": float,         # 재생 위치(초) — 서버가 서버 시각과 함께 배포
        }

        - 상담사(role="host")만 제어할 수 있다 — 회원/게스트가 올린 제어는 무시한다
          (아무나 클래스의 가이드·BGM 을 멈추거나 바꿀 수 없게 한다).
        - join 으로 저장된 세션 컨텍스트와 session_id 가 일치해야 한다(타 세션 위조 차단).
        - play 는 카탈로그에 등록된 track_id 만 허용한다(미등록 트랙 재생 차단).
        - 위치는 서버가 정규화(0~24h, ms 단위)하고 서버 시각(server_ts/_ms)을 함께 내보낸다.
        - 마지막 재생 상태는 세션별로 보관해 **늦게 입장한 회원**에게 같은 위치로 replay 한다.
        """
        data = data or {}
        session_id = data.get("session_id")
        action = data.get("action")
        if not session_id or action not in AUDIO_SYNC_ACTIONS:
            return

        session = await sio.get_session(sid, namespace=_NAMESPACE) or {}
        # 이 소켓이 join 한 세션과 일치해야 한다(타 세션 위조 차단)
        if session.get("session_id") != str(session_id):
            logger.warning("[WS /session-live] %s 무시 — join 불일치 (sid=%s)", AUDIO_SYNC_EVENT, sid)
            return
        # 상담사(호스트)만 — 회원/게스트의 재생 제어는 브로드캐스트하지 않는다
        if session.get("role") != "host":
            logger.warning("[WS /session-live] %s 무시 — 상담사 아님 (sid=%s)", AUDIO_SYNC_EVENT, sid)
            return

        track_id = data.get("track_id")
        if track_id is not None and not isinstance(track_id, str):
            return
        # play 는 등록된 트랙만 — 없는 트랙을 재생하라고 지시하면 회원 화면이 무음이 된다
        if action == "play" and not _is_known_audio_track(track_id):
            logger.warning(
                "[WS /session-live] %s 무시 — 미등록 트랙 (session=%s, track_id=%s)",
                AUDIO_SYNC_EVENT,
                session_id,
                track_id,
            )
            return

        position = audio_position_from_payload(data)
        if position is None:
            logger.warning("[WS /session-live] %s 무시 — 위치 값 부적합 (sid=%s)", AUDIO_SYNC_EVENT, sid)
            return

        try:
            host = await asyncio.to_thread(
                _resolve_audio_host, session_id, session.get("user_id")
            )
        except Exception:
            logger.warning(
                "[WS /session-live] %s 발신자 검증 실패 (sid=%s, session=%s)",
                AUDIO_SYNC_EVENT,
                sid,
                session_id,
            )
            return

        if host.get("status") not in AUDIO_SYNC_SESSION_STATUSES:
            logger.info(
                "[WS /session-live] %s 무시 — 진행 단계 아님 (session=%s, status=%s)",
                AUDIO_SYNC_EVENT,
                session_id,
                host.get("status"),
            )
            return

        payload = build_audio_sync_payload(session_id, action, track_id, position)
        record_audio_state(session_id, payload)
        await broadcast_audio_sync(session_id, payload)

    # SDD-246 T05: v2(live:*) 이벤트는 기동 시점에 기능 플래그(live_protocol_v2)가 켜져 있을 때만 등록한다.
    # 꺼져 있으면(기본) 네임스페이스 핸들러 집합이 현행과 정확히 같다(회귀 0). 켠 뒤에는 재기동으로 반영한다.
    from app.schemas.session_live_v2 import live_protocol_v2_enabled
    if live_protocol_v2_enabled():
        register_v2_handlers(sio, _NAMESPACE)

    logger.info("[WS /session-live] namespace registered")


_LEAVE_RETRY_ATTEMPTS = 3
_LEAVE_RETRY_BACKOFF_SEC = 0.3


def _is_transient_lock_error(exc) -> bool:
    """교착(DeadlockDetected)·lock_timeout(LockNotAvailable) 만 재시도 대상으로 본다."""
    cur = exc
    for _ in range(4):
        if cur is None:
            break
        if type(cur).__name__ in ("DeadlockDetected", "LockNotAvailable", "SerializationFailure"):
            return True
        cur = getattr(cur, "orig", None) or cur.__cause__
    return False


def _participation_socket(sid, context, action):
    """각 호출은 독립 DB 트랜잭션. 인증 문맥은 서버가 저장한 값만 쓴다."""
    from app.services import class_participation_service as participation
    from app.services.session_service import _notify_participant_changed
    from app.models.session import Session
    from uuid import UUID
    if not context.get("session_id") or context.get("role") == "observer":
        return None
    db = _open_db()
    try:
        result = None
        # join·heartbeat 도 교착(40P01)·lock_timeout(55P03) 같은 일시 경합이면 짧게 재시도한다(11/17 입장 몰림).
        attempts = _LEAVE_RETRY_ATTEMPTS
        for attempt in range(1, attempts + 1):
            try:
                result = participation.socket_update(db, sid, context, action)
                break
            except Exception as exc:
                db.rollback()
                if action != "leave" and not (_is_transient_lock_error(exc) and attempt < attempts):
                    raise
                if attempt < attempts:
                    # lock_timeout 등 일시 경합: 종료·다른 퇴장과 겹친 것이므로 짧게 물러났다 다시 시도한다.
                    time.sleep(_LEAVE_RETRY_BACKOFF_SEC * attempt)
                    continue
                # 접근 회수·룸 퇴장은 DB 장애에도 진행한다. 실패 lease는 TTL 재정리한다.
                logger.exception("[session-live] lease 퇴장 저장 실패 sid=%s — TTL 재정리 필요", sid)
                return None
        # socket_update 커밋 뒤에만 발행한다. 퇴장 알림은 light 잠금(종료와 users 행 경합 방지).
        _notify_participant_changed(db.get(Session, UUID(context["session_id"])), db, light=True)
        if context.get("role") == "participant" and result:
            result = {**result, "participants":[p for p in result["participants"] if p["participant_id"] == context.get("participant_id")]}
        return result
    finally:
        db.close()


def _expire_participation():
    from app.services.class_participation_service import expire_due
    from app.services.session_service import _notify_participant_changed
    from app.models.session import Session
    from uuid import UUID
    db = _open_db()
    try:
        for result in expire_due(db):
            _notify_participant_changed(db.get(Session, UUID(result["session_id"])), db, light=True)
    finally:
        db.close()


async def _participation_expiry_loop():
    while True:
        await asyncio.sleep(30)
        try:
            await asyncio.to_thread(_expire_participation)
        except Exception:
            logger.exception("[session-live] 참여 lease 만료 정리 실패")


def _resolve_join(session_id, current_user_id, participant_id, entry_credential=None):
    """join 권한 판정을 서비스 레이어에 위임(전용 DB 세션)."""
    from app.services import session_service

    db = _open_db()
    try:
        return session_service.resolve_live_join(
            session_id, current_user_id, participant_id, db, entry_credential=entry_credential
        )
    finally:
        db.close()


def _resolve_quiet_signal_sender(session_id, participant_id, current_user_id, entry_credential=None):
    """무음 시그널 발신자 검증을 서비스 레이어에 위임(전용 DB 세션).

    비참가자·미식별·타인 participant_id 사칭이면 HTTPException 을 올린다
    (호출측 핸들러가 예외를 흡수해 브로드캐스트하지 않는다).
    """
    from app.services import session_service

    db = _open_db()
    try:
        return session_service.resolve_signal_sender(
            session_id, participant_id, current_user_id, db, entry_credential=entry_credential
        )
    finally:
        db.close()


def _resolve_audio_host(session_id, current_user_id):
    """개선 10: 재생 제어 발신자(세션 호스트) 검증을 서비스 레이어에 위임.

    호스트가 아니거나 세션이 없으면 HTTPException 을 올린다
    (호출측 핸들러가 예외를 흡수해 브로드캐스트하지 않는다).
    """
    from app.services import session_service

    db = _open_db()
    try:
        return session_service.resolve_audio_sync_host(session_id, current_user_id, db)
    finally:
        db.close()


def _is_known_audio_track(track_id) -> bool:
    """카탈로그에 등록된 트랙인가 — play 명령의 미등록 track_id 차단용."""
    from app.services import class_audio_service

    return class_audio_service.is_known_track(track_id)


def _store_feature(session_id, participant_id, current_user_id, feature, entry_credential=None):
    """단일 EEG feature 를 검증·저장한다(SDD-023 ingestion 로직 재사용).

    반환: (saved_count, resolved_participant_id(str), normalized_feature(dict), is_latest(bool))

    is_latest 는 이 feature 보다 더 새로운 윈도우가 이미 저장돼 있지 않은지(WS-FEATURE-DUP).
    False 면 뒤늦게 도착한 과거 값이므로 실시간 브로드캐스트를 생략해 표시가 되돌아가지 않게 한다.
    """
    from app.models.session import Session
    from app.schemas.session import EEGFeatureItem
    from app.services import session_service

    item = EEGFeatureItem.model_validate(feature)
    db = _open_db()
    try:
        sid = session_service._to_uuid(session_id)
        s = db.query(Session).filter(Session.id == sid).first()
        if not s:
            raise ValueError("세션을 찾을 수 없습니다")
        participant = session_service.resolve_upload_participant(
            sid, participant_id, current_user_id, db, entry_credential=entry_credential
        )
        saved = session_service.persist_feature_windows(sid, participant, [item], db)
        is_latest = not session_service._has_newer_feature(sid, participant.id, item, db)
        # 공통 입력 계약 전체를 전송: 마음 지표 + BPM·호흡수·HRV, 미측정은 null.
        return saved, str(participant.id), item.model_dump(), is_latest
    finally:
        db.close()


# ---------------------------------------------------------------------------
# 서버 내부 브로드캐스트 헬퍼 (다른 모듈에서도 호출 가능)
# ---------------------------------------------------------------------------


def _completed_participant_state(session_id, context):
    from app.services.session_service import completed_participant_state

    db = _open_db()
    try:
        return completed_participant_state(
            session_id, context.get("user_id"), context.get("participant_id"), db,
            entry_credential=context.get("entry_credential"),
        )
    finally:
        db.close()


async def _refresh_instructor_rooms(session_id: str, *, force: bool = False) -> None:
    """단일 WS 워커에서 민감 이벤트를 보내기 전에 현재 진행·참관 권한을 재검사한다.

    고빈도 방송 경로는 REFRESH_MIN_INTERVAL_SEC 안의 재호출·동시 중복 실행을 생략한다.
    권한 변화가 즉시 반영돼야 하는 경로(join, 세션 상태/구성 변경)는 force=True 로 호출한다.
    """
    key = str(session_id)
    if not force:
        last = _last_refresh_at.get(key)
        if key in _refresh_in_flight or (last is not None and time.monotonic() - last < REFRESH_MIN_INTERVAL_SEC):
            return
    _last_refresh_at[key] = time.monotonic()
    _refresh_in_flight.add(key)
    try:
        await _refresh_instructor_rooms_now(session_id)
    finally:
        _refresh_in_flight.discard(key)


async def _refresh_instructor_rooms_now(session_id: str) -> None:
    sio = _get_sio()
    for sid, joined in list(_sid_session_ids.items()):
        if joined != str(session_id):
            continue
        try:
            context = await sio.get_session(sid, namespace=_NAMESPACE) or {}
        except KeyError:
            continue
        if context.get("role") not in ("host", "observer", "participant"):
            continue
        try:
            current = await asyncio.to_thread(_resolve_join, session_id, context.get("user_id"), context.get("participant_id"), context.get("entry_credential"))
        except Exception:
            current = None
        if current and current.get("role") == context.get("role"):
            continue
        terminal = None
        if context.get("role") == "participant":
            try:
                terminal = await asyncio.to_thread(_completed_participant_state, session_id, context)
            except Exception:
                terminal = None
        if terminal:
            # 정상 수료는 종료·재생 정리 알림을 먼저 전달한 뒤 활동 룸을 회수한다.
            await sio.emit("session_state_changed", terminal, to=sid, namespace=_NAMESPACE)
            stop = build_audio_sync_payload(str(session_id), "stop", None, 0.0)
            await sio.emit(AUDIO_SYNC_EVENT, {"session_id": str(session_id), **stop}, to=sid, namespace=_NAMESPACE)
        for room in (_room_host(session_id), _room_all(session_id), f"session:{session_id}:observer"):
            await sio.leave_room(sid, room, namespace=_NAMESPACE)
        if context.get("participant_id"):
            await sio.leave_room(sid, _room_self(session_id, context["participant_id"]), namespace=_NAMESPACE)
        await asyncio.to_thread(_participation_socket, sid, context, "leave")
        await sio.save_session(sid, {"user_id": context.get("user_id")}, namespace=_NAMESPACE)
        if not terminal:
            await sio.emit("access_revoked", {"session_id": str(session_id)}, to=sid, namespace=_NAMESPACE)


async def broadcast_session_eeg(session_id: str, feature: dict) -> None:
    """세션의 호스트 전체 수신 룸에 실시간 EEG feature 를 브로드캐스트한다.

    Args:
        session_id: 세션 UUID(str)
        feature: 브로드캐스트 payload (participant_id, feature, saved 등)
    """
    sio = _get_sio()
    await _refresh_instructor_rooms(session_id)
    room = _room_host(session_id)
    payload = {"session_id": str(session_id), **feature}
    await sio.emit("eeg_feature", payload, room=room, namespace=_NAMESPACE)
    logger.info("[WS /session-live] broadcast eeg_feature → %s", room)


async def broadcast_session_state(session_id: str, payload: dict) -> None:
    """세션 상태 변경(start/end/cancel)을 공용 룸에 브로드캐스트한다."""
    sio = _get_sio()
    await _refresh_instructor_rooms(session_id, force=True)
    room = _room_all(session_id)
    await sio.emit(
        "session_state_changed",
        {"session_id": str(session_id), **payload},
        room=room,
        namespace=_NAMESPACE,
    )
    await sio.emit(
        "session_state_changed",
        {"session_id": str(session_id), **{key: payload[key] for key in ("status", "state_version", "started_at", "ended_at") if key in payload}},
        room=f"session:{session_id}:observer", namespace=_NAMESPACE,
    )
    logger.info("[WS /session-live] broadcast session_state_changed → %s", room)


async def broadcast_participant(session_id: str, payload: dict) -> None:
    """참가자 구성 변경(입장/퇴장/대기열)을 호스트 전체 수신 룸에 브로드캐스트한다."""
    sio = _get_sio()
    await _refresh_instructor_rooms(session_id, force=True)
    room = _room_host(session_id)
    await sio.emit(
        "participant_changed",
        {"session_id": str(session_id), **payload},
        room=room,
        namespace=_NAMESPACE,
    )
    logger.info("[WS /session-live] broadcast participant_changed → %s", room)


async def broadcast_speaking(session_id: str, payload: dict) -> None:
    """SDD-094: 발언권(손들기/부여·해제) 변경을 호스트 룸 + 해당 참가자 본인 룸에 브로드캐스트한다.

    상담사는 참여자 목록의 손들기/발언권 표시를 갱신하고,
    회원 본인은 speaking_changed 를 받아 LiveKit 토큰을 재발급(카메라/마이크 on/off)한다.
    """
    sio = _get_sio()
    body = {"session_id": str(session_id), **payload}
    await sio.emit("speaking_changed", body, room=_room_host(session_id), namespace=_NAMESPACE)
    pid = payload.get("participant_id")
    if pid:
        await sio.emit(
            "speaking_changed", body, room=_room_self(session_id, pid), namespace=_NAMESPACE
        )
    logger.warning("[WS /session-live] broadcast speaking_changed → session:%s participant:%s raise_hand=%s", session_id, payload.get("participant_id"), payload.get("raise_hand"))


async def broadcast_participant_promoted(session_id: str, participant_id: str, payload: dict) -> None:
    """SDD-209 B6: 대기열 승격을 **대상 참여자 본인 룸에만** 알린다(호스트·다른 참가자에게는 보내지 않는다)."""
    sio = _get_sio()
    body = {"session_id": str(session_id), **payload, "participant_id": str(participant_id)}
    await sio.emit(
        "participant_promoted", body, room=_room_self(session_id, participant_id), namespace=_NAMESPACE
    )
    logger.info("[WS /session-live] broadcast participant_promoted → session:%s", session_id)


async def broadcast_device_status(session_id: str, payload: dict) -> None:
    """기기 상태 변경(연결/배터리)을 호스트 룸 + 해당 참가자 본인 룸에 브로드캐스트한다."""
    sio = _get_sio()
    body = {"session_id": str(session_id), **payload}
    await sio.emit("device_status_changed", body, room=_room_host(session_id), namespace=_NAMESPACE)
    pid = payload.get("participant_id")
    if pid:
        await sio.emit(
            "device_status_changed", body, room=_room_self(session_id, pid), namespace=_NAMESPACE
        )
    logger.info("[WS /session-live] broadcast device_status_changed → session:%s", session_id)


async def broadcast_quiet_signal(session_id: str, payload: dict) -> None:
    """개선 5: 무음 시그널을 상담사(호스트) 룸에만 브로드캐스트한다.

    기본 뮤트 1:N 수업에서 회원의 상태 신호는 상담사에게만 전달돼야 하므로
    공용 룸(`:all`)이나 참여자 본인 룸으로는 내보내지 않는다(참여자 간 비노출).
    """
    sio = _get_sio()
    await _refresh_instructor_rooms(session_id)
    room = _room_host(session_id)
    await sio.emit(
        QUIET_SIGNAL_EVENT,
        {"session_id": str(session_id), **payload},
        room=room,
        namespace=_NAMESPACE,
    )
    logger.info("[WS /session-live] broadcast %s → %s", QUIET_SIGNAL_EVENT, room)


async def broadcast_waiting_room(session_id: str, payload: dict) -> None:
    """개선 3: 대기실 입장/퇴장을 상담사(호스트) 룸에만 브로드캐스트한다.

    대기 인원은 상담사 관제용이므로 공용 룸(`:all`)이나 참여자 본인 룸으로는 내보내지 않는다.
    """
    sio = _get_sio()
    # 대기실 heartbeat(회원당 15초)마다 호출되므로 force 하지 않는다(throttle 적용).
    await _refresh_instructor_rooms(session_id)
    room = _room_host(session_id)
    await sio.emit(
        "waiting_room_changed",
        {"session_id": str(session_id), **payload},
        room=room,
        namespace=_NAMESPACE,
    )
    logger.info("[WS /session-live] broadcast waiting_room_changed → %s", room)


# ── SDD-209(B9/BE-12): 대기실 익명 집계 ────────────────────────────────────────────
# 대기실 presence 는 휘발성 메모리(프로세스 단일 — systemd 단일 프로세스 전제)다. DB·로그에 남기지 않는다.
# 클라이언트가 주기적으로 waiting_room(join)을 다시 보내는 heartbeat 로 유지되고, TTL 을 넘기면 집계에서 빠진다.
WAITING_ROOM_PRESENCE_TTL_SEC = 90.0
# join 처리 중인 sid → 완료 이벤트. join 직후 도착하는 waiting_room 이 컨텍스트 공백에 걸려 버려지지 않게 한다.
_join_in_progress: dict[str, asyncio.Event] = {}
_JOIN_WAIT_TIMEOUT_SEC = 5.0
_waiting_room_presence: dict[str, dict[str, dict[str, Any]]] = {}


def _readiness_ready(readiness: dict | None) -> bool:
    """세 단계(설문·밴드·기기)가 각각 완료되었거나 건너뛰기로 정리됐으면 준비 완료."""
    if not readiness:
        return False
    for step in ("survey", "band", "device"):
        if not (readiness.get(f"{step}Done") or readiness.get(f"{step}Skipped")):
            return False
    return True


def update_waiting_room_presence(
    session_id: str,
    participant_id: str,
    action: str,
    readiness: dict | None,
    *,
    now: float | None = None,
    payload: dict | None = None,
) -> dict:
    """대기실 presence 를 갱신하고 익명 집계 {session_id, ready, total} 을 돌려준다(참가자 식별 정보 없음)."""
    moment = time.monotonic() if now is None else now
    room = _waiting_room_presence.setdefault(str(session_id), {})
    if action == "join":
        room[str(participant_id)] = {
            "ts": moment,
            "ready": _readiness_ready(readiness),
            "payload": payload,
        }
    else:
        room.pop(str(participant_id), None)
    return waiting_room_summary(session_id, now=moment)


def waiting_room_summary(session_id: str, *, now: float | None = None) -> dict:
    moment = time.monotonic() if now is None else now
    room = _waiting_room_presence.get(str(session_id), {})
    for pid in [p for p, v in room.items() if moment - v["ts"] > WAITING_ROOM_PRESENCE_TTL_SEC]:
        room.pop(pid, None)
    if not room:
        _waiting_room_presence.pop(str(session_id), None)
    return {
        "session_id": str(session_id),
        "ready": sum(1 for v in room.values() if v["ready"]),
        "total": len(room),
    }


def waiting_room_roster(session_id: str, *, now: float | None = None) -> list[dict]:
    """호스트 늦은 접속용 — TTL 안의 대기 회원 join payload 목록(참가자 신원은 서버 컨텍스트 값)."""
    waiting_room_summary(session_id, now=now)  # 만료 정리
    room = _waiting_room_presence.get(str(session_id), {})
    return [dict(v["payload"]) for v in room.values() if v.get("payload")]


def reset_waiting_room_presence(session_id: str | None = None) -> None:
    """세션 시작·종료 시 정리하거나 테스트에서 초기화한다."""
    if session_id is None:
        _waiting_room_presence.clear()
    else:
        _waiting_room_presence.pop(str(session_id), None)


async def broadcast_waiting_room_summary(session_id: str, summary: dict) -> None:
    """대기실 준비 인원 {ready,total} 을 세션 공용 룸(호스트+참가자)에 방송한다. 개인 식별 정보는 싣지 않는다."""
    sio = _get_sio()
    await sio.emit(
        "waiting_room_summary",
        {
            "session_id": str(session_id),
            "ready": int(summary.get("ready", 0)),
            "total": int(summary.get("total", 0)),
        },
        room=_room_all(session_id),
        namespace=_NAMESPACE,
    )


async def broadcast_audio_sync(session_id: str, payload: dict, *, to: str | None = None) -> None:
    """개선 10: 가이드·BGM 재생 타임코드를 세션 공용 룸(호스트+참여자)에 브로드캐스트한다.

    - 세션 공용 룸(`:all`)으로 내보내 회원 화면이 모두 같은 위치로 정렬되게 한다
      (무음 시그널·집계와 달리 **참여자에게 반드시 전달되어야 하는** 이벤트다).
    - payload 에는 볼륨이 없다 — 볼륨은 회원별 개별 설정이다.
    - to 지정 시 해당 소켓 1개(늦게 입장한 회원 replay)로만 보낸다.
    """
    sio = _get_sio()
    body = {"session_id": str(session_id), **payload}
    if to:
        await sio.emit(AUDIO_SYNC_EVENT, body, to=to, namespace=_NAMESPACE)
        logger.info("[WS /session-live] emit %s → sid=%s", AUDIO_SYNC_EVENT, to)
        return
    await _refresh_instructor_rooms(session_id)
    room = _room_all(session_id)
    await sio.emit(AUDIO_SYNC_EVENT, body, room=room, namespace=_NAMESPACE)
    logger.info("[WS /session-live] broadcast %s → %s", AUDIO_SYNC_EVENT, room)


# ---------------------------------------------------------------------------
# 개선 8: 그룹 익명 집계(적응형 페이싱) — 상담사 전용
# ---------------------------------------------------------------------------


def _compute_group_aggregate(session_id) -> dict | None:
    """집계 계산을 서비스 레이어에 위임(전용 DB 세션). 실패는 삼키고 집계만 생략한다."""
    from app.services import group_aggregate as group_aggregate_service

    db = _open_db()
    try:
        return group_aggregate_service.compute_group_aggregate(session_id, db)
    except Exception:
        logger.warning(
            "[WS /session-live] 그룹 집계 계산 실패 (session=%s)", session_id, exc_info=True
        )
        return None
    finally:
        db.close()


async def broadcast_group_aggregate(session_id: str, payload: dict, *, to: str | None = None) -> None:
    """개선 8: 그룹 익명 집계를 상담사에게만 브로드캐스트한다.

    - to 지정 시 해당 소켓 1개(상담사 join 직후), 미지정 시 호스트 룸 전체.
    - 공용 룸(`:all`)·참여자 본인 룸으로는 절대 내보내지 않는다. 집계 평균은 개인 값을
      역산할 수 있는 정보이므로 회원에게 노출하지 않는다(점수 경쟁 방지).
    """
    sio = _get_sio()
    body = {"session_id": str(session_id), **payload}
    if to:
        await sio.emit(GROUP_AGGREGATE_EVENT, body, to=to, namespace=_NAMESPACE)
        logger.info("[WS /session-live] emit %s → sid=%s", GROUP_AGGREGATE_EVENT, to)
        return
    await _refresh_instructor_rooms(session_id)
    room = _room_host(session_id)
    await sio.emit(GROUP_AGGREGATE_EVENT, body, room=room, namespace=_NAMESPACE)
    logger.info("[WS /session-live] broadcast %s → %s", GROUP_AGGREGATE_EVENT, room)


async def publish_group_aggregate(
    session_id, *, force: bool = False, to: str | None = None
) -> dict | None:
    """그룹 익명 집계를 계산해 (주기가 되었으면) 발행한다.

    returns 발행 여부와 무관하게 계산된 payload(계산 실패 시 None).
    - force=True: throttle 을 무시하고 즉시 발행(상담사 join 직후 1건).
    """
    if force:
        _last_aggregate_at[str(session_id)] = time.monotonic()
    elif not aggregate_due(session_id):
        return None

    payload = await asyncio.to_thread(_compute_group_aggregate, session_id)
    if payload is None:
        return None

    await broadcast_group_aggregate(session_id, payload, to=to)
    return payload


def _compute_group_average(session_id) -> dict | None:
    """SDD-124: 절대 그룹 평균 계산을 서비스 레이어에 위임(전용 DB 세션)."""
    from app.services import group_aggregate as group_aggregate_service

    db = _open_db()
    try:
        return group_aggregate_service.compute_group_average(session_id, db)
    except Exception:
        logger.warning(
            "[WS /session-live] 그룹 평균 계산 실패 (session=%s)", session_id, exc_info=True
        )
        return None
    finally:
        db.close()


async def broadcast_group_average(
    session_id: str, payload: dict, *, to: str | None = None
) -> None:
    """SDD-124: 절대 그룹 평균을 공용 룸(호스트+전체 참가자)으로 브로드캐스트한다.

    - to 지정 시 해당 소켓 1개(참가자 join 직후), 미지정 시 공용 룸(:all) 전체.
    - payload 는 익명 집계 평균뿐(개인 식별자·개인 점수·순위 없음).
    """
    sio = _get_sio()
    body = {"session_id": str(session_id), **payload}
    if to:
        await sio.emit(GROUP_AVERAGE_EVENT, body, to=to, namespace=_NAMESPACE)
        logger.info("[WS /session-live] emit %s → sid=%s", GROUP_AVERAGE_EVENT, to)
        return
    await _refresh_instructor_rooms(session_id)
    room = _room_all(session_id)
    await sio.emit(GROUP_AVERAGE_EVENT, body, room=room, namespace=_NAMESPACE)
    logger.info("[WS /session-live] broadcast %s → %s", GROUP_AVERAGE_EVENT, room)


async def publish_group_average(
    session_id, *, force: bool = False, to: str | None = None
) -> dict | None:
    """SDD-124: 절대 그룹 평균을 계산해 (주기가 되었으면) 발행한다.

    returns 발행 여부와 무관하게 계산된 payload(계산 실패 시 None).
    - force=True: throttle 을 무시하고 즉시 발행(참가자 join 직후 1건).
    """
    if force:
        _last_group_average_at[str(session_id)] = time.monotonic()
    elif not group_average_due(session_id):
        return None

    payload = await asyncio.to_thread(_compute_group_average, session_id)
    if payload is None:
        return None

    await broadcast_group_average(session_id, payload, to=to)
    return payload


# ---------------------------------------------------------------------------
# 개선 10: 명상 가이드·BGM 동기 재생 — 재생 타임코드 브로드캐스트 (상담사 → 세션 룸)
# ---------------------------------------------------------------------------

# 재생 제어 이벤트명(클라이언트→서버 emit / 서버→세션 룸 브로드캐스트 공용)
AUDIO_SYNC_EVENT = "class:audio_sync"

# 재생 제어 액션 — play/pause/seek/stop 만 허용한다(그 외 값은 무시).
# · seek 는 위치 이동과 정기 재동기(heartbeat)에 함께 쓴다 — 회원은 위치만 맞추면 된다.
AUDIO_SYNC_ACTIONS: tuple[str, ...] = ("play", "pause", "seek", "stop")

# 재생 제어를 허용하는(진행 단계) 세션 상태 — 대기실(open)·진행·일시정지
AUDIO_SYNC_SESSION_STATUSES: tuple[str, ...] = ("open", "in_progress")

# 위치 상한(초) — 비정상 값으로 payload 가 오염되지 않게 잘라 넣는다(24시간)
AUDIO_SYNC_MAX_POSITION_SEC = 86400.0

# 위치 소수 자릿수 — 밀리초 단위면 근사 동기에 충분하고 payload 크기도 작다
AUDIO_SYNC_POSITION_DECIMALS = 3

# 마지막 재생 상태를 늦게 입장한 회원에게 replay 해 주는 유효 시간(초).
# 이보다 오래된 상태는 재생 중일 가능성이 낮아(호스트 이탈 등) replay 하지 않는다.
AUDIO_SYNC_STATE_TTL_SEC = 3600.0

# 세션별 마지막 재생 상태: session_id(str) -> (payload(dict), monotonic_ts)
_audio_states: dict[str, tuple[dict, float]] = {}

# 세션별 재생 명령 순번 — 역순 도착(네트워크 재정렬) 방어용. 회원은 더 큰 revision 만 적용한다.
_audio_revisions: dict[str, int] = {}


def normalize_audio_position(value) -> float | None:
    """재생 위치(초)를 검증·정규화한다. 숫자가 아니면 None(호출측이 무시)."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value:  # NaN
        return None
    try:
        position = float(value)
    except (TypeError, ValueError):
        return None
    if position < 0:
        position = 0.0
    if position > AUDIO_SYNC_MAX_POSITION_SEC:
        position = AUDIO_SYNC_MAX_POSITION_SEC
    return round(position, AUDIO_SYNC_POSITION_DECIMALS)


def audio_position_from_payload(data: dict) -> float | None:
    """클라이언트 payload 의 위치 필드(position_sec)를 읽는다(누락 시 0)."""
    if "position_sec" not in data:
        return 0.0
    return normalize_audio_position(data.get("position_sec"))


def next_audio_revision(session_id) -> int:
    """세션별 재생 명령 순번을 1씩 올려 돌려준다."""
    sid = str(session_id)
    revision = _audio_revisions.get(sid, 0) + 1
    _audio_revisions[sid] = revision
    return revision


def build_audio_sync_payload(
    session_id,
    action: str,
    track_id: str | None = None,
    position_sec: float = 0.0,
    *,
    now: datetime | None = None,
) -> dict:
    """재생 타임코드 payload 를 만든다.

    서버가 시각을 찍는 이유: 클라이언트끼리 시계가 달라도 **서버 도착 시각**을 기준으로
    경과 시간을 계산하면 상담사·회원의 재생 위치가 수렴한다(회원은 server_ts_ms 로
    로컬 시계 오차를 보정한다).
    """
    stamp = now if now is not None else datetime.now(timezone.utc)
    position = normalize_audio_position(position_sec)
    return {
        "session_id": str(session_id),
        "action": action,
        "track_id": track_id,
        "position_sec": 0.0 if position is None else position,
        # WS 직렬화 안전을 위해 ISO 문자열 + epoch(ms) 를 함께 내보낸다
        "server_ts": stamp.isoformat(),
        "server_ts_ms": int(stamp.timestamp() * 1000),
        "revision": next_audio_revision(session_id),
    }


def record_audio_state(session_id, payload: dict, *, at: float | None = None) -> None:
    """늦게 입장하는 회원에게 replay 할 마지막 재생 상태를 보관한다(휘발성 — DB 저장 없음).

    stop 은 재생할 것이 없으므로 상태를 지운다(다음 입장자는 아무것도 듣지 않는다).
    """
    sid = str(session_id)
    if payload.get("action") == "stop":
        _audio_states.pop(sid, None)
        return
    _audio_states[sid] = (dict(payload), time.monotonic() if at is None else at)


def clear_audio_states() -> None:
    """재생 상태·순번 전역 초기화(테스트/세션 종료 정리용)."""
    _audio_states.clear()
    _audio_revisions.clear()


def audio_state_for(session_id, *, now: float | None = None) -> dict | None:
    """세션의 마지막 재생 상태(유효 시간 이내). 없으면 None."""
    sid = str(session_id)
    entry = _audio_states.get(sid)
    if entry is None:
        return None
    payload, stored_at = entry
    stamp = time.monotonic() if now is None else now
    if stamp - stored_at >= AUDIO_SYNC_STATE_TTL_SEC:
        _audio_states.pop(sid, None)
        return None
    return dict(payload)


# ---------------------------------------------------------------------------
# sync → async 브리지 (REST/서비스 레이어에서 이벤트 발행)
# ---------------------------------------------------------------------------


def _log_schedule_result(future) -> None:
    """예약된 코루틴의 예외를 삼키지 않고 경고 로그로 남긴다(REST 스레드 → WS 루프 발행 실패 가시화)."""
    try:
        exc = future.exception()
    except Exception:  # 취소 등
        return
    if exc is not None:
        logger.warning("[WS /session-live] 예약 발행 실패: %r", exc, exc_info=exc)


def _schedule(coro) -> None:
    """캡처한 이벤트 루프에 코루틴을 예약한다. 루프가 없으면(테스트 등) 발행을 생략한다."""
    loop = _loop
    if loop is not None and not loop.is_closed():
        try:
            future = asyncio.run_coroutine_threadsafe(coro, loop)
            future.add_done_callback(_log_schedule_result)
            return
        except Exception:
            logger.warning("[WS /session-live] 이벤트 예약 실패", exc_info=True)
    else:
        # 서버 재기동 직후 WS 연결이 한 번도 없으면 _loop 가 비어 발행이 사라진다 — 무음 생략 금지.
        logger.warning("[WS /session-live] 이벤트 루프 없음 — 발행 생략 (WS 미연결/종료)")
    # 실행 중 루프 없음 — "coroutine never awaited" 경고 방지 후 생략
    coro.close()


def notify_session_state_changed(session_id: str, payload: dict) -> None:
    # WS-01: 세션이 종료(완료·취소)되면 프로세스에 남은 휘발성 세션 상태를 정리한다(세션 close 트리거).
    status = payload.get("status") if isinstance(payload, dict) else None
    if status in _TERMINAL_SESSION_STATUSES:
        clear_session_state(session_id)
    _schedule(broadcast_session_state(session_id, _jsonify(payload)))


def notify_session_eeg(session_id: str, payload: dict) -> None:
    """REST 폴백 저장 이후 호스트 EEG 표시와 기존 주기의 그룹 집계를 발행한다.

    WS-11: WS `feature` 경로는 `class:aggregate`(상담사)와 `class:group_average`(회원)를
    모두 발행하지만 REST 5초 폴백은 group_average 를 누락했다. WS 가 끊긴 참가자(오프라인
    큐→REST 폴백)의 데이터가 회원 화면의 그룹 평균에 반영되지 않던 비대칭을 없앤다.
    """
    _schedule(broadcast_session_eeg(session_id, _jsonify(payload)))
    _schedule(publish_group_aggregate(session_id))
    _schedule(publish_group_average(session_id))


def notify_participant_changed(session_id: str, payload: dict) -> None:
    _schedule(broadcast_participant(session_id, _jsonify(payload)))


def notify_participant_promoted(session_id: str, participant_id: str, payload: dict | None = None) -> None:
    """SDD-209 B6: 대기열 승격 이벤트를 대상 본인 룸으로 예약 발행한다."""
    _schedule(broadcast_participant_promoted(session_id, participant_id, _jsonify(payload or {})))


def notify_device_status_changed(session_id: str, payload: dict) -> None:
    _schedule(broadcast_device_status(session_id, _jsonify(payload)))


def notify_speaking_changed(session_id: str, payload: dict) -> None:
    """SDD-094: 발언권 변경 이벤트를 예약 발행한다(REST/서비스 레이어 → 호스트+본인 룸)."""
    _schedule(broadcast_speaking(session_id, _jsonify(payload)))


def notify_audio_sync(session_id: str, payload: dict) -> None:
    """개선 10: 재생 타임코드를 예약 발행한다(서비스 레이어 → 세션 공용 룸).

    세션 종료 등으로 재생을 멈춰야 할 때 호출한다(호스트 브라우저가 닫힌 경우의 안전망).
    """
    body = cast("dict[str, Any]", _jsonify(payload))
    _schedule(broadcast_audio_sync(session_id, body))


def _sanitize_band(value):
    """SDD-209(B9/BE-10): 밴드 준비 상태 중계 — state(짧은 식별자)·lead_off{ch1,ch2}·battery(0~100)만 통과.

    서버는 저장하지 않고 호스트 룸으로 중계만 한다. 잘못된 필드는 개별로 버린다.
    """
    if not isinstance(value, dict):
        return None
    state = value.get("state")
    if not (isinstance(state, str) and _BAND_STATE_RE.match(state)):
        state = None
    lead_off = value.get("lead_off")
    if isinstance(lead_off, dict):
        lead_off = {
            ch: (lead_off.get(ch) if type(lead_off.get(ch)) is bool else None) for ch in ("ch1", "ch2")
        }
    else:
        lead_off = None
    battery = value.get("battery")
    if type(battery) is not int or not 0 <= battery <= 100:
        battery = None
    if state is None and lead_off is None and battery is None:
        return None
    return {"state": state, "lead_off": lead_off, "battery": battery}


def _sanitize_readiness(value):
    """완료 여부는 실제 boolean 세 필드가 모두 있을 때만 신뢰한다(구 3-boolean 페이로드도 그대로 통과).

    SDD-209(B9/BE-10): 건너뛰기(surveySkipped/bandSkipped/deviceSkipped, 선택 boolean)와 밴드 상태
    (band{state, lead_off{ch1,ch2}, battery})를 선택적으로 함께 중계한다.
    """
    fields = ("surveyDone", "bandDone", "deviceDone")
    if not isinstance(value, dict) or not all(type(value.get(key)) is bool for key in fields):
        return None
    out = {key: value[key] for key in fields}
    for key in ("surveySkipped", "bandSkipped", "deviceSkipped"):
        if type(value.get(key)) is bool:
            out[key] = value[key]
    band = _sanitize_band(value.get("band"))
    if band is not None:
        out["band"] = band
    return out



# ===========================================================================
# SDD-246 T05 — Socket.IO v2 transport (`live:*`)
#
# 상태머신: CONNECTING(hello) → RESYNCING(join·snapshot 전달, 클라이언트 applied 대기) → READY → DEGRADED → RESYNCING,
#           업무 종료 TERMINAL, 권한 회수 REVOKED. transport.connected(=Socket.IO 연결)와 READY 는 별개다.
# 명령: WS 수신 → T03 apply_command(commit) → T04 drain(projection) → publish_pending(방송) → ACK.
# 방송: room `live2:<session>:<audience>` — AsyncRedisManager 가 프로세스 간 중계. 상태 정본은 DB/Redis 이고 room 은 전달 수단이다.
# ===========================================================================
import os as _os
from dataclasses import dataclass as _dc, field as _fld

V2_HEARTBEAT_S = float(_os.environ.get("LIVE_V2_HEARTBEAT_S", "5"))


def room_audience(session_id, audience: str) -> str:
    return f"live2:{session_id}:{audience}"


def emit_to_room(event: str, data: dict, room: str) -> None:
    """동기 컨텍스트(스레드)에서 v2 room 으로 예약 발행한다."""
    _schedule(_get_sio().emit(event, data, room=room, namespace=_NAMESPACE))


def _now_ms() -> int:
    return int(time.time() * 1000)


@_dc
class V2Conn:
    sid: str
    user_id: Any = None
    token_exp: Any = None
    hello: Any = None
    instance_id: str | None = None
    state: str = "CONNECTING"
    session_id: Any = None
    actor: Any = None
    entry_credential: str | None = None
    generation: int = 0
    auth_revision: int = 0
    pending_snapshot: str | None = None
    rooms: list = _fld(default_factory=list)
    hb_task: Any = None
    degraded_notified: bool = False
    auth_expired_notified: bool = False
    anchor_watch: Any = None  # SDD-285 S9: capture.start 후 미고정 감시(로그 전용)

    def expired(self) -> bool:
        return self.token_exp is not None and _now_ms() >= int(self.token_exp) * 1000


_v2_conns: dict[str, V2Conn] = {}


def _v2_drop(sid) -> None:
    conn = _v2_conns.pop(str(sid), None)
    if conn is not None and conn.hb_task is not None:
        conn.hb_task.cancel()


# 측정(metric/device) ingest 는 T09 가 등록한다. 없으면 명시적 retryable — 조용히 버리지 않는다.
_METRIC_SINK = None
_DEVICE_SINK = None


def install_default_ingest_sinks() -> None:
    """T09: 아직 sink 가 등록되지 않았으면 기본 수집 sink(feature 저장 + 최신값 투영)를 연결한다. 이미 있으면(시험·확장) 건드리지 않는다."""
    from app.services.live_ingest_service import make_sinks

    if _METRIC_SINK is not None and _DEVICE_SINK is not None:
        return
    metric, device = make_sinks(lambda: _open_db(), lambda sid: publish_session_sync(sid))
    if _METRIC_SINK is None:
        set_metric_sink(metric)
    if _DEVICE_SINK is None:
        set_device_sink(device)


def set_metric_sink(fn) -> None:
    global _METRIC_SINK
    _METRIC_SINK = fn


def set_device_sink(fn) -> None:
    global _DEVICE_SINK
    _DEVICE_SINK = fn


def _err(code: str, *, retry: bool = False, **extra) -> dict:
    return {"ok": False, "code": code, "retryable": retry, **extra}


# SDD-306: committed 상태에서 projection 만 늦은 일시 지연은 연결을 DEGRADED 로 만들지 않는다.
# 11/5 40명 시험에서 capture.renew 의 projection_pending 35건이 연결을 DEGRADED 로 밀었고,
# 서버에 DEGRADED→READY 복귀 경로가 없어 이후 metric 의 52% 가 not_ready 로 거절됐다.
_TRANSIENT_DEGRADED_CODES = frozenset({"projection_pending"})


def state_after_command(state: str, outcome) -> str:
    """명령 결과에 따른 연결 상태. 일시 지연(projection_pending)은 READY 를 유지하고, 그 밖의 degraded(Redis 불가 등)만 DEGRADED."""
    if not getattr(outcome, "degraded", False):
        return state
    code = (getattr(outcome, "ack", None) or {}).get("code")
    if code in _TRANSIENT_DEGRADED_CODES:
        return state
    return "DEGRADED"


def heartbeat_needs_resync(state: str) -> bool:
    """heartbeat 가 성공했는데 연결이 DEGRADED 면 재동기화를 요청한다(클라이언트가 snapshot 으로 READY 복귀)."""
    return state == "DEGRADED"


def emit_sync_factory(session_id):
    """publish_pending 의 emit_fn: 스레드에서 이벤트 루프로 발행하고 완료를 기다린다(워터마크는 모두 성공한 뒤에만 전진)."""
    sio = _get_sio()

    def _run(coro):
        loop = _loop
        if loop is None or loop.is_closed():
            coro.close()
            raise RuntimeError("이벤트 루프 없음 — 방송 불가(워터마크 미전진, 재시도)")
        asyncio.run_coroutine_threadsafe(coro, loop).result(timeout=5)

    def emit(ev: dict) -> None:
        room = room_audience(session_id, ev["audience"])
        _run(sio.emit("live:event", ev, room=room, namespace=_NAMESPACE))
        payload = ev.get("payload") or {}
        if ev["kind"] == "participant.removed" and ev["audience"].startswith("member:"):
            # 제거된 참가자: 모든 worker 의 개인 room 을 즉시 닫는다(공용 room 은 소유 worker 의 heartbeat 가 회수).
            _run(sio.emit("live:access_revoked", {"session_id": str(session_id), "code": "participant_removed", "revision": ev["seq"]},
                          room=room, namespace=_NAMESPACE))
            _run(sio.close_room(room, namespace=_NAMESPACE))
        if ev["kind"] == "session.changed" and payload.get("status") in ("completed", "cancelled"):
            _run(sio.emit("live:terminal", {"session_id": str(session_id), "code": payload["status"], "revision": ev["seq"],
                                            "end_cutoff": payload.get("cutoff_ms")}, room=room, namespace=_NAMESPACE))
    return emit


def publish_session_sync(session_id) -> int:
    """projection 된 미방송 event 를 방송한다(어느 프로세스에서 호출해도 클러스터 단일 발행자 락으로 직렬화)."""
    from app.services import class_participation_service as cps

    from app.services.live_single_flight import run_coalesced

    def _publish() -> int:
        db = _open_db()
        try:
            return cps.publish_pending(db, cps.get_live_redis(), session_id, emit_sync_factory(session_id))
        finally:
            db.close()

    # SDD-319: 같은 회차의 방송은 프로세스 안에서 하나만 돌린다(합류한 호출은 실행자가 재실행해 반영 → 누락 없음).
    return run_coalesced(("publish", str(session_id)), _publish) or 0


def _follow_projection(session_id, revision: int) -> None:
    """commit 은 됐지만 ACK 앞 drain 을 건너뛴 명령(capture.close)의 projection·방송을 회차당 1개 러너가 따라잡는다."""
    from app.services import class_participation_service as cps
    from app.services import live_projection_follower as lpf
    from app.services import session_live_outbox as ob
    from app.services.live_single_flight import coalesced_drain

    def _step(target: int) -> bool:
        db = _open_db()
        try:
            res = coalesced_drain(("drain", session_id), lambda: ob.drain(db, cps.get_live_redis(), session_id, wait_s=2.0),
                                  target, wait_s=2.0, before_wait=db.rollback)
            if res.busy or res.applied_revision < target:
                return False
        finally:
            db.close()
        publish_session_sync(session_id)
        return True

    lpf.request(session_id, revision, _step)


def schedule_publish(session_id) -> None:
    """REST/서비스(동기)에서 commit 직후 호출: 스레드에서 방송을 예약한다. WS 루프가 없으면 heartbeat 의 self-heal 에 맡긴다."""
    async def _go():
        try:
            await asyncio.to_thread(publish_session_sync, session_id)
        except Exception:  # noqa: BLE001
            logger.warning("[live-v2] 방송 실패 — heartbeat 가 이어서 재시도", exc_info=True)

    _schedule(_go())


def register_v2_handlers(sio, ns):
    from app.schemas import session_live_v2 as w
    from app.services import class_participation_service as cps
    from app.services import session_live_outbox as ob
    from app.services.live_redis.client import LiveNotReady, LiveRedisUnavailable
    from app.services.session_live_legacy import PROTOCOL_V2, admit_client, get_session_protocol, pin_session_protocol
    from app.services.session_live_state import LiveStateService, ScopeStale, SnapshotIncomplete

    install_default_ingest_sinks()
    cps.register_live_handlers()  # T03 레지스트리에 업무 handler 등록(플래그와 무관 — 호출은 플래그/프로토콜이 결정한다)

    async def _leave_rooms(conn: V2Conn) -> None:
        for room in list(conn.rooms):
            await sio.leave_room(conn.sid, room, namespace=ns)
        conn.rooms = []

    async def _revoke(conn: V2Conn, code: str = "access_revoked") -> None:
        conn.state = "REVOKED"
        await _leave_rooms(conn)
        if conn.hb_task is not None:
            conn.hb_task.cancel()
            conn.hb_task = None
        await sio.emit("live:access_revoked", {"session_id": str(conn.session_id), "code": code}, to=conn.sid, namespace=ns)

    def _authorize_sync(conn: V2Conn):
        """현재 권한을 DB 에서 다시 확정한다 → (actor|None, auth_revision)."""
        from app.models.live_state import LiveSessionEpoch

        db = _open_db()
        try:
            actor = cps.resolve_live_actor(db, conn.session_id, conn.user_id, conn.entry_credential)
            rev = db.get(LiveSessionEpoch, conn.session_id)
            return actor, int(rev.auth_revision) if rev is not None else 0
        finally:
            db.close()

    async def _reauthorize(conn: V2Conn) -> bool:
        """scope 가 낡았을 때(권한 변경 가능) 재인가. 거부되면 REVOKED 로 전환하고 False."""
        actor, rev = await asyncio.to_thread(_authorize_sync, conn)
        if actor is None or actor.role != conn.actor.role or actor.participant_id != conn.actor.participant_id:
            await _revoke(conn)
            return False
        conn.actor, conn.auth_revision = actor, rev
        return True

    def _scope_check_sync(conn: V2Conn):
        live = cps.get_live_redis()
        LiveStateService(live).heartbeat(conn.session_id, cps.scope_of(conn.actor, conn.auth_revision))

    # ---------------- hello / reauth ----------------
    @sio.on("live:hello", namespace=ns)
    async def live_hello(sid, data):
        if not w.live_protocol_v2_enabled():
            return _err("v2_disabled")
        try:
            hello = w.parse_hello(data)
        except w.WireError as exc:
            return _err(exc.code, field=exc.field)
        sess = await sio.get_session(sid, namespace=ns) or {}
        conn = _v2_conns.get(str(sid)) or V2Conn(sid=str(sid))
        conn.user_id, conn.token_exp, conn.hello = sess.get("user_id"), sess.get("token_exp"), hello
        conn.instance_id = data.get("client_instance_id")
        _v2_conns[str(sid)] = conn
        if conn.expired():
            return _err("token_expired", refresh=True, state=conn.state)
        return {"ok": True, "protocol_version": 2, "schema_version": 1, "capabilities": list(w.SERVER_CAPABILITIES),
                "server_time_ms": _now_ms(), "heartbeat_s": V2_HEARTBEAT_S, "state": conn.state}

    @sio.on("live:reauth", namespace=ns)
    async def live_reauth(sid, data):
        conn = _v2_conns.get(str(sid))
        if conn is None:
            return _err("hello_required", retry=True)
        token = (data or {}).get("token") if isinstance(data, dict) else None
        try:
            from app.core.security import decode_token

            payload = decode_token(token)
        except Exception:  # noqa: BLE001
            return _err("token_expired", refresh=True)
        if payload.get("type") != "access" or str(payload.get("sub")) != str(conn.user_id):
            return _err("token_mismatch")
        conn.token_exp, conn.auth_expired_notified = payload.get("exp"), False
        return {"ok": True, "state": conn.state}

    # ---------------- join / resync ----------------
    def _pin_for_join(db, session_id):
        from app.models.session import Session as SessionModel

        pin = get_session_protocol(db, session_id)
        if pin is not None:
            return pin
        s = db.get(SessionModel, session_id)
        # 아직 열리지 않은 회차의 첫 v2 접촉만 v2 로 고정한다. 진행 중이거나 이미 지난 회차는 v1 유지(회차 도중 전환 없음).
        if s is not None and s.status in ("ready", "scheduled"):
            return pin_session_protocol(db, session_id, protocol=PROTOCOL_V2)
        return pin_session_protocol(db, session_id)

    def _join_prepare(conn: V2Conn, req):
        db = _open_db()
        try:
            actor = cps.resolve_live_actor(db, req.session_id, conn.user_id, req.entry_credential)
            if actor is None:
                return ("denied", None, None, 0)
            pin = _pin_for_join(db, req.session_id)
            adm = admit_client(pin, conn.hello, flow="entry")
            if adm.action != "allow":
                return ("upgrade_required", adm, None, 0)
            if adm.effective_protocol != PROTOCOL_V2:
                return ("v1_session", adm, None, 0)
            cps.seed_live_state(db, req.session_id)
            from app.models.live_state import LiveSessionEpoch

            return ("ok", adm, actor, int(db.get(LiveSessionEpoch, req.session_id).auth_revision))
        finally:
            db.close()

    def _snapshot_sync(conn: V2Conn, req, auth_rev: int):
        db = _open_db()
        try:
            scope = cps.scope_of(conn.actor, auth_rev)
            return ob.snapshot_ready(db, cps.get_live_redis(), req.session_id, scope, request_id=req.request_id,
                                     connection_generation=req.generation)
        finally:
            db.close()

    async def _do_join(conn: V2Conn, req):
        await _leave_rooms(conn)
        conn.state, conn.generation, conn.entry_credential = "RESYNCING", req.generation, req.entry_credential
        status, adm, actor, auth_rev = await asyncio.to_thread(_join_prepare, conn, req)
        if status == "denied":
            conn.state = "CONNECTING"
            return _err("join_denied")
        if status == "upgrade_required":
            conn.state = "CONNECTING"
            return _err("upgrade_required", message=adm.message, http_status=adm.http_status)
        if status == "v1_session":
            conn.state = "CONNECTING"
            return _err("protocol_v1_session", message=adm.notice, effective_protocol=1)
        conn.session_id, conn.actor = req.session_id, actor
        rooms = [room_audience(req.session_id, "public"),
                 room_audience(req.session_id, "host" if actor.role == "host" else f"member:{actor.participant_id}")]
        for room in rooms:  # snapshot 읽기 전에 구독부터 활성화 — snapshot 이후 이벤트가 구멍 없이 이어진다
            await sio.enter_room(conn.sid, room, namespace=ns)
        conn.rooms = rooms
        snapshot = None
        for _attempt in range(3):
            try:
                snapshot = await asyncio.to_thread(_snapshot_sync, conn, req, auth_rev)
                break
            except ScopeStale:  # 인가 이후 권한이 바뀌었다(권한회수 race) — snapshot 을 보내지 않고 재인가
                actor2, auth_rev = await asyncio.to_thread(_authorize_sync, conn)
                if actor2 is None:
                    await _revoke(conn)
                    return _err("access_revoked")
                conn.actor = actor2
            except LiveRedisUnavailable:
                conn.state = "DEGRADED"
                return _err("live_unavailable", retry=True, http_status=503, degraded=True)
            except (LiveNotReady, SnapshotIncomplete):
                conn.state = "RESYNCING"
                return _err("not_ready", retry=True)
        if snapshot is None:
            await _revoke(conn)
            return _err("access_revoked")
        conn.auth_revision, conn.pending_snapshot = int(snapshot["auth_revision"]), snapshot["snapshot_id"]
        await sio.emit("live:snapshot", snapshot, to=conn.sid, namespace=ns)
        try:  # 미방송 event 를 흘려 보낸다(이미 room 에 가입했으므로 이 연결도 받는다)
            await asyncio.to_thread(publish_session_sync, req.session_id)
        except Exception:  # noqa: BLE001
            logger.warning("[live-v2] join 후 방송 실패 — heartbeat 가 재시도", exc_info=True)
        await sio.emit("live:sync_complete", {"snapshot_id": snapshot["snapshot_id"], "through": snapshot["through"],
                                              "protocol_version": 2, "schema_version": 1}, to=conn.sid, namespace=ns)
        if conn.hb_task is None or conn.hb_task.done():
            conn.hb_task = asyncio.create_task(_hb_loop(conn))
        conn.degraded_notified = False
        return {"ok": True, "snapshot_id": snapshot["snapshot_id"], "state": conn.state, "epoch": snapshot["epoch"]}

    @sio.on("live:join", namespace=ns)
    async def live_join(sid, data):
        if not w.live_protocol_v2_enabled():
            return _err("v2_disabled")
        conn = _v2_conns.get(str(sid))
        if conn is None or conn.hello is None:
            return _err("hello_required", retry=True)
        try:
            req = w.parse_join(data)
        except w.WireError as exc:
            return _err(exc.code, field=exc.field)
        if conn.expired():
            return _err("token_expired", refresh=True)
        return await _do_join(conn, req)

    @sio.on("live:resync", namespace=ns)
    async def live_resync(sid, data):
        conn = _v2_conns.get(str(sid))
        if conn is None or conn.session_id is None:
            return _err("not_joined", retry=True)
        if conn.state in ("REVOKED", "TERMINAL"):
            return _err("access_revoked")
        if conn.expired():
            return _err("token_expired", refresh=True)
        rid = (data or {}).get("request_id") if isinstance(data, dict) else None
        req = w.JoinRequest(conn.session_id, uuid.UUID(rid) if w.is_uuid(rid) else uuid.uuid4(), conn.generation + 1, (), conn.entry_credential)
        return await _do_join(conn, req)

    @sio.on("live:applied", namespace=ns)
    async def live_applied(sid, data):
        conn = _v2_conns.get(str(sid))
        if conn is None or conn.session_id is None:
            return _err("not_joined", retry=True)
        snap = (data or {}).get("snapshot_id") if isinstance(data, dict) else None
        if snap and snap == conn.pending_snapshot and conn.state == "RESYNCING":
            conn.state, conn.pending_snapshot = "READY", None
        return {"ok": True, "state": conn.state}

    # ---------------- command ----------------
    def _run_command_sync(conn: V2Conn, cmd):
        db = _open_db()
        try:
            outcome = cps.run_live_command(db, conn.actor, cmd, auth_revision=conn.auth_revision, defer_close_projection=True)
            if outcome.deferred_revision is not None:  # SDD-319 round-5: close 는 ACK 후 따라잡기(반영·방송 누락 0)
                _follow_projection(cmd.session_id, outcome.deferred_revision)
            if outcome.auth_revision is not None:  # 호스트 자기 명령(session.end 등)이 올린 revision 을 연결에 반영
                conn.auth_revision = outcome.auth_revision
            if cmd.kind.startswith("capture."):  # SDD-285 S9: 미고정 감시용 기록(로그 전용)
                from app.services import capture_anchor_watch as caw

                if conn.anchor_watch is None:
                    conn.anchor_watch = caw.AnchorWatch()
                caw.note_result(conn.anchor_watch, cmd.kind, outcome.ack)
            # renew는 새 outbox가 없어 ACK 앞에서 방송 leader 작업을 맡지 않는다.
            if cmd.kind != "capture.renew" and outcome.deferred_revision is None and outcome.committed and not outcome.degraded:
                try:
                    publish_session_sync(cmd.session_id)
                except Exception:  # noqa: BLE001 — 방송은 ACK 를 막지 않는다(heartbeat self-heal)
                    logger.warning("[live-v2] 명령 후 방송 실패", exc_info=True)
            return outcome
        finally:
            db.close()

    def _checked_command_sync(conn: V2Conn, cmd, timings: dict[str, float], submitted: float):
        # scope 검사를 없애거나 캐시하지 않고 DB 명령과 같은 worker에서 실행한다.
        begun = time.monotonic()
        timings["thread_queue_ms"] += (begun - submitted) * 1000
        try:
            scope_started = time.monotonic()
            try:
                _scope_check_sync(conn)
            except (LiveRedisUnavailable, LiveNotReady):
                pass  # 기존처럼 명령 서비스가 retryable/503을 결정한다.
            finally:
                timings["scope_gate_ms"] += (time.monotonic() - scope_started) * 1000
            return _run_command_sync(conn, cmd)
        finally:
            timings["worker_ms"] += (time.monotonic() - begun) * 1000

    def _gate_reject(conn: V2Conn, cmd, cid, code: str, **extra):
        """SDD-285 S9: 입구 검사 거절 ACK. capture.* 면 사유를 로그로 남긴다(원장에는 남지 않는 거절)."""
        from app.services import capture_anchor_watch as caw

        participant = getattr(conn.actor, "participant_id", None)
        caw.log_gate_reject(participant, cmd.kind, code, conn.state)
        return w.error_ack(cid, code, **extra)  # cid = 클라이언트가 보낸 원문(ACK 매칭 보존)

    @sio.on("live:command", namespace=ns)
    async def live_command(sid, data):
        cid = data.get("command_id") if isinstance(data, dict) and isinstance(data.get("command_id"), str) else None
        if not w.live_protocol_v2_enabled():
            return w.error_ack(cid, "v2_disabled")
        conn = _v2_conns.get(str(sid))
        if conn is None or conn.session_id is None or conn.state == "CONNECTING":
            # join 완료 전: 조용히 버리지 않고 명시적 대기 오류(부작용 0, 같은 ID 재시도 가능)
            return w.error_ack(cid, "not_joined", status="retryable", retry_after_ms=500)
        try:
            cmd = w.parse_command(data)
        except w.WireError as exc:
            return w.error_ack(cid, exc.code)
        if cmd.session_id != conn.session_id:
            return _gate_reject(conn, cmd, cid, "session_mismatch")
        if conn.state in ("REVOKED", "TERMINAL"):
            return _gate_reject(conn, cmd, cid, "access_revoked")
        if conn.state == "RESYNCING" and cmd.kind != "entry.enter":
            return _gate_reject(conn, cmd, cid, "not_ready", status="retryable", retry_after_ms=300)
        if conn.expired():
            return _gate_reject(conn, cmd, cid, "token_expired")
        ack_started = time.monotonic()
        timings = {"thread_queue_ms": 0.0, "scope_gate_ms": 0.0, "worker_ms": 0.0}
        for attempt in range(2):
            try:
                outcome = await asyncio.to_thread(_checked_command_sync, conn, cmd, timings, time.monotonic())
                break
            except ScopeStale:
                # 검사 실패는 DB 쓰기 이전이다. 재인가 후에도 바뀌면 쓰지 않고 재시도시킨다.
                if attempt == 1:
                    return _gate_reject(conn, cmd, cid, "scope_stale", status="retryable", retry_after_ms=0)
                if not await _reauthorize(conn):
                    return _gate_reject(conn, cmd, cid, "access_revoked")
                await sio.emit("live:resync_required", {"session_id": str(conn.session_id), "reason": "scope_changed"},
                               to=conn.sid, namespace=ns)
        from app.services.live_command_timing import observe

        timings["thread_queue_service_publish_ms"] = (time.monotonic() - ack_started) * 1000
        observe(cmd.session_id, cmd.kind + ".ws", str(outcome.ack.get("code") or outcome.ack["status"]), timings)
        conn.state = state_after_command(conn.state, outcome)
        return outcome.ack

    # ---------------- clock probe / presence / metric / device ----------------
    @sio.on("live:clock_probe", namespace=ns)
    async def live_clock_probe(sid, data):
        recv = _now_ms()
        conn = _v2_conns.get(str(sid))
        if conn is None or conn.actor is None:
            return _err("not_joined", retry=True)
        if not isinstance(data, dict) or not w.is_uuid(data.get("probe_id")):
            return _err("invalid_message", field="probe_id")
        try:
            w.parse_u64(data.get("client_monotonic_us"), "client_monotonic_us")
        except w.WireError as exc:
            return _err(exc.code, field=exc.field)
        try:
            await asyncio.to_thread(cps.store_clock_probe, cps.get_live_redis(), data["probe_id"], recv, conn.actor.actor_id)
        except LiveRedisUnavailable:
            return _err("live_unavailable", retry=True, http_status=503)
        return {"ok": True, "protocol_version": 2, "schema_version": 1, "probe_id": data["probe_id"],
                "client_monotonic_us": data["client_monotonic_us"], "server_receive_ms": recv, "server_send_ms": _now_ms()}

    @sio.on("live:presence", namespace=ns)
    async def live_presence(sid, data):
        conn = _v2_conns.get(str(sid))
        if conn is None or conn.actor is None or conn.state in ("REVOKED", "TERMINAL"):
            return _err("not_joined", retry=True)
        if not isinstance(data, dict) or not w.is_uuid(data.get("instance_id")) or data.get("visibility") not in ("foreground", "background", "locked"):
            return _err("invalid_message")
        try:
            lease_gen = w.parse_u64(data.get("lease_generation"), "lease_generation")
        except w.WireError as exc:
            return _err(exc.code, field=exc.field)

        def write():
            live = cps.get_live_redis()
            key = f"{live.prefix}:conn:{data['instance_id']}"
            live._wrap(live.r.hset, key, mapping={"actor": str(conn.actor.actor_id), "role": conn.actor.role, "session": str(conn.session_id),
                                                    "auth_rev": conn.auth_revision, "lease_generation": lease_gen,
                                                    "visibility": data["visibility"]})
            live._wrap(live.r.expire, key, 15)
            if "sensor_health" in data:
                from app.services import sensor_health

                try:
                    with _open_db() as db:
                        sensor_health.store(db, live, conn, data)
                except Exception:
                    # 부가 상태 오류가 이미 갱신된 presence lease를 무효화하면 안 된다.
                    logger.warning("[live-v2] 센서 상태 갱신 실패")
        try:
            await asyncio.to_thread(write)
        except LiveRedisUnavailable:
            return _err("live_unavailable", retry=True, http_status=503)
        return {"ok": True, "lease_ttl_s": 15}

    async def _ingest(sid, data, sink, name):
        conn = _v2_conns.get(str(sid))
        if conn is None or conn.session_id is None or conn.state != "READY":
            # join/READY 전 metric·device 는 버리지 않고 명시 대기 오류
            return _err("not_ready", retry=True, retry_after_ms=500)
        if conn.actor is None or conn.actor.role != "member":
            return _err("forbidden")
        if sink is None:
            return _err(f"{name}_ingest_unavailable", retry=True, retry_after_ms=1000)
        return await asyncio.to_thread(sink, conn.actor, conn.session_id, data)

    @sio.on("live:metric", namespace=ns)
    async def live_metric(sid, data):
        return await _ingest(sid, data, _METRIC_SINK, "metric")

    @sio.on("live:device", namespace=ns)
    async def live_device(sid, data):
        return await _ingest(sid, data, _DEVICE_SINK, "device")

    # ---------------- heartbeat (5초) ----------------
    def _hb_sync(conn: V2Conn):
        publish_session_sync(conn.session_id)  # 방송 유실/프로세스 중단 self-heal
        return LiveStateService(cps.get_live_redis()).heartbeat(conn.session_id, cps.scope_of(conn.actor, conn.auth_revision))

    async def _hb_loop(conn: V2Conn):
        try:
            while conn.state not in ("REVOKED", "TERMINAL"):
                await asyncio.sleep(V2_HEARTBEAT_S)
                if conn.expired() and not conn.auth_expired_notified:
                    conn.auth_expired_notified = True
                    await sio.emit("live:auth_expired", {"refresh": True}, to=conn.sid, namespace=ns)
                if conn.anchor_watch is not None:  # SDD-285 S9: 기존 heartbeat 주기로 미고정 점검(로그 전용)
                    from app.services import capture_anchor_watch as caw

                    caw.check(conn.anchor_watch, getattr(conn.actor, "participant_id", None))
                try:
                    hb = await asyncio.to_thread(_hb_sync, conn)
                except ScopeStale:
                    if not await _reauthorize(conn):
                        return
                    await sio.emit("live:resync_required", {"session_id": str(conn.session_id), "reason": "scope_changed"},
                                   to=conn.sid, namespace=ns)
                    continue
                except (LiveRedisUnavailable, LiveNotReady):
                    if not conn.degraded_notified:
                        conn.degraded_notified, conn.state = True, "DEGRADED"
                        await sio.emit("live:degraded", {"code": "live_unavailable"}, to=conn.sid, namespace=ns)
                    continue
                except Exception:  # noqa: BLE001
                    logger.warning("[live-v2] heartbeat 오류", exc_info=True)
                    continue
                conn.degraded_notified = False
                if heartbeat_needs_resync(conn.state):
                    # SDD-306: Redis/DB 가 돌아왔다 — 서버가 DEGRADED 를 붙들지 않게 클라이언트에게 snapshot 재동기화를 요청한다.
                    await sio.emit("live:resync_required", {"session_id": str(conn.session_id), "reason": "recovered"},
                                   to=conn.sid, namespace=ns)
                await sio.emit("live:heartbeat", hb, to=conn.sid, namespace=ns)
        except asyncio.CancelledError:
            pass
