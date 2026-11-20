"""팀(C) 부산대 가상 데이터 → 앱 입력.

입력: <src>/data/athena/{pnu_*, it_*}/part-0.parquet, <src>/data/pnu/{meta_pnu,anomalies}.json  (pnu_for_B_*.zip 을 푼 폴더)
출력:
  1. 캠퍼스 64개 건물 → 표준 CSV(data_prep/raw/pnu/csv) → build.py → data/ 앱 표 (브리핑·순위·이상·비교)
  2. IT관 176호실 → data/it_*.parquet (트윈 API·호실 도구) + data/twin_anomalies.json (팀이 주입한 이상)
사용: python data_prep/import_pnu.py [--src data_prep/raw/pnu] && ./data_prep/run.sh data_prep/raw/pnu/csv
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
SITE = "장전캠퍼스"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", type=Path, default=ROOT / "data_prep" / "raw" / "pnu")
    ap.add_argument("--data", type=Path, default=ROOT / "data")
    a = ap.parse_args()
    ath = a.src / "data" / "athena"
    meta = json.loads((a.src / "data" / "pnu" / "meta_pnu.json").read_text())

    # 1) 캠퍼스 → 표준 CSV
    csv = a.src / "csv"
    csv.mkdir(parents=True, exist_ok=True)
    b = pd.read_parquet(ath / "pnu_buildings" / "part-0.parquet")
    pd.DataFrame({"building_id": b.building_code.astype(str), "name": b.name, "site": SITE,
                  "use": b.cnu_group.fillna("기타"), "sqm": b.sqm, "country": "KR"}).to_csv(csv / "buildings.csv", index=False)
    h = pd.read_parquet(ath / "pnu_hourly" / "part-0.parquet")
    meter = h.meter if "meter" in h else "electricity"  # 2026-11-20부터 전기·가스 (meter 열), 그 전 zip은 전기만
    pd.DataFrame({"building_id": h.building_code.astype(str), "timestamp": h.ts.dt.strftime("%Y-%m-%d %H:%M"),
                  "meter": meter, "value": h.kwh}).to_csv(csv / "meters.csv", index=False)
    # 기온: air_temp 열이 있으면 캠퍼스 시간별 기온 → weather.csv (build.py가 난방도·냉방도로 예상 사용량을 보정)
    wf = csv / "weather.csv"
    if "air_temp" in h and h.air_temp.notna().any():
        w = h.groupby("ts", as_index=False).air_temp.mean()
        pd.DataFrame({"site": SITE, "timestamp": w.ts.dt.strftime("%Y-%m-%d %H:%M"),
                      "air_temp": w.air_temp.round(2)}).to_csv(wf, index=False)
        print(f"기온: {len(w):,}시간 ({w.air_temp.min():.1f} ~ {w.air_temp.max():.1f}℃) → {wf}")
    elif wf.exists():
        wf.unlink()  # 옛 기온 파일이 남아 잘못 쓰이지 않게
    # 방학 구간 = 팀 데이터 it_room_daily.term == '방학'인 날짜의 연속 구간 (캠퍼스·호실이 같은 학사일정을 쓴다)
    t = pd.read_parquet(ath / "it_room_daily" / "part-0.parquet", columns=["date", "term"]).drop_duplicates("date")
    off = sorted(pd.to_datetime(t[t.term == "방학"].date).dt.date)
    breaks = []
    for d in off:
        if breaks and (d - breaks[-1][1]).days == 1:
            breaks[-1][1] = d
        else:
            breaks.append([d, d])
    breaks = [[x.strftime("%m-%d"), y.strftime("%m-%d")] for x, y in breaks]
    (csv / "dataset.json").write_text(json.dumps({
        "name": "부산대 장전캠퍼스 (가상)", "country": "KR", "timezone": "Asia/Seoul", "default_site": SITE,
        "breaks": breaks, "closures": [],
        "today": meta.get("today"),
        "unit_note": meta.get("label", "가상 데이터") + " · 단위 kWh(시간 합계)",
    }, ensure_ascii=False, indent=2))
    print(f"캠퍼스 CSV: 건물 {len(b)} · 시간 행 {len(h):,} → {csv}")

    # 2) IT관 호실 표(앱이 그대로 읽음)
    a.data.mkdir(exist_ok=True)
    for t in ("it_rooms", "it_room_hourly", "it_room_daily", "it_room_monthly"):
        shutil.copy(ath / t / "part-0.parquet", a.data / f"{t}.parquet")
    anoms = json.loads((a.src / "data" / "pnu" / "anomalies.json").read_text())
    (a.data / "twin_anomalies.json").write_text(json.dumps({"label": meta.get("label"), "today": meta.get("today"),
                                                            "injected": anoms}, ensure_ascii=False, indent=2))
    print("IT관 호실 표 4개 + twin_anomalies.json →", a.data)


if __name__ == "__main__":
    main()
