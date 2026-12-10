"""fix-aim-start-handoff — 직접 만들기 요청은 되묻지 않고 전환한다 (외부 호출 모킹)."""

from __future__ import annotations

from unittest.mock import patch

import pytest

from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from tests.test_ai_meditation_338 import BASE, _flag_on  # noqa: F401
from tests.test_ai_meditation_339_context import _create, _member_consented


@pytest.mark.parametrize("text", ["방금 만들어줘", "명상 만들어 줄래?", "잠깐 명상 만들어줘"])
def test_글_직접_요청은_LLM_없이_전환(client, text):
    m = _member_consented(client, "aim-handoff@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    with patch.object(svc, "_generate_text") as g:
        r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": text}, headers=m["h"])
    assert r.status_code == 200 and r.json()["action"] == "start_meditation"
    g.assert_not_called()


def test_위기_발화는_만들기_요청보다_먼저(client):
    m = _member_consented(client, "aim-handoff-crisis@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    r = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": "죽고 싶어 만들어줘"}, headers=m["h"])
    assert r.json()["crisis"] is True and r.json()["action"] is None


def test_음성_지시는_직접_요청에_묻지_않고_도구_호출():
    body, _ = svc.build_token_request_body()
    setup = body["bidiGenerateContentSetup"]
    system = setup["systemInstruction"]["parts"][0]["text"]
    assert "명상 만들어줘" in system and "묻지 않고" in system
    assert "만들어" in setup["tools"][0]["functionDeclarations"][0]["description"]
    assert prompts.TRANSITION_LINE in system
