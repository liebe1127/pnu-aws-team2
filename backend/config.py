"""환경 설정. 비밀값은 환경변수 이름으로만 다룬다."""
from __future__ import annotations

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IN_LAMBDA = bool(os.environ.get("AWS_LAMBDA_FUNCTION_NAME"))
# Lambda: 메타 JSON과 정적 Parquet를 backend/meta에 포함. 자유 SQL은 Athena 유지.
DATA_DIR = Path(os.environ.get("TEAM2_DATA_DIR", (Path(__file__).resolve().parent / "meta") if IN_LAMBDA else ROOT / "data"))
META = json.loads((DATA_DIR / "meta.json").read_text())
TODAY = os.environ.get("TEAM2_TODAY", META["today"])  # 기준일 "오늘"
DATASET_NAME = META.get("name") or "에너지 데이터"
PERIOD = META.get("period") or ["", ""]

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
# 기온 데이터가 있는 데이터셋인지(없으면 '기온 보정'이라고 말하지 않는다). 옛 meta.json은 기온 값이 하나뿐인지로 추정
HAS_WEATHER = bool(META.get("has_weather", True))
ADJ = "기온·학사일정" if HAS_WEATHER else "학사일정(주말·휴일·방학)"  # 예상 사용량이 무엇을 보정했는지
PRICE_KRW_PER_KWH = float(os.environ.get("PRICE_KRW_PER_KWH", "130"))
SQL_ROW_LIMIT = 200
