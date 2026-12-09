"""[MB261209][OPS] 이관 후 실제 참가자의 리포트를 같은 행으로 다시 생성한다(메일 자동 발송 차단).

설계·근거: specs/ops-tablet-migrate-1209/plan.md §6

사용 (backend 디렉터리에서):
  # 드라이런(기본) — 대상 리포트·수신 주소(마스킹)·발송 이력·측정 창 수만 출력
  python -m scripts.ops_regenerate_participant_report --session <SID> --participant <PID> [--participant <PID2> ...]
  # 실행 — 같은 reports 행의 content 를 다시 생성(승인 상태 유지, 메일은 보내지 않음)
  python -m scripts.ops_regenerate_participant_report ... --apply [--include-counselor]

메일 차단: 생성 함수 끝의 메일 예약(enqueue_report_email)·클래스 서사 예약을 호출 동안 no-op 으로 바꾼다.
발송은 결과를 사람이 확인한 뒤 별도 경로(승인/재발송)로 한다.
"""
from __future__ import annotations

import argparse
import sys
import uuid
from contextlib import contextmanager
from typing import Callable, Iterator, Sequence

from sqlalchemy import func, select
from sqlalchemy.orm import Session as DBSession

from app.models.eeg_feature import EEGFeatureWindow
from app.models.record import Report
from app.models.session import SessionParticipant


def mask_email(addr: str | None) -> str:
    if not addr or "@" not in addr:
        return "(없음)"
    local, _, domain = addr.partition("@")
    return f"{local[:2]}{'*' * max(len(local) - 2, 1)}@{domain}"


@contextmanager
def mail_blocked(blocked: list[str]) -> Iterator[None]:
    """리포트 생성 중 메일·서사 Celery 예약을 막는다(호출 기록만 남김)."""
    from app.services import report_email_service
    from app.tasks import report_task

    saved_enqueue = report_email_service.enqueue_report_email
    saved_narr = report_task._maybe_enqueue_class_narrative
    report_email_service.enqueue_report_email = lambda report_id: blocked.append(f"email:{report_id}")
    report_task._maybe_enqueue_class_narrative = lambda report, session: blocked.append(f"narrative:{report.id}")
    try:
        yield
    finally:
        report_email_service.enqueue_report_email = saved_enqueue
        report_task._maybe_enqueue_class_narrative = saved_narr


def describe(db: DBSession, sid: uuid.UUID, pid: uuid.UUID, out: Callable[[str], None]) -> Report:
    from app.services.report_service import fill_member_report_email

    part = db.get(SessionParticipant, pid)
    if part is None or part.session_id != sid:
        raise SystemExit(f"참가자 {pid} 가 회차 {sid} 소속이 아니다")
    report = db.scalar(select(Report).where(Report.session_id == sid, Report.participant_id == pid, Report.type == "client"))
    if report is None:
        raise SystemExit(f"참가자 {pid} 의 client 리포트 행이 없다 — 이 스크립트는 새로 만들지 않는다")
    n_win = db.scalar(select(func.count()).select_from(EEGFeatureWindow).where(
        EEGFeatureWindow.session_id == sid, EEGFeatureWindow.participant_id == pid)) or 0
    # 주소 해석만 하고 DB 에 쓰지 않는다(fill_member_report_email 은 report_email 을 채우므로 되돌린다)
    before = part.report_email
    addr = fill_member_report_email(part, db)
    part.report_email = before
    db.expire(part, ["report_email"])
    out(f"[{pid}] report={report.id} status={report.status} generation={report.generation_status} "
        f"included={part.report_included} 수신주소={mask_email(addr)} report_email_sent_at={part.report_email_sent_at} "
        f"측정창={n_win}")
    if part.report_email_sent_at is None and report.status == "completed":
        out("   ⚠ 승인 완료 + 미발송 — 스크립트는 메일을 막지만, 일반 경로로 재생성하면 즉시 발송될 수 있다")
    return report


def run(db: DBSession, sid: uuid.UUID, pids: Sequence[uuid.UUID], *, apply: bool, include_counselor: bool = False,
        out: Callable[[str], None] = print) -> dict:
    reports = [describe(db, sid, pid, out) for pid in pids]
    counselors: list[Report] = []
    if include_counselor:
        counselors = list(db.scalars(select(Report).where(
            Report.session_id == sid, Report.type == "counselor")))  # 운영 12/9: 상담사 리포트는 participant_id 가 채워져 있어 NULL 조건이면 0건
        out(f"상담사용(회차 집계) 리포트 {len(counselors)}건 포함: " + ", ".join(f"{r.id}({r.status})" for r in counselors))
    if not apply:
        out("→ 드라이런: 변경 없음. --apply 로 실행(메일은 어떤 경우에도 보내지 않음)")
        return {"applied": False, "targets": [str(r.id) for r in reports + counselors]}

    from app.tasks.report_task import generate_report_inline

    blocked: list[str] = []
    done: list[dict] = []
    with mail_blocked(blocked):
        for r in reports + counselors:
            res = generate_report_inline(str(r.id), db)
            db.refresh(r)
            done.append({"report": str(r.id), "status": r.status, "generation": r.generation_status,
                         "error": r.generation_error, "returned": res is not None})
            out(f"  재생성 {r.id}: status={r.status} generation={r.generation_status} error={r.generation_error}")
    out(f"차단된 자동 발송·서사 예약 {len(blocked)}건: {blocked}")
    return {"applied": True, "done": done, "blocked": blocked}


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--session", required=True)
    p.add_argument("--participant", action="append", required=True, help="실제 참가자 id(여러 번 지정 가능)")
    p.add_argument("--apply", action="store_true")
    p.add_argument("--include-counselor", action="store_true", help="회차 상담사용(집계) 리포트도 재생성")
    a = p.parse_args(argv)
    from app.core.database import SessionLocal
    db = SessionLocal()
    try:
        run(db, uuid.UUID(a.session), [uuid.UUID(x) for x in a.participant], apply=a.apply,
            include_counselor=a.include_counselor)
    finally:
        db.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
