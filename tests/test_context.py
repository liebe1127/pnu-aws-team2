"""/ask context(화면에서 보고 있는 건물): 질문에 대상이 없을 때만 그 건물로 해석하고, 모든 화면이 같은 경로를 탄다."""
import os

os.environ.setdefault("LLM_PROVIDER", "rule")
os.environ.setdefault("TEAM2_STORE_DIR", "/tmp/team2-test-store")

import pytest  # noqa: E402

from backend import agent, config, handler  # noqa: E402

pytestmark = pytest.mark.skipif("부산대" not in str(config.META.get("name", "")), reason="부산대 데이터 전용 시험")
IT = {"building_code": "102"}


@pytest.mark.parametrize("q,want", [
    ("9층에서 가장 많이 쓰는 방?", "102"),
    ("310호 왜 그래?", "102"),            # 호실 번호를 건물 310(같은 번호)으로 보지 않는다
    ("어느 방이 이상해?", "102"),
    ("제2공학관(재료관) 왜 많이 썼어?", None),  # 질문이 건물을 직접 말하면 질문 우선
    ("캠퍼스 전체 지난주 Top 5", None),
    ("지난주 이상한 건물 있어?", None),
])
def test_screen_target(q, want):
    t = agent.screen_target(IT, q)
    assert (t and t["building_id"]) == want or (t is None and want is None)


def test_unknown_or_bad_context_ignored():
    assert agent.screen_target({"building_code": "999"}, "왜 많이 썼어?") is None
    assert handler.screen_context("102") is None and handler.screen_context({"building_code": ""}) is None
    assert handler.screen_context({"building_code": " 102 ", "x": 1}) == {"building_code": "102"}


def test_it_context_routes_to_room_tools():
    r = agent.ask("9층에서 가장 많이 쓰는 방?", [], None, context=IT)
    assert r["intent"] == "room_ranking"
    u = next(t for t in r["trace"] if t["step"] == "understand")
    assert u["input"] == "9층에서 가장 많이 쓰는 방?" and "화면 대상=102" in u["output_summary"]
    # 같은 질문을 context 없이 보내면 IT관으로 좁히지 않는다
    assert "화면 대상" not in next(t for t in agent.ask("9층에서 가장 많이 쓰는 방?")["trace"] if t["step"] == "understand")["output_summary"]


def test_route_passes_context_and_skips_precomputed(monkeypatch):
    seen = {}

    def fake(q, hist, site, context=None):
        seen["ctx"] = context
        return {"answer": "live", "intent": "room_ranking", "widgets": [], "trace": []}

    monkeypatch.setattr(agent, "ask", fake)
    monkeypatch.setattr(handler, "_precomputed_file", lambda key: {"answer": "saved"})
    # 발표 질문이 아닌 질문 + 화면 맥락 → 실시간(맥락 반영)
    b = handler.route("POST", "/ask", {}, {"question": "IT관 8층에서 가장 많이 쓰는 방은?", "userId": "u1", "context": IT}, {})[1]
    assert b["answer"] == "live" and seen["ctx"] == IT
    # 발표 질문(profile.demo_questions)은 화면 맥락이 있어도 검증된 미리 답
    b = handler.route("POST", "/ask", {}, {"question": "IT관 어느 방이 이상해?", "userId": "u1", "context": IT}, {})[1]
    assert b["answer"] == "saved" and b.get("precomputed")
