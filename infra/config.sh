#!/usr/bin/env bash
# 모든 infra 스크립트가 source 하는 공통 설정
set -euo pipefail

export AWS_REGION="${AWS_REGION:-ap-northeast-2}"
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_PAGER=""

PREFIX="team2"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"

DATA_BUCKET="${PREFIX}-data-${ACCOUNT_ID}"            # C의 Parquet(data/), 배포 zip(deploy/)
ATHENA_BUCKET="${PREFIX}-athena-results-${ACCOUNT_ID}" # Athena 쿼리 결과 (7일 뒤 자동 삭제)
FRONT_BUCKET="${PREFIX}-frontend-${ACCOUNT_ID}"        # A의 빌드 결과
DDB_TABLE="${PREFIX}-dashboards"
ATHENA_DB="${PREFIX}"
ATHENA_WG="${PREFIX}-wg"
ROLE_NAME="${PREFIX}-lambda-role"
FUNC_NAME="${PREFIX}-api"
LOG_GROUP="/aws/lambda/${FUNC_NAME}"
AS_OF_DATE="2017-12-15"

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$INFRA_DIR/.." && pwd)"
