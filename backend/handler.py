"""HTTP 라우팅. Lambda Function URL 이벤트와 로컬 서버가 같은 route()를 쓴다."""
from __future__ import annotations

import base64
import json
import traceback
from copy import deepcopy
from functools import lru_cache

from . import config

# 무거운 모듈(agent·pandas·boto3)은 실제로 계산할 때만 import → 미리 계산된 응답은 콜드 스타트에도 바로 나간다
PRECOMPUTED_DIR = config.DATA_DIR / "precomputed"  # infra/precompute.py 가 배포 때 만든다 (로컬엔 보통 없음)
_pre_index: dict | None = None


class HTTPError(Exception):
    def __init__(self, status: int, msg: str):
        super().__init__(msg)
        self.status = status


def _precomputed_key(p: str, query: dict) -> str | None:
    """데이터가 배포 사이에 바뀌지 않는 GET 요청 → 미리 계산 파일 키. 해당 없으면 None."""
    if p in ("/meta", "/briefing"):  # userId는 응답에 영향 없음(pin_suggestion = None)
        return p if not query.get("site") else None
    if p == "/twin/anomalies":
        return f"/twin/anomalies?top={query.get('top') or 8}"
    if p == "/twin" and query.get("start"):
        return f"/twin?start={query.get('start')}&days={query.get('days') or 7}"
    return None


def ask_key(question: str) -> str:
    """브리핑에서 바로 누르는 질문(우선 조사 후보·추천 질문)의 미리 계산 키. 질문 문장이 정확히 같아야 한다."""
    return "/ask?question=" + " ".join(str(question).split())


def _history_is_precomputed_only(history: list) -> bool:
    """이력의 사용자 질문이 모두 미리 계산된 질문(브리핑 후보·추천 질문)이면 True. 이력이 없어도 True.
    이때는 사용자가 따로 정한 기간·미터가 없으므로, 이력 없이 계산한 미리 답을 그대로 써도 된다."""
    for m in history or []:
        if isinstance(m, dict) and m.get("role") == "user" and ask_key(m.get("content") or "") not in _index():
            return False
    return True


def _precomputed(p: str, query: dict):
    return _precomputed_file(_precomputed_key(p, query))


def _index() -> dict:
    global _pre_index
    if _pre_index is None:
        f = PRECOMPUTED_DIR / "index.json"
        _pre_index = json.loads(f.read_text()) if f.exists() else {}
    return _pre_index


def _precomputed_file(key: str | None):
    if key is None:
        return None
    name = _index().get(key)
    return json.loads((PRECOMPUTED_DIR / name).read_text()) if name else None


