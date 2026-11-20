"""정답지(질문 + 기대 결과값) 생성 → tests/golden/golden.jsonl

    python data_prep/make_golden.py [--bdg2 ../building-data-genome-project-2/data]

정답은 data/*.parquet 를 pandas로 직접 계산한다. backend/tools/analytics.py 코드를 쓰지 않으므로
도구 SQL·기간 계산·순위 로직에 버그가 있으면 채점(tests/golden/check_golden.py)에서 드러난다.
--bdg2를 주면 순위 질문에 BDG2 원본 합계(raw_kwh)를 같이 적어 전처리(이상값 제외)가 숫자를 얼마나 바꿨는지 보여 준다.

데이터가 바뀌면(build.py 재실행) 이 스크립트도 다시 돌린다. 건물 이름이 든 질문은 데이터에서 골라 넣는다.
"""
from __future__ import annotations

import argparse
import json
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "tests" / "golden" / "golden.jsonl"
NIGHT_HOURS = 8
Z = 3.0

META = json.loads((DATA / "meta.json").read_text())
TODAY = date.fromisoformat(META["today"])
B = pd.read_parquet(DATA / "buildings.parquet")
D = pd.read_parquet(DATA / "energy_daily.parquet")
D["date"] = pd.to_datetime(D.date).dt.date
NAME = B.set_index("building_id").name


# ---------- 기간 (product.md 정의를 따로 구현) ----------
def last_week():
    mon = TODAY - timedelta(days=TODAY.weekday())
    return mon - timedelta(days=7), mon - timedelta(days=1)


def last_month():
    first = TODAY.replace(day=1)
    end = first - timedelta(days=1)
    return end.replace(day=1), end


def this_month():
    return TODAY.replace(day=1), TODAY


def month(m):
    s = date(2017, m, 1)
    return s, (s.replace(month=m % 12 + 1, day=1) if m < 12 else date(2018, 1, 1)) - timedelta(days=1)


def span(p):
    s, e = p
    return D[(D.date >= s) & (D.date <= e)]


# ---------- 정답 계산 ----------
def ranking(meter, p, n=5, per_sqm=False, asc=False):
    x = span(p)
    x = x[x.meter == meter].groupby("building_id").kwh.sum(min_count=1).dropna()
    x = x[x > 0].to_frame("total").join(B.set_index("building_id")[["name", "sqm"]])
    x["value"] = x.total / x.sqm if per_sqm else x.total
    x = x.sort_values("value", ascending=asc).head(n)
    return {"names": list(x.name), "values": [round(v, 3) for v in x.value], "ids": list(x.index)}


def anomalies(p, meter=None, top=5):
    x = span(p)
    if meter:
        x = x[x.meter == meter]
    hit = x[x.residual_z > Z]
    g = hit.groupby(["building_id", "meter"]).agg(days=("residual_z", "size"),
                                                   excess=("residual", lambda r: r.clip(lower=0).sum()),
                                                   expected=("expected_kwh", "sum"))
    g = g.sort_values("excess", ascending=False).head(top).reset_index()
    return {"names": [NAME[i] for i in g.building_id], "meters": list(g.meter),
            "excess": [round(v) for v in g.excess], "days": [int(v) for v in g.days], "ids": list(g.building_id)}


def explain(bid, p, meter=None):
    x = span(p)
    x = x[x.building_id == bid]
    if meter is None:  # 미터를 말하지 않으면 예상 대비 가장 많이 초과한 미터
        m = x.groupby("meter")[["kwh", "expected_kwh"]].sum()
        meter = ((m.kwh - m.expected_kwh) / m.expected_kwh).idxmax()
    x = x[x.meter == meter]
    actual, expected = x.kwh.sum(), x.expected_kwh.sum()
    return {"meter": meter, "actual": round(actual), "expected": round(expected),
            "excess_pct": round((actual - expected) / expected * 100, 1)}


