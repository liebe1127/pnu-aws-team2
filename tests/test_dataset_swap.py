"""데이터 교체 시험: BDG2가 아닌 표준 CSV(가상 대학)를 넣어도 전처리 → 앱 → 질문이 그대로 동작하는가.

느린 시험(전처리 수 초)이라 한 번 만들어 모듈 단위로 공유한다. 백엔드는 설정을 import 때 읽으므로
다른 데이터 폴더로 띄운 별도 파이썬 프로세스에서 확인한다.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

import pandas as pd
import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "data_prep" / "examples"))
import make_sample as S  # noqa: E402


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    src = S.make(tmp_path_factory.mktemp("csv"))
    out = tmp_path_factory.mktemp("out")
    r = subprocess.run([sys.executable, str(ROOT / "data_prep" / "build.py"), "--input", str(src), "--out", str(out)],
                       capture_output=True, text=True, timeout=600)
    assert r.returncode == 0, r.stdout[-2000:] + r.stderr[-2000:]
    return out


def run_app(out: Path, code: str) -> dict:
    env = {**os.environ, "TEAM2_DATA_DIR": str(out), "LLM_PROVIDER": "rule", "QUERY_ENGINE": "duckdb",
           "TEAM2_STORE": "file", "TEAM2_STORE_DIR": str(out / "store")}
    r = subprocess.run([sys.executable, "-c", "import json\n" + code], cwd=ROOT, env=env, capture_output=True, text=True, timeout=300)
    assert r.returncode == 0, r.stderr[-3000:]
    return json.loads(r.stdout.strip().splitlines()[-1])


def test_meta_from_data(built):
    meta = json.loads((built / "meta.json").read_text())
    assert meta["name"] == "테스트대학"
    assert meta["today"] == S.EXPECTED_TODAY  # 정답 이상 주의 다음 월요일
    assert meta["period"] == ["2023-01-01", "2024-06-30"]
    assert set(meta["sites"]) == {"A캠퍼스", "B캠퍼스"} and meta["default_site"] == "A캠퍼스"
    assert set(meta["meters"]) == {"electricity", "gas"}  # 한국어 미터 이름 → 표준 이름


def test_seasonal_gas_kept(built):
    d = pd.read_parquet(built / "energy_daily.parquet")
    gas_bldgs = {b[0] for b in S.BUILDINGS if b[7]}
    assert gas_bldgs <= set(d[d.meter == "gas"].building_id)  # 여름 0인 가스도 삭제되지 않는다


def test_app_finds_injected_anomaly(built):
    res = run_app(built, """
from backend import agent, handler
from backend.tools import analytics as A
b = agent.briefing()
ex = A.explain(A.resolve_buildings('공학관'), meter='electricity', period_name='last_week').facts
st, meta = handler.route('GET', '/meta', {}, None, {})
print(json.dumps({'top': b['widgets'][0]['data'][1]['label'] if b['widgets'] else '', 'answer': b['answer'],
  'excess': ex['excess_pct'], 'period': ex['period'], 'name': meta['name'], 'sites': [s['site'] for s in meta['sites']],
  'nb': len(meta['buildings'])}, ensure_ascii=False))
""")
    assert "공학관" in res["top"] or "공학관" in res["answer"]
    assert res["excess"] is not None and res["excess"] > 50  # 주입한 +80%
    assert res["period"].startswith("2024-06-10")
    assert res["name"] == "테스트대학" and set(res["sites"]) == {"A캠퍼스", "B캠퍼스"} and res["nb"] == 6


def test_questions_work_on_new_data(built):
    res = run_app(built, """
from backend import agent
out = {}
for q, site in [('지난주 전기 Top 3', None), ('B캠퍼스 지난주 전기 Top 3', None), ('공학관 왜 많이 썼어?', None),
                ('비슷한 건물이랑 비교해 줘', None), ('소비 패턴 묶음 보여줘', None), ('데이터 통합 현황', None),
                ('어디서 아낄 수 있어?', None), ('공학관 작년 같은 주랑 비교', None), ('1월 가스 사용량 가장 많은 건물 3개', 'A캠퍼스')]:
    hist = [{'role': 'user', 'content': '공학관 왜 많이 썼어?'}] if q.startswith('비슷한') else []
    r = agent.ask(q, hist, site)
    names = [row.get('building') for w in r['widgets'] if w['type'] in ('table', 'bar') for row in w['data'] if row.get('building')]
    out[q] = {'intent': r['intent'], 'n': len(r['widgets']), 'names': names, 'answer': r['answer']}
print(json.dumps(out, ensure_ascii=False))
""")
    for q, r in res.items():
        assert r["n"] > 0 and "조회하지 못했어요" not in r["answer"], (q, r)
    assert set(res["B캠퍼스 지난주 전기 Top 3"]["names"]) <= {"본관", "기숙사", "연구동", "강의동"}
    assert set(res["지난주 전기 Top 3"]["names"]) <= {b[1] for b in S.BUILDINGS if b[2] == "A캠퍼스"}
    assert res["공학관 왜 많이 썼어?"]["intent"] == "explain"
    assert res["비슷한 건물이랑 비교해 줘"]["intent"] == "similar"


def test_bad_input_says_which_column(tmp_path):
    (tmp_path / "buildings.csv").write_text("건물ID,캠퍼스\nX,A\n")
    (tmp_path / "meters.csv").write_text("건물ID,측정시각,미터,사용량\nX,2024-01-01 00:00,전기,1\n")
    r = subprocess.run([sys.executable, str(ROOT / "data_prep" / "build.py"), "--input", str(tmp_path), "--out", str(tmp_path / "o")],
                       capture_output=True, text=True, timeout=120)
    assert r.returncode != 0 and "필요한 열이 없습니다" in r.stderr


def test_month_resolves_to_data_year(built):
    res = run_app(built, """
from backend import agent
r = agent.ask('1월 가스 사용량 가장 많은 건물 3개', None, 'A캠퍼스')
print(json.dumps({'title': ' '.join(w['title'] for w in r['widgets']), 'intent': r['intent']}, ensure_ascii=False))
""")
    assert res["intent"] == "ranking" and "2024-01-01" in res["title"]
