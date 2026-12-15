"""SDD-328 B3·B6 — v2 빌더(합성 입력), 책 PDF, 정책(금지어·전문용어·AI 0·v1 불변) 테스트."""

import json
import random
import re
import statistics as st
import subprocess
from pathlib import Path

import pytest

from app.core.report_terms import strip_official_terms
from app.schemas.member_report_v2 import MemberReportV2, expected_book_pages_v2
from app.services import member_report_v2_book as book
from app.services import member_report_v2_core as core
from app.services.member_report_v2_builder import ReportInputs, assemble_member_report_v2, rebase

ROOT = Path(__file__).resolve().parents[2]
SERVICES = ROOT / "backend" / "app" / "services"
KEYS = ["motion", "heart_rate", "rmssd", "sdnn", "lf_hf", "focus", "relaxation", "emotional_balance"]
JARGON = ["RMSSD", "SDNN", "HRV", "LF/HF", "PRV", "심박수"]
FOOTNOTE_FIELDS = {"footnote", "source_note"}


def person(n, seed, hr0=75.0, miss=(), base_rmssd=30.0):
    rnd = random.Random(seed)
    p = {k: {} for k in KEYS}
    for i in range(n):
        if i in miss:
            continue
        p["motion"][i] = 0.09 - 0.05 * i / n + rnd.random() * 0.01
        p["heart_rate"][i] = hr0 - 15 * i / n + rnd.random()
        p["rmssd"][i] = base_rmssd + rnd.random() * 5
        p["sdnn"][i] = 40 + rnd.random() * 5
        p["lf_hf"][i] = 1.2 + rnd.random() * 0.3
        p["focus"][i] = 40 + rnd.random() * 3
        p["relaxation"][i] = 48 + 14 * i / n + rnd.random()
        p["emotional_balance"][i] = 50 + rnd.random() * 3
    return p


def inputs(n=66, group=12, miss=(), worn=True, person_=None, others=None):
    return ReportInputs(
        program="몸돌봄", program_label="몸돌봄 2회차", member_code="S-TEST-01", session_date="2026-11-11",
        start_clock="19:00", issued_on="2026-11-17",
        person=person_ if person_ is not None else person(n, 1, miss=miss),
        others=others if others is not None else [person(n - (g % 4), 100 + g, 68 + g % 8) for g in range(group)],
        worn=worn)


def walk(node, path=()):
    if isinstance(node, dict):
        for k, v in node.items():
            yield from walk(v, path + (k,))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from walk(v, path + (str(i),))
    elif isinstance(node, str):
        yield path, node


@pytest.fixture(scope="module")
def full():
    return assemble_member_report_v2(inputs(miss=(10, 11)))


def test_계약을_통과하고_구간_정보가_없다(full):
    MemberReportV2.model_validate(full)
    s = json.dumps(full, ensure_ascii=False)
    assert full["schema_version"] == "member_report.v2"
    assert "segments" not in s and "my_segments" not in s and "stable5" not in s
    assert full["meta"]["first_window"] == {"start": 3, "end": 7}
    assert full["meta"]["last_window"] == {"start": 62, "end": 66}
    assert full["opinion"]["narrative"]["source"] == "rule"


def test_독립검산_처음_마지막_절대변화(full):
    p = person(66, 1, miss=(10, 11))
    first = st.median(p["heart_rate"][i] for i in range(2, 7))
    last = st.median(p["heart_rate"][i] for i in range(61, 66))
    hr = full["metrics"]["heart_rate"]["body"]
    assert hr["first"] == pytest.approx(round(first, 1), abs=1e-6)
    assert hr["last"] == pytest.approx(round(last, 1), abs=1e-6)
    assert hr["change"]["delta"] == pytest.approx(round(round(last, 1) - round(first, 1), 1), abs=1e-6)
    before = round(st.median(p["rmssd"][i] for i in range(2, 7)), 1)
    after = round(st.median(p["rmssd"][i] for i in range(61, 66)), 1)
    rmssd = full["metrics"]["rmssd"]["body"]
    assert (rmssd["first"], rmssd["last"]) == (before, after)
    assert rmssd["change"]["delta"] == round(after - before, 1)
    assert f"{before:.1f}ms → {after:.1f}ms" in rmssd["conclusion"]


