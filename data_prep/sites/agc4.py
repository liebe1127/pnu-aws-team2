"""스마트팜 데모 현장: 4th Autonomous Greenhouse Challenge(2024, WUR Bleiswijk) 공개 시계열 → 표준 CSV.

출처: https://data.4tu.nl/datasets/fa102772-32db-4b30-bace-12f2016722ce/1  (CC BY 4.0, 로그인 없음)
  Maree et al., "Autonomous Greenhouse Cultivation of Dwarf Tomato ..." — 온실 6동, 팀마다 다른 AI 제어 전략, 5분 간격

입력: data_prep/raw/agc4/ (zip을 푼 폴더: timeseries/<팀>.csv, timeseries/weather.csv)
출력: sites/agc4/data/{buildings,meters,weather}.csv + dataset.json  (data_prep/adapters.py 표준 형식)

변환 규칙 (화면·답변에 그대로 밝힌다)
- 동(구역) = 온실 칸 6개(3.01 ~ 3.08), 이름 = "<칸> <팀>"
- 미터: 조명 전기(energy/electricity_use.lighting, kWh) → electricity, 난방(energy/energy_use.heating, MJ) → hotwater(온수 파이프 난방, ÷3.6 = kWh)
- 값은 **m²당**으로 보인다(조명 최대 0.004 kWh/5분 ≈ 48 W/m²) → 단위를 Wh/m² 로 (×1000). 칸 면적을 몰라 전체 kWh로 바꾸지 않는다
- 면적(sqm)은 명목값 1000: 파이프라인의 'm²당 kWh' = 값/1000 = 실제 kWh/m² 가 되어 단위 검사·면적당 비교가 그대로 맞다
- 5분 → 1시간 합, 시각은 Europe/Amsterdam 지역 시각(서머타임 섞인 표기 정리)
- 외기온 weather/air_temperature.outside → 시간 평균 → weather.csv
- 이상은 주입하지 않는다. 칸마다 제어 전략이 달라 '이상'은 장애가 아니라 전략 차이일 수 있다
사용: python data_prep/sites/agc4.py [--src data_prep/raw/agc4] [--out sites/agc4/data]
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
TEAMS = {"tomatonuts": "3.01", "mugrow": "3.02", "agrifusion": "3.03", "reference": "3.06", "ideas": "3.07", "trigger": "3.08"}
COLS = {"energy/electricity_use.lighting": ("electricity", 1.0), "energy/energy_use.heating": ("hotwater", 1 / 3.6)}
TZ = "Europe/Amsterdam"
SITE = "Bleiswijk 연구온실"


def _local(ts: pd.Series) -> pd.Series:
    return pd.to_datetime(ts, utc=True).dt.tz_convert(TZ).dt.tz_localize(None)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", type=Path, default=ROOT / "data_prep" / "raw" / "agc4")
    ap.add_argument("--out", type=Path, default=ROOT / "sites" / "agc4" / "data")
    a = ap.parse_args()
    ts_dir = a.src / "timeseries"
    a.out.mkdir(parents=True, exist_ok=True)

    rows, bld = [], []
    for team, comp in TEAMS.items():
        d = pd.read_csv(ts_dir / f"{team}.csv", usecols=["time", *COLS])
        d["ts"] = _local(d.pop("time")).dt.floor("h")
        h = d.groupby("ts").sum(min_count=1)  # 5분 값 → 1시간 합
        for col, (meter, k) in COLS.items():
            v = (h[col] * k * 1000).round(4)  # kWh/m² → Wh/m²
            rows.append(pd.DataFrame({"building_id": comp, "timestamp": v.index.strftime("%Y-%m-%d %H:%M"),
                                      "meter": meter, "value": v.values}))
        bld.append({"building_id": comp, "name": f"{comp} {team.capitalize()}", "site": SITE,
                    "use": "온실(왜성 토마토)", "sqm": 1000.0, "country": "NL"})
    m = pd.concat(rows).dropna(subset=["value"])
    m.to_csv(a.out / "meters.csv", index=False)
    pd.DataFrame(bld).to_csv(a.out / "buildings.csv", index=False)

    w = pd.read_csv(ts_dir / "weather.csv", usecols=["time", "weather/air_temperature.outside"])
    w["ts"] = _local(w.pop("time")).dt.floor("h")
    w = w.groupby("ts", as_index=False)["weather/air_temperature.outside"].mean()
    pd.DataFrame({"site": SITE, "timestamp": w.ts.dt.strftime("%Y-%m-%d %H:%M"),
                  "air_temp": w["weather/air_temperature.outside"].round(2)}).to_csv(a.out / "weather.csv", index=False)

    last = pd.to_datetime(m.timestamp).max().normalize()
    (a.out / "dataset.json").write_text(json.dumps({
        "name": "스마트팜 데모 · 네덜란드 연구온실 6동 (공개 데이터)", "country": "NL", "timezone": TZ, "default_site": SITE,
        "breaks": [], "closures": [], "today": (last - pd.Timedelta(days=1)).date().isoformat(),
        "unit_note": "4th Autonomous Greenhouse Challenge(2024, CC BY 4.0) · 값은 m²당 Wh(조명 전기·온수 난방)",
    }, ensure_ascii=False, indent=2))
    print(f"동 {len(bld)} · 시간 행 {len(m):,} (미터 {sorted(m.meter.unique())}) · 기온 {len(w):,}시간 "
          f"{w.iloc[:, 1].min():.1f}~{w.iloc[:, 1].max():.1f}℃ · 기간 {m.timestamp.min()} ~ {m.timestamp.max()} → {a.out}")


if __name__ == "__main__":
    main()
