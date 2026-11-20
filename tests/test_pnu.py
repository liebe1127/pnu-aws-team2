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
def test_briefing_map_rows_carry_period_question():
    # 지도에서 주의로 칠한 건물을 누르면 칠한 기간으로 묻는다(기간 없이 물으면 지난주로 조사돼 이상이 안 보인다)
    r = A.briefing()
    hint = r.facts["period_hint"]
    cm = next(w for w in r.widgets if w["type"] == "campus_map")
    marked = [d for d in cm["data"] if d["level"] in ("warn", "alert")]
    assert marked and all(d["q"] == f"{d['name']}{' ' + hint if hint else ''} 왜 많이 썼어?" for d in marked)
    assert all("q" not in d for d in cm["data"] if d["level"] == "normal")
@pytest.mark.parametrize("q,bid,start", [
    ("제2공학관(재료관) 5월 왜 많이 썼어?", "405", "2026-05-01"),
    ("제2법학관 왜 많이 썼어?", "608", None),  # '법학관'(609)이 이름에 들어 있어도 정확한 건물
    ("법학관 왜 많이 썼어?", "609", None),
    ("405 전기 왜 많이 썼어?", "405", None),
])
def test_fast_plan_building_why(q, bid, start):
    p = agent.fast_plan(q, [], None)
    assert p and p["intent"] == "explain" and p["calls"][0]["args"]["building_ids"] == [bid]
    assert p["calls"][0]["args"].get("start") == start
@pytest.mark.parametrize("q", ["공대 왜 많이 썼어?", "제2공학관(재료관) 5월이랑 6월 왜 많이 썼어?"])
def test_fast_plan_building_why_leaves_rest_to_llm(q):
    assert agent.fast_plan(q, [], None) is None
@pytest.mark.parametrize("q,ids", [
    ("제2법학관 비교해 줘", ["608"]),  # 이름 속 '법학관'(609)은 따로 잡지 않는다
    ("경암체육관 교수연구동 왜 많이 썼어?", ["705"]),
    ("제2법학관이랑 법학관 비교", ["608", "609"]),  # 따로 쓴 '법학관'은 잡는다
    ("효원산학협동관 산학협동관", ["506", "508"]),
])
def test_resolve_buildings_prefers_longer_name(q, ids):
    assert A.resolve_buildings(q) == ids


def test_campus_series_405_may_and_units():
    st, r = handler.route("GET", "/campus/series", {"unit": "month"}, None, {})
    assert st == 200 and len(r["periods"]) == 10 and len(r["pct"]) == 64
    i = [p["start"] for p in r["periods"]].index("2026-05-01")
    assert r["pct"]["405"][i] - r["baseline_pct"][i] > 80  # A2: 5월 405 가 캠퍼스 기준선보다 크게 튄다
    w = handler.route("GET", "/campus/series", {"unit": "week", "meter": "gas"}, None, {})[1]
    assert w["meter"] == "gas" and w["periods"][0]["start"] == "2026-01-01"
    with pytest.raises(handler.HTTPError):
        handler.route("GET", "/campus/series", {"unit": "year"}, None, {})