def test_독립검산_그룹_평균_SD_n_본인제외():
    inp = inputs(group=12)
    r = assemble_member_report_v2(inp)
    series = r["metrics"]["heart_rate"]["body"]["series"]
    gb = series["group_band"]
    assert r["meta"]["group_n"] == 12  # 본인 제외
    for i in range(66):
        vals = [o["heart_rate"][i] for o in inp.others if i in o["heart_rate"]]
        if i < 2:
            assert gb["mean"][i] is None
            continue
        assert gb["n"][i] == len(vals)
        if len(vals) >= 10:
            assert gb["mean"][i] == pytest.approx(st.fmean(vals), abs=1e-3)
            assert gb["sd"][i] == pytest.approx(st.pstdev(vals), abs=1e-3)
        else:
            assert gb["mean"][i] is None and gb["sd"][i] is None


def test_RMSSD_그룹은_참여자_절대_ms를_집계한다():
    inp = inputs(group=12)
    r = assemble_member_report_v2(inp)
    gb = r["metrics"]["rmssd"]["body"]["series"]["group_band"]
    i = 30
    vals = [o["rmssd"][i] for o in inp.others if i in o["rmssd"]]
    assert gb["mean"][i] == pytest.approx(st.fmean(vals), abs=1e-3)


def test_그룹_10명_미만이면_그룹_숨김():
    r = assemble_member_report_v2(inputs(group=9))
    for k in ("motion", "heart_rate", "rmssd", "focus"):
        b = r["metrics"][k]["body"]
        assert b["group"] is None and b["series"]["group_band"] is None and b["group_hidden_reason"] == "min_n"
    assert r["meta"]["group_n"] == 9


def test_RMSSD_처음_5분에_유효값이_없으면_전후_비교를_생성하지_않는다():
    p = person(66, 1)
    for i in range(2, 7):
        p["rmssd"][i] = 0.0
    r = assemble_member_report_v2(inputs(person_=p))
    sec = r["metrics"]["rmssd"]
    assert sec["state"] == "missing" and sec["missing_reason"] == "poor_signal" and sec["body"] is None
    assert r["metrics"]["heart_rate"]["state"] == "ok"


def test_LFHF는_흐름만_절대값_그룹비교_없음(full):
    b = full["metrics"]["lf_hf"]["body"]
    assert b["group"] is None and b["series"]["group_band"] is None
    assert b["series"]["values"] is None and b["series"]["norm"] and b["series"]["value_transform"] == "log1p"
    assert b["change"]["kind"] == "flow"


def test_편안한5분과_시기문구(full):
    q = full["quiet5"]
    assert q is not None and q["start_min"] >= 3
    assert "찾았어요" in q["title"] and "확인해 주세요" in q["note"]
    assert q["when_label"] in ("수업 초반에", "수업 중간에", "수업이 끝나갈 무렵")


def test_결측을_0으로_채우지_않는다(full):
    vals = full["metrics"]["heart_rate"]["body"]["series"]["values"]
    assert vals[10] is None and vals[11] is None and vals[0] is None and vals[1] is None
    assert vals[12] is not None


def test_짧은_측정은_전후비교없이_평균만():
    r = assemble_member_report_v2(inputs(n=8, group=0, others=[], person_=person(8, 2)))
    assert r["meta"]["short_measure"] is True
    assert r["meta"]["first_window"] is None and r["hero"]["pairs"] == [] and r["quiet5"] is None
    b = r["metrics"]["heart_rate"]["body"]
    assert b["change"] is None and b["overall_mean"] is not None
    MemberReportV2.model_validate(r)


