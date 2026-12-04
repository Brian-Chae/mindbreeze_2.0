"""SDD-339 루프2 — FE·BE 공용 동의 판정 표(consent-cases.json) 전 케이스 + 죽은 약속 0. ID: QA339T-NN."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from tests.test_ai_meditation_338 import BASE, _flag_on  # noqa: F401
from tests.test_ai_meditation_339_context import OFFER, _create, _member_consented, _say

_SPEC_DIR = Path(__file__).resolve().parents[2] / "specs" / "sdd-339-ai-meditation-v2"
# 공용표 + 차등 확장표(consent-cases-extra.json) 모두 읽는다 — FE 차등 테스트와 같은 입력.
_TABLES = [json.loads((_SPEC_DIR / n).read_text(encoding="utf-8")) for n in ("consent-cases.json", "consent-cases-extra.json")]
_TABLE = _TABLES[0]
_CONSENT = [(c["text"], c["expect"] == "consent") for t in _TABLES for c in t["consent_cases"]]
_OFFERS = [(c["text"], bool(c["expect"])) for t in _TABLES for c in t["offer_cases"]]


@pytest.mark.parametrize("text,expected", _CONSENT)
def test_QA339T_01_공용_동의_표_전_케이스(text, expected):
    assert svc.is_consent_to_pending_offer(text) is expected, text


@pytest.mark.parametrize("text,expected", _OFFERS)
def test_QA339T_02_공용_제안_문장_판정(text, expected):
    assert svc._looks_like_offer(text) is expected, text


def _setup_offer(client, email):
    m = _member_consented(client, email)
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    for n in range(2):
        _say(client, m["h"], sid, f"이야기 {n}", "아 그랬구나.")
    return m, sid


def test_QA339T_03_제안_아닌_질문엔_offer_플래그_없고_응해도_전환_안함(client):
    m, sid = _setup_offer(client, "aim339t-q@test.com")
    out, _ = _say(client, m["h"], sid, "피곤해요", "아이고. 그 일 때문에 많이 피곤했어요?")
    assert out["suggest_meditation"] is False
    r = _say(client, m["h"], sid, "응", "그랬구나. 푹 쉬어야겠어요.")[0]
    assert r["action"] is None and r["suggest_meditation"] is False


@pytest.mark.parametrize("text", ["네?", "응?", "어?", "지금?", "바로?"])
def test_QA339T_04_되묻기는_동의가_아님(client, text):
    m, sid = _setup_offer(client, f"aim339t-re{abs(hash(text)) % 9999}@test.com")
    _say(client, m["h"], sid, "피곤해요", f"그렇죠. {OFFER}")
    out, _ = _say(client, m["h"], sid, text, "네, 간단한 명상이에요. 괜찮을까요?")
    assert out["action"] is None


@pytest.mark.parametrize("text", ["응 시작해 줘", "그래 한번 해보자", "네 명상 해볼게요"])
def test_QA339T_05_동의는_LLM_없이_전환_액션(client, text):
    m, sid = _setup_offer(client, f"aim339t-ok{abs(hash(text)) % 9999}@test.com")
    _say(client, m["h"], sid, "피곤해요", f"그렇죠. {OFFER}")
    with patch.object(svc, "_generate_text", side_effect=AssertionError("LLM 호출 금지")):
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": text}, headers=m["h"]).json()
    assert r["action"] == "start_meditation" and r["reply"] == prompts.TRANSITION_LINE


@pytest.mark.parametrize(
    "reply",
    ["좋아요, 지금 이야기로 명상을 만들어 볼게요", "네, 명상을 만들어 볼게요. 잠시만요", "좋아요 지금 명상 만들게요", "이제 명상을 시작할게요"],
)
def test_QA339T_06_글_LLM이_전환_약속만_하면_죽은_약속_차단(client, reply):
    m, sid = _setup_offer(client, f"aim339t-dead{abs(hash(reply)) % 9999}@test.com")
    out, _ = _say(client, m["h"], sid, "그냥 그래요", reply)
    assert out["action"] is None
    assert "만들어 볼게" not in out["reply"] and "만들게요" not in out["reply"] and "시작할게요" not in out["reply"]


def test_QA339T_07_세션_ID는_로그에_해시_접두사로만(client, caplog):
    import logging

    m, sid = _setup_offer(client, "aim339t-log@test.com")
    _say(client, m["h"], sid, "피곤해요", f"그렇죠. {OFFER}")
    with caplog.at_level(logging.INFO), patch.object(svc, "_generate_text", side_effect=AssertionError):
        client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "응"}, headers=m["h"])
    # 테스트 클라이언트(httpx) 자체 로그는 제외 — 앱 로그만 본다.
    app_logs = " ".join(r.getMessage() for r in caplog.records if r.name.startswith("app."))
    assert "전환 동의 수락" in app_logs
    assert sid not in app_logs and svc.log_id(sid) in app_logs and len(svc.log_id(sid)) == 8


# ── 루프2 대화 톤: 제안은 이야기가 마무리되는 신호가 있을 때만 ──────────


def test_QA339T_08_마무리_신호_판정():
    assert svc.wrap_signal(["오늘 회사에서 발표가 있었는데 너무 긴장해서 망친 것 같아요", "사람들이 나만 쳐다보는 것 같았어요 계속 신경 쓰이네요"]) is False
    assert svc.wrap_signal(["그냥 그래요", "네"]) is True            # 짧은 답 연속
    assert svc.wrap_signal(["일이 정말 많았어요 오늘", "아 좀 쉬고 싶어요"]) is True  # 쉬고 싶다는 표현
    assert svc.wrap_signal(["어깨가 뻐근해요"]) is True              # 몸 피로 표현
    assert svc.wrap_signal([]) is False


def test_QA339T_09_긴_이야기가_이어지면_3턴이어도_제안_안함_신호_있으면_허용():
    long_t = "오늘 회사에서 중요한 발표가 있었는데 생각보다 잘 안 풀려서 계속 마음에 남아요"
    base = [{"role": "meta", "context_line": "x", "opening_line": "y"}]
    tr = base + [{"role": "user", "text": long_t}, {"role": "ai", "text": "a"}, {"role": "user", "text": long_t}, {"role": "ai", "text": "b"}]
    assert svc.offer_state(tr, long_t)["allowed"] is False
    assert svc.offer_state(tr, "그러고 나니 좀 지치네요")["allowed"] is True
    # 8번 넘게 들었으면 신호 없이도 허용(기존 유도 규칙)
    many = base + sum(([{"role": "user", "text": long_t}, {"role": "ai", "text": "a"}] for _ in range(7)), [])
    assert svc.offer_state(many, long_t)["allowed"] is True


def test_QA339T_10_프롬프트_톤_규칙():
    sysmsg = prompts.build_chat_system("안녕", "금요일 저녁 7시 · 서울 · 맑음", live=False)
    for must in ("되풀이·요약하지 않는다", "~군요", "빈 공감 금지", "알맹이", "마무리되는 신호", "가벼운 한마디", "지어내지", "시/도 이름"):
        assert must in sysmsg, must
    assert "강남구" not in sysmsg


def test_QA339T_11_거절_뒤_회원이_분명히_시작을_청하면_되묻지_않고_전환(client):
    m, sid = _setup_offer(client, "aim339t-late@test.com")
    _say(client, m["h"], sid, "피곤해요", f"그렇죠. {OFFER}")
    _say(client, m["h"], sid, "아니 더 얘기할래", "그래요, 편하게 말해요.")  # 제안은 거절 — 직전 AI 턴은 제안이 아님
    assert svc.explicit_start_after_offer([{"role": "ai", "text": "x", "offer": True}], "그래, 한번 해볼래. 마음이 복잡해서")
    for bad in ("그래 한번 해볼래?", "아니 해볼래 말래", "해볼래 근데 먼저 얘기부터", "오늘 피곤해요"):
        assert not svc.explicit_start_after_offer([{"role": "ai", "text": "x", "offer": True}], bad), bad
    assert not svc.explicit_start_after_offer([{"role": "ai", "text": "x"}], "그래, 한번 해볼래")  # 권한 적이 없으면 아님
    with patch.object(svc, "_generate_text", side_effect=AssertionError("LLM 호출 금지")):
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "그래, 한번 해볼래. 마음이 복잡해서"}, headers=m["h"]).json()
    assert r["action"] == "start_meditation" and r["reply"] == prompts.TRANSITION_LINE


def test_QA339T_L3b_제안_문장은_NUDGE_중_하나를_그대로_말하도록_프롬프트에_지시():
    system = prompts.build_chat_system()
    for line in prompts.NUDGE_LINES:
        assert line in system, line
        assert svc._looks_like_offer(line), line
