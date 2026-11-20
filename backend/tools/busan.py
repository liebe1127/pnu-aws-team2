"""2층 도구: 부산대 정문 상권(장전동) — 실제 상가 좌표·업종, 부산대역 유동인구, (키 연결 시) 건물 월별 에너지."""
from __future__ import annotations

import json

import pandas as pd

from .. import config, db
from .analytics import ToolResult, _pct, _r

TERM = "학기 중(3~6·9~12월)"
BREAK = "방학(1·2·7·8월)"


def available() -> dict:
    p = config.DATA_DIR / "busan_meta.json"
    return json.loads(p.read_text()) if p.exists() else {}


def _has(table: str) -> bool:
    return (config.DATA_DIR / f"{table}.parquet").exists()


def lot_detail(address: str) -> ToolResult:
    a = address.replace("부산광역시", "").replace("금정구", "").replace("'", "").strip()
    sql = f"""SELECT store, category, subcategory, floor, address FROM bs_stores
WHERE REPLACE(address, '부산광역시 금정구 ', '') = '{a}' ORDER BY category, floor"""
    df = db.q(sql)
    if df.empty:
        return ToolResult({"error": f"{a} 지번의 상가를 찾지 못했습니다"}, [], [sql])
    cats = df.subcategory.value_counts()
    w = [{"type": "kpi", "title": f"{a} 상가", "size": "sm", "data": [
            {"label": "상가 수", "value": len(df), "unit": "곳"},
            {"label": "주 업종", "value": int(cats.iloc[0]), "unit": "곳", "sub": cats.index[0]}]},
         {"type": "bar", "title": f"{a} 업종 구성", "size": "md", "x": "category", "y": "n", "unit": "곳",
          "data": [{"category": k, "n": int(v)} for k, v in cats.head(10).items()]},
         {"type": "table", "title": f"{a} 상가 목록", "size": "lg", "x": "store", "y": ["store", "subcategory", "floor"],
          "data": json.loads(df.head(60)[["store", "subcategory", "floor"]].to_json(orient="records", force_ascii=False))}]
    return ToolResult({"address": a, "stores": len(df), "subcategories": {k: int(v) for k, v in cats.head(6).items()},
                       "floors": sorted({str(f) for f in df.floor.dropna()})[:10]}, w, [sql])


def district(category: str | None = None, top: int = 10, address: str | None = None) -> ToolResult:
    if not _has("bs_stores"):
        return ToolResult({"error": "장전동 상권 데이터가 아직 없습니다"})
    if address:
        return lot_detail(address)
    meta = available()
    cat = str(category).replace("'", "") if category else None
    cf = f"WHERE category = '{cat}'" if cat else ""
    sql_c = f"SELECT category, COUNT(*) AS n FROM bs_stores {cf} GROUP BY category ORDER BY n DESC"
    cats = db.q(sql_c if not cat else "SELECT subcategory AS category, COUNT(*) AS n FROM bs_stores " + cf + " GROUP BY 1 ORDER BY n DESC")
    sql_l = f"""SELECT lot, address, building_name, stores, main_category, food_share, x_pct, y_pct FROM bs_lots
ORDER BY stores DESC LIMIT {int(top)}"""
    lots = db.q(sql_l)
    sql_m = f"SELECT lot, address, stores, main_category, x_pct, y_pct FROM bs_lots WHERE stores >= 2"
    m = db.q(sql_m)
    q90 = m.stores.quantile(0.9)
    pins = [{"building_id": r.lot, "name": (r.address.replace("부산광역시 금정구 ", "")), "x_pct": float(r.x_pct), "y_pct": float(r.y_pct),
             "value": int(r.stores), "level": "alert" if r.stores >= q90 else "warn" if r.stores >= 5 else "normal",
             "category": r.main_category, "ask": f"{r.address.replace('부산광역시 금정구 ', '')} 상가 구성 알려줘"} for _, r in m.iterrows()]
    w = [{"type": "kpi", "title": "장전동 상권", "size": "sm", "data": [
            {"label": "상가", "value": meta.get("stores"), "unit": "곳", "sub": "소상공인 상가정보 2026-09"},
            {"label": "상가가 있는 지번", "value": meta.get("lots"), "unit": "곳"},
            {"label": "1위 업종", "value": int(cats.n.iloc[0]), "unit": "곳", "sub": cats.category.iloc[0]}]},
         {"type": "campus_map", "title": "부산대 정문 상권 지번별 상가 밀집도 · 실제 좌표", "size": "lg", "data": pins,
          "note": "빨강 = 상가 상위 10% 지번, 주황 = 5곳 이상. 점 위치 = 실제 위경도"},
         {"type": "bar", "title": f"{cat or '업종'}별 상가 수", "size": "md", "x": "category", "y": "n", "unit": "곳",
          "data": [{"category": r.category, "n": int(r.n)} for _, r in cats.head(10).iterrows()]},
         {"type": "table", "title": "상가가 많은 지번(건물)", "size": "md", "x": "address",
          "y": ["address", "building_name", "stores", "main_category"],
          "data": [{"address": r.address.replace("부산광역시 금정구 ", ""), "building_name": r.building_name, "stores": int(r.stores),
                    "main_category": r.main_category} for _, r in lots.iterrows()]}]
    facts = {"district": meta.get("district"), "stores": meta.get("stores"), "lots": meta.get("lots"),
             "categories": [{"category": r.category, "n": int(r.n)} for _, r in cats.head(6).iterrows()],
             "top_lots": [{"address": r.address, "stores": int(r.stores), "main": r.main_category} for _, r in lots.head(5).iterrows()],
             "source": "소상공인시장진흥공단 상가(상권)정보 2026-09 (실데이터)"}
    return ToolResult(facts, w, [sql_c, sql_l])


