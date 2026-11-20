"""추천 조치(advise): 원인 분석(explain·room) 결과에서 규칙으로 만든 조치·효과. LLM 없이 돈다.
규칙 단위 시험은 데이터와 관계없고, 질문 시험은 부산대 데이터(A1·A2)일 때만 돈다."""
import os

os.environ.setdefault("LLM_PROVIDER", "rule")
os.environ.setdefault("TEAM2_STORE_DIR", "/tmp/team2-test-store")

import pytest  # noqa: E402

from backend import agent, config  # noqa: E402

pnu = pytest.mark.skipif("부산대" not in str(config.META.get("name", "")), reason="부산대 데이터 전용 시험")
H = lambda q: [{"role": "user", "content": q}, {"role": "assistant", "content": "..."}]  # noqa: E731

EXPLAIN = {"building": "가건물", "period": "2026-05-01 ~ 2026-05-31", "meter": "전기", "actual_kwh": 1300.0,
           "expected_kwh": 1000.0, "excess_pct": 30.0, "measured_days": 10, "night_change_pct": 40.0, "day_change_pct": 5.0,
           "hot_hours": None, "anomaly_ranges": [], "expected_basis": "기온·학사일정",
           "cause_candidates": [{"type": "기본 부하 상승", "evidence": "..."}]}


def _table(r):
    return next((w for w in r["widgets"] if agent.ADVICE_TITLE in (w.get("title") or "")), None)


# ---------- 규칙 단위 ----------
def test_base_load_action_and_saving_formula():
    a = agent.building_actions(EXPLAIN)
    assert a[0]["action"].startswith("새벽(0~5시)")
    assert a[0]["saving_kwh_month"] == round((1300 - 1000) / 10 * 30)  # 초과분 ÷ 측정일 × 30일
    assert a[0]["saving_krw_month"] == int(round(a[0]["saving_kwh_month"] * config.PRICE_KRW_PER_KWH, -3))


def test_normal_range_only_observe():
    f = {**EXPLAIN, "cause_candidates": [{"type": "기온·일정 영향(정상 범위)", "evidence": "..."}]}
    a = agent.building_actions(f)
    assert [x["action"] for x in a] == ["조치 없이 다음 달 관찰"] and "saving_kwh_month" not in a[0]


def test_caveat_no_saving_and_recheck_last():
    a = agent.building_actions({**EXPLAIN, "caveat": "급증 아님"})
    assert "saving_kwh_month" not in a[0] and a[-1]["action"].startswith("다음 달 다시 확인")


def test_gas_has_kwh_but_no_won():
    a = agent.building_actions({**EXPLAIN, "meter": "가스"})
    assert a[0]["saving_kwh_month"] > 0 and a[0]["saving_krw_month"] is None


def test_room_vacation_action_lower_bound():
    f = {"room": "310 SW실습실", "date": "2026-08-03", "month": {"month": "2026-08", "kwh": 4220.9, "class_hours": 0.0,
                                                             "term_max_month": "2026-09", "term_max_kwh": 2813.9},
         "anomaly": {"pct": 50.0}}
    a = agent.room_actions(f)
    assert a[0]["action"] == "수업 없는 달 전원 차단·끄기 예약" and a[0]["saving_kwh_month"] == round(4220.9 - 2813.9)


def test_with_advice_keeps_max_points():
    res = [{"tool": "advise", "facts": {"actions": [{"action": "끄기 예약", "saving_kwh_month": 1234}]}}]
    out = agent._with_advice("결론\n- a\n- b\n- c\n(기준: x)", res)
    lines = out.split("\n")
    assert lines[0] == "결론" and lines[-1] == "(기준: x)"
    assert [ln for ln in lines if ln.startswith("- ")] == ["- a", "- b", "- 권장: 끄기 예약 (월 1,234 kWh 절감 가정)"]


def test_layout_keeps_action_table_over_limit():
    ws = [{"type": "line", "title": f"l{i}", "data": []} for i in range(8)]
    ws.append({"type": "table", "title": "t " + agent.ADVICE_TITLE, "data": [], "_keep": True})
    out = agent.layout({"widgets": ws})["widgets"]
    assert len(out) == 7 and out[-1]["title"].endswith(agent.ADVICE_TITLE) and "_keep" not in out[-1]
    assert [w["order"] for w in out] == list(range(1, 8))


# ---------- 질문 (부산대 데이터) ----------
@pnu
def test_a2_explain_has_action_table():
    r = agent.ask("제2공학관(재료관) 5월 왜 많이 썼어?")
    t = _table(r)
    assert r["intent"] == "explain" and t and t["type"] == "table"
    assert t["data"][0]["월 절감 kWh"] > 0 and "5/11~5/22" in t["data"][0]["조치"]
    lines = r["answer"].split("\n")
    assert "많았어요" in lines[0] and lines[-1].startswith("- 권장:")
    assert len([ln for ln in lines if ln.startswith("- ")]) <= agent.MAX_POINTS
    assert [w["order"] for w in r["widgets"]] == list(range(1, len(r["widgets"]) + 1))
    assert any(x["step"] == "advise" and x["tool"] == "rule" for x in r["trace"])


@pnu
def test_a1_room_action():
    r = agent.ask("IT관 310호 8월 왜 그래?")
    t = _table(r)
    assert r["intent"] == "room" and r["focus"]["room_id"] == "310"
    assert t["data"][0]["조치"] == "수업 없는 달 전원 차단·끄기 예약" and t["data"][0]["월 절감 kWh"] > 0
    assert "- 권장: 수업 없는 달 전원 차단" in r["answer"]


@pnu
@pytest.mark.parametrize("prev,intent", [("제2공학관(재료관) 5월 왜 많이 썼어?", "explain"), ("IT관 310호 8월 왜 그래?", "room")])
@pytest.mark.parametrize("q", ["어떻게 해야 해?", "대책은?"])
def test_followup_action_keeps_target_and_period(q, prev, intent):
    p = agent.rule_understand(q, H(prev))
    assert p["intent"] == intent and len(p["calls"]) == 1 and p["assumption"] is None  # 이전 기간을 이어받음(지난주 가정 없음)
    assert _table(agent.ask(q, H(prev)))


@pnu
def test_saving_question_still_saving():
    assert agent.rule_understand("어디서 아낄 수 있어?")["intent"] == "saving"
    assert _table(agent.ask("어디서 아낄 수 있어?")) is None


@pnu
def test_no_action_table_for_ranking():
    assert _table(agent.ask("지난주 전기 사용량 Top 5")) is None
