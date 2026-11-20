"""backend/tools/analytics.py를 로컬 Parquet(DuckDB)로 실행해 본다. AWS 없이 개발·확인용.

    python data_prep/try_analytics.py
"""
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
os.environ.setdefault("LOCAL_PARQUET_DIR", str(ROOT / "data_prep" / "output"))
sys.path.insert(0, str(ROOT / "backend"))

from tools import analytics  # noqa: E402


def show(name, res):
    print(f"\n=== {name} ===\n{res['summary']}")
    for r in res["rows"][:6]:
        print(" ", json.dumps(r, ensure_ascii=False, default=str))


# 기준일 2017-12-15 기준 "지난주"
res = analytics.find_anomalies("2017-12-08", "2017-12-14")
show("find_anomalies 지난주 전기", res)
top = res["rows"][0]["building_id"]
show(f"explain_anomaly {top} 2017-12-13", analytics.explain_anomaly(top, "2017-12-13"))
show(f"similar_buildings {top}", analytics.similar_buildings(top))
show("find_anomalies 지난달 냉수", analytics.find_anomalies("2017-11-01", "2017-11-30", "chilledwater", 3))
show("explain_anomaly 데이터 없는 날", analytics.explain_anomaly(top, "2017-12-25"))

for bad in [lambda: analytics.similar_buildings("x'; DROP TABLE y; --"),
            lambda: analytics.find_anomalies("2017-12-01", "2017-12-07", "water")]:
    try:
        bad()
        print("검사 실패: 예외가 나야 함")
    except ValueError as e:
        print("입력 검사 OK:", e)
