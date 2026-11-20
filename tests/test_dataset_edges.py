"""데이터 교체 경계 사례(교차 검수 지적): 문자열 ID, 가스만 있는 건물, 시간대 붙은 시각, 중복 행,
15분 표본 누락, 연면적 0, 기상 없음, 모르는 미터, 윤일 기준일."""
import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parent.parent
BUILD = [sys.executable, str(ROOT / "data_prep" / "build.py")]


def write(folder: Path, *, unknown_meter=False):
    folder.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(1)
    pd.DataFrame({"건물ID": ["001", "002", "003", "004", "005"], "건물명": ["가관", "나관", "다관", "라관", "마관"],
                  "캠퍼스": ["본캠"] * 5, "용도": ["강의"] * 5, "연면적": ["5000", "6000", "0", "7000", "8000"]}
                 ).to_csv(folder / "buildings.csv", index=False)
    idx15 = pd.date_range("2023-01-01", "2024-03-03 23:45", freq="15min")
    rows = []
    for bid, base in (("001", 40), ("002", 55), ("003", 30), ("005", 70)):
        v = base + 30 * ((idx15.hour >= 9) & (idx15.hour < 18) & (idx15.day_of_week < 5)) + rng.normal(0, 2, len(idx15))
        rows.append(pd.DataFrame({"건물ID": bid, "측정시각": idx15.strftime("%Y-%m-%dT%H:%M:%S+09:00"),
                                  "미터": "전기", "사용량": np.round(v / 4, 3)}))
    gas = np.where(idx15.month.isin([12, 1, 2]), 20 + rng.normal(0, 1, len(idx15)), 0.0)  # 가스만 있는 건물, 겨울만
    rows.append(pd.DataFrame({"건물ID": "004", "측정시각": idx15.strftime("%Y-%m-%d %H:%M"), "미터": "가스",
                              "사용량": np.round(gas / 4, 3)}))
    m = pd.concat(rows, ignore_index=True)
    m = pd.concat([m, m.iloc[:500]])  # 중복 행
    drop = m["건물ID"].eq("002") & m["측정시각"].str.contains(":45:") & m["측정시각"].str.startswith("2023-06")
    m = m[~drop]  # 002의 2023-06 매시 :45 표본 누락 → 그 시간은 결측이어야
    if unknown_meter:
        m.loc[m.index[:3], "미터"] = "electrcity"
    m.to_csv(folder / "meters.csv", index=False)
    (folder / "dataset.json").write_text(json.dumps({"name": "경계대학", "country": "KR", "today": "2024-03-01"}, ensure_ascii=False))
    return folder


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    src = write(tmp_path_factory.mktemp("edge"))
    out = tmp_path_factory.mktemp("edge-out")
    r = subprocess.run(BUILD + ["--input", str(src), "--out", str(out)], capture_output=True, text=True, timeout=600)
    assert r.returncode == 0, r.stdout[-2500:] + r.stderr[-2500:]
    return out, r.stdout


def test_ids_gas_only_and_meta(built):
    out, log = built
    b = pd.read_parquet(out / "buildings.parquet")
    assert set(b.building_id) == {"001", "002", "003", "004", "005"}  # '001' 보존, 가스만 있는 004 유지
    assert pd.isna(b.set_index("building_id").loc["004", "cluster"])  # 전기 없음 → 묶음만 비어 있음
    d = pd.read_parquet(out / "energy_daily.parquet")
    assert (d[(d.building_id == "004") & (d.meter == "gas")].kwh > 0).any()  # 기상 없어도 겨울 가스 유지
    assert "중복" in log and "연면적" in log


def test_15min_missing_samples_not_counted(built):
    out, _ = built
    d = pd.read_parquet(out / "energy_daily.parquet").set_index(["building_id", "date"])
    jun = d.loc[("002", pd.Timestamp("2023-06-14"))]
    may = d.loc[("002", pd.Timestamp("2023-05-17"))]
    # 6월은 매시 표본 1개씩 빠짐 → 하루가 결측(NaN)이어야 하고, 25% 작은 값으로 들어가면 안 된다
    assert pd.isna(jun.kwh) and may.kwh > 0


def test_app_on_edge_data(built):
    out, _ = built
    env = {**os.environ, "TEAM2_DATA_DIR": str(out), "LLM_PROVIDER": "rule", "QUERY_ENGINE": "duckdb",
           "TEAM2_STORE": "file", "TEAM2_STORE_DIR": str(out / "store")}
    code = """
import json
from backend import agent
res = {}
for q in ['가관 작년 같은 주랑 비교', '어제 전기 사용량 추이', '지난주 전기 Top 3', '라관 비슷한 건물이랑 비교해 줘',
          '어디서 아낄 수 있어?', '데이터 통합 현황', '지난주 이상한 건물 있어?']:
    r = agent.ask(q)
    res[q] = {'n': len(r['widgets']), 'answer': r['answer'][:120]}
    if q == '데이터 통합 현황':
        res[q]['period'] = next(card for w in r['widgets'] if w['type'] == 'kpi'
                               for card in w['data'] if card['label'] == '기간')
b = agent.briefing()
res['briefing'] = {'n': len(b['widgets']), 'answer': b['answer'][:120]}
print(json.dumps(res, ensure_ascii=False))
"""
    r = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stderr[-3000:]  # 윤일(2024-03-01 → 작년 2/29) 등에서 예외 없이
    res = json.loads(r.stdout.strip().splitlines()[-1])
    assert res["데이터 통합 현황"]["n"] == 3
    assert res["데이터 통합 현황"]["period"] == {
        "label": "기간", "value": 428, "unit": "일", "sub": "2023-01-01 ~ 2024-03-03 시간 단위"}
    assert "패턴" in res["라관 비슷한 건물이랑 비교해 줘"]["answer"] or res["라관 비슷한 건물이랑 비교해 줘"]["n"] == 0


def test_unknown_meter_rejected(tmp_path):
    src = write(tmp_path / "bad", unknown_meter=True)
    r = subprocess.run(BUILD + ["--input", str(src), "--out", str(tmp_path / "o")], capture_output=True, text=True, timeout=300)
    assert r.returncode != 0 and "모르는 미터 이름" in r.stderr
