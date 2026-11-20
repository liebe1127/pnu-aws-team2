"""정답지 채점. 질문마다 /ask 응답의 의도(intent)와 위젯 숫자를 정답과 비교한다.

로컬 (규칙 모드, LLM 없음):   LLM_PROVIDER=rule python tests/golden/check_golden.py
로컬 (실제 LLM):             LLM_PROVIDER=claude_cli python tests/golden/check_golden.py
배포본:                      python tests/golden/check_golden.py --api https://<function-url> --key $TEAM2_API_KEY
옵션: --only q01,q13  --demo (데모 질문만)  --out report.json

정답 생성: python data_prep/make_golden.py  (데이터가 바뀌면 다시 생성)
판정: intent 일치 + 숫자(허용 오차 안) + 답변 문장에 핵심 이름 포함. 데모 질문이 하나라도 틀리면 종료 코드 1.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = Path(__file__).with_name("golden.jsonl")
METER_KO = {"electricity": "전기", "steam": "증기(난방)", "chilledwater": "냉수(냉방)", "hotwater": "온수(난방)", "gas": "가스"}
TOL = 0.005  # 상대 오차 0.5% (도구가 반올림해서 돌려준다)


def close(a, b, tol=TOL):
    try:
        a, b = float(a), float(b)
    except (TypeError, ValueError):
        return False
    return abs(a - b) <= max(abs(b) * tol, 1.0)


def widgets(r, typ):
    return [w for w in r.get("widgets", []) if w.get("type") == typ]


def kpi(r, label_prefix):
    for w in widgets(r, "kpi"):
        for d in w.get("data", []):
            if str(d.get("label", "")).startswith(label_prefix):
                return d
    return None


# ---------- 의도별 채점: (통과 여부, 설명) ----------
def check_ranking(r, x):
    bar = next(iter(widgets(r, "bar")), None)
    if not bar:
        return False, "bar 위젯 없음"
    got = [(d.get("building"), d.get("value")) for d in bar["data"]]
    names = [g[0] for g in got]
    if names != x["names"]:
        return False, f"순위 다름: {names} ≠ {x['names']}"
    bad = [n for (n, v), e in zip(got, x["values"]) if not close(v, e)]
    return (not bad), ("값 다름: " + ", ".join(bad)) if bad else f"1위 {names[0]}"


def check_anomalies(r, x):
    tbl = next((w for w in widgets(r, "table") if "excess_kwh" in (w.get("y") or [])), None)
    if not x["names"]:
        return (tbl is None or not tbl["data"]), "이상 없음 기대"
    if not tbl:
        return False, "이상 목록 표 없음"
    got = [(d["building"], d["meter"], d["excess_kwh"]) for d in tbl["data"]]
    exp = list(zip(x["names"], [METER_KO[m] for m in x["meters"]], x["excess"]))
    if [g[:2] for g in got] != [e[:2] for e in exp]:
        return False, f"목록 다름: {[g[:2] for g in got]} ≠ {[e[:2] for e in exp]}"
    bad = [g[0] for g, e in zip(got, exp) if not close(g[2], e[2])]
    return (not bad), ("초과량 다름: " + ", ".join(bad)) if bad else f"1위 {got[0][0]}·{got[0][1]}"


def check_explain(r, x):
    w = next(iter(widgets(r, "kpi")), None)
    if not w or METER_KO[x["meter"]] not in w.get("title", ""):
        return False, f"미터 다름 (기대 {METER_KO[x['meter']]}): {w.get('title') if w else '없음'}"
    a, e = kpi(r, "실제"), kpi(r, "예상")
    ok = a and e and close(a["value"], x["actual"]) and close(e["value"], x["expected"])
    return bool(ok), f"실제 {a and a['value']} / 예상 {e and e['value']} (기대 {x['actual']} / {x['expected']})"


def check_similar(r, x):
    d = kpi(r, "묶음 내 순위")
    if not d:
        return False, "순위 KPI 없음"
    ok = int(d["value"]) == x["rank"] and str(x["of"]) in str(d.get("unit", ""))
    return ok, f"{d['value']}{d.get('unit', '')} (기대 {x['rank']}/{x['of']}, {x['cluster']})"


def check_compare(r, x):
    d = kpi(r, "이번 기간")
    if not d:
        return False, "KPI 없음"
    ok = close(d["value"], x["now"]) and abs(float(d.get("delta_pct") or 0) - x["change_pct"]) <= 0.2
    return ok, f"{d['value']} kWh, {d.get('delta_pct')}% (기대 {x['now']}, {x['change_pct']}%)"


def check_trend(r, x):
    line = next((w for w in widgets(r, "line") if w.get("x") == "date"), None)
    if not line:
        return False, "일별 line 위젯 없음"
    total = sum(float(d.get("실제") or 0) for d in line["data"])
    return close(total, x["total"]), f"합계 {round(total)} (기대 {x['total']}, {x['days']}일)"


def check_clusters(r, x):
    tbl = next((w for w in widgets(r, "table") if "cluster" in (w.get("y") or [])), None)
    got = {d["cluster"]: d["n"] for d in tbl["data"]} if tbl else {}
    return got == x["counts"], f"{got}"


def check_saving(r, x):
    d = kpi(r, "월 절감 가능")
    want = x.get("total_kwh_month", x.get("saving_kwh_month"))
    return bool(d) and close(d["value"], want), f"{d and d['value']} kWh/월 (기대 {want})"


def check_overview(r, x):
    d = kpi(r, "건물")
    return bool(d) and int(d["value"]) == x["buildings"], f"{d and d['value']}개 (기대 {x['buildings']})"


CHECKS = {"ranking": check_ranking, "anomalies": check_anomalies, "explain": check_explain, "similar": check_similar,
          "compare_period": check_compare, "trend": check_trend, "clusters": check_clusters, "saving": check_saving,
          "overview": check_overview}
# 답변 문장에 꼭 나와야 하는 이름 (LLM이 숫자·이름을 지어내지 않았는지)
KEY_NAME = {"ranking": lambda x: x["names"][0], "anomalies": lambda x: x["names"][0] if x["names"] else None}


# ---------- 실행 ----------
def asker(api: str | None, key: str | None):
    if api:
        def ask(q):
            req = urllib.request.Request(api.rstrip("/") + "/ask", method="POST",
                                         data=json.dumps({"question": q, "userId": "golden"}).encode(),
                                         headers={"Content-Type": "application/json", **({"x-api-key": key} if key else {})})
            with urllib.request.urlopen(req, timeout=120) as res:
                return json.loads(res.read())
        return ask
    os.environ.setdefault("LLM_PROVIDER", "rule")
    os.environ.setdefault("TEAM2_STORE_DIR", "/tmp/team2-golden-store")
    sys.path.insert(0, str(ROOT))
    from backend import agent
    return agent.ask


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api")
    ap.add_argument("--key", default=os.environ.get("TEAM2_API_KEY"))
    ap.add_argument("--only")
    ap.add_argument("--demo", action="store_true")
    ap.add_argument("--out", type=Path)
    args = ap.parse_args()

    items = [json.loads(l) for l in GOLDEN.read_text().splitlines() if l.strip()]
    if args.only:
        items = [i for i in items if i["id"] in args.only.split(",")]
    if args.demo:
        items = [i for i in items if i["demo"]]
    ask = asker(args.api, args.key)

    report, demo_fail = [], False
    for it in items:
        t0 = time.time()
        try:
            r = ask(it["question"])
            err = r.get("error")
        except Exception as e:  # noqa: BLE001
            r, err = {}, str(e)
        sec = time.time() - t0
        intent_ok = r.get("intent") == it["intent"]
        if err:
            val_ok, why = False, f"오류: {err}"
        elif not intent_ok:
            val_ok, why = False, f"intent {r.get('intent')} (기대 {it['intent']})"
        else:
            val_ok, why = CHECKS[it["intent"]](r, it["expect"])
        name = KEY_NAME.get(it["intent"], lambda x: None)(it["expect"])
        name_ok = name is None or name in (r.get("answer") or "")
        ok = intent_ok and val_ok and name_ok
        demo_fail |= it["demo"] and not ok
        mark = "PASS" if ok else "FAIL"
        print(f"{mark} {it['id']}{'*' if it['demo'] else ' '} {sec:5.1f}s  {it['question']}\n      {why}"
              + ("" if name_ok else f" / 답변에 '{name}' 없음"))
        report.append({"id": it["id"], "question": it["question"], "ok": ok, "intent_ok": intent_ok,
                       "value_ok": val_ok, "name_ok": name_ok, "detail": why, "sec": round(sec, 1),
                       "answer": r.get("answer")})

    n_ok = sum(r["ok"] for r in report)
    demo = [r for r, it in zip(report, items) if it["demo"]]
    print(f"\n결과: {n_ok}/{len(report)} 통과 ({n_ok / max(len(report), 1):.0%}), "
          f"데모 {sum(r['ok'] for r in demo)}/{len(demo)}  — 기준: 데모 100%, 전체 80%+")
    if args.out:
        args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(1 if demo_fail else 0)


if __name__ == "__main__":
    main()