def test_미착용은_결측_8쪽_축약():
    r = assemble_member_report_v2(inputs(worn=False, person_={}, others=[]))
    assert r["meta"]["band_status"] == "not_worn"
    assert all(s["missing_reason"] == "band_not_worn" for s in r["metrics"].values())
    m = expected_book_pages_v2(MemberReportV2.model_validate(r))
    assert m.total == 8
    assert r["journey"] is None and r["quiet5"] is None


def test_늦게_입장해도_본인_시작_기준으로_재정렬():
    p = person(40, 5)
    shifted = {k: {i + 10: v for i, v in ms.items()} for k, ms in p.items()}
    assert rebase(shifted, 10) == p


def test_금지어_불규칙_큰글씨_전문용어_0(full):
    s = json.dumps(full, ensure_ascii=False)
    for w in ["점수", "등급", "스트레스", "우울", "진단합니다", "위험", "불규칙", "덕분에", "때문에"]:
        assert w not in strip_official_terms(s), w
    for path, text in walk(full):
        if path[-1] in FOOTNOTE_FIELDS:
            continue
        for w in JARGON:
            assert w not in strip_official_terms(text), (path, w)  # 약어 예외는 공식 표시명에 한정
    assert "정상 범위" not in s


def test_종합점수_없고_문의문구_존재(full):
    s = json.dumps(full, ensure_ascii=False)
    assert "종합점수" not in s
    assert "문의: 담당 클래스 코치" in full["method"]["contact_body"] and full["back"]["contact"] == "문의: 담당 클래스 코치"


def test_같은_입력은_같은_출력_결정적():
    a = assemble_member_report_v2(inputs(miss=(10,)))
    b = assemble_member_report_v2(inputs(miss=(10,)))
    assert a == b


def test_v2_모듈은_AI를_부르지_않는다():
    pat = re.compile(r"gemini|openai|anthropic|\bllm\b|ai_text|build_ai_prompt|requests|httpx", re.I)
    for f in SERVICES.glob("member_report_v2_*.py"):
        text = f.read_text(encoding="utf-8")
        # 주석·문서 문자열의 '없음' 표기는 허용하고 import·호출만 본다.
        code = "\n".join(ln for ln in text.splitlines() if ln.strip().startswith(("import ", "from ")) or "(" in ln)
        hits = [m.group(0) for m in pat.finditer(code)]
        assert not hits, (f.name, hits)


def test_v1_모듈은_수정되지_않았다():
    approved = {
        # SDD-350: v1 리포트에도 움직임 미측정 안내를 표시한다.
        "backend/app/services/member_report_builder.py": "680bad2f92bf7ee6c15c3687065240eab487df61",
        # 리포트 용어 변경 승인분.
        "backend/app/services/member_report_wording.py": "8c5be9cd07c4bdc55491a2932ad06349ef33a15a",
        "backend/app/schemas/member_report.py": "dadd71505d036a00db8fb8a265835f46ba628cac",
        # 그래프 스무딩 PR #380 승인분 + 측정 길이별 강도(fix-report-smooth-by-duration: relax_peaks_for_minutes 호출만 교체)
        "backend/app/services/member_report_svg.py": "4c5f264cdee81db83bcfda45b00f826eca9b7cc4",
        # SDD-350: 움직임 결측 안내 및 고요 구간 후보 제외.
        "backend/app/services/member_report_metrics.py": "be827a65cea38024c976ef7677c68d7fa66446ff",
        # 나머지는 SDD-329(b1415cf6)의 blob 해시.
        "backend/app/services/member_report_narrative.py": "897bf69d9cc636f8dd22471a9eb7b31b3548dc37",
        "backend/app/services/member_report_group.py": "592937dfe8afc66d765f04e8d9ffabbed24c2ee9",
        "backend/app/services/member_report_aperiodic.py": "5d15d41f9579f30c97ed93dce9b8269ff9599f8d",
    }
    for path, expected in approved.items():
        assert subprocess.check_output(["git", "hash-object", path], cwd=ROOT, text=True).strip() == expected, path


