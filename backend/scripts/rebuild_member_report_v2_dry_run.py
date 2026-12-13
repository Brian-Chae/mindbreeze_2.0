"""dev 시험용 회원 v2 리포트 3건을 읽기 전용으로 다시 계산한다.

backend에서 DATABASE_URL을 프로세스 환경에 주입한 뒤
python -m scripts.rebuild_member_report_v2_dry_run [--preview-json /안전한/경로.json]
으로 실행한다. 미리보기 파일에는 시험 데이터의 그래프 값과 가상 메타만 담는다.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import uuid
from dataclasses import replace
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.models.record import Report
from app.services import member_report_v2_builder as builder

CASES = {
    10: uuid.UUID("ac69aeb1-1394-4ae7-a156-c8a1a9e66c08"),
    30: uuid.UUID("e01e81b4-3bd7-4fc9-9406-bacb3e1d6bea"),
    60: uuid.UUID("6ed91d6c-ad47-4a7d-a992-78a5486ed3c6"),
}


class DryRunError(RuntimeError):
    """드라이런의 사전 조건을 충족하지 못했다."""


def rebuild_preview(db: Session, report_id: uuid.UUID, minutes: int) -> dict:
    connection = db.connection()
    connection.exec_driver_sql("SET TRANSACTION READ ONLY")
    if connection.exec_driver_sql("SHOW transaction_read_only").scalar_one() != "on":
        raise DryRunError("읽기 전용 트랜잭션 확인 실패")

    target = db.execute(select(Report.session_id, Report.participant_id).where(
        Report.id == report_id,
        Report.type == "client",
        Report.participant_id.is_not(None),
        Report.content["member_report"]["schema_version"].as_string() == "member_report.v2",
    )).one_or_none()
    if target is None:
        raise DryRunError("대상 회원 리포트 확인 실패")

    # 시험 3건에는 원시 EEG가 없다. 미리보기는 DB에 보관된 창만 재사용한다.
    inputs = builder.load_member_report_v2_inputs(
        db, target.session_id, target.participant_id, raw_reader=lambda _key: None,
    )
    label = f"{minutes}분 시험 수업"
    return builder.assemble_member_report_v2(replace(
        inputs, program=label, program_label=label, member_code=f"QA-{minutes}",
        session_date="2026-01-01", start_clock="12:00", issued_on="2026-01-01",
    ))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview-json", type=Path, help="재생성 미리보기를 담을 새 파일")
    args = parser.parse_args()

    # SQL·파라미터 및 빌더 내부 로그가 출력에 노출되지 않도록 한다.
    logging.disable(logging.CRITICAL)
    try:
        url = make_url(os.environ["DATABASE_URL"])
        if url.get_backend_name() != "postgresql":
            raise DryRunError("PostgreSQL 읽기 전용 연결 필요")
        engine = create_engine(
            url.set(drivername="postgresql+psycopg2"),
            hide_parameters=True,
            connect_args={"options": "-c default_transaction_read_only=on"},
        )
    except Exception as exc:
        print(f"연결 준비 실패 ({type(exc).__name__})")
        return 1

    previews = {}
    try:
        for minutes, report_id in CASES.items():
            try:
                # Session 종료 시 매 입력의 열린 트랜잭션을 롤백한다.
                with Session(engine, autoflush=False) as db:
                    preview = rebuild_preview(db, report_id, minutes)
                previews[str(minutes)] = preview
                print(json.dumps({
                    "requested_minutes": minutes,
                    "measured_minutes": preview["meta"]["last_minute"],
                    "valid_minutes": preview["meta"]["valid_minutes"],
                    "transaction_read_only": True,
                    "chart_scale_version": preview.get("chart_scale_version"),
                }, ensure_ascii=False))
            except Exception as exc:
                print(f"{minutes}분 드라이런 실패 ({type(exc).__name__})")
    finally:
        engine.dispose()

    if len(previews) != len(CASES):
        return 1
    if args.preview_json:
        try:
            payload = json.dumps(previews, ensure_ascii=False, allow_nan=False)
            fd = os.open(args.preview_json, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as output:
                output.write(payload)
        except (OSError, ValueError) as exc:
            print(f"미리보기 파일 생성 실패 ({type(exc).__name__})")
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
