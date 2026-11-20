"""대시보드·질문 이력 저장. 로컬 = JSON 파일, 배포 = DynamoDB (같은 인터페이스)."""
from __future__ import annotations

import json
import threading
import time
import uuid
from collections import Counter

from . import config

PIN_THRESHOLD = 3


class FileStore:
    def __init__(self) -> None:
        config.STORE_DIR.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()

    def _path(self, user: str):
        safe = "".join(ch for ch in user if ch.isalnum() or ch in "-_")[:40] or "anon"
        return config.STORE_DIR / f"{safe}.json"

    def _load(self, user: str) -> dict:
        p = self._path(user)
        return json.loads(p.read_text()) if p.exists() else {"dashboards": [], "questions": []}

    def _save(self, user: str, data: dict) -> None:
        self._path(user).write_text(json.dumps(data, ensure_ascii=False, indent=1))

    def save_dashboard(self, user, name, questions) -> str:
        with self.lock:
            d = self._load(user)
            did = uuid.uuid4().hex[:10]
            d["dashboards"].append({"dashboardId": did, "name": name, "questions": questions, "createdAt": int(time.time())})
            self._save(user, d)
            return did

    def list_dashboards(self, user) -> list:
        return sorted(self._load(user)["dashboards"], key=lambda x: -x["createdAt"])

    def delete_dashboard(self, user, did) -> None:
        with self.lock:
            d = self._load(user)
            d["dashboards"] = [x for x in d["dashboards"] if x["dashboardId"] != did]
            self._save(user, d)

    def log_question(self, user, question, intent) -> list:
        with self.lock:
            d = self._load(user)
            d["questions"] = (d["questions"] + [{"q": question, "intent": intent, "t": int(time.time())}])[-200:]
            self._save(user, d)
            return d["questions"]


class DynamoStore:
    """PK userId, SK dashboardId. 질문 이력은 SK = 'q#<ts>' 항목으로 같은 테이블에 둔다. (로컬 미검증)"""

    def __init__(self) -> None:
        import boto3

        self.t = boto3.resource("dynamodb", region_name=config.AWS_REGION).Table(config.DDB_TABLE)

    def save_dashboard(self, user, name, questions) -> str:
        did = uuid.uuid4().hex[:10]
        self.t.put_item(Item={"userId": user, "dashboardId": did, "name": name, "questions": questions,
                              "createdAt": int(time.time())})
        return did

    def list_dashboards(self, user) -> list:
        from boto3.dynamodb.conditions import Key

        items = self.t.query(KeyConditionExpression=Key("userId").eq(user))["Items"]
        ds = []
        for i in items:  # 옛 형식(B의 초기 저장: createdAt·questions 없을 수 있음)도 읽는다
            if str(i.get("dashboardId", "")).startswith("q#"):
                continue
            ds.append({"dashboardId": i["dashboardId"], "name": i.get("name") or "대시보드",
                       "questions": [str(q) for q in (i.get("questions") or [])],
                       "createdAt": int(i.get("createdAt") or i.get("created_at") or 0)})
        return sorted(ds, key=lambda x: -x["createdAt"])

    def delete_dashboard(self, user, did) -> None:
        self.t.delete_item(Key={"userId": user, "dashboardId": did})

    def log_question(self, user, question, intent) -> list:
        from boto3.dynamodb.conditions import Key

        ts = time.time_ns()
        self.t.put_item(Item={"userId": user, "dashboardId": f"q#{ts}", "q": question, "intent": intent, "t": ts // 10**9})
        items = self.t.query(KeyConditionExpression=Key("userId").eq(user) & Key("dashboardId").begins_with("q#"),
                             ScanIndexForward=False, Limit=50)["Items"]
        return [{"q": i["q"], "intent": i["intent"], "t": int(i["t"])} for i in reversed(items)]


_store = None


def store():
    global _store
    if _store is None:
        _store = DynamoStore() if config.STORE == "dynamodb" else FileStore()
    return _store


def pin_suggestion(user: str, question: str, intent: str | None) -> dict | None:
    """같은 종류 질문을 3번 이상 했고, 그 질문이 아직 대시보드에 없으면 고정 제안."""
    if not intent or intent in ("chat", "briefing"):
        return None
    hist = store().log_question(user, question, intent)
    n = Counter(h["intent"] for h in hist)[intent]
    pinned = {q for d in store().list_dashboards(user) for q in d["questions"]}
    if n >= PIN_THRESHOLD and question not in pinned:
        return {"question": question, "count": n}
    return None