# ── 책 PDF ───────────────────────────────────────────────────────
def _pages(pdf: bytes) -> list[str]:
    import io

    try:
        from pypdf import PdfReader
    except ImportError:  # pragma: no cover
        pytest.skip("pypdf 없음")
    rd = PdfReader(io.BytesIO(pdf))
    return [(pg.extract_text() or "") for pg in rd.pages]


def test_책_PDF_쪽수와_목차가_계약과_일치하고_빈쪽_없음(full):
    pdf = book.render_member_report_book_v2(full)
    assert pdf[:4] == b"%PDF"
    pages = _pages(pdf)
    exp = expected_book_pages_v2(MemberReportV2.model_validate(full))
    assert len(pages) == exp.total == 17  # 원시 뇌파가 없어 1/f 쪽 생략
    assert all(len(t.strip()) > 20 for t in pages)
    text = "\n".join(pages)
    for w in ["점수", "등급", "스트레스", "우울", "진단합니다", "위험", "불규칙"]:
        assert w not in strip_official_terms(text), w
    assert "문의: 담당 클래스 코치" in text


def test_책_분기_입구는_v2_dict를_v2_렌더러로_보낸다(full):
    from app.services.member_report_book import render_member_report_book

    pages = _pages(render_member_report_book(full))
    assert len(pages) == 17


def test_책_HTML에는_안착_회색과_평균점선_클래스가_있다(full):
    html = book.build_book_html_v2(full)
    assert 'data-settle="true"' in html and "stroke-dasharray" in html and "book_v2" not in html
    assert "report.invalid/fonts" in html and "http://" not in html.replace("http://www.w3.org/2000/svg", "")


def test_미착용_PDF_8쪽():
    r = assemble_member_report_v2(inputs(worn=False, person_={}, others=[]))
    assert len(_pages(book.render_member_report_book_v2(r))) == 8



# ── SDD-329 D 그룹 기록(미측정 회원) v2 반영 ─────────────────────────
def _group_story_dict(n_charts: int = 1) -> dict:
    charts = [dict(key="heart_rate", title="그룹이 1분 동안 뛴 횟수 · 가운데 값", unit_label="회/분",
                   minutes=list(range(10)), values=[70.0 - i for i in range(10)], axis_min=55.0, axis_max=75.0)
              ][:n_charts]
    return dict(label="그룹 기록", title="그룹 기록으로 돌아보는 수업",
                paragraphs=["이 쪽은 회원님의 측정 기록이 아니라, 이번 수업에 함께한 그룹의 기록이에요."],
                n_people=12 if charts else None, charts=charts,
                chart_hidden_reason=None if charts else "min_n",
                chart_note="그룹 가운데 값만 보여 줘요." if charts else None)


def test_미측정_v2에_group_story가_책과_목차에_반영된다():
    from dataclasses import replace

    inp = replace(inputs(worn=False, person_={}, others=[]), group_story=_group_story_dict())
    r = assemble_member_report_v2(inp)
    model = MemberReportV2.model_validate(r)
    assert model.group_story is not None
    chart = model.group_story.charts[0]
    assert (chart.axis_min, chart.axis_max, chart.axis_ticks) == (40, 140, [40, 60, 80, 100, 120, 140])
    m = expected_book_pages_v2(model)
    assert m.total == 9 and any(p.key == "group_story" for p in m.pages)
    assert any(t.label == "그룹 기록으로 돌아보는 수업" for t in m.toc)
    assert len(_pages(book.render_member_report_book_v2(r))) == 9


