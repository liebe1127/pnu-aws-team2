"""현장 프로필·데이터셋 선택·온보딩 (docs/plans/2026-11-21-site-profile.md).

- pnu(기본 현장)는 용어·응답이 그대로여야 한다(회귀 0)
- 작은 축사 현장(mini: 동 3개·30일, 코드로 만든 CSV)이 onboard → API(/datasets, /meta?dataset, /ask dataset)까지 끝까지 돈다
- agc4(스마트팜 공개 데이터) 패키지가 있으면 그것도 끝까지
"""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

os.environ.setdefault("LLM_PROVIDER", "rule")
from backend import handler as H  # noqa: E402
from backend import profile as P  # noqa: E402
from onboard import OnboardError, onboard  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
FIX = ROOT / "tests" / "fixtures" / "sites" / "mini"


# ---------- 기본 현장(pnu) 회귀 ----------
def test_pnu_profile_terms_unchanged():
    with P.use("pnu"):
        assert P.terms()["site"] == "캠퍼스" and P.terms()["unit"] == "건물" and P.terms()["subunit"] == "호실"
        s = "캠퍼스 건물 호실 학사일정 방학 수업"
        assert P.localize(s) == s  # pnu는 한 글자도 바꾸지 않는다
        assert P.localize_obj({"title": s, "rows": [s]}) == {"title": s, "rows": [s]}


def test_meta_has_dataset_and_profile_and_default_is_pnu():
    st, m = H.route("GET", "/meta", {}, None, {}, use_precomputed=False)
    assert st == 200 and m["dataset"] == "pnu"
    p = m["profile"]
    assert set(p) == {"id", "name", "domain", "terms", "meters", "checks", "data_label", "primary_meter", "demo_questions"}
    assert p["primary_meter"] == "electricity"
    assert set(p["terms"]) >= {"site", "unit", "subunit", "schedule", "occupied"}
    assert p["terms"]["schedule"] == "학사일정"
    assert all({"label", "unit"} <= set(v) for v in p["meters"].values())


def test_unknown_dataset_404_and_bad_id_404():
    for ds in ("nope", "../etc", "A B"):
        with pytest.raises(H.HTTPError) as e:
            H.route("GET", "/meta", {"dataset": ds}, None, {})
        assert e.value.status == 404


# ---------- 작은 축사 현장: 온보딩 끝까지 ----------
def _make_mini(tmp: Path) -> Path:
    site = tmp / "mini"
    (site / "data").mkdir(parents=True)
    shutil.copy(FIX / "site.yaml", site / "site.yaml")
    rng = np.random.default_rng(7)
    ts = pd.date_range("2026-05-10", periods=30 * 24, freq="h")
    pd.DataFrame({"building_id": ["d1", "d2", "d3"], "name": ["1동", "2동", "3동"], "site": "미니농장",
                  "use": ["비육돈사", "비육돈사", "분만사"], "sqm": [800, 800, 500]}).to_csv(site / "data" / "buildings.csv", index=False)
    rows = []
    for i, b in enumerate(["d1", "d2", "d3"]):
        base = 20 + 5 * i + 6 * np.sin((ts.hour - 6) / 24 * 2 * np.pi) + rng.normal(0, 0.8, len(ts))
        if b == "d2":  # 마지막 주에 환기팬이 멈추지 않은 듯 급증 → 이상 후보
            base = np.where(ts >= ts[-7 * 24], base * 2.2, base)
        rows.append(pd.DataFrame({"building_id": b, "timestamp": ts.strftime("%Y-%m-%d %H:%M"), "meter": "electricity",
                                  "value": base.round(3)}))
        rows.append(pd.DataFrame({"building_id": b, "timestamp": ts.strftime("%Y-%m-%d %H:%M"), "meter": "water",
                                  "value": (1 + 0.1 * i + rng.normal(0, 0.05, len(ts))).round(3)}))
    pd.concat(rows).to_csv(site / "data" / "meters.csv", index=False)
    pd.DataFrame({"site": "미니농장", "timestamp": ts.strftime("%Y-%m-%d %H:%M"),
                  "air_temp": (18 + 6 * np.sin((ts.hour - 9) / 24 * 2 * np.pi)).round(1)}).to_csv(site / "data" / "weather.csv", index=False)
    return site


