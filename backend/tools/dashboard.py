"""6번 맞춤형 대시보드 저장·조회 (B 소유). DynamoDB team2-dashboards."""
import json
import os
import time
import uuid
from decimal import Decimal

import boto3
from boto3.dynamodb.conditions import Key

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