def test_미측정_v2_group_story_인원부족이면_서사만():
    from dataclasses import replace

    inp = replace(inputs(worn=False, person_={}, others=[]), group_story=_group_story_dict(0))
    r = assemble_member_report_v2(inp)
    assert r["group_story"]["charts"] == [] and r["group_story"]["chart_hidden_reason"] == "min_n"
    assert len(_pages(book.render_member_report_book_v2(r))) == 9


def test_측정자_v2에는_group_story가_붙지_않는다():
    from dataclasses import replace

    inp = replace(inputs(), group_story=_group_story_dict())
    r = assemble_member_report_v2(inp)
    assert r.get("group_story") is None


def test_rmssd_10초_그래프만_추가하고_분_단위_리포트를_보존한다():
    from dataclasses import replace
    from types import SimpleNamespace

    from app.services.member_report_v2_builder import _rmssd_display_windows

    # 시간당 원본의 순서·중복 초와 PPG 결측을 그대로 재현한다.
    def row(sec, rmssd):
        return SimpleNamespace(device_timestamp_ms=sec * 1000, rmssd=rmssd, algorithm_version="test")

    samples = [
        row(119, 45), row(120, 50), row(120, 70), row(129, 80), row(130, 72),
        row(140, 90), row(141, None), row(142, None), row(659, 100), row(660, 900),
    ]
    fine_points = _rmssd_display_windows(samples, start_sec=0, n=11)
    assert fine_points == {12: 70, 13: 72, 65: 100}

    inp = inputs(n=11, group=11)
    expected = assemble_member_report_v2(inp)
    isolated_group = [{12: 55} for _ in range(10)] + [{}]
    assert assemble_member_report_v2(replace(inp, rmssd_fine=(fine_points, isolated_group))) == expected
    fine_group = [{12: 55, 13: 55, 14: 55, 15: 55} for _ in range(9)] + [{12: 65, 14: 65, 15: 65}, {}]
    actual = assemble_member_report_v2(replace(inp, rmssd_fine=(fine_points, fine_group)))
    section = actual["metrics"]["rmssd"]["body"]["series"]
    fine = section.pop("series_fine")
    assert fine["step_seconds"] == 10
    assert len(fine["values"]) == 66
    assert fine["values"][:12] == [None] * 12
    assert fine["values"][12] is not None and fine["values"][14] is None
    assert fine["values"][-1] is not None
    assert fine["group_band"]["n"][12:14] == [10, 9]
    assert fine["group_band"]["mean"][12] is not None
    assert fine["group_band"]["sd"][12] is not None
    assert fine["group_band"]["mean"][13] is None
    assert fine["group_band"]["sd"][13] is None
    assert json.dumps(actual, ensure_ascii=False) == json.dumps(expected, ensure_ascii=False)
    from app.schemas.member_report_v2 import SeriesV2
    from app.services.member_report_v2_svg import time_series_svg_v2

    fine_series = SeriesV2.model_validate({**section, "series_fine": fine})
    stored = fine_series.model_dump_json()
    svg = time_series_svg_v2(fine_series, 1, "19:00")
    assert 'stroke="#67556f"' in svg and 'fill="#bcb1c5"' in svg
    assert fine_series.model_dump_json() == stored
    short = inputs(n=10, group=11)
    short_report = assemble_member_report_v2(replace(short, rmssd_fine=(fine_points, fine_group)))
    short_body = short_report["metrics"]["rmssd"]["body"]
    assert short_body["change"] is None
    assert short_body["series"]["series_fine"]["values"][12:14] == [70, 72]
    assert len(short_body["series"]["series_fine"]["values"]) == 60