def footfall(station: str = "부산대") -> ToolResult:
    if not _has("bs_subway_daily"):
        return ToolResult({"error": "지하철 승하차 데이터가 아직 없습니다"})
    st = station if station in ("부산대", "장전", "온천장") else "부산대"
    sql_m = f"""SELECT month, ROUND(AVG(riders)) AS avg_riders, BOOL_OR(is_term) AS is_term FROM bs_subway_daily
WHERE station = '{st}' AND NOT is_weekend GROUP BY month ORDER BY month"""
    mo = db.q(sql_m)
    sql_h = f"SELECT hour, is_term, avg_riders FROM bs_subway_hourly WHERE station = '{st}' ORDER BY hour"
    h = db.q(sql_h)
    term = mo[mo.is_term].avg_riders.mean()
    brk = mo[~mo.is_term].avg_riders.mean()
    hp = h.pivot_table(index="hour", columns="is_term", values="avg_riders").astype(float)
    hours = [{"hour": f"{int(i)}시", TERM: _r(r.get(True), 0), BREAK: _r(r.get(False), 0)} for i, r in hp.iterrows()]
    peak_t = int(hp[True].idxmax()) if True in hp else None
    diff = (hp[True] - hp[False]) / hp[False].where(hp[False] > 0) * 100 if True in hp and False in hp else None
    biggest = int(diff[hp[True] > hp[True].max() * 0.2].idxmax()) if diff is not None else None
    w = [{"type": "kpi", "title": f"{st}역 평일 하루 승하차", "size": "sm", "data": [
            {"label": TERM, "value": _r(term, 0), "unit": "명"},
            {"label": BREAK, "value": _r(brk, 0), "unit": "명", "delta_pct": _pct(brk, term), "sub": "학기 대비"}]},
         {"type": "bar", "title": f"{st}역 월별 평일 평균 승하차 (2026)", "size": "md", "x": "month", "y": "riders", "unit": "명",
          "data": [{"month": f"{int(r.month)}월{'' if r.is_term else ' (방학)'}", "riders": _r(r.avg_riders, 0)} for _, r in mo.iterrows()]},
         {"type": "line", "title": f"{st}역 시간대별 평일 승하차: 학기 vs 방학", "size": "lg", "x": "hour", "y": [TERM, BREAK],
          "unit": "명", "data": hours}]
    facts = {"station": st, "weekday_avg_term": _r(term, 0), "weekday_avg_break": _r(brk, 0), "break_vs_term_pct": _pct(brk, term),
             "peak_hour_term": f"{peak_t}시" if peak_t is not None else None,
             "largest_gap_hour": f"{biggest}시" if biggest is not None else None,
             "months": [{"month": int(r.month), "riders": _r(r.avg_riders, 0), "term": bool(r.is_term)} for _, r in mo.iterrows()],
             "source": "부산교통공사 시간대별 승하차 2026-01~09 (실데이터)"}
    return ToolResult(facts, w, [sql_m, sql_h])


