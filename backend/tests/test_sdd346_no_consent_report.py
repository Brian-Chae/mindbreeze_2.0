"""SDD-346 — 뇌파 미동의 회원 리포트: 미동의 고지 + 그룹 기록 해석(v2)."""
from __future__ import annotations

import re

from app.schemas.member_report_v2 import MemberReportV2
from app.services import member_report_v2_builder as v2
from tests.sdd237_helpers import build_class_world
from tests.test_member_report_builder import _fill, _no_side_effects, db  # noqa: F401


def _world(db, measured: int, consent):
    world = build_class_world(db, members=measured + 1, duration_min=64)
    for i, p in enumerate(world["participants"][1:]):
        _fill(db, world, p, 60, seed=i)
    me = world["participants"][0]
    me.eeg_collection_consented = consent
    db.flush()
    return world


def _text(o) -> str:
    if isinstance(o, str):
        return o
    if isinstance(o, dict):
        return " ".join(_text(v) for v in o.values())
    if isinstance(o, list):
        return " ".join(_text(v) for v in o)
    return ""


def test_V16_미동의_그룹10명_이상이면_고지와_그룹_그래프(db):
    world = _world(db, 10, consent=False)
    out = v2.build_member_report_v2(db, world["session"].id, world["participants"][0].id)
    MemberReportV2.model_validate(out)
    g = out["group_story"]
    assert out["meta"]["band_status"] == "not_worn"
    assert g["reason"] == "no_consent"
    assert "동의하지 않" in g["paragraphs"][0] and "개인 측정 기록이 없" in g["paragraphs"][0]
    assert g["charts"] and g["chart_hidden_reason"] is None
    assert out["meta"]["device_text"] == "뇌파 측정 미동의"
    # 개인 값·ID 없이 그룹 집계와 측정값에 의존하지 않는 고정 눈금만 노출한다.
    expected_ticks = {
        "heart_rate": [40, 60, 80, 100, 120, 140],
        "relaxation": [0, 25, 50, 75, 100],
        "focus": [0, 25, 50, 75, 100],
    }
    for chart in g["charts"]:
        assert set(chart) == {"key", "title", "unit_label", "minutes", "values", "axis_min", "axis_max", "axis_ticks"}
        assert chart["axis_ticks"] == expected_ticks[chart["key"]]
        assert chart["axis_min"] == chart["axis_ticks"][0]
        assert chart["axis_max"] == chart["axis_ticks"][-1]
    assert not re.search(r"종합\s*점수|등급", _text(out))


def test_V17_미동의_그룹10명_미만이면_고지와_서사만(db):
    world = _world(db, 4, consent=False)
    out = v2.build_member_report_v2(db, world["session"].id, world["participants"][0].id)
    g = out["group_story"]
    assert g["reason"] == "no_consent"
    assert g["charts"] == [] and g["chart_hidden_reason"] == "min_n" and g["n_people"] is None
    assert "동의하지 않" in g["paragraphs"][0]
    assert not re.search(r"\d+\s*회", " ".join(g["paragraphs"]))


def test_V18_동의_상태가_None이면_미동의_고지_없음(db):
    world = _world(db, 4, consent=None)
    out = v2.build_member_report_v2(db, world["session"].id, world["participants"][0].id)
    g = out["group_story"]
    assert g.get("reason") is None and "동의하지 않" not in " ".join(g["paragraphs"])
    assert out["meta"]["device_text"] == "LINK BAND 미착용"


def test_V19_측정자는_group_story_없음(db):
    world = _world(db, 3, consent=False)
    out = v2.build_member_report_v2(db, world["session"].id, world["participants"][1].id)
    assert out["meta"]["band_status"] == "worn" and out.get("group_story") is None
