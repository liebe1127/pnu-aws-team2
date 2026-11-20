"""표준 CSV 예시 데이터 생성기 (BDG2와 무관한 가상 대학, 정답을 아는 이상 징후 포함).

    python data_prep/examples/make_sample.py data_prep/examples/sample
    python data_prep/build.py --input data_prep/examples/sample --out /tmp/sample-out

일부러 BDG2와 다르게 만든다: 한국어 열 이름·미터 이름, 한국 공휴일, 2023~2024년, 캠퍼스 이름 한글,
겨울에만 쓰는 가스(계절 미터), 기상 자료 포함. 정답: '공학관' 전기가 2024-06-10~16 주에 +80%.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

ANOMALY_BUILDING = "공학관"
ANOMALY_WEEK = ("2024-06-10", "2024-06-16")
EXPECTED_TODAY = "2024-06-17"

BUILDINGS = [  # 건물ID, 건물명, 캠퍼스, 용도, 연면적, 기본부하kW, 주간추가kW, 가스여부
    ("A01", "공학관", "A캠퍼스", "강의·실험", 12000, 180, 420, True),
    ("A02", "인문관", "A캠퍼스", "강의", 8000, 40, 260, True),
    ("A03", "도서관", "A캠퍼스", "도서관", 10000, 90, 300, False),
    ("A04", "학생회관", "A캠퍼스", "복지", 6000, 60, 200, True),
    ("A05", "생명과학관", "A캠퍼스", "실험", 9000, 300, 250, True),
    ("A06", "체육관", "A캠퍼스", "체육", 7000, 30, 150, False),
    ("B01", "본관", "B캠퍼스", "행정", 5000, 35, 180, True),
    ("B02", "기숙사", "B캠퍼스", "기숙사", 11000, 150, 120, True),
    ("B03", "연구동", "B캠퍼스", "실험", 7500, 260, 200, False),
    ("B04", "강의동", "B캠퍼스", "강의", 6500, 25, 230, True),
]


def make(out: Path, seed: int = 7) -> Path:
    rng = np.random.default_rng(seed)
    out.mkdir(parents=True, exist_ok=True)
    hours = pd.date_range("2023-01-01", "2024-06-30 23:00", freq="h")
    doy = hours.day_of_year.values
    # 기온: 여름 28℃ / 겨울 -2℃ 안팎, 하루 변화 ±4℃
    temp = {site: 13 - 15 * np.cos(2 * np.pi * (doy - 15) / 365) + 4 * np.sin(2 * np.pi * (hours.hour.values - 9) / 24)
            + off + rng.normal(0, 1.2, len(hours)) for site, off in (("A캠퍼스", 0.0), ("B캠퍼스", -1.5))}
    pd.DataFrame([{"캠퍼스": s, "일시": t, "기온": round(v, 1)} for s, arr in temp.items() for t, v in zip(hours, arr)]
                 ).to_csv(out / "weather.csv", index=False)

    rows = []
    weekday = hours.day_of_week.values < 5
    work = (hours.hour.values >= 8) & (hours.hour.values < 19)
    month = hours.month.values
    term = ~np.isin(month, [1, 2, 7, 8])
    a0, a1 = pd.Timestamp(ANOMALY_WEEK[0]), pd.Timestamp(ANOMALY_WEEK[1]) + pd.Timedelta(hours=23)
    for bid, name, site, use, sqm, base, day, gas in BUILDINGS:
        t = temp[site]
        cool = np.clip(t - 22, 0, None) * day * 0.03
        heat = np.clip(16 - t, 0, None)
        elec = base + day * (weekday & work) * (0.6 + 0.4 * term) + cool + rng.normal(0, base * 0.05, len(hours))
        if name == ANOMALY_BUILDING:
            elec = np.where((hours >= a0) & (hours <= a1), elec * 1.8, elec)
        for ts, v in zip(hours, np.clip(elec, 0, None)):
            rows.append((bid, ts, "전기", round(float(v), 2)))
        if gas:  # 겨울에만 쓰는 난방 가스(여름엔 0) — 계절 미터가 삭제되지 않는지 시험
            g = heat * sqm * 0.004 * (1 + 0.5 * (weekday & work)) + rng.normal(0, 0.5, len(hours))
            g = np.where(heat > 0, np.clip(g, 0, None), 0.0)
            for ts, v in zip(hours, g):
                rows.append((bid, ts, "가스", round(float(v), 2)))
    pd.DataFrame(rows, columns=["건물ID", "측정시각", "미터", "사용량"]).to_csv(out / "meters.csv", index=False)
    pd.DataFrame([{"건물ID": b[0], "건물명": b[1], "캠퍼스": b[2], "용도": b[3], "연면적": b[4]} for b in BUILDINGS]
                 ).to_csv(out / "buildings.csv", index=False)
    (out / "dataset.json").write_text(json.dumps({
        "name": "테스트대학", "country": "KR", "default_site": "A캠퍼스",
        "breaks": [["07-01", "08-31"], ["12-22", "02-28"]], "closures": [["12-30", "01-02"]],
    }, ensure_ascii=False, indent=2))
    return out


if __name__ == "__main__":
    print(make(Path(sys.argv[1] if len(sys.argv) > 1 else "data_prep/examples/sample")))
