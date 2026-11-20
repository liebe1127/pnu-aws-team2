"""배포 시점에 '항상 같은 답'인 GET 응답을 미리 계산해 Lambda 패키지에 넣는다 (B).

데이터는 배포 사이에 바뀌지 않으므로 첫 화면 요청(/meta, /briefing, /twin/anomalies, /twin 주별)과
브리핑에서 바로 누르는 질문(우선 조사 후보 '<건물> 왜 많이 썼어?', 브리핑 추천 질문)은 매번 Athena·LLM을 부를 필요가 없다.
여기서 로컬 data/(Athena에 올린 것과 같은 Parquet)로 한 번 계산하고, handler.py 가 같은 요청이 오면 이 파일을 바로 돌려준다.
그 밖의 질문(/ask)·방 상세(/twin/room)는 그대로 실시간.

사용: python infra/precompute.py <출력 폴더> [--dataset <현장 id>]   (deploy_backend.sh 가 현장마다 부름. 기본 pnu)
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
MAP_QUESTIONS_MAX = 8  # 지도 주의 건물 클릭 질문을 미리 답해 둘 최대 개수
sys.path.insert(0, str(ROOT))
os.environ.setdefault("QUERY_ENGINE", "duckdb")
os.environ.setdefault("TEAM2_STORE", "file")
os.environ.setdefault("LLM_PROVIDER", "bedrock")
os.environ.setdefault("TEAM2_STORE_DIR", "/tmp/team2-precompute-store")  # 미리 답하기의 질문 이력이 로컬 저장소에 섞이지 않게
if not os.environ.get("MODEL_ID") and (ROOT / "infra" / ".model_id").exists():
    os.environ["MODEL_ID"] = (ROOT / "infra" / ".model_id").read_text().strip()
# 미리 답하는 문장도 Lambda와 같은 Bedrock Guardrail을 거친다 (07_guardrail.sh가 만든 값)
for env, name in (("GUARDRAIL_ID", ".guardrail_id"), ("GUARDRAIL_VERSION", ".guardrail_version")):
    if not os.environ.get(env) and (ROOT / "infra" / name).exists():
        os.environ[env] = (ROOT / "infra" / name).read_text().strip()


def twin_weeks(first: date, last: date) -> list[tuple[str, int]]:
    """화면 weekSpan()과 같은 규칙: 월요일 시작 주를 데이터 기간으로 자른 (start, days)."""
    out, mon = [], first - timedelta(days=first.weekday())
    while mon <= last:
        start = max(mon, first)
        end = min(mon + timedelta(days=6), last)
        out.append((start.isoformat(), (end - start).days + 1))
        mon += timedelta(days=7)
    return out


def tool_failed(body: dict) -> bool:
    """도구·SQL 단계가 실패한 답인지 (agent가 trace output_summary를 '오류: …'로 남김)."""
    return any(t.get("step") in ("tool", "sql") and str(t.get("output_summary", "")).startswith("오류")
               for t in body.get("trace") or [])


def briefing_questions(briefing: dict) -> list[str]:
    """화면이 보내는 문장 그대로: 후보 행의 q(기간 포함), 없으면 추천 질문 중 '<이름> …왜 많이 썼어?', 그것도 없으면 '<이름> 왜 많이 썼어?'."""
    sug = [str(s).strip() for s in briefing.get("suggestions") or [] if str(s).strip()]
    bar = next((w for w in briefing.get("widgets") or [] if w.get("type") == "bar" and w.get("y") == "excess_kwh"), None)
    qs = []
    for row in (bar or {}).get("data", [])[:3]:
        name = str(row.get("label"))
        if row.get("q"):  # 백엔드가 준 질문(기간 포함) = 화면이 그대로 보내는 문장
            qs.append(str(row["q"]))
            continue
        qs.append(next((s for s in sug if s.startswith(f"{name} ") and s.endswith("왜 많이 썼어?")), f"{name} 왜 많이 썼어?"))
    # 캠퍼스 지도에서 주의·이상으로 칠한 건물을 누르면 보내는 질문(행의 q). 배포 시간·비용 때문에 증가율 큰 순 MAP_QUESTIONS_MAX개만
    cmap = next((w for w in briefing.get("widgets") or [] if w.get("type") == "campus_map"), None)
    marked = sorted((r for r in (cmap or {}).get("data", []) if r.get("q")), key=lambda r: -(r.get("value") or 0))
    mq = [str(r["q"]) for r in marked[:MAP_QUESTIONS_MAX]]
    return list(dict.fromkeys(qs + sug + mq))


def main() -> None:
    out = Path(sys.argv[1])
    ds = sys.argv[sys.argv.index("--dataset") + 1] if "--dataset" in sys.argv else "pnu"
    out.mkdir(parents=True, exist_ok=True)
    from backend import handler, profile  # noqa: E402  (환경변수 설정 뒤 import)
    from backend.tools import twin

    with profile.use(ds):
        _main(out, ds, handler, twin)


def _main(out: Path, ds: str, handler, twin) -> None:

    keys = ["/meta", "/briefing", "/twin/anomalies?top=8"]
    if (Path(handler.config.DATA_DIR) / "it_room_hourly.parquet").exists():
        keys += [f"/twin?start={s}&days={n}" for s, n in twin_weeks(*twin.period())]
    index: dict[str, str] = {}

    def save(key: str, body) -> None:
        name = f"{len(index):03d}.json"
        (out / name).write_text(json.dumps(body, ensure_ascii=False, default=str))
        index[key] = name

    briefing = None
    for key in keys:
        path, _, qs = key.partition("?")
        query = dict(kv.split("=", 1) for kv in qs.split("&") if kv)
        t0 = time.time()
        try:
            status, body = handler.route("GET", path, {**query, "dataset": ds}, None, {}, use_precomputed=False)
        except handler.HTTPError as e:  # 예: 호실(트윈) 데이터가 없는 현장의 /twin/* → 404
            status, body = e.status, None
        if status != 200:
            print(f"건너뜀 {key}: {status}")
            continue
        save(key, body)
        briefing = body if path == "/briefing" else briefing
        print(f"{key}  {time.time() - t0:.1f}s")

    # 브리핑에서 바로 누르는 질문(우선 조사 후보 = 화면이 접속하자마자 1순위를 자동 조사, 추천 질문)도 미리 답해 둔다
    from backend import profile  # 환경변수 설정 뒤 import(main과 같은 이유)
    with profile.use(ds):
        demo_qs = list(profile.prof().get("demo_questions") or [])  # 발표 질문(site.yaml demo_questions)
    for q in list(dict.fromkeys(demo_qs + briefing_questions(briefing or {}))):
        t0 = time.time()
        for _ in range(3):  # 질문 이해(LLM)가 가끔 잘못된 인자를 내 도구가 실패한다 → 실패 답은 저장하지 않고 다시 시도
            status, body = handler.route("POST", "/ask", {}, {"question": q, "userId": "precompute", "dataset": ds}, {},
                                         use_precomputed=False)
            if status == 200 and body.get("answer") and not tool_failed(body):
                break
        else:
            print(f"건너뜀 /ask {q}: {status} (도구 오류 → 요청 때 실시간으로 답함)")
            continue
        body.pop("pin_suggestion", None)  # 사용자별 값 → 요청 때 계산
        save(handler.ask_key(q), body)
        print(f"/ask {q}  {time.time() - t0:.1f}s")
    # 화면 미터 체크박스의 다른 선택(예: 가스만, 전기+가스)도 첫 화면 브리핑과 1순위 조사를 미리 계산
    from backend.tools import analytics as A
    have = list(handler.config.META.get("meters") or [])
    combos = [[m] for m in have if m != A._primary()] + ([have] if len(have) > 1 else [])
    for ms in combos:
        mq = ",".join(ms)
        t0 = time.time()
        status, body = handler.route("GET", "/briefing", {"meter": mq, "dataset": ds}, None, {}, use_precomputed=False)
        if status != 200:
            print(f"건너뜀 /briefing?meter={mq}: {status}")
            continue
        save(f"/briefing?meter={mq}", body)
        print(f"/briefing?meter={mq}  {time.time() - t0:.1f}s")
        for q in briefing_questions(body)[:1]:
            st, ab = handler.route("POST", "/ask", {}, {"question": q, "userId": "precompute", "meter": mq, "dataset": ds}, {}, use_precomputed=False)
            if st == 200 and ab.get("answer") and not tool_failed(ab):
                ab.pop("pin_suggestion", None)
                save(handler.ask_key(q, mq), ab)
                print(f"/ask {q} (meter={mq})")
    (out / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1))
    print(f"OK: 미리 계산 {len(index)}개 → {out}")


if __name__ == "__main__":
    main()
