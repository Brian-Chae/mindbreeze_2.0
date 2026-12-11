"""RMSSD 공식 표시명 단일 상수 — v1/v2 스키마·문장·빌더·책자가 같은 이름을 쓰는지 점검(DB 불필요)."""

import pytest

from app.core.report_terms import RMSSD_NAME, RMSSD_TOPIC, strip_official_terms
from app.schemas import member_report as s1
from app.schemas import member_report_v2 as s2
from app.services import member_report_book as book
from app.services import member_report_builder as b1
from app.services import member_report_v2_wording as w2
from app.services import member_report_wording as w1

OLD = "심장 리듬의 여유"


def test_공식_표시명과_조사():
    assert RMSSD_NAME == "심장의 불규칙성(RMSSD)"
    assert RMSSD_TOPIC == RMSSD_NAME + " 지표는"


def test_v1_표시명이_상수를_쓴다():
    assert b1._TITLES["rmssd"][0] == RMSSD_NAME
    assert RMSSD_NAME in b1._EYEBROW["rmssd"]
    assert b1._SHORT_UNIT_LABEL["rmssd"] == RMSSD_NAME
    assert w1._SHORT_LABEL["rmssd"] == RMSSD_NAME
    assert w1._OTHER_LABEL["rmssd"] == RMSSD_NAME
    assert book._SERIES_NAME["rmssd"] == RMSSD_NAME
    assert dict(s1._BODY_ORDER)["rmssd"] == RMSSD_NAME


def test_v2_표시명이_상수를_쓴다():
    assert w2.TITLE["rmssd"] == RMSSD_NAME
    assert w2.quiet_item_pct("rmssd", 10.0)["title"] == RMSSD_NAME
    assert dict(s2._BODY_ORDER)["rmssd"] == RMSSD_NAME
    assert RMSSD_NAME in w2.METHOD_FOOTNOTE
    assert OLD not in w2.METHOD_FOOTNOTE


def test_v2_문장_조사():
    assert w2.change_sentence("rmssd", "pct", "down", pct=-22.3) == f"{RMSSD_NAME} 지표가 22.3% 줄었어요."
    assert w2.change_sentence("rmssd", "pct", "stable") == f"{RMSSD_TOPIC} 처음과 마지막이 비슷했어요."


def test_SDNN_표시명과_섞이지_않는다():
    item = w2.quiet_item_pct("sdnn", 5.0)
    assert "RMSSD" not in item["title"] + item["body"]
    assert item["title"].startswith(OLD)  # SDNN 쪽 이름은 이번 변경 대상 아님
    assert "SDNN" in w2.METHOD_FOOTNOTE


def test_약어_금지_예외는_공식_표시명에_한정():
    assert "RMSSD" not in strip_official_terms(f"{RMSSD_NAME}가 10% 줄었어요.")
    assert "RMSSD" in strip_official_terms("RMSSD가 줄었어요.")
    assert "SDNN" in strip_official_terms(f"{RMSSD_NAME} SDNN")

def test_공식_명칭_밖의_불규칙은_여전히_차단한다():
    w2.clean_check({"title": RMSSD_NAME})
    with pytest.raises(ValueError, match="불규칙"):
        w2.clean_check({"title": RMSSD_NAME, "body": "불규칙 박동"})