def similar(bid, p, meter="electricity"):
    cl = B.set_index("building_id").cluster[bid]
    peers = B[B.cluster == cl].set_index("building_id")
    x = span(p)
    x = x[(x.meter == meter) & x.building_id.isin(peers.index)].groupby("building_id").kwh.sum(min_count=1).dropna()
    x = (x[x > 0] / peers.sqm).dropna().sort_values(ascending=False)
    rank = list(x.index).index(bid) + 1
    return {"cluster": cl, "rank": rank, "of": len(x), "kwh_per_sqm": round(x[bid], 3),
            "median": round(x.median(), 3)}


def compare(meter, p, bid=None):
    s, e = p
    s2, e2 = s.replace(year=s.year - 1), e.replace(year=e.year - 1)
    x = D[D.meter == meter]
    if bid:
        x = x[x.building_id == bid]
    now = x[(x.date >= s) & (x.date <= e)].kwh.sum()
    before = x[(x.date >= s2) & (x.date <= e2)].kwh.sum()
    return {"now": round(now), "before": round(before), "change_pct": round((now - before) / before * 100, 1)}


def trend_total(meter, p, bid=None):
    x = span(p)
    x = x[x.meter == meter]
    if bid:
        x = x[x.building_id == bid]
    daily = x.groupby("date").kwh.sum()
    return {"total": round(daily.sum()), "days": len(daily), "max_day": str(daily.idxmax())}


def clusters():
    return {"counts": B.cluster.value_counts().to_dict()}


def saving(bid=None):
    def one(r):
        peers = B[B.cluster == r.cluster]
        target = (peers.base_load_kw / peers.sqm).median() * r.sqm
        return round(max(r.base_load_kw - target, 0) * NIGHT_HOURS * 30)
    if bid:
        return {"saving_kwh_month": one(B.set_index("building_id").loc[bid].rename(bid))}
    s = sorted(((one(r), r["name"]) for _, r in B.iterrows()), reverse=True)
    return {"total_kwh_month": sum(v for v, _ in s), "top": [n for v, n in s[:5] if v > 0]}


def raw_sums(bdg2: Path, meter: str, ids, p):
    s, e = p
    w = pd.read_csv(bdg2 / "meters" / "cleaned" / f"{meter}_cleaned.csv", usecols=["timestamp", *ids],
                    parse_dates=["timestamp"])
    w = w[(w.timestamp.dt.date >= s) & (w.timestamp.dt.date <= e)]
    return [round(w[i].sum()) for i in ids]


