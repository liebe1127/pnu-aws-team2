"""HTTP 라우팅. Lambda Function URL 이벤트와 로컬 서버가 같은 route()를 쓴다."""
from __future__ import annotations

import base64
import binascii
import hmac
import json
import os
import traceback
from copy import deepcopy
from functools import lru_cache

from . import config, profile
from .limits import MAX_BODY_BYTES, clean_history

# 무거운 모듈(agent·pandas·boto3)은 실제로 계산할 때만 import → 미리 계산된 응답은 콜드 스타트에도 바로 나간다
# infra/precompute.py 가 배포 때 만든다 (로컬엔 보통 없음). 현장마다 <현장 데이터 폴더>/precomputed
_pre_index: dict[str, dict] | None = {}


def _pre_dir():
    # 기본 현장 = PRECOMPUTED_DIR(시험이 바꿔 끼움), 다른 현장 = 그 현장 폴더의 precomputed
    return PRECOMPUTED_DIR if profile.cur_id() == profile.DEFAULT else config.DATA_DIR / "precomputed"


PRECOMPUTED_DIR = config.BASE_DATA_DIR / "precomputed"  # 기본 현장(옛 코드·시험 호환)


class HTTPError(Exception):
    def __init__(self, status: int, msg: str):
        super().__init__(msg)
        self.status = status


def _precomputed_key(p: str, query: dict) -> str | None:
    """데이터가 배포 사이에 바뀌지 않는 GET 요청 → 미리 계산 파일 키. 해당 없으면 None."""
    if p == "/meta":
        return p if not query.get("site") else None
    if p == "/briefing":  # userId는 응답에 영향 없음(pin_suggestion = None). 미터를 고르면 키에 붙는다(기본 = 기준 미터)
        if query.get("site"):
            return None
        return p + _meter_suffix(query.get("meter"))
    if p == "/twin/anomalies":
        return f"/twin/anomalies?top={query.get('top') or 8}"
    if p == "/twin" and query.get("start"):
        return f"/twin?start={query.get('start')}&days={query.get('days') or 7}"
    return None


def screen_context(raw) -> dict | None:
    """/ask 요청의 context(화면이 보고 있는 것) 검사. 지금은 building_code 하나. 형식이 틀리면 없는 것으로 본다(오류 아님)."""
    if not isinstance(raw, dict):
        return None
    code = str(raw.get("building_code") or "").strip()[:20]
    return {"building_code": code} if code else None


def _meter_suffix(meter) -> str:
    """선택 미터 → 미리 계산 키 꼬리. 기준 미터 하나(기본)면 빈 문자열(기존 키와 같게)."""
    from .tools import analytics as A
    ms = A.parse_meters(meter)
    return "" if ms == [A._primary()] else "?meter=" + ",".join(ms)


def ask_key(question: str, meter=None) -> str:
    """브리핑에서 바로 누르는 질문(우선 조사 후보·추천 질문)의 미리 계산 키. 질문 문장이 정확히 같아야 한다."""
    return "/ask?question=" + " ".join(str(question).split()) + _meter_suffix(meter).replace("?", "&")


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
    if _pre_index is None:  # 시험이 None으로 비운다
        _pre_index = {}
    ds = profile.cur_id()
    if ds not in _pre_index:
        f = _pre_dir() / "index.json"
        _pre_index[ds] = json.loads(f.read_text()) if f.exists() else {}
    return _pre_index[ds]


def _precomputed_file(key: str | None):
    if key is None:
        return None
    name = _index().get(key)
    return json.loads((_pre_dir() / name).read_text()) if name else None


def route(method: str, path: str, query: dict, body: dict | None, headers: dict,
          use_precomputed: bool = True) -> tuple[int, dict | list]:
    if method == "OPTIONS":
        return 204, {}
    if path.rstrip("/") in ("", "/health"):
        return 200, {"ok": True}  # 설정(모델·조회 엔진)은 알리지 않는다. 로컬 서버는 시작할 때 콘솔에 찍는다
    if config.API_KEY and headers.get("x-api-key") != config.API_KEY:
        raise HTTPError(401, "API 키가 올바르지 않습니다")
    if path.rstrip("/") == "/datasets" and method == "GET":
        return 200, profile.list_datasets()
    # 현장 선택: ?dataset=<id> 또는 본문 "dataset" (없으면 기본 현장). 이 요청 동안 config·도구·캐시가 그 현장을 쓴다
    ds = (body or {}).get("dataset") if isinstance(body, dict) else None
    try:
        ctx = profile.use(str(ds or query.get("dataset") or profile.DEFAULT))
        ctx.__enter__()
    except KeyError as e:
        raise HTTPError(404, str(e).strip("'\"")) from e
    try:
        return _route(method, path, query, body, headers, use_precomputed)
    finally:
        ctx.__exit__(None, None, None)