def route(method: str, path: str, query: dict, body: dict | None, headers: dict,
          use_precomputed: bool = True) -> tuple[int, dict | list]:
    if method == "OPTIONS":
        return 204, {}
    if path.rstrip("/") in ("", "/health"):
        return 200, {"ok": True, "llm": config.LLM_PROVIDER, "engine": config.QUERY_ENGINE}
    if config.API_KEY and headers.get("x-api-key") != config.API_KEY:
        raise HTTPError(401, "API 키가 올바르지 않습니다")
    if use_precomputed and method == "GET":
        hit = _precomputed(path.rstrip("/"), query)
        if hit is not None:
            if isinstance(hit, dict) and path.rstrip("/") == "/briefing":
                hit["pin_suggestion"] = None
                hit["precomputed"] = True  # trace의 ms는 배포 때 실행 시간
            return 200, hit
    body = body or {}
    user = str(body.get("userId") or query.get("userId") or "u1")[:40]
    p = path.rstrip("/")
    if p == "/ask" and method == "POST":
        q = str(body.get("question") or "").strip()
        if not q:
            raise HTTPError(400, "question이 비어 있습니다")
        hist = body.get("history") if isinstance(body.get("history"), list) else []
        # 브리핑 후보·추천 질문은 배포 때 미리 답해 둠(대화 이력 없이 계산한 답). 사용자가 직접 쓴 질문이 이력에 있으면
        # 그 맥락(기간·미터)을 이어받아야 하므로 실시간 LLM으로 답한다
        res = (_precomputed_file(ask_key(q))
               if use_precomputed and not body.get("site") and _history_is_precomputed_only(hist) else None)
        if res is not None:
            res["precomputed"] = True  # trace의 ms는 배포 때 실행 시간
        from . import store

        if res is None:
            from . import agent

            res = agent.ask(q, hist, body.get("site"))
        try:  # 고정 제안은 부가 기능 — 저장소 문제로 답변이 막히면 안 된다
            res["pin_suggestion"] = store.pin_suggestion(user, q, res.get("intent"))
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            res["pin_suggestion"] = None
        return 200, res
    if p.startswith("/twin") and method == "GET":  # IT관 가상 트윈 (/itgwan 화면), LLM 없음
        from .tools import twin
        try:
            if p == "/twin":
                return 200, twin.week(query.get("start"), query.get("days"))
            if p == "/twin/room":
                return 200, twin.room_detail(query.get("room_id"), query.get("date"))
            if p == "/twin/anomalies":
                return 200, twin.anomalies(query.get("top") or 8)
        except twin.TwinError as e:
            raise HTTPError(400, str(e)) from e
        except ValueError as e:
            raise HTTPError(404, str(e)) from e
    if p == "/briefing" and method == "GET":
        from . import agent

        res = agent.briefing(query.get("site"))
        res["pin_suggestion"] = None
        return 200, res
    if p == "/meta" and method == "GET":
        from .tools import analytics as A

        site = A.site_of(query.get("site"))
        return 200, deepcopy(_meta_cached(site, config.TODAY))
    if p == "/dashboard":
        from . import store

        s = store.store()
        if method == "POST":
            qs = [str(x)[:500] for x in (body.get("questions") or []) if str(x).strip()][:12]
            if not qs:
                raise HTTPError(400, "저장할 질문이 없습니다")
            return 200, {"dashboardId": s.save_dashboard(user, str(body.get("name") or "내 대시보드")[:60], qs)}
        if method == "GET":
            return 200, s.list_dashboards(user)
        if method == "DELETE":
            s.delete_dashboard(user, str(query.get("dashboardId") or body.get("dashboardId") or ""))
            return 200, {"ok": True}
    raise HTTPError(404, f"{method} {path} 없음")


@lru_cache(maxsize=32)
def _meta_cached(site: str, today: str) -> dict:
    from .tools import analytics as A

    b = A.buildings()
    b = b[b.site == site]
    return {"name": config.DATASET_NAME, "campus": config.DATASET_NAME, "today": today, "site": site, "default_site": A.default_site(),
                 "sites": [{"site": k, "buildings": int(v)} for k, v in A.buildings().site.value_counts().sort_index().items()], "period": config.META["period"],
                 "meters": config.META["meters"], "has_weather": config.HAS_WEATHER, "expected_basis": config.ADJ,
                 "campus_monthly": A.campus_monthly(site),
                 "data_quality": config.META["data_quality"],
                 "buildings": [{"building_id": r.building_id, "building_code": r.building_id, "name": r["name"], "use": r.use, "sqm": float(r.sqm),
                                "cluster": r.cluster, "x_pct": float(r.x_pct), "y_pct": float(r.y_pct)} for _, r in b.iterrows()]}


def handle(method, path, query, raw_body, headers) -> tuple[int, str]:
    try:
        body = json.loads(raw_body) if raw_body else None
        status, payload = route(method, path, query or {}, body, {k.lower(): v for k, v in (headers or {}).items()})
    except HTTPError as e:
        status, payload = e.status, {"error": str(e)}
    except json.JSONDecodeError:
        status, payload = 400, {"error": "JSON 형식이 아닙니다"}
    except Exception as e:  # noqa: BLE001
        traceback.print_exc()
        status, payload = 500, {"error": f"서버 오류: {str(e)[:200]}"}
    return status, json.dumps(payload, ensure_ascii=False, default=str)


def lambda_handler(event, context):  # Function URL (payload v2)
    http = event.get("requestContext", {}).get("http", {})
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode()
    status, text = handle(http.get("method", "GET"), event.get("rawPath", "/"), event.get("queryStringParameters"), raw,
                          event.get("headers"))
    return {"statusCode": status, "headers": {"content-type": "application/json; charset=utf-8"}, "body": text}


# B의 Lambda 설정(--handler handler.handler)과 맞추는 이름
handler = lambda_handler
