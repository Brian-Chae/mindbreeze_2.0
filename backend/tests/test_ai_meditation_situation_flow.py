"""fix-aim-situation-flow: 상황별 무거절·상황 유도 프롬프트와 plan.situation 계약."""

import uuid
from unittest.mock import patch

import pytest

from app.services import ai_meditation_prompts as prompts
from app.services import ai_meditation_service as svc
from tests.test_ai_meditation_338 import BASE, _flag_on  # noqa: F401
from tests.test_ai_meditation_339_context import _create, _member_consented


@pytest.mark.parametrize("live", [True, False])
def test_글_음성_프롬프트에_무거절과_상황_유도_지시(live):
    system = prompts.build_chat_system(live=live)
    for must in ("거절하지 않는다", "운전", "걷", "대중교통", "업무", "누워"):
        assert must in system, must
    for must in ("다시 묻지 않는다", "체크리스트", "눈은 뜬", "잠들기", "60분"):
        assert must in system, must


def test_계획_프롬프트에_situation_허용값():
    assert '"situation"' in prompts.PLAN_SYSTEM
    for value in prompts.SITUATIONS:
        assert value in prompts.PLAN_SYSTEM, value


@pytest.mark.parametrize("value", ["sitting", "standing", "walking", "driving", "transit", "working", "lying", "unknown"])
def test_situation_허용값은_그대로(value):
    _, plan = svc.build_plan({"situation": value}, 5)
    assert plan["situation"] == value


@pytest.mark.parametrize("llm_out", [{}, {"situation": None}, {"situation": "flying"}, {"situation": ["driving"]}, {"situation": 3}])
def test_situation_누락_이상값은_unknown(llm_out):
    _, plan = svc.build_plan(llm_out, 5)
    assert plan["situation"] == "unknown"


def test_plan_API_는_situation_을_저장하고_응답_형태는_유지(client):
    from app.core.database import SessionLocal
    from app.models.ai_meditation import AiMeditationSession

    m = _member_consented(client, "aimsit-plan@test.com")
    sid = _create(client, m["h"], {"mode": "text"}).json()["id"]
    request = "운전하는데 30분 정도 할 수 있는 명상 하고 싶어"
    with patch.object(svc, "_generate_text", return_value="좋아요, 눈은 뜬 채로 할 수 있게 해 볼까요?"):
        said = client.post(f"{BASE}/sessions/{sid}/messages", json={"text": request}, headers=m["h"]).json()
    assert said["action"] == "start_meditation"  # 거절 없이 생성 전환
    with patch.object(svc, "generate_json", return_value={"situation": "driving", "minutes": 10}), patch(
        "app.tasks.ai_meditation_task.generate_ai_meditation.apply_async"
    ):
        res = client.post(f"{BASE}/sessions/{sid}/plan", json={}, headers=m["h"])
    assert res.status_code == 200, res.text
    assert set(res.json()["plan"]) == {"minutes", "title", "requested_minutes"}  # SDD-345 선택 필드(60분 이하면 null)
    assert res.json()["plan"]["requested_minutes"] is None
    with SessionLocal() as db:
        row = db.get(AiMeditationSession, uuid.UUID(sid))
        assert row.plan["situation"] == "driving"