def _route(method: str, path: str, query: dict, body: dict | None, headers: dict,
           use_precomputed: bool = True) -> tuple[int, dict | list]:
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
        hist = clean_history(body.get("history"))  # user/assistant만, 최근 6개, 각 300자 (agent 프롬프트와 같은 제한)
        ctx = screen_context(body.get("context"))
        # 브리핑 후보·추천 질문은 배포 때 미리 답해 둠(대화 이력·화면 맥락 없이 계산한 답). 사용자가 직접 쓴 질문이 이력에 있거나
        # 화면 맥락(보고 있는 건물)이 있으면 그것(기간·미터·대상)을 반영해야 하므로 실시간으로 답한다
        demo = " ".join(q.split()) in (profile.prof().get("demo_questions") or [])
        res = (_precomputed_file(ask_key(q, body.get("meter")))
               if use_precomputed and not body.get("site")
               and (demo or (ctx is None and _history_is_precomputed_only(hist))) else None)
        if res is not None:
            res["precomputed"] = True  # trace의 ms는 배포 때 실행 시간
        from . import store

        if res is None:
            from . import agent

            res = agent.ask(q, hist, body.get("site"), **({"meters": body["meter"]} if body.get("meter") else {}),
                            **({"context": ctx} if ctx else {}))
        try:  # 고정 제안은 부가 기능 — 저장소 문제로 답변이 막히면 안 된다
            res["pin_suggestion"] = store.pin_suggestion(user, q, res.get("intent"))
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            res["pin_suggestion"] = None
        return 200, res
    if p == "/floorplan" and method == "GET":  # 현장 도면(onboard가 사진에서 뽑은 방 JSON). 없으면 404
        f = config.DATA_DIR / "floorplan.json"
        if not f.is_file():
            raise HTTPError(404, "이 현장에는 도면 데이터가 없습니다")
        return 200, json.loads(f.read_text())
    if p.startswith("/twin") and method == "GET":  # IT관 가상 트윈 (대시보드의 IT관 3D 보기), LLM 없음
        from .tools import twin
        has_rooms = (config.DATA_DIR / "it_rooms.parquet").is_file()
        # 호실 표가 없어도 도면 구역 = 동(온실 칸 등)이면 /twin·/twin/anomalies 는 동 단위로 답한다(호실 상세 /twin/room 은 없음)
        unit_ok = (config.DATA_DIR / "floorplan.json").is_file() and p in ("/twin", "/twin/anomalies")
        if not (has_rooms or unit_ok):
            raise HTTPError(404, f"이 현장에는 {profile.terms()['subunit']} 단위 사용량 데이터가 없습니다")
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

        res = agent.briefing(query.get("site"), **({"meters": query["meter"]} if query.get("meter") else {}))
        res["pin_suggestion"] = None
        return 200, res
    if p == "/campus/series" and method == "GET":  # 캠퍼스 지도 시간 막대: 건물 × 기간 예상 대비 %, LLM 없음
        from .tools import analytics as A

        if query.get("unit") and query["unit"] not in ("month", "week", "day"):
            raise HTTPError(400, "unit 은 month · week · day 중 하나입니다")
        return 200, _series_cached(query.get("meter") or "", query.get("unit") or "month", query.get("site") or "", config.TODAY, profile.cur_id())
    if p == "/meta" and method == "GET":
        from .tools import analytics as A

        site = A.site_of(query.get("site"))
        return 200, deepcopy(_meta_cached(site, config.TODAY, profile.cur_id()))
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
            did = str(query.get("dashboardId") or body.get("dashboardId") or "")
            if not did or did.startswith("q#"):  # q# = 같은 테이블의 질문 이력 항목. 대시보드 API로 지우지 않는다
                raise HTTPError(400, "dashboardId가 올바르지 않습니다")
            s.delete_dashboard(user, did)
            return 200, {"ok": True}
    raise HTTPError(404, f"{method} {path} 없음")


@lru_cache(maxsize=16)
def _series_cached(meter: str, unit: str, site: str, _today, _profile) -> dict:
    from .tools import analytics as A

    return A.campus_series(meter or None, unit, site or None)


@lru_cache(maxsize=32)
def _meta_cached(site: str, today: str, dataset: str = profile.DEFAULT) -> dict:
    from .tools import analytics as A

    b = A.buildings()
    b = b[b.site == site]
    return {"name": config.DATASET_NAME, "campus": config.DATASET_NAME, "today": today, "site": site, "default_site": A.default_site(),
                 "sites": [{"site": k, "buildings": int(v)} for k, v in A.buildings().site.value_counts().sort_index().items()], "period": config.META["period"],
                 "meters": config.META["meters"], "has_weather": config.HAS_WEATHER, "expected_basis": config.ADJ,
                 "meters_info": A.meters_info(),
                 "campus_monthly": A.campus_monthly(site),
                 "data_quality": config.META.get("data_quality", {}),
                 "dataset": dataset, "profile": profile.public(profile.prof()),
                 "buildings": [{"building_id": r.building_id, "building_code": r.building_id, "name": r["name"], "use": r.use, "sqm": float(r.sqm),
                                "cluster": r.get("cluster"), "x_pct": _f(r.get("x_pct")), "y_pct": _f(r.get("y_pct"))} for _, r in b.iterrows()]}


def _f(v):
    try:
        return None if v is None or v != v else float(v)
    except (TypeError, ValueError):
        return None


