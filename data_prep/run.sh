#!/usr/bin/env bash
# 데이터 교체 한 번에: 입력 폴더 → 앱 표(data/) → Athena 업로드 폴더 → 열 검사 → 로컬 시험
#   ./data_prep/run.sh <입력 폴더>          예) ./data_prep/run.sh my_csv     (표준 CSV, docs/data-format.md)
#   ./data_prep/run.sh                       (기본: data_prep/raw 의 BDG2 원본)
# 끝나면 배포 담당이: ./infra/06_data_tables.sh data/athena --replace --recreate && ./infra/deploy_backend.sh
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-.venv/bin/python}"
IN="${1:-data_prep/raw}"
"$PY" data_prep/build.py --input "$IN" --out data
rm -rf data/athena
"$PY" data_prep/export_athena.py --src data
"$PY" infra/check_parquet.py data/athena
LLM_PROVIDER=rule "$PY" - <<'PY'
from backend import agent
from backend.tools import analytics as A
b = agent.briefing()
print("기본 캠퍼스:", A.default_site(), "| 브리핑:", b["answer"][:120])
for q in ["지난주 전기 Top 3", "지난주 이상한 건물 있어?", "데이터 통합 현황"]:
    r = agent.ask(q)
    assert r["widgets"] or "없어요" in r["answer"], q
    print("OK", q, "→", r["intent"])
PY
echo "완료: data/ 갱신, data/athena 준비, 로컬 질문 확인"
