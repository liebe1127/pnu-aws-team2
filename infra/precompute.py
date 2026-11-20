"""배포 시점에 '항상 같은 답'인 GET 응답을 미리 계산해 Lambda 패키지에 넣는다 (B).

데이터는 배포 사이에 바뀌지 않으므로 첫 화면 요청(/meta, /briefing, /twin/anomalies, /twin 주별)은
매번 Athena·LLM을 부를 필요가 없다. 여기서 로컬 data/(Athena에 올린 것과 같은 Parquet)로 한 번 계산하고,
handler.py 가 같은 요청이 오면 이 파일을 바로 돌려준다. 질문(/ask)·방 상세(/twin/room)는 그대로 실시간.

사용: python infra/precompute.py <출력 폴더>   (deploy_backend.sh 가 부름)
  - 브리핑 문장은 Lambda와 같은 Bedrock 모델(infra/.model_id)로 쓴다. 실패하면 agent가 템플릿 문장으로 대신한다.
"""
from __future__ import annotations

import json
import os
import sys
import time
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("QUERY_ENGINE", "duckdb")
os.environ.setdefault("TEAM2_STORE", "file")
os.environ.setdefault("LLM_PROVIDER", "bedrock")
if not os.environ.get("MODEL_ID") and (ROOT / "infra" / ".model_id").exists():
    os.environ["MODEL_ID"] = (ROOT / "infra" / ".model_id").read_text().strip()


def twin_weeks(first: date, last: date) -> list[tuple[str, int]]:
    """화면 weekSpan()과 같은 규칙: 월요일 시작 주를 데이터 기간으로 자른 (start, days)."""
    out, mon = [], first - timedelta(days=first.weekday())
    while mon <= last:
        start = max(mon, first)
        end = min(mon + timedelta(days=6), last)
        out.append((start.isoformat(), (end - start).days + 1))
        mon += timedelta(days=7)
    return out


def main() -> None:
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    from backend import handler  # noqa: E402  (환경변수 설정 뒤 import)
    from backend.tools import twin

    keys = ["/meta", "/briefing", "/twin/anomalies?top=8"]
    if (Path(handler.config.DATA_DIR) / "it_room_hourly.parquet").exists():
        keys += [f"/twin?start={s}&days={n}" for s, n in twin_weeks(*twin.PERIOD)]
    index = {}
    for i, key in enumerate(keys):
        path, _, qs = key.partition("?")
        query = dict(kv.split("=", 1) for kv in qs.split("&") if kv)
        t0 = time.time()
        status, body = handler.route("GET", path, query, None, {}, use_precomputed=False)
        if status != 200:
            print(f"건너뜀 {key}: {status}")
            continue
        name = f"{i:03d}.json"
        (out / name).write_text(json.dumps(body, ensure_ascii=False, default=str))
        index[key] = name
        print(f"{key}  {time.time() - t0:.1f}s")
    (out / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1))
    print(f"OK: 미리 계산 {len(index)}개 → {out}")


if __name__ == "__main__":
    main()
