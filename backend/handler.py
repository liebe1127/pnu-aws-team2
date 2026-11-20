"""Lambda Function URL 진입점 (B 소유).

라우팅만 한다. 실제 로직은
- POST /ask        → backend/agent.py 의 ask(question, user_id)  (D)
- /dashboard       → backend/tools/dashboard.py                  (B)

agent.py가 아직 없으면 API 계약 형식의 mock 응답을 돌려줘서 A가 먼저 화면을 개발할 수 있다.
"""
import base64
import json
import traceback
from decimal import Decimal


def _json_default(o):
    if isinstance(o, Decimal):
        return int(o) if o == o.to_integral_value() else float(o)
    raise TypeError(f"직렬화 불가: {type(o)}")


def _resp(status, body):
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json; charset=utf-8"},
        "body": json.dumps(body, ensure_ascii=False, default=_json_default),
    }


def _body(event):
    raw = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    return json.loads(raw)


MOCK_ASK = {
    "answer": "(mock) 지난주 전기 사용량이 가장 많은 건물은 A동입니다.",
    "widgets": [
        {
            "type": "bar",
            "title": "(mock) 지난주 전기 사용량 Top 5",
            "x": "building_id",
            "y": "total_kwh",
            "data": [
                {"building_id": "A동", "total_kwh": 5200},
                {"building_id": "B동", "total_kwh": 4800},
                {"building_id": "C동", "total_kwh": 4100},
                {"building_id": "D동", "total_kwh": 3900},
                {"building_id": "E동", "total_kwh": 3500},
            ],
        }
    ],
    "trace": [
        {"tool": "get_schema", "input": "", "output_summary": "mock"},
        {"tool": "run_query", "input": "SELECT ... LIMIT 5", "output_summary": "5 rows (mock)"},
        {"tool": "make_widget", "input": "bar", "output_summary": "1 widget (mock)"},
    ],
}


def _ask(body):
    question = body.get("question", "")
    user_id = body.get("userId", "demo")
    try:
        from agent import ask  # D: backend/agent.py 에 ask(question, user_id) -> dict 구현
    except ModuleNotFoundError as e:
        # agent.py 자체가 없을 때만 mock. agent.py 안의 import 실패(strands 누락 등)는 500으로 드러낸다
        if e.name != "agent":
            raise
        return {**MOCK_ASK, "question": question}
    return ask(question, user_id)


def handler(event, context):
    http = event.get("requestContext", {}).get("http", {})
    method = http.get("method", "GET")
    path = event.get("rawPath", "/").rstrip("/") or "/"

    try:
        if path == "/health":
            return _resp(200, {"ok": True})

        if method == "POST" and path == "/ask":
            return _resp(200, _ask(_body(event)))

        if path == "/dashboard":
            from tools import dashboard

            if method == "POST":
                b = _body(event)
                if not b.get("userId") or not b.get("name"):
                    return _resp(400, {"error": "userId와 name이 필요합니다"})
                dashboard_id = dashboard.save(
                    b["userId"], b["name"], b.get("questions", []), b.get("widgets", [])
                )
                return _resp(200, {"dashboardId": dashboard_id})

            if method == "GET":
                user_id = (event.get("queryStringParameters") or {}).get("userId")
                if not user_id:
                    return _resp(400, {"error": "userId 쿼리 파라미터가 필요합니다"})
                return _resp(200, dashboard.list_for(user_id))

        return _resp(404, {"error": f"{method} {path} 는 없는 경로입니다"})

    except json.JSONDecodeError:
        return _resp(400, {"error": "요청 body가 JSON이 아닙니다"})
    except Exception as e:  # CloudWatch에 전체 traceback 남김
        traceback.print_exc()
        return _resp(500, {"error": str(e)})
