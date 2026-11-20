"""부산대 월·일·시간 가상 데이터 정답지 → tests/golden/golden_pnu.jsonl

    python data_prep/make_golden_pnu.py   (build_pnu.py 다음에 실행)

정답은 data/pnu/*.parquet 를 pandas로 직접 계산한다 (backend 코드를 쓰지 않음).
"""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
P = ROOT / "data" / "pnu"
OUT = ROOT / "tests" / "golden" / "golden_pnu.jsonl"

B = pd.read_parquet(P / "pnu_buildings.parquet")
MA = pd.read_parquet(P / "pnu_monthly.parquet").merge(B[["building_code", "name", "sqm"]], on="building_code")
M = MA[MA.meter == "electricity"]  # 전기 문항은 전기만, 가스 문항은 GM
GM = MA[MA.meter == "gas"]
R = pd.read_parquet(P / "it_rooms.parquet")
RM = pd.read_parquet(P / "it_room_monthly.parquet").merge(R[["room_id", "name", "use"]], on="room_id")
ANOM = {a["id"]: a for a in json.loads((P / "anomalies.json").read_text())}
LAST = M.month.max()


def top(df, by, n=5, name="name"):
    t = df.nlargest(n, by)
    return {"names": t[name].tolist(), "values": t[by].round(1).tolist()}


def main():
    q = []
    cur = M[M.month == LAST]
    q.append(("p01", f"{LAST[5:].lstrip('0')}월 전기 사용량 Top 5 건물", "ranking", top(cur, "kwh"), True))
    cur = cur.assign(kwh_sqm=cur.kwh / cur.sqm)
    q.append(("p02", f"{LAST[5:].lstrip('0')}월 면적당 사용량 상위 5개 건물", "ranking", top(cur, "kwh_sqm"), False))
    camp = M.groupby("month").kwh.sum().round(1)
    q.append(("p03", "캠퍼스 월별 전기 사용량 추이", "trend",
              {"months": camp.index.tolist(), "values": camp.tolist(), "max_month": camp.idxmax(), "min_month": camp.idxmin()}, True))
    it = M[M.name == "IT관"].set_index("month").kwh
    q.append(("p04", "IT관 10월 사용량 9월 대비", "compare",
              {"values": [round(it["2026-09"], 1), round(it[LAST], 1)], "delta_pct": round((it[LAST] / it["2026-09"] - 1) * 100, 1)}, False))
    q.append(("p05", "IT관에서 지난달 전기 제일 많이 쓴 방 Top 5", "ranking", top(RM[RM.month == LAST], "kwh", name="room_id"), True))  # 방 이름은 겹쳐서 room_id
    # 심은 이상: 방학인데 수업 0시간 + 연중 최대인 방 / 평소 대비 급증한 건물
    a1, a2 = ANOM["A1"], ANOM["A2"]
    s = RM[RM.room_id == a1["room_id"]].set_index("month")
    q.append(("p06", "IT관 방학(8월)에 이상하게 전기 많이 쓴 방", "anomaly",
              {"room_id": a1["room_id"], "month": a1["month"], "kwh": round(s.kwh[a1["month"]], 1),
               "class_hours": float(s.class_hours[a1["month"]]), "is_room_max_month": s.kwh.idxmax() == a1["month"]}, True))
    s = M[M.building_code == a2["building_code"]].set_index("month").kwh
    q.append(("p07", f"{a2['month'][5:].lstrip('0')}월에 평소보다 급증한 건물", "anomaly",
              {"building_code": a2["building_code"], "name": M.loc[M.building_code == a2["building_code"], "name"].iloc[0],
               "month": a2["month"], "kwh": round(s[a2["month"]], 1),
               "ratio_vs_other_months_median": round(s[a2["month"]] / s.drop(a2["month"]).median(), 2)}, True))
    # 일·시간 단위 (기준일 = meta_pnu.json today)
    today = pd.Timestamp(json.loads((P / "meta_pnu.json").read_text())["today"])
    mon = today - pd.Timedelta(days=today.day_of_week)
    ws, we = mon - pd.Timedelta(days=7), mon - pd.Timedelta(days=1)
    D = pd.read_parquet(P / "pnu_daily.parquet", filters=[("meter", "==", "electricity")]).merge(B[["building_code", "name"]])
    D["date"] = pd.to_datetime(D.date)
    wk = D[D.date.between(ws, we)].groupby("name", as_index=False).kwh.sum()
    q.append(("p09", "지난주 전기 사용량 Top 5 건물", "ranking",
              {**top(wk, "kwh"), "period": [str(ws.date()), str(we.date())]}, True))
    H = pd.read_parquet(P / "it_room_hourly.parquet")
    r = H[H.room_id == a1["room_id"]].set_index("ts").kwh
    night = {m: round(float(r[m][r[m].index.hour.isin(range(1, 5))].mean()), 2) for m in ["2026-07", a1["month"]]}
    q.append(("p10", f"IT관 {a1['room_id']}호 8월 새벽 사용량 7월과 비교", "compare",
              {"night_kw": night, "ratio": round(night[a1["month"]] / night["2026-07"], 2)}, True))
    s2 = D[D.building_code == a2["building_code"]].set_index("date").kwh
    sm = s2[a2["month"]]
    hi = sm[sm > 2 * sm.median()]
    q.append(("p11", f"{M.loc[M.building_code == a2['building_code'], 'name'].iloc[0]} 5월 언제 많이 썼어?", "anomaly",
              {"from": str(hi.index.min().date()), "to": str(hi.index.max().date()), "days": len(hi)}, True))
    BH = pd.read_parquet(P / "pnu_hourly.parquet", filters=[("meter", "==", "electricity")])
    y = BH[(BH.building_code == "102") & (BH.ts.dt.normalize() == today - pd.Timedelta(days=1))].set_index("ts").kwh
    q.append(("p12", "어제 IT관 시간대별 전기 사용량", "trend",
              {"date": str((today - pd.Timedelta(days=1)).date()), "peak_hour": int(y.idxmax().hour),
               "total": round(float(y.sum()), 1)}, False))
    gc = GM.groupby("month").kwh.sum().round(1)
    q.append(("p13", "캠퍼스 월별 가스 사용량 추이", "trend",
              {"months": gc.index.tolist(), "values": gc.tolist(), "max_month": gc.idxmax(), "min_month": gc.idxmin()}, False))
    q.append(("p14", "1월 가스 사용량 Top 5 건물", "ranking", top(GM[GM.month == "2026-01"], "kwh"), False))
    use = RM[RM.month == LAST].groupby("use").kwh.sum().round(1).sort_values(ascending=False)
    q.append(("p08", "IT관 지난달 방 용도별 사용량", "breakdown", {"names": use.index.tolist(), "values": use.tolist()}, False))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", encoding="utf-8") as f:
        for i, text, intent, expect, demo in q:
            f.write(json.dumps({"id": i, "question": text, "intent": intent, "expect": expect, "demo": demo,
                                "data": "pnu_virtual"}, ensure_ascii=False) + "\n")
    print(f"{len(q)}문항 → {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