def test_신규_고정_축과_절대_ms(full):
    assert full["chart_scale_version"] == "fixed_v1"
    expected = {
        "motion": (0, 0.5), "heart_rate": (40, 140), "rmssd": (0, 200),
        "focus": (0, 100), "relaxation": (0, 100), "emotional_balance": (0, 100),
    }
    for key, axis in expected.items():
        body = full["metrics"][key]["body"]
        series, dist = body["series"], body["group"]["distribution"]
        assert (series["axis_min"], series["axis_max"]) == axis
        assert (dist["lo"], dist["hi"]) == axis
        assert series["axis_ticks"] == dist["axis_ticks"]
    assert full["metrics"]["focus"]["body"]["series"]["axis_ticks"] == [0, 25, 50, 75, 100]
    rmssd = full["metrics"]["rmssd"]["body"]
    assert rmssd["series"]["axis_unit"] == rmssd["change"]["unit"] == "ms"
    assert rmssd["change"]["kind"] == "abs" and "%" not in rmssd["conclusion"]
    assert all(item["value_text"].endswith("ms") for item in full["quiet5"]["items"][1:])
    assert "이마 맥파 기반 측정값, 참고치" in full["method"]["footnote"]


def test_고정_분포의_범위_밖_집계와_상한_포함():
    p = person(15, 1)
    p["rmssd"].update({i: 200 if i % 2 == 0 else 201 for i in range(2, 15)})
    others = [person(15, i, base_rmssd=230) for i in range(10)]
    r = assemble_member_report_v2(inputs(person_=p, others=others))
    dist = r["metrics"]["rmssd"]["body"]["group"]["distribution"]
    assert dist["outside"] == {"my_below": 0, "my_above": 6, "group_below": 0, "group_above": 130}
    assert dist["my_bars"][-1] > 0 and sum(dist["my_bars"][:-1]) == 0
    assert dist["mean_group"] > 200


@pytest.mark.parametrize(("after", "direction", "conclusion"), [
    (2.0, "up", "수업 뒤로 갈수록 자율 신경 균형 흐름이 위로 올라갔어요."),
    (0.5, "down", "수업 뒤로 갈수록 자율 신경 균형 흐름이 아래로 내려갔어요."),
    (1.0, "stable", "자율 신경 균형 흐름은 처음과 마지막이 비슷했어요."),
])
def test_자율_신경_균형_결론은_방향만_표시한다(after, direction, conclusion):
    n = 66
    mine = person(n, 1)
    mine["lf_hf"] = {i: 1.0 if i < n - 5 else after for i in range(n)}
    report = assemble_member_report_v2(inputs(n=n, person_=mine))
    metric = report["metrics"]["lf_hf"]["body"]
    assert metric["change"]["direction"] == direction
    assert report["metrics"]["lf_hf"]["title"] == "자율 신경 균형"
    assert metric["eyebrow"] == "몸의 변화 / 자율 신경 균형"
    assert metric["change"]["label"] == "자율 신경 균형"
    assert "느린 변화와 빠른 변화의 비율" in metric["interpret"]
    pages = expected_book_pages_v2(MemberReportV2.model_validate(report)).pages
    assert next(page.title for page in pages if page.key == "lf_hf") == "자율 신경 균형"
    assert metric["conclusion"] == conclusion
    assert "LF/HF" in metric["footnote"]
    assert conclusion in book.build_book_html_v2(report)


def test_움직임이_첫_분에만_있으면_미측정_안내와_고요_구간_생략():
    p = person(60, 1)
    p["motion"] = {0: 0.0}
    report = assemble_member_report_v2(inputs(person_=p, group=0))
    assert report["quiet5"] is None
    assert report["metrics"]["motion"]["state"] == "missing"
    assert "움직임 미측정 구간이 있어요." in report["hero"]["note"]


def test_움직임이_내내_0이면_미측정_안내_없이_고요_구간_선택():
    p = person(60, 1)
    p["motion"] = dict.fromkeys(range(60), 0.0)
    report = assemble_member_report_v2(inputs(person_=p, group=0))
    assert report["quiet5"] is not None
    assert report["metrics"]["motion"]["body"]["series"]["values"][2:] == [0.0] * 58
    assert "미측정" not in report["hero"]["note"]
