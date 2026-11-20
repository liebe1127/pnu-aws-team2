"""04_lambda_create.sh 보조: Lambda 기존 환경변수에 스크립트 관리 값을 합친다. 값은 출력(stderr)하지 않고 키 이름만 알린다.

사용: MODEL_ID=... ORIGIN_SECRET=... python3 lambda_env_merge.py old.json > env.json
- old.json: `aws lambda get-function-configuration --query Environment.Variables` 결과(없으면 null 또는 {})
- 관리 키 값이 비어 있으면 기존 값을 유지한다(다른 컴퓨터에 .model_id 등이 없어도 지워지지 않게)
- ORIGIN_SECRET이 비어 있으면 TEAM2_ORIGIN_SECRET을 지운다(= 직접 호출 검사 끔)
"""
from __future__ import annotations

import json
import os
import sys

MANAGED = ("MODEL_ID", "ATHENA_DB", "ATHENA_WG", "DATA_BUCKET", "DDB_TABLE", "AS_OF_DATE", "GUARDRAIL_ID", "GUARDRAIL_VERSION")
SECRET_KEY = "TEAM2_ORIGIN_SECRET"


def merge(old: dict | None, values: dict, origin_secret: str) -> tuple[dict, list[str], list[str]]:
    old = dict(old or {})
    env = dict(old)
    kept_managed = []
    for k in MANAGED:
        v = values.get(k) or ""
        if v:
            env[k] = v
        elif old.get(k):
            kept_managed.append(k)
    if origin_secret:
        env[SECRET_KEY] = origin_secret
    else:
        env.pop(SECRET_KEY, None)
    kept_other = sorted(set(old) - set(MANAGED) - {SECRET_KEY})
    return env, kept_managed, kept_other


def main() -> None:
    with open(sys.argv[1]) as f:
        old = json.load(f)
    env, kept_managed, kept_other = merge(old, {k: os.environ.get(k, "") for k in MANAGED}, os.environ.get("ORIGIN_SECRET", ""))
    for k in kept_managed:
        print(f"유지: {k} (이 컴퓨터에 값 없음 → Lambda의 기존 값 사용)", file=sys.stderr)
    if kept_other:
        print("유지하는 기존 키: " + ", ".join(kept_other), file=sys.stderr)
    if len(json.dumps(env)) > 4096:  # Lambda 환경변수 전체 4KB 제한
        sys.exit("실패: 환경변수 합계가 4KB를 넘습니다")
    print(json.dumps({"Variables": env}))


if __name__ == "__main__":
    main()