@pytest.fixture(scope="module")
def mini(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("sites")
    site = _make_mini(tmp)
    out_root = tmp / "out"
    res = onboard(site, out_root=out_root, plans=False)
    P.set_sites_dir(out_root)
    yield res
    P.set_sites_dir(None)


def test_onboard_outputs(mini):
    out = Path(mini["out"])
    for f in ("buildings.parquet", "energy_daily.parquet", "energy_hourly.parquet", "meta.json", "profile.json",
              "onboard-report.html"):
        assert (out / f).is_file(), f
    meta = json.loads((out / "meta.json").read_text())
    assert meta["meters"] == ["electricity", "water"] and meta["has_weather"] is True
    assert meta["weekend"] is False and meta["domain"] == "livestock"
    prof = json.loads((out / "profile.json").read_text())
    assert prof["terms"]["unit"] == "동" and prof["meters"]["water"]["unit"] == "m³"
    # 캠퍼스 묶음 이름이 섞이지 않는다(이름 없는 규칙은 중립 '패턴 X')
    assert not set(meta["clusters"]) & {"주간 강의형", "주말 사용형", "평일 중심형", "냉방 민감형"}
    assert "온보딩 보고서" in (out / "onboard-report.html").read_text()


def test_datasets_lists_mini(mini):
    st, ds = H.route("GET", "/datasets", {}, None, {})
    assert st == 200 and {"id": "mini", "name": "미니 축사 (시험)", "domain": "livestock"} in ds and ds[0]["id"] == "pnu"


def test_meta_and_ask_use_site_terms(mini):
    st, m = H.route("GET", "/meta", {"dataset": "mini"}, None, {}, use_precomputed=False)
    assert st == 200 and m["dataset"] == "mini" and m["profile"]["terms"]["site"] == "농장"
    assert m["expected_basis"] == "기온·사육 일정" and len(m["buildings"]) == 3
    st, r = H.route("POST", "/ask", {}, {"question": "데이터 통합 현황", "dataset": "mini"}, {}, use_precomputed=False)
    assert st == 200 and "농장" in r["answer"] and "캠퍼스" not in r["answer"] and "건물" not in r["answer"]
    st, b = H.route("GET", "/briefing", {"dataset": "mini"}, None, {}, use_precomputed=False)
    text = json.dumps(b, ensure_ascii=False)
    assert st == 200 and "캠퍼스" not in b["answer"] and "학사일정" not in text and "평일" not in b["answer"]


def test_dataset_isolation_pnu_unaffected(mini):
    """mini를 쓴 뒤에도 pnu 캐시·용어가 섞이지 않는다."""
    H.route("GET", "/meta", {"dataset": "mini"}, None, {}, use_precomputed=False)
    st, m = H.route("GET", "/meta", {"dataset": "pnu"}, None, {}, use_precomputed=False)
    assert m["dataset"] == "pnu" and m["profile"]["terms"]["site"] == "캠퍼스" and len(m["buildings"]) > 3


def test_twin_and_floorplan_404_for_site_without_rooms(mini):
    for p in ("/twin/anomalies", "/floorplan"):
        with pytest.raises(H.HTTPError) as e:
            H.route("GET", p, {"dataset": "mini"}, None, {}, use_precomputed=False)
        assert e.value.status == 404 and "칸" in str(e.value) or "도면" in str(e.value)


def test_onboard_errors_are_korean(tmp_path):
    site = tmp_path / "bad"
    site.mkdir()
    with pytest.raises(OnboardError, match="site.yaml"):
        onboard(site, out_root=tmp_path / "o", plans=False)
    (site / "site.yaml").write_text("id: bad\nname: x\ndomain: livestock\n")
    with pytest.raises(OnboardError, match="buildings.csv|폴더"):
        onboard(site, out_root=tmp_path / "o", plans=False)


# ---------- agc4 (스마트팜 공개 데이터) — 패키지가 있으면 끝까지 ----------
AGC4 = next((p for p in (ROOT / "sites" / "agc4", ROOT.parent.parent.parent / "sites" / "agc4") if (p / "site.yaml").is_file()), None)


@pytest.mark.skipif(AGC4 is None or not (AGC4 / "data" / "meters.csv").is_file(), reason="sites/agc4 패키지 없음")
def test_agc4_onboard_end_to_end(tmp_path):
    vision = os.environ.get("ONBOARD_VISION") == "1" and importlib.util.find_spec("PIL") is not None
    res = onboard(AGC4, out_root=tmp_path, plans=vision, provider="claude_cli" if vision else None)
    meta = res["meta"]
    assert meta["domain"] == "smartfarm" and meta["weekend"] is False
    assert "주간 강의형" not in meta["clusters"] and meta["clusters"]
    P.set_sites_dir(tmp_path)
    try:
        st, m = H.route("GET", "/meta", {"dataset": "agc4"}, None, {}, use_precomputed=False)
        assert m["profile"]["meters"]["electricity"]["label"] == "조명 전기"
        st, r = H.route("POST", "/ask", {}, {"question": "데이터 통합 현황", "dataset": "agc4"}, {}, use_precomputed=False)
        assert "온실" in r["answer"] and "건물" not in r["answer"]
        if vision and res["floorplan"]:
            assert (tmp_path / "agc4" / "floorplan.json").is_file()
    finally:
        P.set_sites_dir(None)
