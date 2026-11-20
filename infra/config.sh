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
# CloudFront → Lambda 비밀 헤더 값 (SSM SecureString, 09_api_origin.sh가 생성). 값은 git·화면에 두지 않는다
ORIGIN_SECRET_PARAM="/${PREFIX}/api-origin-secret"

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$INFRA_DIR/.." && pwd)"

# Athena 쿼리 1개를 실행하고 끝날 때까지 기다린다. 실패하면 이유를 출력하고 1 반환
athena_run() {
  local qid state
  qid=$(aws athena start-query-execution --work-group "$ATHENA_WG" \
    --query-execution-context Database="$ATHENA_DB" \
    --query-string "$1" --query QueryExecutionId --output text)
  for _ in $(seq 1 60); do
    state=$(aws athena get-query-execution --query-execution-id "$qid" \
      --query QueryExecution.Status.State --output text)
    case "$state" in
      SUCCEEDED) echo "$qid"; return 0 ;;
      FAILED|CANCELLED)
        aws athena get-query-execution --query-execution-id "$qid" \
          --query QueryExecution.Status.StateChangeReason --output text >&2
        return 1 ;;
    esac
    sleep 2
  done
  echo "시간 초과: $qid" >&2; return 1
}
