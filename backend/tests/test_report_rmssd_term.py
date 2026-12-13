"""RMSSD 공식 표시명 단일 상수 — v1/v2 스키마·문장·빌더·책자가 같은 이름을 쓰는지 점검(DB 불필요)."""

import pytest

from app.core.report_terms import HRV_NAME, strip_official_terms
from app.schemas import member_report as s1
from app.schemas import member_report_v2 as s2
from app.services import member_report_book as book
from app.services import member_report_builder as b1
from app.services import member_report_v2_wording as w2
from app.services import member_report_wording as w1

OLD = "심장 리듬의 여유"


def test_공식_표시명과_조사():
    assert HRV_NAME['rmssd'] == "심박 변이도(RMSSD)"
    assert HRV_NAME['sdnn'] == "심박 변이도(SDNN)"


def test_v1_표시명이_상수를_쓴다():
    assert b1._TITLES["rmssd"][0] == HRV_NAME['rmssd']
    assert HRV_NAME['rmssd'] in b1._EYEBROW["rmssd"]
    assert b1._SHORT_UNIT_LABEL["rmssd"] == HRV_NAME['rmssd']
    assert w1._SHORT_LABEL["rmssd"] == HRV_NAME['rmssd']
    assert w1._OTHER_LABEL["rmssd"] == HRV_NAME['rmssd']
    assert book._SERIES_NAME["rmssd"] == HRV_NAME['rmssd']
    assert dict(s1._BODY_ORDER)["rmssd"] == HRV_NAME['rmssd']


def test_v2_표시명이_상수를_쓴다():
    assert w2.TITLE["rmssd"] == HRV_NAME['rmssd']
    item = w2.quiet_item_ms("rmssd", value=45.0, before=35.0)
    assert item["title"] == HRV_NAME['rmssd']
    assert item["value_text"] == "45.0ms"
    assert "SDNN" not in item["title"] + item["body"] + item["footnote"]
    assert dict(s2._BODY_ORDER)["rmssd"] == HRV_NAME['rmssd']
    assert HRV_NAME['rmssd'] in w2.METHOD_FOOTNOTE
    assert OLD not in w2.METHOD_FOOTNOTE


def test_v2_문장_조사():
    assert w2.change_sentence("rmssd", "pct", "down", pct=-22.3) == f"{HRV_NAME['rmssd']} 지표가 22.3% 줄었어요."
    assert w2.change_sentence("rmssd", "pct", "stable") == f"{HRV_NAME['rmssd']} 지표는 처음과 마지막이 비슷했어요."


def test_SDNN_표시명과_섞이지_않는다():
    item = w2.quiet_item_ms("sdnn", value=50.0, before=45.0)
    assert item["title"] == HRV_NAME['sdnn']
    assert item["value_text"] == "50.0ms"
    assert "RMSSD" not in item["title"] + item["body"] + item["footnote"]
    assert HRV_NAME['rmssd'] != HRV_NAME['sdnn']
    assert HRV_NAME['sdnn'] in w2.METHOD_FOOTNOTE and OLD not in item["title"]


def test_v1_SDNN_scale_표_요약이_상수를_쓴다():
    assert b1._REF_SCALES["sdnn"]["title"] == f"{HRV_NAME['sdnn']} ms"
    assert b1._REF_SCALES["rmssd"]["title"] == f"{HRV_NAME['rmssd']} ms"


def test_약어_금지_예외는_공식_표시명에_한정():
    assert "RMSSD" not in strip_official_terms(f"{HRV_NAME['rmssd']}가 10% 줄었어요.")
    assert "RMSSD" in strip_official_terms("RMSSD가 줄었어요.")
    assert "SDNN" in strip_official_terms(f"{HRV_NAME['rmssd']} SDNN")
    assert "SDNN" not in strip_official_terms(f"{HRV_NAME['sdnn']}가 10% 줄었어요.")
    assert "SDNN" in strip_official_terms("SDNN이 줄었어요.")


def test_불규칙은_여전히_차단한다():
    w2.clean_check({"title": HRV_NAME['rmssd']})
    with pytest.raises(ValueError, match="불규칙"):
        w2.clean_check({"title": HRV_NAME['rmssd'], "body": "불규칙 박동"})
