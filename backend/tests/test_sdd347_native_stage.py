"""SDD-347 — 네이티브 측정 단계 보고(원인 진단용). 구조화 로그만 남기고 DB 는 건드리지 않는다."""
import logging

import pytest

from tests.test_sdd244_ingest import ctx  # noqa: F401  (fixture 재사용)


def _post(c, body):
    return c["client"].post(f"/api/v1/sessions/{c['sid']}/native-stage", json=body)


@pytest.mark.parametrize("stage", ["start_attempt", "stream_confirmed", "first_packet", "no_first_packet", "gate_shown", "gate_connected", "gate_skipped", "retry_limit_reached", "manual_retry_shown", "manual_retry_clicked", "native_scan", "native_connected", "native_discovered", "native_notify_ok", "native_notify_failed", "native_notify_timeout", "native_discover_failed", "native_discover_timeout", "native_first_packet", "native_device_id_missing"])
def test_유효_단계는_200과_로그(ctx, stage, caplog):  # noqa: F811
    with caplog.at_level(logging.INFO):
        res = _post(ctx, {"participant_id": ctx["pid"], "stage": stage, "platform": "ios"})
    assert res.status_code == 200, res.text
    assert res.json() == {"recorded": True}
    line = [r.getMessage() for r in caplog.records if "native_stage" in r.getMessage()]
    assert line and stage in line[-1] and "ios" in line[-1]


def test_알_수_없는_단계는_422(ctx):  # noqa: F811
    assert _post(ctx, {"participant_id": ctx["pid"], "stage": "hack", "platform": "ios"}).status_code == 422


def test_개인정보_필드는_거부(ctx):  # noqa: F811
    res = _post(ctx, {"participant_id": ctx["pid"], "stage": "first_packet", "platform": "ios", "device_serial": "ABC123"})
    assert res.status_code == 422


def test_다른_참가자_id는_거부(ctx):  # noqa: F811
    res = _post(ctx, {"participant_id": "00000000-0000-4000-8000-000000000000", "stage": "first_packet", "platform": "ios"})
    assert res.status_code in (401, 403, 404)
