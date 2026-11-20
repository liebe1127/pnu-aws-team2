"""화면 미터 체크박스(전기·가스): meter 파라미터 · 여러 미터 · 가스 '참고용' 안내."""
import json

import pytest

from backend import config, handler
from backend.tools import analytics as A

pytestmark = pytest.mark.skipif("gas" not in (config.META.get("meters") or []), reason="가스 미터가 있는 데이터에서만")


def test_parse_meters_defaults_to_primary():
    assert A.parse_meters(None) == [A.PRIMARY_METER]
    assert A.parse_meters("nope") == [A.PRIMARY_METER]
    assert A.parse_meters("gas,electricity,gas") == ["gas", "electricity"]


def test_meta_has_meters_info():
    s, d = handler.route("GET", "/meta", {}, None, {})
    info = {m["key"]: m for m in d["meters_info"]}
    assert s == 200 and info["electricity"]["primary"] and info["gas"]["reliability"] == "reference"
    assert d["meters"] == config.META["meters"]  # 기존 배열 유지


def test_briefing_default_is_primary_and_unchanged():
    s, d = handler.route("GET", "/briefing", {"userId": "t"}, None, {}, use_precomputed=False)
    bar = next(w for w in d["widgets"] if w.get("y") == "excess_kwh")
    assert s == 200 and all("·" not in r["label"] for r in bar["data"])  # 전기만 → 미터 꼬리표 없음


def test_briefing_gas_has_caveat_and_meter_in_question():
    r = A.briefing(meters=["gas"])
    assert r.facts["caveat_meter"] and "참고용" in r.facts["caveat_meter"]
    bar = next(w for w in r.widgets if w.get("y") == "excess_kwh")
    assert all("가스" in d["q"] for d in bar["data"])


def test_campus_multi_meter_takes_worse_level():
    one = A.campus(start="2026-04-01", end="2026-04-30", meter="electricity").facts["counts"]
    both = A.campus(start="2026-04-01", end="2026-04-30", meters=["electricity", "gas"]).facts["counts"]
    assert both["normal"] <= one["normal"]  # 미터를 더 보면 정상 건물은 늘지 않는다


def test_ask_multi_meter_adds_series():
    s, d = handler.route("POST", "/ask", {}, {"question": "제2공학관(재료관) 5월 왜 많이 썼어?", "meter": "electricity,gas"}, {},
                         use_precomputed=False)
    series = [w for w in d["widgets"] if w.get("type") == "line" and "미터별" in w.get("title", "")]
    assert s == 200 and series and {"전기 실제", "가스 실제"} <= set(series[0]["y"])
    json.dumps(d, allow_nan=False, default=str)


def test_precomputed_keys():
    assert handler._precomputed_key("/briefing", {}) == "/briefing"
    assert handler._precomputed_key("/briefing", {"meter": "electricity"}) == "/briefing"
    assert handler._precomputed_key("/briefing", {"meter": "gas"}) == "/briefing?meter=gas"
    assert handler.ask_key("a  b") == "/ask?question=a b"
    assert handler.ask_key("a", "gas") == "/ask?question=a&meter=gas"
