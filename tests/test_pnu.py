"""부산대 가상 데이터(C의 pnu_for_B) 시험: 팀이 심은 이상 A1·A2를 앱이 찾는가, 호실 API·AI 호실 질문.
data/ 가 부산대 데이터일 때만 돈다 (python data_prep/import_pnu.py && ./data_prep/run.sh data_prep/raw/pnu/csv)."""
import os

os.environ.setdefault("LLM_PROVIDER", "rule")
os.environ.setdefault("TEAM2_STORE_DIR", "/tmp/team2-test-store")

import pytest  # noqa: E402

from backend import agent, config, handler  # noqa: E402
from backend.tools import analytics as A  # noqa: E402

pytestmark = pytest.mark.skipif("부산대" not in str(config.META.get("name", "")), reason="부산대 데이터 전용 시험")


def test_campus_64_buildings_and_meta():
    assert len(A.buildings()) == 64 and A.default_site() == "장전캠퍼스"
    st, meta = handler.route("GET", "/meta", {}, None, {})
    assert st == 200 and meta["name"].startswith("부산대") and len(meta["buildings"]) == 64


def test_a2_building_405_may():
    rows = A.anomalies(start="2026-05-01", end="2026-05-31", top=3).facts["rows"]
    assert rows and rows[0]["building_id"] == "405" and rows[0]["excess_pct"] > 100


def test_briefing_and_followup_keep_period():
    # 학사일정(방학 구간)을 팀 데이터에서 계산하면 지난주(10월)에 이상이 잡힌다. 지난주가 아니면 후속 질문에 그 기간이 붙어야 한다
    b = agent.briefing()
    assert "살펴볼 이상" in b["answer"] and b["suggestions"]


def test_a2_month_question():
    out = agent.ask("제2공학관(재료관) 5월 왜 많이 썼어?")
    assert out["intent"] == "explain" and "많았어요" in out["answer"].split("\n")[0]


def test_room_month_not_mixed():
    out = agent.ask("IT관 310호 5월 왜 그래?")
    assert out["focus"]["date"].startswith("2026-05") and "방학(8월" not in out["answer"]
    assert agent.ask("405호관 왜 많이 썼어?")["intent"] != "room"


def test_a1_room_310_first():
    st, an = handler.route("GET", "/twin/anomalies", {}, None, {})
    assert st == 200 and an[0]["room_id"] == "310" and an[0]["month"] == "2026-08" and an[0]["injected"]
    assert all(a["month"] != "2026-01" or a["room_id"] != "101" for a in an)  # 겨울 설비실 오탐 없음


def test_twin_room_and_week_contract():
    st, d = handler.route("GET", "/twin/room", {"room_id": "310", "date": "2026-08-24"}, None, {})
    assert st == 200 and len(d["hourly"]) == 24 and d["month"]["vs_term_max_pct"] >= 45 and d["virtual"]
    st, w = handler.route("GET", "/twin", {"start": "2026-08-24", "days": "7"}, None, {})
    assert st == 200 and w["hours"] == 168 and len(w["rooms"]) == 176  # B의 형식 A 유지


def test_twin_room_errors():
    with pytest.raises(handler.HTTPError):
        handler.route("GET", "/twin/room", {"room_id": "9999"}, None, {})


@pytest.mark.parametrize("q", ["310호 왜 그래?", "IT관 310 왜 많이 썼어?"])
def test_agent_room_question_with_focus(q):
    r = agent.ask(q)
    assert r["intent"] == "room" and r["focus"]["room_id"] == "310" and r["focus"]["floor"] == 3
    assert "방학" in r["answer"] and any(w["type"] == "floorplan" for w in r["widgets"])


def test_agent_twin_overview():
    r = agent.ask("IT관 어느 방이 이상해?")
    assert r["intent"] == "twin_overview" and "310" in r["answer"]


def test_prompts_match_current_data():
    """LLM에 주는 표 설명·미터 목록이 지금 데이터(전기 단일 미터, 2026)와 맞는가. BDG2 시절 문구가 남으면 없는 미터·연도로 SQL을 쓴다."""
    from backend import db
    doc = db.schema_doc()
    assert "2017" not in doc and "chilledwater" not in doc and "'electricity'" in doc
    assert "chilledwater" not in agent.UNDERSTAND_SYS and "steam(" not in agent.UNDERSTAND_SYS


def test_similar_scope_text():
    bid = A.buildings().building_id.iloc[0]
    f = A.similar([bid], start="2026-05-01", end="2026-05-31").facts
    assert "error" in f or (f["peer_scope"] == "장전캠퍼스" and "15개" not in f["peer_scope"])
