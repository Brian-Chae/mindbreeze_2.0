"""회원 v2 PDF 차트의 고정축과 이전 발행본 출력 회귀."""

from hashlib import sha256
from json import loads
from pathlib import Path
from xml.etree import ElementTree as ET

from app.schemas.member_report_v2 import DistributionV2, GroupStoryChartV2, SeriesV2
from app.services import report_chart_curve as curve
from app.services.member_report_v2_svg import distribution_svg_v2, time_series_svg_v2


NS = {"svg": "http://www.w3.org/2000/svg"}


def test_고정축_눈금과_연속_초과_표식():
    series = SeriesV2(
        minutes=list(range(1, 10)),
        values=[None, None, 111, 134, 100, -1, None, -2, 50],
        axis_min=0, axis_max=100, axis_unit="지표",
        axis_ticks=[0, 25, 50, 75, 100],
        group_band={
            "mean": [None, None, 90, 90, 91, 60, None, 8, 10],
            "sd": [None, None, 9, 11, 11, 10, None, 11, 11],
            "n": [0, 0, 10, 10, 10, 10, 0, 10, 10],
        },
    )
    xml = ET.fromstring(time_series_svg_v2(series, 1, "09:00"))
    labels = xml.findall(".//svg:text[@text-anchor='end']", NS)
    assert [label.text for label in labels] == ["0", "25", "50", "75", "100"]
    marks = xml.findall(".//*[@data-overflow]")
    assert [(m.attrib["data-overflow"], m.attrib["data-direction"]) for m in marks] == [
        ("개인선", "above"), ("개인선", "below"), ("개인선", "below"),
        ("그룹 띠", "above"), ("그룹 띠", "below"),
    ]
    assert "표시 범위 밖 5구간" in "".join(xml.itertext())


def test_분포_평균과_띠를_끝에_제한하고_범위_밖_분수를_표시():
    dist = DistributionV2(
        lo=0, hi=200, axis_ticks=[0, 50, 100, 150, 200], mean_me=250,
        mean_group=4, sd_group=12, n_people=10, n_person_minutes=50,
        my_minutes=5, density=[0, 1, 0], my_bars=[0.25, 0],
        outside={"my_below": 0, "my_above": 2, "group_below": 1, "group_above": 0},
    )
    xml = ET.fromstring(distribution_svg_v2(dist, 1, "ms"))
    assert "나 0/2분 (0.0%/40.0%) · 그룹 1/0분 (2.0%/0.0%)" in "".join(xml.itertext())
    marks = xml.findall(".//*[@data-overflow]")
    assert {(m.attrib["data-overflow"], m.attrib["data-direction"]) for m in marks} == {
        ("개인 평균", "above"), ("그룹 띠", "below"),
    }
    assert xml.find(".//svg:line[@stroke-width='2']", NS).attrib["x1"] == "586.00"
    assert xml.find(".//*[@data-sd-band]").attrib["x"] == "46.00"


def _fine_series():
    return SeriesV2(
        minutes=[1, 2, 3, 4], values=[None, None, 21, 29], axis_min=-1, axis_max=60, axis_unit="%",
        series_fine={
            "values": [None] * 12 + [11, 26, 18, 25, 43, 54, 60, 11, 13, 51, 55, 61],
            "step_seconds": 10, "axis_min": -1, "axis_max": 65,
        },
    )


def test_저장본_세부_곡선과_눈금_SVG_골든():
    svg = time_series_svg_v2(_fine_series(), 1, "09:00")
    assert sha256(svg.encode()).hexdigest() == "9f41e9078aea94e33b70d7869269a3ade11e39b4dba11adfa51e30a4161fad1f"


def test_이전_발행본_PDF_책_HTML_골든():
    from app.services.member_report_v2_book import build_book_html_v2

    fixture = Path(__file__).parent / "fixtures" / "member_report_v2" / "legacy-bodycare.json"
    html = build_book_html_v2(loads(fixture.read_text(encoding="utf-8")))
    assert sha256(html.encode()).hexdigest() == "d544aa9fb8741ce797bfd98143518fb6df9ae1fd562365579d63e876ebc843d8"


def test_신규_세부_차트_최대_아홉_점_이동평균(monkeypatch):
    calls = []
    actual = curve.smooth_fine_series

    def record(values, step, window):
        calls.append(window)
        return actual(values, step, window)

    monkeypatch.setattr("app.services.member_report_v2_svg.smooth_fine_series", record)
    series = _fine_series().model_copy(update={"axis_ticks": [-1, 20, 40, 65]})
    time_series_svg_v2(series, 1, "09:00", fixed_scale=True)
    assert calls == [90]


def test_미측정_그룹_PDF_고정축과_구형_폴백():
    from app.services.member_report_book import _group_chart_svg
    from app.services.member_report_v2_book import _group_chart_svg_v2

    legacy = GroupStoryChartV2(
        key="focus", title="집중도", unit_label="지표", minutes=[0, 1, 2],
        values=[72, 108, 90], axis_min=0, axis_max=100,
    )
    assert _group_chart_svg_v2(legacy) == _group_chart_svg(legacy)
    fixed = legacy.model_copy(update={"axis_ticks": [0, 25, 50, 75, 100]})
    xml = ET.fromstring(_group_chart_svg_v2(fixed))
    assert len(xml.findall(".//*[@data-overflow='그룹 중앙값']", NS)) == 1
    assert "1분" in "".join(xml.itertext()) and "0분" not in "".join(xml.itertext())
    assert [item.text for item in xml.findall(".//svg:text[@text-anchor='end']", NS)] == [
        "0", "25", "50", "75", "100",
    ]


def test_40초만_움직임을_수신한_회원의_PDF_안내():
    from io import BytesIO
    from types import SimpleNamespace

    from pypdf import PdfReader

    from app.services.member_report_book import render_book_pdf
    from app.services.member_report_metrics import person_minutes_from_windows
    from app.services.member_report_v2_builder import ReportInputs, assemble_member_report_v2

    windows = (
        SimpleNamespace(rel_sec=sec, motion=0.0 if sec < 40 else None, heart_rate=70.0, focus_index=65.0)
        for sec in range(20 * 60)
    )
    person = person_minutes_from_windows(windows)
    assert person["motion"] == {0: 0.0}
    report = assemble_member_report_v2(ReportInputs(
        program="명상", program_label="명상 1회", member_code="B1-1", session_date="2026-12-15",
        start_clock="09:00", issued_on="2026-12-15", person=person, others=[],
    ))
    assert report["quiet5"] is None
    pdf = PdfReader(BytesIO(render_book_pdf({"member_report": report})))
    text = " ".join(" ".join(page.extract_text() for page in pdf.pages).split())
    assert "움직임 미측정" in text


def test_움직임_미측정_전후_정상_0은_PDF에서_분리된_점():
    series = SeriesV2(
        minutes=[1, 2, 3, 4, 5], values=[0.0, None, None, None, 0.0],
        axis_min=0, axis_max=0.5, axis_unit="가속도 크기",
    )
    chart = ET.fromstring(time_series_svg_v2(series, 3, "09:00"))
    assert chart.findall("svg:path", NS) == []
    dots = chart.findall("svg:circle", NS)
    assert [(dot.attrib["cx"], dot.attrib["cy"]) for dot in dots] == [
        ("46.00", "200.00"), ("586.00", "200.00"),
    ]