# ---------- 질문 ----------
def build(bdg2: Path | None):
    lw, lm, tm = last_week(), last_month(), this_month()
    an = anomalies(lw, "electricity")
    a_id = an["ids"][0]                                          # 지난주 전기 이상 1위 → 데모 건물
    an_all = anomalies(lw)
    st = anomalies(lw, "steam")
    s_id = st["ids"][0] if st["ids"] else a_id
    big = B.sort_values("elec_kwh_2017", ascending=False).iloc[0].building_id
    sv = saving()
    sv_id = B.set_index("name").building_id[sv["top"][0]]
    A_, S_, G_, V_ = NAME[a_id], NAME[s_id], NAME[big], NAME[sv_id]

    items = [
        # 순위
        ("지난주 전기 사용량 Top 5 건물", "ranking", ranking("electricity", lw), {"demo": True}),
        ("지난주 면적당 전기 사용량 상위 5개 건물", "ranking", ranking("electricity", lw, per_sqm=True), {}),
        ("지난달 증기 사용량 Top 5 건물", "ranking", ranking("steam", lm), {}),
        ("지난주 냉수 사용량 상위 3곳", "ranking", ranking("chilledwater", lw, n=3), {}),
        ("이번 달 전기 사용량 가장 많은 건물 10개", "ranking", ranking("electricity", tm, n=10), {}),
        ("지난주 면적당 전기를 가장 적게 쓴 건물 5개", "ranking", ranking("electricity", lw, per_sqm=True, asc=True),
         {"note": "현재 하위권은 Lamb site의 멈춘 계량기(0 근처 값). 데이터 보완 후 다시 생성"}),
        ("11월 전기 사용량 Top 5 건물", "ranking", ranking("electricity", month(11)), {}),
        ("지난주 가스 사용량 Top 5 건물", "ranking", ranking("gas", lw), {"note": "가스·온수 라우팅 확인"}),
        ("지난주 온수 사용량 Top 5 건물", "ranking", ranking("hotwater", lw), {"note": "가스·온수 라우팅 확인"}),
        # 이상
        ("지난주 이상한 건물 있어?", "anomalies", an_all, {"demo": True}),
        ("지난주 전기 이상 건물 알려줘", "anomalies", an, {}),
        ("지난달 증기 이상 징후 보여줘", "anomalies", anomalies(lm, "steam"), {}),
        # 원인
        (f"{A_} 지난주 전기 왜 많이 썼어?", "explain", explain(a_id, lw, "electricity"), {"demo": True}),
        (f"{A_} 지난주 왜 이렇게 많이 썼어?", "explain", explain(a_id, lw), {"note": "미터 미지정 → 가장 많이 초과한 미터"}),
        (f"{S_} 지난주 증기 사용 왜 늘었어?", "explain", explain(s_id, lw, "steam"), {}),
        # 유사 건물
        (f"{A_} 비슷한 건물이랑 비교해줘", "similar", similar(a_id, lw), {"demo": True}),
        (f"{G_} 같은 유형 건물이랑 비교해줘", "similar", similar(big, lw), {}),
        # 기간 비교
        ("지난주 전기 사용량 작년이랑 비교해줘", "compare_period", compare("electricity", lw), {}),
        (f"{A_} 지난달 전기 작년 대비 어때?", "compare_period", compare("electricity", lm, a_id), {}),
        # 추이
        ("지난달 전기 일별 추이", "trend", trend_total("electricity", lm), {}),
        (f"{A_} 지난주 전기 추이 보여줘", "trend", trend_total("electricity", lw, a_id), {}),
        # 패턴·절감·현황
        ("소비 패턴 묶음 보여줘", "clusters", clusters(), {}),
        ("어디서 아낄 수 있어?", "saving", sv, {"demo": True}),
        (f"{V_} 절감 여지 얼마야?", "saving", saving(sv_id), {}),
        ("데이터 통합 현황 알려줘", "overview", {"buildings": len(B), "sites": B.site_id.nunique() if "site_id" in B else 1}, {}),
    ]
    rows = []
    for i, (q, intent, expect, extra) in enumerate(items, 1):
        rows.append({"id": f"q{i:02d}", "question": q, "intent": intent, "expect": expect,
                     "demo": extra.get("demo", False), **({"note": extra["note"]} if "note" in extra else {})})

    if bdg2:  # 순위 질문: 원본 합계와 비교 (이상값 제외 영향)
        for r, (_, intent, _, _) in zip(rows, items):
            if intent == "ranking" and "면적" not in r["question"]:
                meter = next(m for k, m in [("증기", "steam"), ("냉수", "chilledwater"), ("가스", "gas"),
                                            ("온수", "hotwater"), ("", "electricity")] if k in r["question"])
                p = {"지난달": lm, "이번 달": tm, "11월": month(11)}.get(next((k for k in ("지난달", "이번 달", "11월") if k in r["question"]), ""), lw)
                r["expect"]["raw_kwh"] = raw_sums(bdg2, meter, r["expect"]["ids"], p)
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bdg2", type=Path, help="BDG2 data 폴더 (원본 합계 비교용, 선택)")
    args = ap.parse_args()
    rows = build(args.bdg2)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows))
    print(f"{OUT.relative_to(ROOT)}: {len(rows)}문항 (데모 {sum(r['demo'] for r in rows)}), 기준일 {TODAY}, 건물 {len(B)}")
    for r in rows:
        print(f"  {r['id']} [{r['intent']}] {r['question']}")


if __name__ == "__main__":
    main()
