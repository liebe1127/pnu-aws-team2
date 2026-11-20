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
    assert H.route("GET", "/briefing", {"userId": "x"}, None, {})[1] == {"answer": "saved", "pin_suggestion": None}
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
