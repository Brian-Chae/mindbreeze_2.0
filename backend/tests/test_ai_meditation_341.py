"""SDD-341 — AI 명상 대화 자연스러움·길이/주제 도출·말로 시작 테스트 (외부 호출 전부 모킹). ID: QA341-NN."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from tests.test_ai_meditation_338 import BASE, _flag_on  # noqa: F401  (autouse fixture 재사용)
from tests.test_ai_meditation_339_context import OFFER, _create, _member_consented, _say

_SPEC = Path(__file__).resolve().parents[2] / "specs" / "sdd-341-ai-med-natural-talk" / "start-request-cases.json"
ASK_NOTE = "이번 턴 진행 안내: 이야기가 한숨 돌리는 지점이다"  # 도출 질문 턴에만 붙는 진행 안내
_CASES = [(c["text"], c["expect"] == "start") for c in json.loads(_SPEC.read_text(encoding="utf-8"))["cases"]]


@pytest.mark.parametrize("texts,expected", [
    (["오늘 5분만 쉬고 싶어요"], 5),
    (["10분 정도요"], 10),
    (["십분이면 좋겠어요"], 10),
    (["오분만 할래요"], 5),
    (["짧게 해 주세요"], 5),
    (["오늘은 길게 푹 쉬고 싶어요"], 10),
    (["15분은 길어요"], None),   # 5·10 이 아닌 길이는 정하지 않는다
    (["오늘 분위기가 좀 그래요"], None),
    (["피곤해요"], None),
    (["5분이요", "아니 10분으로 할래요"], 10),  # 나중에 말한 것이 우선
    (["10분이요", "그냥 얘기할래요"], 10),
    ([], None),
])
def test_QA341_01_길이_추출(texts, expected):
    assert svc.extract_minutes(texts) == expected


@pytest.mark.parametrize("text,expected", _CASES)
def test_QA341_02_직접_시작_공용표(text, expected):
    assert svc.is_direct_start_request(text) is expected, text


def test_QA341_03_직접_시작은_제안_없이도_전환(client):
    m = _member_consented(client, "aim341-direct@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    with patch.object(svc, "_generate_text") as g:
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "명상 시작해줘"}, headers=m["h"])
    assert r.status_code == 200
    body = r.json()
    assert body["action"] == "start_meditation" and body["reply"] == prompts.TRANSITION_LINE
    g.assert_not_called()  # LLM 없이 고정 문구로 전환


def test_QA341_04_위기_발화는_직접_시작보다_먼저_안전_종료(client):
    m = _member_consented(client, "aim341-crisis@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    with patch.object(svc, "_generate_text") as g:
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "죽고 싶어 명상 시작해줘"}, headers=m["h"])
    assert r.status_code == 200 and r.json()["crisis"] is True and r.json()["action"] is None
    g.assert_not_called()


def test_QA341_05_도출_질문_턴에_모델이_명상을_권해도_죽은_제안은_없다(client):
    m = _member_consented(client, "aim341-shape@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid, "오늘 회의가 많았어요", "회의가 줄줄이면 머리가 꽉 차죠.")
    _say(client, m["h"], sid, "네 네 개나요", "두 시간짜리면 끝나고 멍하더라고요.")
    out, g = _say(client, m["h"], sid, "이제 좀 쉬고 싶어요", f"그렇죠. {OFFER}")
    assert ASK_NOTE in g.call_args.args[0]  # 모델에게는 도출 질문을 시킨다
    # 그래도 모델이 제안을 말했다면 제안으로 승격돼 버튼과 문장이 함께 간다(제안 문장은 있는데 버튼이 없는 순간 없음)
    assert out["suggest_meditation"] is True and OFFER in out["reply"]


def test_QA341_06_도출_질문_흐름_전체(client):
    m = _member_consented(client, "aim341-flow@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid, "오늘 회의가 많았어요", "회의가 줄줄이면 머리가 꽉 차죠.")
    _say(client, m["h"], sid, "네 네 개나요", "두 시간짜리면 끝나고 멍하더라고요.")
    ask_reply = "그럼 몸이 풀리는 게 좋을까요, 머리가 비워지는 게 좋을까요? 짧게 5분이나 10분쯤은 어때요?"
    out3, g3 = _say(client, m["h"], sid, "이제 좀 쉬고 싶어요", ask_reply)
    assert ASK_NOTE in g3.call_args.args[0]
    assert out3["suggest_meditation"] is False and out3["action"] is None
    # 다음 답: 길이를 말했으니 바로 제안(그 길이 포함)
    out4, g4 = _say(client, m["h"], sid, "머리 비우고 싶어요 10분이요", "10분이면 충분하죠. 그럼 10분 정도로 명상 한번 해볼까요?")
    assert out4["suggest_meditation"] is True
    assert "그럼 10분 정도로 명상 한번 해볼까요?" in g4.call_args.args[0] or "10분" in g4.call_args.args[0]


def test_QA341_07_길이를_이미_말하면_도출_질문_생략(client):
    m = _member_consented(client, "aim341-minskip@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid, "오늘 회의가 많았어요", "회의가 줄줄이면 머리가 꽉 차죠.")
    _say(client, m["h"], sid, "네 네 개나요", "두 시간짜리면 끝나고 멍하더라고요.")
    out, g = _say(client, m["h"], sid, "5분만 쉬고 싶어요", "5분이면 딱이죠. 그럼 5분 정도로 명상 한번 해볼까요?")
    assert ASK_NOTE not in g.call_args.args[0]
    assert out["suggest_meditation"] is True


def test_QA341_08_질문_다음_턴은_질문_없이(client):
    m = _member_consented(client, "aim341-noq@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    out1, _ = _say(client, m["h"], sid, "오늘 회의가 많았어요", "오늘 몇 개나 있었어요?")
    assert "?" in out1["reply"]
    out2, g2 = _say(client, m["h"], sid, "네 개나 있었어요 하나는 두 시간", "두 시간짜리면 끝나고 멍하더라고요. 그 뒤엔 숨 돌릴 틈이 있었어요?")
    assert "질문하지 않는다" in g2.call_args.args[0]
    assert "?" not in out2["reply"] and "멍하더라고요" in out2["reply"]  # 서버가 질문 문장만 덜어냄
    # 질문 없는 턴 다음엔 다시 질문 가능
    out3, g3 = _say(client, m["h"], sid, "그냥 바로 이어졌어요", "그럼 점심은 챙겨 드셨어요?")
    assert "질문하지 않는다" not in g3.call_args.args[0] and "?" in out3["reply"]


def test_QA341_09_질문뿐인_답은_그대로_둔다(client):
    m = _member_consented(client, "aim341-onlyq@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid, "오늘 회의가 많았어요", "몇 개나 있었어요?")
    out, _ = _say(client, m["h"], sid, "네 개요", "그중에 제일 길었던 건 몇 시간이었어요?")
    assert out["reply"] == "그중에 제일 길었던 건 몇 시간이었어요?"  # 전부 질문이면 지우지 않는다(빈 답 방지)


def test_QA341_10_plan은_대화에서_말한_길이를_따름(client):
    m = _member_consented(client, "aim341-plan@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid, "오늘 10분쯤 쉬고 싶어요", "10분이면 좋죠.")
    llm = {"tags": ["쉬고 싶은 마음"], "line": "오늘 이야기로 만든 명상", "technique": "breath", "minutes": 5, "title": "쉬어 가는 시간"}
    with patch.object(svc, "generate_json", return_value=llm) as gj, patch("app.tasks.ai_meditation_task.generate_ai_meditation") as task:
        task.apply_async.return_value = None
        r = client.post(f"{BASE}/sessions/{sid}/plan", json={}, headers=m["h"])
    assert r.status_code == 200, r.text
    assert r.json()["plan"]["minutes"] == 10  # LLM 이 5 라고 해도 회원이 말한 길이가 우선
    assert "10" in gj.call_args.args[1]


def test_QA341_11_버튼으로_고른_길이가_대화보다_우선(client):
    m = _member_consented(client, "aim341-plan2@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid, "오늘 10분쯤 쉬고 싶어요", "10분이면 좋죠.")
    llm = {"tags": ["쉬고 싶은 마음"], "line": "x", "technique": "breath", "minutes": 10, "title": "t"}
    with patch.object(svc, "generate_json", return_value=llm), patch("app.tasks.ai_meditation_task.generate_ai_meditation") as task:
        task.apply_async.return_value = None
        r = client.post(f"{BASE}/sessions/{sid}/plan", json={"minutes": 5}, headers=m["h"])
    assert r.status_code == 200 and r.json()["plan"]["minutes"] == 5


def test_QA341_12_길이_포함_제안_문장은_모두_제안으로_판정():
    for tpl in prompts.NUDGE_LINES_WITH_MINUTES:
        for mm in (5, 10):
            line = tpl.format(m=mm)
            assert svc._looks_like_offer(line), line
            for bad in prompts.FORBIDDEN_WORDS:
                assert bad not in line
    assert "명상" not in prompts.SHAPE_ASK_EXAMPLE  # 도출 질문은 제안으로 오인되면 안 된다
    assert not svc._looks_like_offer(prompts.SHAPE_ASK_EXAMPLE)


def test_QA341_13_도출_질문이_이미_있으면_고정_안내를_또_붙이지_않는다(client):
    # dev 실측: 모델이 물음표 없이 '~궁금해요'로 길이까지 물었는데 보충 문장이 중복으로 붙었다.
    m = _member_consented(client, "aim341-dup@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid, "오늘 회의가 많았어요", "회의가 줄줄이면 머리가 꽉 차죠.")
    _say(client, m["h"], sid, "네 네 개나요", "두 시간짜리면 끝나고 멍하더라고요.")
    asked = "몸을 풀고 싶을지 머리를 비우고 싶을지 궁금해요. 짧게 5분이나 조금 길게 10분 중에 편한 쪽도 알려 주세요."
    out, _ = _say(client, m["h"], sid, "이제 좀 쉬고 싶어요", asked)
    assert out["reply"] == asked and prompts.SHAPE_ASK_EXAMPLE not in out["reply"]
    # 질문을 아예 빠뜨린 답이면 고정 안내를 보충한다
    sid2 = _create(client, m["h"], {"mode": "text"}).json()["id"]
    _say(client, m["h"], sid2, "오늘 회의가 많았어요", "회의가 줄줄이면 머리가 꽉 차죠.")
    _say(client, m["h"], sid2, "네 네 개나요", "두 시간짜리면 끝나고 멍하더라고요.")
    out2, _ = _say(client, m["h"], sid2, "이제 좀 쉬고 싶어요", "하루 종일 애쓰셨네요.")
    assert out2["reply"].endswith(prompts.SHAPE_ASK_EXAMPLE)
