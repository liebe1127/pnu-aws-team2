"""2층: 부산대 정문 상권(금정구 장전동) 데이터 → data/*.parquet

입력 (data_prep/raw/busan/):
- stores_busan.csv : 소상공인시장진흥공단 상가(상권)정보 2026-09 (부산)
- subway_2026.csv  : 부산교통공사 일별 역별 시간대별 승하차 2026-01~09
- energy_*.csv     : (선택) 건축HUB 건물에너지 월별 전기·가스 — data_prep/fetch_energy.py 가 만든다
조인 키: 법정동코드(10) + 번(4) + 지(4) = 지번 키 'pnu'
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data_prep" / "raw" / "busan"
OUT = ROOT / "data"
BJD = "2641010800"  # 금정구 장전동 법정동코드
STATIONS = {128: "부산대", 129: "장전", 127: "온천장"}
TERM_MONTHS = {3, 4, 5, 6, 9, 10, 11, 12}  # 학기 중, 나머지(1·2·7·8월)는 방학


def lot_key(bjd: str, bun, ji) -> str:
    return f"{bjd}-{int(bun or 0):04d}-{int(ji or 0):04d}"


def stores() -> tuple[pd.DataFrame, pd.DataFrame]:
    s = pd.read_csv(RAW / "stores_busan.csv", dtype=str)
    s = s[s["법정동코드"] == BJD].copy()
    s["lat"] = s["위도"].astype(float)
    s["lng"] = s["경도"].astype(float)
    s["lot"] = [lot_key(BJD, b, j) for b, j in zip(s["지번본번지"], s["지번부번지"].fillna("0"))]
    s = s.rename(columns={"상호명": "store", "상권업종대분류명": "category", "상권업종중분류명": "subcategory",
                          "지번주소": "address", "도로명주소": "road_address", "층정보": "floor", "건물명": "building_name"})
    keep = ["store", "category", "subcategory", "address", "road_address", "floor", "building_name", "lat", "lng", "lot"]
    s = s[keep]
    # 지번(건물 대지) 단위 요약
    g = s.groupby("lot")
    lots = pd.DataFrame({
        "address": g.address.first(),
        "building_name": g.building_name.agg(lambda x: next((v for v in x if isinstance(v, str) and v.strip()), "")),
        "stores": g.size(),
        "main_category": g.category.agg(lambda x: x.value_counts().index[0]),
        "food_share": g.category.agg(lambda x: round((x == "음식").mean(), 2)),
        "lat": g.lat.mean(), "lng": g.lng.mean(),
    }).reset_index()
    # 지도 좌표(실제 위경도 → 0~100%), 5~95 백분위 범위로 잘라 정문 상권에 초점
    la0, la1 = s.lat.quantile([0.05, 0.95])
    ln0, ln1 = s.lng.quantile([0.05, 0.95])
    for df in (s, lots):
        df["x_pct"] = ((df.lng - ln0) / (ln1 - ln0) * 90 + 5).clip(1, 99).round(2)
        df["y_pct"] = ((la1 - df.lat) / (la1 - la0) * 90 + 5).clip(1, 99).round(2)
    return s, lots


def subway() -> tuple[pd.DataFrame, pd.DataFrame]:
    d = pd.read_csv(RAW / "subway_2026.csv")
    d = d[d["역번호"].isin(STATIONS)].copy()
    hours = [c for c in d.columns if "시-" in c]
    d["date"] = pd.to_datetime(d["년월일"])
    d["station"] = d["역번호"].map(STATIONS)
    d["kind"] = d["구분"].map({"승차": "on", "하차": "off"})
    daily = d.groupby(["station", "date"])["합계"].sum().rename("riders").reset_index()
    daily["month"] = daily.date.dt.month
    daily["is_weekend"] = daily.date.dt.day_of_week >= 5
    daily["is_term"] = daily.month.isin(TERM_MONTHS)
    long = d.melt(id_vars=["station", "date", "kind"], value_vars=hours, var_name="slot", value_name="n")
    long["hour"] = long.slot.str.slice(0, 2).astype(int) % 24  # '01시-02시' → 1시대 (승하차 시작 시각)
    long["is_term"] = long.date.dt.month.isin(TERM_MONTHS)
    long["is_weekend"] = long.date.dt.day_of_week >= 5
    hourly = (long[~long.is_weekend].groupby(["station", "is_term", "hour", "date"]).n.sum()
              .groupby(["station", "is_term", "hour"]).mean().rename("avg_riders").reset_index())
    return daily, hourly


def energy(lots: pd.DataFrame) -> pd.DataFrame | None:
    files = sorted(RAW.glob("energy_*.csv"))
    if not files:
        return None
    e = pd.concat([pd.read_csv(f, dtype={"lot": str, "ym": str}) for f in files], ignore_index=True)
    e = e[["lot", "ym", "kind", "usage"]].drop_duplicates(["lot", "ym", "kind"])
    e = e[e.lot.isin(set(lots.lot))]
    return e  # lot, ym(YYYYMM), kind(electricity|gas), usage


def main() -> None:
    OUT.mkdir(exist_ok=True)
    s, lots = stores()
    daily, hourly = subway()
    s.to_parquet(OUT / "bs_stores.parquet", index=False)
    lots.to_parquet(OUT / "bs_lots.parquet", index=False)
    daily.to_parquet(OUT / "bs_subway_daily.parquet", index=False)
    hourly.to_parquet(OUT / "bs_subway_hourly.parquet", index=False)
    e = energy(lots)
    if e is not None:
        e.to_parquet(OUT / "bs_energy.parquet", index=False)
    meta = {
        "district": "부산 금정구 장전동 (부산대 정문 상권)",
        "stores": int(len(s)), "lots": int(len(lots)),
        "subway_period": [daily.date.min().date().isoformat(), daily.date.max().date().isoformat()],
        "energy": None if e is None else {"rows": int(len(e)), "lots": int(e.lot.nunique())},
        "sources": ["소상공인시장진흥공단 상가(상권)정보 2026-09", "부산교통공사 시간대별 승하차 2026-01~09",
                    "국토교통부 건축HUB 건물에너지(월별, API 키 연결 시)"],
    }
    (OUT / "busan_meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))
    print(json.dumps(meta, ensure_ascii=False, indent=2))
    m = daily[daily.station == "부산대"].groupby("month").riders.mean().round(0)
    print("부산대역 월평균 일 승하차:", m.to_dict())


if __name__ == "__main__":
    main()
