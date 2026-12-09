"""[MB261209][OPS] 임시(태블릿) 참가자의 측정 데이터를 실제 참가자로 이관한다.

설계·근거: specs/ops-tablet-migrate-1209/plan.md

사용 (backend 디렉터리에서):
  # 드라이런(기본) — 읽기 전용. 영향 건수·충돌·사람이 판단할 시각 정보만 출력
  python -m scripts.ops_move_participant_data --session <SID> --from-participant <TEMP_PID> --to-participant <REAL_PID> \
      [--expect-serial LXB-01420039]
  # 실행 — 백업 JSON 저장 후 단일 트랜잭션으로 이관, 검증 실패·오류 시 전체 롤백
  python -m scripts.ops_move_participant_data ... --apply --backup-dir /var/tmp/mb-migrate

원칙: 측정 데이터는 옮기고(participant_id UPDATE), 참가자 속성(리포트·동의·출석·리포트 선택)은 실제 쪽 것을 유지한다.
S3 객체는 건드리지 않는다(읽기 경로는 DB 행의 object_key 를 그대로 사용).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable, Sequence

from sqlalchemy import delete, text, func, select, update
from sqlalchemy.orm import Session as DBSession

from app.core.database import Base
from app.models.biosignal import (
    BiosignalArtifact, BiosignalCloseIntent, BiosignalFeatureAlias, BiosignalGapEvent,
    BiosignalManifestCurrent, BiosignalManifestRevision, BiosignalStream, DisplaySnapshot,
)
from app.models.eeg_feature import EEGFeatureWindow
from app.models.live_state import CaptureStream
from app.models.record import EEGRawChunk, EEGRecord
from app.models.session import SessionBandDevice, SessionParticipant
from app.models.session_ingest_expected import SessionIngestExpected


class MigrationError(Exception):
    """이관 중단 사유(쓰기 전 검사 실패 또는 사후 검증 실패)."""


@dataclass(frozen=True)
class MoveSpec:
    """participant_id 를 단순 UPDATE 로 옮기는 측정 테이블."""
    model: type
    # 실제 쪽과 겹치면 안 되는 키(participant_id 제외). None 이면 충돌 검사 없음(유니크 없음)
    keys: tuple[Callable[[Any], tuple | None], ...]  # 각 유니크 제약별 키(None 반환=해당 제약 비대상)
    set_user_id: bool = False  # user_id 소유자 컬럼도 실제 참가자의 user_id 로 바꾼다
    # 실제 쪽에 행이 하나라도 있으면 중단(1참가자 1행 제약 테이블)
    single_per_participant: bool = False


def _n(v: Any) -> Any:
    return "" if v is None else v


# 처리표(plan.md §3). 순서는 로그 출력 순서일 뿐 FK 의존은 없다.
MOVE_SPECS: tuple[MoveSpec, ...] = (
    MoveSpec(EEGFeatureWindow, (lambda r: (r.play_group_id, r.window_index),), set_user_id=True),
    MoveSpec(DisplaySnapshot, (lambda r: (r.stream_alias, r.view_instance_alias, r.second_index),)),
    MoveSpec(EEGRawChunk,
             (lambda r: (r.signal_type, r.stream_id, r.segment_id, r.chunk_index),
              lambda r: (r.chunk_alias,) if r.chunk_alias is not None else None),
             set_user_id=True),
    MoveSpec(EEGRecord, (), set_user_id=True, single_per_participant=True),
    MoveSpec(BiosignalArtifact,
             (lambda r: (r.artifact_alias,),
              lambda r: (r.artifact_kind, _n(r.stream_id), _n(r.segment_id), _n(r.signal),
                         _n(r.view_instance_id), r.sequence))),
    MoveSpec(BiosignalStream, (lambda r: (r.stream_id,),)),
    MoveSpec(BiosignalManifestRevision, (lambda r: (r.revision,),)),
    MoveSpec(BiosignalManifestCurrent, (), single_per_participant=True),
    MoveSpec(BiosignalGapEvent, (lambda r: (r.event_id,), lambda r: (r.sequence,))),
    MoveSpec(BiosignalCloseIntent, (lambda r: (r.intent_id,),)),
    MoveSpec(BiosignalFeatureAlias, (lambda r: (r.feature_alias,),)),
)

# 이관하지 않는 "참가자 속성" 테이블(실제 쪽 유지) — 자동 탐색 안전망에서 허용되는 이름
ATTRIBUTE_TABLES = frozenset({
    "reports", "report_choice_events", "class_attendance_events", "research_consents",
    "research_consent_events",
})
# 별도 로직으로 처리하는 테이블
SPECIAL_TABLES = frozenset({"capture_stream", "session_band_devices", "session_ingest_expected"})
# 이관 후 임시 쪽 건수가 0 이어야 하는 측정 테이블
MEASUREMENT_TABLES = tuple(s.model.__tablename__ for s in MOVE_SPECS) + tuple(sorted(SPECIAL_TABLES))


def _row_dict(obj: Any) -> dict[str, Any]:
    return {c.key: getattr(obj, c.key) for c in obj.__mapper__.column_attrs}


def _json_default(v: Any) -> Any:
    if isinstance(v, (datetime,)):
        return v.isoformat()
    if isinstance(v, (uuid.UUID, Decimal)):
        return str(v)
    if isinstance(v, (bytes, bytearray)):
        return v.hex()
    return str(v)


def _count(db: DBSession, model: type, session_id, pid) -> int:
    return db.scalar(select(func.count()).select_from(model).where(
        model.session_id == session_id, model.participant_id == pid)) or 0


def _count_table_any(db: DBSession, table, pid) -> int:
    """session_id 컬럼 유무와 무관하게 participant_id 건수만 센다(안전망용)."""
    return db.scalar(select(func.count()).select_from(table).where(table.c.participant_id == pid)) or 0


@dataclass
class Plan:
    session_id: uuid.UUID
    src: SessionParticipant
    dst: SessionParticipant
    counts: dict[str, tuple[int, int]] = field(default_factory=dict)  # 테이블 → (임시, 실제 기존)
    conflicts: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    unknown_tables: dict[str, int] = field(default_factory=dict)
    src_serials: list[str] = field(default_factory=list)
    # 실제 쪽과 완전히 동일한 normalization 중복 산출물(임시 쪽 행) — 이관하지 않고 백업 후 삭제(S3 객체는 유지)
    dup_artifacts: list[BiosignalArtifact] = field(default_factory=list)


def _load_participants(db: DBSession, sid, src_id, dst_id) -> tuple[SessionParticipant, SessionParticipant]:
    if src_id == dst_id:
        raise MigrationError("from 과 to 참가자가 같다")
    src = db.get(SessionParticipant, src_id)
    dst = db.get(SessionParticipant, dst_id)
    if src is None or dst is None:
        raise MigrationError("참가자를 찾을 수 없다(from/to)")
    if src.session_id != sid or dst.session_id != sid:
        raise MigrationError("두 참가자가 모두 --session 회차 소속이어야 한다")
    return src, dst


def _identical_normalization_dups(db: DBSession, t_rows: list, r_rows: list) -> list:
    """임시 쪽 normalization 행 중 실제 쪽과 alias·checksum·size 가 같고, 참조하는 display_snapshots 가 0건인 것."""
    real = {(x.artifact_alias, x.checksum, x.size_bytes) for x in r_rows if x.artifact_kind == "normalization"}
    out = []
    for x in t_rows:
        if x.artifact_kind != "normalization" or (x.artifact_alias, x.checksum, x.size_bytes) not in real:
            continue
        refs = db.scalar(select(func.count()).select_from(DisplaySnapshot).where(DisplaySnapshot.artifact_pk == x.id)) or 0
        if refs == 0:
            out.append(x)
    return out


def build_plan(db: DBSession, sid: uuid.UUID, src_id: uuid.UUID, dst_id: uuid.UUID,
               expect_serial: str | None = None) -> Plan:
    """읽기 전용: 건수·충돌·안전망 검사."""
    src, dst = _load_participants(db, sid, src_id, dst_id)
    plan = Plan(session_id=sid, src=src, dst=dst)

    for spec in MOVE_SPECS:
        m = spec.model
        t, r = _count(db, m, sid, src_id), _count(db, m, sid, dst_id)
        plan.counts[m.__tablename__] = (t, r)
        if t == 0:
            continue
        if spec.single_per_participant and r > 0:
            plan.conflicts.append(f"{m.__tablename__}: 실제 쪽에 이미 {r}건 있음(참가자당 1행 제약) — 수동 판단 필요")
        if spec.keys and r > 0:
            t_rows = db.scalars(select(m).where(m.session_id == sid, m.participant_id == src_id)).all()
            r_rows = db.scalars(select(m).where(m.session_id == sid, m.participant_id == dst_id)).all()
            if m is BiosignalArtifact:
                plan.dup_artifacts = _identical_normalization_dups(db, t_rows, r_rows)
                dup_ids = {d.id for d in plan.dup_artifacts}
                t_rows = [x for x in t_rows if x.id not in dup_ids]
            for i, key in enumerate(spec.keys):
                both = {k for k in map(key, t_rows) if k is not None} & {k for k in map(key, r_rows) if k is not None}
                if both:
                    plan.conflicts.append(
                        f"{m.__tablename__}: 유니크 키#{i + 1} {len(both)}건 겹침 예) {sorted(map(str, both))[:2]}")

    # 특수 테이블 건수
    for m in (CaptureStream, SessionBandDevice, SessionIngestExpected):
        plan.counts[m.__tablename__] = (_count(db, m, sid, src_id), _count(db, m, sid, dst_id))

    plan.src_serials = sorted({d.serial for d in db.scalars(select(SessionBandDevice).where(
        SessionBandDevice.session_id == sid, SessionBandDevice.participant_id == src_id))})
    if expect_serial is not None and expect_serial not in plan.src_serials:
        plan.conflicts.append(
            f"--expect-serial {expect_serial} 불일치: 임시 쪽 band serial = {plan.src_serials or '기록 없음'}")

    # 이관 stream 이 활성이고 실제 쪽에도 활성이 있으면 실제 쪽을 superseded 로 닫는다(안내)
    if plan.counts["capture_stream"][0]:
        dst_active = db.scalar(select(func.count()).select_from(CaptureStream).where(
            CaptureStream.participant_id == dst_id, CaptureStream.status == "active")) or 0
        src_active = db.scalar(select(func.count()).select_from(CaptureStream).where(
            CaptureStream.participant_id == src_id, CaptureStream.status == "active")) or 0
        if src_active > 1:
            plan.conflicts.append("임시 쪽 active capture_stream 이 2개 이상(비정상)")
        if src_active and dst_active:
            plan.notes.append(f"실제 쪽 active capture_stream {dst_active}건을 superseded 로 닫는다(삭제 아님)")

    # 안전망: 처리표에 없는 participant_id 보유 테이블에 임시 쪽 행이 있으면 중단
    handled = {s.model.__tablename__ for s in MOVE_SPECS} | SPECIAL_TABLES | ATTRIBUTE_TABLES
    for table in Base.metadata.sorted_tables:
        if "participant_id" not in table.c or table.name in handled:
            continue
        n = _count_table_any(db, table, src_id)
        if n:
            plan.unknown_tables[table.name] = n
    for name, n in plan.unknown_tables.items():
        plan.conflicts.append(f"처리표에 없는 테이블 {name} 에 임시 쪽 행 {n}건 — 스크립트 갱신 필요")

    plan.notes.append("이관 안 함(실제 쪽 유지): " + ", ".join(sorted(ATTRIBUTE_TABLES)))
    return plan


def _fmt_dt(v: Any) -> str:
    return v.isoformat(timespec="seconds") if isinstance(v, datetime) else str(v)


def judgement_info(db: DBSession, plan: Plan) -> list[str]:
    """매핑이 맞는지 사람이 판단할 정보(plan §5)."""
    sid, src, dst = plan.session_id, plan.src.id, plan.dst.id
    out: list[str] = []

    def fw(pid):
        row = db.execute(select(
            func.min(EEGFeatureWindow.created_at), func.max(EEGFeatureWindow.created_at),
            func.min(EEGFeatureWindow.window_index), func.max(EEGFeatureWindow.window_index),
            func.count()).where(EEGFeatureWindow.session_id == sid, EEGFeatureWindow.participant_id == pid)).one()
        return row

    r = fw(src)
    out.append(f"[임시 {src}] feature 창 {r[4]}건 | created_at {_fmt_dt(r[0])} ~ {_fmt_dt(r[1])} | window_index {r[2]}~{r[3]}")
    r = fw(dst)
    out.append(f"[실제 {dst}] feature 창 {r[4]}건(기존)")
    out.append(f"[임시] band serial: {plan.src_serials or '기록 없음(시각으로만 판단)'}")
    for label, pid in (("임시", src), ("실제", dst)):
        for s in db.scalars(select(CaptureStream).where(CaptureStream.participant_id == pid).order_by(CaptureStream.generation)):
            out.append(f"  [{label}] capture_stream gen={s.generation} status={s.status} opened={_fmt_dt(s.opened_at)} "
                       f"closed={_fmt_dt(s.closed_at)} reason={s.close_reason}")
    return out


def render_plan(plan: Plan) -> str:
    lines = [f"회차 {plan.session_id}", f"  from(임시) {plan.src.id}  →  to(실제) {plan.dst.id}",
             f"{'테이블':32s} {'임시(이관)':>10s} {'실제(기존)':>10s}"]
    for name, (t, r) in plan.counts.items():
        lines.append(f"{name:32s} {t:>10d} {r:>10d}")
    for d in plan.dup_artifacts:
        lines.append(f"  · 중복 normalization 산출물 삭제 예정(임시 쪽, 백업 후 삭제·S3 유지): {d.artifact_alias} id={d.id}")
    for n in plan.notes:
        lines.append(f"  · {n}")
    for c in plan.conflicts:
        lines.append(f"  ✖ 충돌/중단 사유: {c}")
    return "\n".join(lines)


def _backup(db: DBSession, plan: Plan, backup_dir: Path) -> Path:
    """쓰기 전에 이관 대상·변경/삭제될 실제 쪽 행을 JSON 으로 저장한다(복구용)."""
    sid, src, dst = plan.session_id, plan.src.id, plan.dst.id
    data: dict[str, Any] = {
        "created_at": datetime.now(timezone.utc).isoformat(), "session_id": str(sid),
        "from_participant": str(src), "to_participant": str(dst), "tables": {},
    }
    for spec in MOVE_SPECS:
        m = spec.model
        rows = db.scalars(select(m).where(m.session_id == sid, m.participant_id == src)).all()
        data["tables"][m.__tablename__] = [_row_dict(x) for x in rows]
    for m in (SessionBandDevice, SessionIngestExpected):
        for label, pid in (("src", src), ("dst", dst)):
            rows = db.scalars(select(m).where(m.session_id == sid, m.participant_id == pid)).all()
            data["tables"][f"{m.__tablename__}@{label}"] = [_row_dict(x) for x in rows]
    for label, pid in (("src", src), ("dst", dst)):
        rows = db.scalars(select(CaptureStream).where(CaptureStream.session_id == sid, CaptureStream.participant_id == pid)).all()
        data["tables"][f"capture_stream@{label}"] = [_row_dict(x) for x in rows]
    data["tables"]["session_participants@src"] = [_row_dict(plan.src)]
    data["tables"]["session_participants@dst"] = [_row_dict(plan.dst)]

    backup_dir.mkdir(parents=True, exist_ok=True)
    path = backup_dir / f"ops-move-{str(sid)[:8]}-{str(src)[:8]}-to-{str(dst)[:8]}-{datetime.now().strftime('%Y%m%d-%H%M%S')}.json"
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, default=_json_default)
        f.flush()
        os.fsync(f.fileno())
    return path


# PG 전용: manifest revision 은 UPDATE 불변 트리거가 있다(alembic e036a0244003). 같은 트랜잭션에서만 잠시 끈다.
IMMUTABLE_TRIGGER = ("biosignal_manifest_revisions", "trg_biosignal_manifest_revisions_immutable")


def _is_pg(db: DBSession) -> bool:
    return db.get_bind().dialect.name == "postgresql"


def _verify_trigger_enabled(db: DBSession) -> None:
    """커밋 전 마지막 검사: 불변 트리거가 활성('O')이어야 한다(PG 에서만)."""
    if not _is_pg(db):
        return
    state = db.execute(text("SELECT tgenabled FROM pg_trigger WHERE tgname = :n AND tgrelid = CAST(:t AS regclass)"),
                       {"n": IMMUTABLE_TRIGGER[1], "t": IMMUTABLE_TRIGGER[0]}).scalar()
    if state != "O":
        raise MigrationError(f"검증 실패: 트리거 {IMMUTABLE_TRIGGER[1]} 상태={state!r} (활성 'O' 이어야 함)")


def _apply_moves(db: DBSession, plan: Plan) -> dict[str, int]:
    sid, src, dst = plan.session_id, plan.src.id, plan.dst.id
    dst_user = plan.dst.user_id
    moved: dict[str, int] = {}

    for d in plan.dup_artifacts:  # 백업(_backup)은 이미 임시 쪽 전 행을 저장했다. DB 행만 삭제, S3 객체는 건드리지 않는다
        db.delete(d)
    db.flush()

    for spec in MOVE_SPECS:
        m = spec.model
        values: dict[str, Any] = {"participant_id": dst}
        if spec.set_user_id:
            values["user_id"] = dst_user
        guard = _is_pg(db) and m.__tablename__ == IMMUTABLE_TRIGGER[0]
        if guard:  # 같은 트랜잭션 안에서만 끈다 → 롤백 시 자동 복원
            db.execute(text(f"ALTER TABLE {IMMUTABLE_TRIGGER[0]} DISABLE TRIGGER {IMMUTABLE_TRIGGER[1]}"))
        try:
            res = db.execute(update(m).where(m.session_id == sid, m.participant_id == src).values(**values))
        finally:
            if guard:
                db.execute(text(f"ALTER TABLE {IMMUTABLE_TRIGGER[0]} ENABLE TRIGGER {IMMUTABLE_TRIGGER[1]}"))
        moved[m.__tablename__] = res.rowcount or 0

    # capture_stream — 제약: uq(participant_id, generation), 참가자당 active 1개. 삭제 없이 보존.
    src_streams = db.scalars(select(CaptureStream).where(
        CaptureStream.session_id == sid, CaptureStream.participant_id == src
    ).order_by(CaptureStream.generation)).all()
    if src_streams:
        now = datetime.now(timezone.utc)
        if any(s.status == "active" for s in src_streams):
            for s in db.scalars(select(CaptureStream).where(
                    CaptureStream.participant_id == dst, CaptureStream.status == "active")):
                s.status = "superseded"
                s.closed_at = s.closed_at or now
                s.close_reason = s.close_reason or "ops_tablet_migrate"
            db.flush()
        next_gen = (db.scalar(select(func.max(CaptureStream.generation)).where(
            CaptureStream.participant_id == dst)) or 0) + 1
        # 임시 쪽 generation 을 먼저 임시 값(음수)으로 밀어 이관 중 uq 충돌을 피한다
        for s in src_streams:
            s.participant_id = dst
            s.owner_actor_id = dst_user if dst_user is not None else dst
            s.generation = next_gen
            next_gen += 1
        db.flush()
    moved["capture_stream"] = len(src_streams)

    # session_band_devices — uq(participant_id, serial)
    n_dev = 0
    dst_serials = {d.serial: d for d in db.scalars(select(SessionBandDevice).where(
        SessionBandDevice.session_id == sid, SessionBandDevice.participant_id == dst))}
    src_devs = db.scalars(select(SessionBandDevice).where(
        SessionBandDevice.session_id == sid, SessionBandDevice.participant_id == src)).all()
    for d in src_devs:
        keep = dst_serials.get(d.serial)
        if keep is not None:  # 같은 serial 이 이미 있으면 실제 쪽을 유지, 시각만 갱신 (임시 행은 백업됨)
            keep.last_seen_at = max(keep.last_seen_at, d.last_seen_at)
            db.delete(d)
        else:
            d.participant_id = dst
        n_dev += 1
    db.flush()
    moved["session_band_devices"] = n_dev
    if src_devs:
        # 측정에 쓴 밴드를 실제 참가자 속성에도 반영(리포트 측정 의도 판정용). 임시 참가자 행은 건드리지 않는다.
        last = sorted(src_devs, key=lambda d: d.last_seen_at)[-1]
        plan.dst.band_connected = True
        plan.dst.linkband_device_id = last.serial

    # session_ingest_expected — PK(participant_id). 실제 쪽 행(데이터 없는 폰 보고)은 대체한다(백업됨).
    src_exp = db.scalars(select(SessionIngestExpected).where(
        SessionIngestExpected.session_id == sid, SessionIngestExpected.participant_id == src)).all()
    if src_exp:
        db.execute(delete(SessionIngestExpected).where(
            SessionIngestExpected.session_id == sid, SessionIngestExpected.participant_id == dst))
        db.flush()
        db.execute(update(SessionIngestExpected).where(
            SessionIngestExpected.session_id == sid, SessionIngestExpected.participant_id == src
        ).values(participant_id=dst))
    moved["session_ingest_expected"] = len(src_exp)
    return moved


def _verify(db: DBSession, plan: Plan, moved: dict[str, int]) -> None:
    _verify_trigger_enabled(db)
    sid, src, dst = plan.session_id, plan.src.id, plan.dst.id
    for name, (t, r) in plan.counts.items():
        model = next((s.model for s in MOVE_SPECS if s.model.__tablename__ == name), None) or \
            {"capture_stream": CaptureStream, "session_band_devices": SessionBandDevice,
             "session_ingest_expected": SessionIngestExpected}[name]
        left = _count(db, model, sid, src)
        if left != 0:
            raise MigrationError(f"검증 실패: {name} 임시 쪽 {left}건 남음")
        got = _count(db, model, sid, dst)
        # band_devices(같은 serial 병합)·ingest_expected(대체)는 합계가 달라질 수 있어 하한만 본다
        expect: int | None = r + t - (len(plan.dup_artifacts) if name == "biosignal_artifacts" else 0)
        if name == "session_band_devices":
            expect = None
        if name == "session_ingest_expected":
            expect = 1 if t else r
        if expect is not None and got != expect:
            raise MigrationError(f"검증 실패: {name} 실제 쪽 {got}건(기대 {expect})")
        if name == "session_band_devices" and t and got < 1:
            raise MigrationError("검증 실패: session_band_devices 실제 쪽 0건")


def run(db: DBSession, sid: uuid.UUID, src_id: uuid.UUID, dst_id: uuid.UUID, *, apply: bool,
        backup_dir: Path | None = None, expect_serial: str | None = None, rollback_after: bool = False,
        out: Callable[[str], None] = print) -> dict[str, Any]:
    plan = build_plan(db, sid, src_id, dst_id, expect_serial)
    for line in judgement_info(db, plan):
        out(line)
    out(render_plan(plan))
    result: dict[str, Any] = {"applied": False, "conflicts": plan.conflicts, "counts": plan.counts}
    if plan.conflicts:
        if apply:
            raise MigrationError("중단: " + " | ".join(plan.conflicts))
        out("→ 충돌/중단 사유가 있어 apply 불가")
        return result
    if not apply:
        out("→ 드라이런: DB 변경 없음. --apply 로 실행")
        return result
    if backup_dir is None:
        raise MigrationError("--apply 에는 --backup-dir 가 필요하다")

    backup_path = _backup(db, plan, backup_dir)
    out(f"백업 저장: {backup_path}")
    try:
        moved = _apply_moves(db, plan)
        _verify(db, plan, moved)
        if rollback_after:  # 시험 실행: 전 과정·검증을 마친 뒤 무조건 롤백(영구 변경 없음)
            db.rollback()
            out("--rollback-after: 모든 단계·검증 통과, 롤백함(DB 변경 없음). 이동 건수: " + json.dumps(moved, ensure_ascii=False))
            result.update(rolled_back=True, moved=moved, backup=str(backup_path))
            return result
        db.commit()
    except Exception:
        db.rollback()
        raise
    out("이관 완료(커밋). 이동 건수: " + json.dumps(moved, ensure_ascii=False))
    result.update(applied=True, moved=moved, backup=str(backup_path))
    return result


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--session", required=True)
    p.add_argument("--from-participant", required=True, help="임시(태블릿) participant id")
    p.add_argument("--to-participant", required=True, help="실제 participant id")
    p.add_argument("--apply", action="store_true", help="실제로 이관(기본은 드라이런)")
    p.add_argument("--backup-dir", help="--apply 시 백업 JSON 저장 디렉터리")
    p.add_argument("--rollback-after", action="store_true", help="--apply 의 전 과정과 검증을 실행한 뒤 항상 롤백(백업은 저장)")
    p.add_argument("--expect-serial", help="임시 쪽 band serial 이 이것이 아니면 중단")
    a = p.parse_args(argv)

    from app.core.database import SessionLocal
    db = SessionLocal()
    try:
        run(db, uuid.UUID(a.session), uuid.UUID(a.from_participant), uuid.UUID(a.to_participant),
            apply=a.apply, backup_dir=Path(a.backup_dir) if a.backup_dir else None, expect_serial=a.expect_serial,
            rollback_after=a.rollback_after)
    except MigrationError as exc:
        print(f"중단: {exc}", file=sys.stderr)
        return 2
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
