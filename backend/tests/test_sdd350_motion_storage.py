"""SDD-350 — ACC만 40초 후 누락된 엔진 결과를 실제 저장 경로로 재생한다."""
from uuid import uuid4

from sqlalchemy import select

from app.core.database import get_db
from app.main import app
from app.models.eeg_feature import EEGFeatureWindow
from app.models.live_state import CaptureStream
from app.models.user import User
from app.schemas.session_live_ingest import METRIC_UNITS
from tests.sdd237_helpers import START, auth_for, build_class_world, start_ms
from tests.test_fix_live_v2_feature_fields import _env
from tests.test_fix_relax_tna_ingest import _mv


def test_처음_40초만_움직임이_있으면_나머지_창은_DB_NULL(client):
    fixture_db = app.dependency_overrides[get_db]()
    db = next(fixture_db)
    try:
        world = build_class_world(db, members=1, duration_min=5)
        session, participant = world["session"], world["participants"][0]
        stream_id = uuid4()
        db.add(CaptureStream(id=stream_id, session_id=session.id, participant_id=participant.id,
                             owner_actor_id=participant.user_id, generation=1, opened_at=START,
                             device_profile="d1", algorithm_version="a1", model_version="m1"))
        db.commit()
        base_ms = start_ms(session)
        windows = []
        measured = [0.0] * 20 + [0.25] * 20
        for second in range(300):
            motion = (_mv(measured[second], METRIC_UNITS["motion"]) if second < len(measured)
                      else {**_mv(None, METRIC_UNITS["motion"], "invalid"), "reason": "no_acc_data"})
            env = _env({"motion": motion, "focus_raw": _mv(0.5), "bpm": _mv(70.0, METRIC_UNITS["bpm"])})
            windows.append({**env, "session_id": str(session.id), "participant_id": str(participant.id),
                            "stream_id": str(stream_id), "sequence": str(second + 1),
                            "window_start_us": str(second * 1_000_000),
                            "window_end_us": str((second + 1) * 1_000_000),
                            "observed_at_ms": base_ms + (second + 1) * 1000})

        response = client.post(
            f"/api/v1/sessions/{session.id}/features/batch",
            headers=auth_for(db.get(User, participant.user_id)),
            json={"participant_id": str(participant.id), "windows": windows},
        )
        assert response.status_code == 200, response.text
        assert response.json()["counts"] == {"accepted": 300, "duplicate": 0, "rejected": 0}
        rows = db.execute(select(EEGFeatureWindow.motion, EEGFeatureWindow.focus_index, EEGFeatureWindow.heart_rate)
                          .where(EEGFeatureWindow.participant_id == participant.id)
                          .order_by(EEGFeatureWindow.window_index)).all()
        assert [row.motion for row in rows] == measured + [None] * 260
        assert all(row.focus_index == 0.5 and row.heart_rate == 70.0 for row in rows)
    finally:
        fixture_db.close()
