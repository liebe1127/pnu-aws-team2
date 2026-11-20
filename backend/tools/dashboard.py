"""6번 맞춤형 대시보드 저장·조회 (B 소유). DynamoDB team2-dashboards.

- save / list_for: handler.py 의 POST·GET /dashboard 가 쓰는 일반 함수
- save_dashboard / list_dashboards / open_dashboard: D의 agent가 쓰는 Strands tool

agent tool 사용 약속 (D):
    widgets = []   # 이번 응답에 나갈 위젯 목록. make_widget 도 여기에 append
    result = agent(question, invocation_state={"user_id": user_id, "question": question, "widgets": widgets})
    return {"answer": str(result), "widgets": widgets, "trace": [...]}
  userId·위젯 데이터는 invocation_state 로만 주고받는다. LLM이 id나 숫자를 옮겨 적지 않게 하기 위함.
"""
import json
import os
import time
import uuid
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key

try:
    from strands import tool
except ModuleNotFoundError:  # strands가 아직 Lambda에 없어도 /dashboard HTTP 경로는 동작하게
    def tool(func=None, **_kwargs):
        return func if func is not None else (lambda f: f)

_table = boto3.resource("dynamodb").Table(os.environ.get("DDB_TABLE", "team2-dashboards"))


def _to_ddb(obj):
    # DynamoDB는 float를 받지 않으므로 Decimal로 변환
    return json.loads(json.dumps(obj), parse_float=Decimal)


def save(user_id, name, questions, widgets):
    dashboard_id = f"{int(time.time())}-{uuid.uuid4().hex[:8]}"
    _table.put_item(
        Item={
            "userId": user_id,
            "dashboardId": dashboard_id,
            "name": name,
            "questions": _to_ddb(questions),
            "widgets": _to_ddb(widgets),
        }
    )
    return dashboard_id


def list_for(user_id):
    res = _table.query(
        KeyConditionExpression=Key("userId").eq(user_id),
        ScanIndexForward=False,  # 최신 저장 먼저
    )
    return [
        {
            "dashboardId": it["dashboardId"],
            "name": it.get("name", ""),
            "questions": it.get("questions", []),
            "widgets": it.get("widgets", []),
        }
        for it in res.get("Items", [])
    ]


def _from_ddb(obj):
    # DynamoDB Decimal → int/float (agent 응답과 JSON 직렬화용)
    return json.loads(json.dumps(obj, default=lambda d: int(d) if d == d.to_integral_value() else float(d)))


@tool(context=True)
def save_dashboard(name: str, tool_context) -> str:
    """지금까지 이 응답에서 만든 위젯과 질문을 사용자의 대시보드로 저장한다.

    사용자가 "저장해줘", "내 대시보드에 넣어줘"라고 할 때, 위젯을 만든 뒤에 부른다.

    Args:
        name: 대시보드 이름 (예: "12월 전기 점검")
    """
    state = tool_context.invocation_state
    widgets = state.get("widgets") or []
    if not widgets:
        return "저장할 위젯이 없습니다. 먼저 위젯을 만든 뒤 저장하세요."
    question = state.get("question")
    dashboard_id = save(state["user_id"], name, [question] if question else [], widgets)
    return f"저장 완료: '{name}' (위젯 {len(widgets)}개, id {dashboard_id})"


@tool(context=True)
def list_dashboards(tool_context) -> str:
    """사용자가 저장한 대시보드 목록(최신순)을 보여 준다. 이름·질문·위젯 제목만 돌려준다."""
    items = list_for(tool_context.invocation_state["user_id"])
    if not items:
        return "저장된 대시보드가 없습니다."
    lines = []
    for it in items[:20]:
        titles = ", ".join(w.get("title", "") for w in it["widgets"])
        lines.append(f"- id {it['dashboardId']} | {it['name']} | 질문 {it['questions']} | 위젯: {titles}")
    return "\n".join(lines)


@tool(context=True)
def open_dashboard(dashboard_id: str, tool_context) -> str:
    """저장된 대시보드의 위젯을 이번 응답 화면에 다시 띄운다. id는 list_dashboards 결과에서 고른다.

    Args:
        dashboard_id: list_dashboards 에 나온 id
    """
    state = tool_context.invocation_state
    found = next((it for it in list_for(state["user_id"]) if it["dashboardId"] == dashboard_id), None)
    if found is None:
        return f"id {dashboard_id} 대시보드가 없습니다. list_dashboards 로 id를 확인하세요."
    state.setdefault("widgets", []).extend(_from_ddb(found["widgets"]))
    return f"'{found['name']}' 위젯 {len(found['widgets'])}개를 화면에 띄웠습니다."
