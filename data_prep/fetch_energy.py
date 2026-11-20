"""건축HUB 건물에너지(월별 전기·가스) 수집 → data_prep/raw/busan/energy_<kind>.csv

키: 환경변수 DATA_GO_KR_KEY (또는 저장소 루트 .env 의 같은 이름). 값은 출력하지 않는다.
대상: 장전동 상가가 많은 지번 상위 N개 × 최근 M개월. 이어받기 가능(이미 받은 조합은 건너뜀).
사용: python data_prep/fetch_energy.py --lots 60 --months 24 [--probe]
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import time
import urllib.parse
import urllib.request
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data_prep" / "raw" / "busan"
BASE = "https://apis.data.go.kr/1613000/BldEngyHubService"
OPS = {"electricity": "getBeElctyUsgInfo", "gas": "getBeGasUsgInfo"}
SIGUNGU, BJDONG = "26410", "10800"  # 금정구, 장전동


def api_key() -> str:
    k = os.environ.get("DATA_GO_KR_KEY", "")
    env = ROOT / ".env"
    if not k and env.exists():
        for line in env.read_text().splitlines():
            if line.startswith("DATA_GO_KR_KEY="):
                k = line.split("=", 1)[1].strip().strip('"')
    if not k:
        raise SystemExit("DATA_GO_KR_KEY 가 없습니다 (.env 또는 환경변수)")
    return k


def call(op: str, key: str, bun: str, ji: str, ym: str) -> list[dict]:
    q = {"serviceKey": key, "sigunguCd": SIGUNGU, "bjdongCd": BJDONG, "bun": bun, "ji": ji, "useYm": ym,
         "_type": "json", "numOfRows": "100", "pageNo": "1"}
    url = f"{BASE}/{op}?" + urllib.parse.urlencode(q, safe="%")
    with urllib.request.urlopen(url, timeout=20) as r:
        body = r.read().decode("utf-8", "replace")
    if body.lstrip().startswith("<"):
        raise RuntimeError(body[:300].replace(key, "***"))
    d = json.loads(body)
    resp = d.get("response", d)
    head = resp.get("header", {})
    if str(head.get("resultCode", "00")) not in ("00", "0", "000"):
        raise RuntimeError(f"{head.get('resultCode')} {head.get('resultMsg')}")
    items = (resp.get("body") or {}).get("items") or {}
    items = items.get("item", []) if isinstance(items, dict) else items
    return items if isinstance(items, list) else [items]


def months(n: int, end: str) -> list[str]:
    p = pd.Period(end, "M")
    return [(p - i).strftime("%Y%m") for i in range(n)][::-1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--lots", type=int, default=60)
    ap.add_argument("--months", type=int, default=24)
    ap.add_argument("--end", default="2026-08")
    ap.add_argument("--probe", action="store_true", help="지번 3개 × 2개월만 호출해 응답 형식 확인")
    ap.add_argument("--kinds", default="electricity,gas", help="수집할 종류(쉼표)")
    a = ap.parse_args()
    key = api_key()
    lots = pd.read_parquet(ROOT / "data" / "bs_lots.parquet").sort_values("stores", ascending=False)
    lots = lots.head(3 if a.probe else a.lots)
    yms = months(2 if a.probe else a.months, a.end)
    for kind, op in OPS.items():
        if kind not in a.kinds.split(","):
            continue
        out = RAW / f"energy_{kind}.csv"
        done = set()
        if out.exists():
            done = {(r["lot"], r["ym"]) for r in csv.DictReader(out.open())}
        new = not out.exists()
        with out.open("a", newline="") as f:
            w = csv.writer(f)
            if new:
                w.writerow(["lot", "ym", "kind", "usage", "raw"])
            calls = errs = 0
            for _, l in lots.iterrows():
                _, bun, ji = l.lot.split("-")
                for ym in yms:
                    if (l.lot, ym) in done:
                        continue
                    try:
                        items = call(op, key, bun, ji, ym)
                        calls += 1
                    except Exception as e:  # noqa: BLE001
                        errs += 1
                        print(f"[{kind}] {l.lot} {ym} 오류: {str(e)[:160]}")
                        if errs >= 5 and calls == 0:
                            raise SystemExit("연속 오류 — 키 활성화·파라미터를 확인하세요")
                        continue
                    if a.probe:
                        print(f"[{kind}] {l.lot} {ym} → {json.dumps(items, ensure_ascii=False)[:400]}")
                    usage = sum(float(it.get("useQty") or it.get("usage") or it.get("useAmt") or 0) for it in items) if items else None
                    w.writerow([l.lot, ym, kind, usage, json.dumps(items, ensure_ascii=False)[:500]])
                    time.sleep(0.05)
            print(f"[{kind}] 호출 {calls}, 오류 {errs}")


if __name__ == "__main__":
    main()