SERVER_ERROR = "서버 오류가 발생했습니다. 잠시 뒤 다시 시도해 주세요."


def handle(method, path, query, raw_body, headers) -> tuple[int, str]:
    try:
        if raw_body and len(raw_body.encode("utf-8", "surrogatepass")) > MAX_BODY_BYTES:
            raise HTTPError(413, f"요청 본문이 너무 큽니다 (최대 {MAX_BODY_BYTES // 1024}KB)")
        body = json.loads(raw_body) if raw_body else None
        if body is not None and not isinstance(body, dict):
            raise HTTPError(400, "요청 본문은 JSON 객체여야 합니다")
        status, payload = route(method, path, query or {}, body, {k.lower(): v for k, v in (headers or {}).items()})
    except HTTPError as e:
        status, payload = e.status, {"error": str(e)}
    except json.JSONDecodeError:
        status, payload = 400, {"error": "JSON 형식이 아닙니다"}
    except Exception:  # noqa: BLE001  상세(예외 원문·스택)는 CloudWatch 로그에만 남기고 응답에는 일반 문구만
        traceback.print_exc()
        status, payload = 500, {"error": SERVER_ERROR}
    return status, json.dumps(_finite(payload), ensure_ascii=False, default=str, allow_nan=False)


def _finite(o):
    """NaN·Infinity → null. 파이썬 json은 NaN을 쓰지만 브라우저 JSON.parse는 못 읽어 화면 전체가 실패한다
    (빈 값이 있는 현장 데이터에서 /meta·/briefing 이 깨지던 문제)."""
    import math
    if isinstance(o, float) or type(o).__name__ in ("float64", "float32"):
        return None if not math.isfinite(float(o)) else float(o)
    if isinstance(o, dict):
        return {k: _finite(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_finite(v) for v in o]
    return o


# CloudFront /api/* 경로(infra/09_api_origin.sh)가 origin custom header로 넣는 비밀값. 04_lambda_create.sh가 SSM에서 읽어
# 환경변수로 넣는다. 비어 있으면 검사하지 않는다(로컬 서버, 롤백). /health는 LLM·DB를 부르지 않아 직접 호출을 허용한다.
ORIGIN_SECRET = os.environ.get("TEAM2_ORIGIN_SECRET", "")
ORIGIN_HEADER = "x-origin-verify"


def _strip_api_prefix(path: str) -> str:
    """CloudFront /api/* 로 들어온 경로의 /api 를 뗀다. api-contract 경로(/ask 등)는 그대로 route()로 간다."""
    if path == "/api" or path.startswith("/api/"):
        return path[4:] or "/"
    return path


def _origin_ok(path: str, headers: dict | None) -> bool:
    if not ORIGIN_SECRET or path.rstrip("/") in ("", "/health"):
        return True
    got = {str(k).lower(): v for k, v in (headers or {}).items()}.get(ORIGIN_HEADER) or ""
    # 비ASCII 값이 오면 str 비교는 TypeError → bytes로 비교 (상수 시간 비교)
    return hmac.compare_digest(str(got).encode(), ORIGIN_SECRET.encode())


# 모든 API 응답(401·413·500 포함)에 붙인다. JSON을 HTML·스크립트로 해석하지 않게, 질문·답변이 브라우저·프록시 캐시나
# Referer로 새지 않게. CORS 헤더는 Function URL 설정(infra)이 붙인다
SECURITY_HEADERS = {"x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer"}


def _json_response(status: int, text: str) -> dict:
    return {"statusCode": status, "headers": {"content-type": "application/json; charset=utf-8", **SECURITY_HEADERS},
            "body": text}


def _error(status: int, msg: str) -> dict:
    return _json_response(status, json.dumps({"error": msg}, ensure_ascii=False))


def lambda_handler(event, context):  # Function URL (payload v2)
    http = event.get("requestContext", {}).get("http", {})
    path = _strip_api_prefix(event.get("rawPath", "/"))
    if not _origin_ok(path, event.get("headers")):  # Function URL 직접 호출(비밀 헤더 없음) 차단. 본문은 읽지도 않는다
        # 401: CloudFront가 403/404를 index.html로 바꾸는 설정이 남아 있어도 401은 JSON 그대로 보인다
        return _error(401, "직접 호출은 허용되지 않습니다")
    raw = event.get("body") or ""
    if len(raw) > MAX_BODY_BYTES * 2:  # 디코딩 전에 크게 넘치는 본문은 바로 거절 (base64는 약 4/3배)
        return _error(413, f"요청 본문이 너무 큽니다 (최대 {MAX_BODY_BYTES // 1024}KB)")
    if event.get("isBase64Encoded"):
        try:
            raw = base64.b64decode(raw, validate=True).decode("utf-8")
        except (binascii.Error, UnicodeDecodeError):
            return _error(400, "요청 본문을 읽을 수 없습니다")
    status, text = handle(http.get("method", "GET"), path, event.get("queryStringParameters"), raw, event.get("headers"))
    return _json_response(status, text)


# B의 Lambda 설정(--handler handler.handler)과 맞추는 이름
handler = lambda_handler
