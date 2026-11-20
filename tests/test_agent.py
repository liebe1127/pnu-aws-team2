"""규칙 모드(LLM 없음) 회귀 시험: python -m pytest -q  (data/ 생성 후)"""
import os

os.environ.setdefault("LLM_PROVIDER", "rule")
os.environ.setdefault("TEAM2_STORE_DIR", "/tmp/team2-test-store")

import pytest  # noqa: E402

from backend import config as _cfg  # noqa: E402

# 이 파일의 기대값(Stewart, Bull, Fox …)은 BDG2 데이터 기준 — 다른 데이터(부산대 가상)면 tests/test_pnu.py 가 대신 확인
pytestmark = pytest.mark.skipif("BDG2" not in str(_cfg.META.get("name", "BDG2")) and _cfg.META.get("site") != "Bull",
                                reason="BDG2 데이터 전용 시험")

from backend import agent, db  # noqa: E402
from backend.tools import analytics as A  # noqa: E402

CASES = [
    ("지난주 전기 사용량 Top 5 건물", "ranking", {"kpi", "bar", "table"}),
    ("지난주 이상한 건물 있어?", "anomalies", {"kpi", "bar", "table"}),
    ("Stewart 왜 많이 썼어?", "explain", {"kpi", "line"}),
    ("어디서 아낄 수 있어?", "saving", {"kpi", "bar"}),
    ("소비 패턴 묶음 보여줘", "clusters", {"line", "table"}),
    ("데이터 통합 현황", "overview", {"kpi"}),
]


@pytest.mark.parametrize("q,intent,types", CASES)
def test_rule_routes_and_widgets(q, intent, types):
    r = agent.ask(q)
    assert r["intent"] == intent
    assert types <= {w["type"] for w in r["widgets"]}
    assert r["answer"] and "조회하지 못했어요" not in r["answer"]
    assert [w["order"] for w in r["widgets"]] == list(range(1, len(r["widgets"]) + 1))


def test_followup_uses_history_building():
    r = agent.ask("비슷한 건물이랑 비교해 줘", [{"role": "user", "content": "Stewart 왜 많이 썼어?"}])
    assert r["intent"] == "similar"
    assert any("Stewart" in (w.get("title") or "") for w in r["widgets"])


def test_ranking_matches_direct_sum():
    s, e = A.period("last_week")
    top = A.ranking(period_name="last_week", n=1).facts["rows"][0]
    direct = db.q(f"""SELECT b.name, SUM(d.kwh) v FROM energy_daily d JOIN buildings b ON b.building_id = d.building_id
WHERE d.meter = 'electricity' AND b.site_id = 'Bull' AND d.date BETWEEN DATE '{s}' AND DATE '{e}' GROUP BY b.name ORDER BY v DESC LIMIT 1""")
    assert top["building"] == direct.name.iloc[0]
    assert abs(top["value"] - direct.v.iloc[0]) < 1


@pytest.mark.parametrize("sql", ["DELETE FROM buildings", "select 1; select 2", "select * from read_parquet('x')"])
def test_sql_guard_blocks(sql):
    with pytest.raises(db.QueryError):
        db.run_user_sql(sql)


def test_sql_guard_adds_limit():
    assert db.guard_sql("select * from buildings limit 5000").endswith("LIMIT 200")


def test_site_from_question_and_param():
    r = agent.ask("Fox 캠퍼스 지난주 이상한 건물 있어?")
    names = {row["building"] for w in r["widgets"] if w["type"] == "table" for row in w["data"]}
    fox = set(A.buildings().query("site == 'Fox'").name)
    assert names and names <= fox
    r2 = agent.ask("지난주 전기 Top 5", site="Lamb")
    top = r2["widgets"][-1]["data"][0]["building"]
    assert top in set(A.buildings().query("site == 'Lamb'").name)


def test_briefing_site_map_only_that_site():
    b = agent.briefing("Fox")
    m = next(w for w in b["widgets"] if w["type"] == "campus_map")
    assert len(m["data"]) == len(A.buildings().query("site == 'Fox'"))


def test_site_name_not_building():
    # 'Robin'은 캠퍼스 이름이자 Lamb 캠퍼스의 건물 이름 → 'Robin 캠퍼스'는 캠퍼스로 해석
    r = agent.ask("Robin 캠퍼스 지난주 전기 Top 3", site="Bull")
    names = {row["building"] for w in r["widgets"] if w["type"] == "table" for row in w["data"]}
    assert names and names <= set(A.buildings().query("site == 'Robin'").name)


@pytest.mark.parametrize("sql", ["SELECT * FROM buildings -- LIMIT 1", "SELECT 1 /* x */"])
def test_sql_guard_blocks_comments(sql):
    with pytest.raises(db.QueryError):
        db.run_user_sql(sql)


def test_explain_compares_measured_days_only():
    f = A.explain(["Bull_education_Stewart"], period_name="last_week").facts
    assert f["measured_days"] + f["missing_days"] == 7
