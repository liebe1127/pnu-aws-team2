"""배포 때 미리 계산한 GET 응답(infra/precompute.py)을 handler가 그대로 돌려주는지."""
import json
import os

os.environ.setdefault("LLM_PROVIDER", "rule")

from backend import handler as H  # noqa: E402


def _setup(tmp_path, monkeypatch, files: dict):
    index = {}
    for i, (key, body) in enumerate(files.items()):
        (tmp_path / f"{i}.json").write_text(json.dumps(body, ensure_ascii=False))
        index[key] = f"{i}.json"
    (tmp_path / "index.json").write_text(json.dumps(index))
    monkeypatch.setattr(H, "PRECOMPUTED_DIR", tmp_path)
    monkeypatch.setattr(H, "_pre_index", None)


def test_serves_saved_responses(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch, {
        "/meta": {"today": "saved"},
        "/briefing": {"answer": "saved"},
        "/twin/anomalies?top=8": [{"room_id": "310"}],
        "/twin?start=2026-08-24&days=7": {"hours": 168},
    })
    assert H.route("GET", "/meta", {}, None, {}) == (200, {"today": "saved"})
    assert H.route("GET", "/briefing", {"userId": "x"}, None, {})[1] == {"answer": "saved", "pin_suggestion": None,
                                                                          "precomputed": True}
    assert H.route("GET", "/twin/anomalies", {}, None, {})[1] == [{"room_id": "310"}]
    assert H.route("GET", "/twin/", {"start": "2026-08-24", "days": "7"}, None, {})[1] == {"hours": 168}


def test_unsaved_or_disabled_falls_through(tmp_path, monkeypatch):
    _setup(tmp_path, monkeypatch, {"/meta": {"today": "saved"}})
    assert H.route("GET", "/meta", {}, None, {}, use_precomputed=False)[1].get("today") != "saved"
    assert H._precomputed_key("/twin/room", {"room_id": "310"}) is None
    assert H._precomputed("/twin", {"start": "2026-01-05", "days": "7"}) is None


def test_week_keys_match_screen_weekspan():
    from datetime import date

    from infra.precompute import twin_weeks

    w = twin_weeks(date(2026, 1, 1), date(2026, 10, 31))
    assert w[0] == ("2026-01-01", 4) and w[1] == ("2026-01-05", 7) and w[-1] == ("2026-10-26", 6)
    assert ("2026-08-24", 7) in w


def test_briefing_candidate_question_served_without_llm(tmp_path, monkeypatch):
    q = "수학관·공동연구소동 왜 많이 썼어?"
    _setup(tmp_path, monkeypatch, {H.ask_key(q): {"answer": "saved", "intent": "explain", "widgets": []}})
    from backend import store

    monkeypatch.setattr(store, "pin_suggestion", lambda user, q, intent: {"question": q} if user == "u7" else None)
    prev = [{"role": "user", "content": q}, {"role": "assistant", "content": "saved"}]  # 브리핑 질문만 오간 대화
    s, b = H.route("POST", "/ask", {}, {"question": f"  {q} ", "userId": "u7", "history": prev}, {})
    assert s == 200 and b["answer"] == "saved" and b["pin_suggestion"] == {"question": q}
    assert b["precomputed"] is True
    assert H._precomputed_file(H.ask_key("다른 질문")) is None


def test_own_question_in_history_goes_live(tmp_path, monkeypatch):
    """사용자가 직접 쓴 질문이 이력에 있으면 그 맥락을 이어받아야 하므로 미리 답을 쓰지 않는다."""
    q = "수학관·공동연구소동 왜 많이 썼어?"
    _setup(tmp_path, monkeypatch, {H.ask_key(q): {"answer": "saved", "intent": "explain", "widgets": []}})
    from backend import agent, store

    monkeypatch.setattr(store, "pin_suggestion", lambda *a: None)
    monkeypatch.setattr(agent, "ask", lambda q, hist, site: {"answer": "live", "intent": "explain", "widgets": [], "trace": []})
    hist = [{"role": "user", "content": "5월 전기 사용량 Top 5"}]
    b = H.route("POST", "/ask", {}, {"question": q, "userId": "u7", "history": hist}, {})[1]
    assert b["answer"] == "live" and "precomputed" not in b


def test_briefing_questions_match_screen():
    from infra.precompute import briefing_questions

    b = {"suggestions": ["A 원인을 자세히 알려줘", "B 5월 왜 많이 썼어?"],
         "widgets": [{"type": "bar", "y": "excess_kwh", "data": [{"label": "A"}, {"label": "B"}]}]}
    assert briefing_questions(b) == ["A 왜 많이 썼어?", "B 5월 왜 많이 썼어?", "A 원인을 자세히 알려줘"]


def test_briefing_questions_include_map_clicks():
    from infra.precompute import MAP_QUESTIONS_MAX, briefing_questions

    rows = [{"name": f"M{i}", "value": i, "q": f"M{i} 5월 왜 많이 썼어?"} for i in range(MAP_QUESTIONS_MAX + 2)]
    b = {"widgets": [{"type": "bar", "y": "excess_kwh", "data": [{"label": "M1", "q": "M1 5월 왜 많이 썼어?"}]},
                     {"type": "campus_map", "data": rows + [{"name": "N", "value": 99, "level": "normal"}]}]}
    qs = briefing_questions(b)
    assert qs[0] == "M1 5월 왜 많이 썼어?" and qs.count("M1 5월 왜 많이 썼어?") == 1  # 후보와 겹치면 한 번만
    assert qs[1] == f"M{MAP_QUESTIONS_MAX + 1} 5월 왜 많이 썼어?"  # 증가율 큰 순
    assert len(qs) == MAP_QUESTIONS_MAX + 1 and not any(q.startswith("N ") for q in qs)


def test_failed_tool_answer_is_not_saved():
    from infra.precompute import tool_failed

    assert tool_failed({"trace": [{"step": "tool", "tool": "explain", "output_summary": "오류: 'dict' object has no attribute 'lower'"}]})
    assert not tool_failed({"trace": [{"step": "tool", "tool": "explain", "output_summary": "결과 735자, 위젯 3개"}]})