def district_energy(top: int = 10) -> ToolResult:
    """건물 월별 전기·가스 × 유동인구: 방학 민감도, 방학 중 대기전력 의심."""
    if not _has("bs_energy"):
        return ToolResult({"status": "pending", "message": "건물에너지(월별 전기·가스) 데이터가 아직 연결되지 않았습니다. "
                           "공공데이터포털 API 키가 연결되면 data_prep/fetch_energy.py 로 수집합니다.",
                           "plan": "지번별 월 전기 사용량의 방학/학기 비율을 부산대역 승하차의 방학/학기 비율(-21%)과 비교해, "
                                   "유동인구가 줄어도 전기가 줄지 않는 건물 = 대기전력·공실 의심으로 표시"})
    sql = """WITH e AS (
  SELECT lot, CAST(SUBSTR(ym, 5, 2) AS INT) AS m, SUM(usage) AS usage FROM bs_energy WHERE kind = 'electricity' AND usage > 0 GROUP BY lot, ym)
SELECT e.lot, l.address, l.stores, l.main_category,
  AVG(usage) FILTER (WHERE m IN (3,4,5,6,9,10,11,12)) AS term_kwh, AVG(usage) FILTER (WHERE m IN (1,2,7,8)) AS break_kwh
FROM e JOIN bs_lots l ON l.lot = e.lot GROUP BY e.lot, l.address, l.stores, l.main_category HAVING COUNT(*) >= 6"""
    df = db.q(sql).dropna(subset=["term_kwh", "break_kwh"])
    if df.empty:
        return ToolResult({"status": "empty", "message": "수집된 에너지 데이터에 학기·방학이 모두 있는 지번이 없습니다"}, [], [sql])
    df["break_ratio_pct"] = ((df.break_kwh - df.term_kwh) / df.term_kwh * 100).round(1)
    ff = footfall().facts["break_vs_term_pct"] or 0
    df["gap_vs_footfall"] = (df.break_ratio_pct - ff).round(1)  # 양수 = 유동인구만큼 안 줄어듦
    sus = df.sort_values("gap_vs_footfall", ascending=False).head(int(top))
    rows = [{"address": r.address.replace("부산광역시 금정구 ", ""), "stores": int(r.stores), "main": r.main_category,
             "term_kwh": _r(r.term_kwh, 0), "break_kwh": _r(r.break_kwh, 0), "break_change_pct": r.break_ratio_pct,
             "gap_vs_footfall": r.gap_vs_footfall} for _, r in sus.iterrows()]
    w = [{"type": "kpi", "title": "방학 민감도", "size": "sm", "data": [
            {"label": "부산대역 유동인구", "value": ff, "unit": "%", "sub": "방학/학기"},
            {"label": "상권 건물 전기(중앙값)", "value": _r(df.break_ratio_pct.median()), "unit": "%", "sub": "방학/학기"}]},
         {"type": "bar", "title": "유동인구보다 덜 줄어든 건물 (방학 중 대기전력·공실 의심)", "size": "md", "x": "address",
          "y": "gap_vs_footfall", "unit": "%p", "data": rows},
         {"type": "table", "title": "의심 건물 상세", "size": "lg", "x": "address",
          "y": ["address", "stores", "main", "term_kwh", "break_kwh", "break_change_pct", "gap_vs_footfall"], "data": rows}]
    return ToolResult({"lots": int(len(df)), "footfall_break_vs_term_pct": ff, "median_energy_break_vs_term_pct": _r(df.break_ratio_pct.median()),
                       "suspects": rows[:5], "caveat": "방학(1·2·7·8월)은 냉난방 성수기와 겹쳐 기온 영향이 섞여 있음 — 같은 업종끼리 비교 권장"},
                      w, [sql])


TOOLS = {"district": district, "footfall": footfall, "district_energy": district_energy}
