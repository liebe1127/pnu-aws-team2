"""환경 설정. 비밀값은 환경변수 이름으로만 다룬다."""
from __future__ import annotations

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IN_LAMBDA = bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))
# Lambda: 메타 JSON과 정적 Parquet를 backend/meta에 포함. 자유 SQL은 Athena 유지.
# 기본 현장(pnu) 데이터 폴더. 다른 현장은 <BASE_DATA_DIR>/sites/<id>/ (backend/profile.py)
BASE_DATA_DIR = Path(os.environ.get("TEAM2_DATA_DIR", (Path(__file__).resolve().parent / "meta") if IN_LAMBDA else ROOT / "data"))
_TODAY_ENV = os.environ.get("TEAM2_TODAY", "")  # 기본 현장의 기준일 덮어쓰기(시험·시연용)

# LLM: bedrock | claude_cli | rule
LLM_PROVIDER = os.environ.get("LLM_PROVIDER", "bedrock")
BEDROCK_MODEL_ID = os.environ.get("BEDROCK_MODEL_ID") or os.environ.get("MODEL_ID", "")  # 콘솔에서 확인한 모델 또는 추론 프로필 ID
AWS_REGION = os.environ.get("AWS_REGION", "ap-northeast-2")
# Bedrock Guardrail (infra/07_guardrail.sh → 04_lambda_create.sh가 넣는 값). 둘 다 있을 때만 Bedrock 호출에 적용
GUARDRAIL_ID = os.environ.get("GUARDRAIL_ID", "")
GUARDRAIL_VERSION = os.environ.get("GUARDRAIL_VERSION", "")
CLI_MODEL = os.environ.get("CLI_MODEL", "claude-sonnet-5-5")

# 조회 엔진: duckdb(로컬 Parquet, Lambda 이미지에 포함) | athena
QUERY_ENGINE = os.environ.get("QUERY_ENGINE", "athena" if IN_LAMBDA else "duckdb")
ATHENA_DB = os.environ.get("ATHENA_DB", "team2")
ATHENA_OUTPUT = os.environ.get("ATHENA_OUTPUT", "")
ATHENA_WORKGROUP = os.environ.get("ATHENA_WORKGROUP") or os.environ.get("ATHENA_WG", "team2-wg")

# 대시보드 저장: file | dynamodb
STORE = os.environ.get("TEAM2_STORE", "dynamodb" if IN_LAMBDA else "file")
DDB_TABLE = os.environ.get("DDB_TABLE", "team2-dashboards")
STORE_DIR = Path(os.environ.get("TEAM2_STORE_DIR", "/tmp/dashboards" if IN_LAMBDA else ROOT / ".dashboards"))

API_KEY = os.environ.get("TEAM2_API_KEY", "")
# 원화 환산 단가(가정값, 교육용 전력 평균 단가 근사). 발표 전 실제 단가로 교체.
PRICE_KRW_PER_KWH = float(os.environ.get("PRICE_KRW_PER_KWH", "130"))
SQL_ROW_LIMIT = 200


# ---------- 현재 현장(요청의 dataset)을 따르는 값 ----------
# DATA_DIR·META·TODAY·DATASET_NAME·PERIOD·HAS_WEATHER·ADJ 는 모듈 상수가 아니라 요청마다 현장에 따라 바뀐다.
# 코드는 지금처럼 config.META 처럼 읽으면 된다(속성 접근 시점에 현재 현장 값).
def __getattr__(name: str):
    if name not in ("DATA_DIR", "META", "TODAY", "DATASET_NAME", "PERIOD", "HAS_WEATHER", "ADJ"):
        raise AttributeError(name)
    from . import profile

    d = profile.current()
    meta = d.meta
    if name == "DATA_DIR":
        return d.dir
    if name == "META":
        return meta
    if name == "TODAY":
        return (_TODAY_ENV if (_TODAY_ENV and d.id == profile.DEFAULT) else meta["today"])  # 기준일 "오늘"
    if name == "DATASET_NAME":
        return meta.get("name") or d.profile["name"] or "에너지 데이터"
    if name == "PERIOD":
        return meta.get("period") or ["", ""]
    # 기온 데이터가 있는 데이터셋인지(없으면 '기온 보정'이라고 말하지 않는다)
    has_w = bool(meta.get("has_weather", True))
    if name == "HAS_WEATHER":
        return has_w
    t = d.terms  # 예상 사용량이 무엇을 보정했는지 (pnu: '기온·학사일정' / '학사일정(주말·휴일·방학)')
    return f"기온·{t['schedule']}" if has_w else f"{t['schedule']}(주말·휴일·{t['break']})"
