#!/usr/bin/env bash
# S3 버킷 3개, DynamoDB, Athena workgroup + DB 생성 (여러 번 실행해도 안전)
source "$(dirname "$0")/config.sh"

make_bucket() {
  local b="$1"
  if aws s3api head-bucket --bucket "$b" 2>/dev/null; then
    echo "있음: s3://$b"
  else
    aws s3api create-bucket --bucket "$b" \
      --create-bucket-configuration LocationConstraint="$AWS_REGION" >/dev/null
    aws s3api put-public-access-block --bucket "$b" --public-access-block-configuration \
      BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
    echo "생성: s3://$b"
  fi
}

make_bucket "$DATA_BUCKET"
make_bucket "$ATHENA_BUCKET"
make_bucket "$FRONT_BUCKET"

aws s3api put-bucket-lifecycle-configuration --bucket "$ATHENA_BUCKET" --lifecycle-configuration \
  '{"Rules":[{"ID":"expire-results","Status":"Enabled","Filter":{"Prefix":""},"Expiration":{"Days":7}}]}'

# DynamoDB (on-demand: 안 쓰면 거의 0원)
if aws dynamodb describe-table --table-name "$DDB_TABLE" >/dev/null 2>&1; then
  echo "있음: DynamoDB $DDB_TABLE"
else
  aws dynamodb create-table --table-name "$DDB_TABLE" \
    --attribute-definitions AttributeName=userId,AttributeType=S AttributeName=dashboardId,AttributeType=S \
    --key-schema AttributeName=userId,KeyType=HASH AttributeName=dashboardId,KeyType=RANGE \
    --billing-mode PAY_PER_REQUEST >/dev/null
  aws dynamodb wait table-exists --table-name "$DDB_TABLE"
  echo "생성: DynamoDB $DDB_TABLE"
fi
# 시점 복구(PITR, 최근 35일): 저장된 대시보드는 다시 만들 수 없는 유일한 데이터. 여러 번 켜도 안전
aws dynamodb update-continuous-backups --table-name "$DDB_TABLE" \
  --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true >/dev/null
echo "OK: DynamoDB PITR 켬"
# TTL: 질문 이력(q# 항목)의 ttl 속성(epoch 초, backend/store.py가 30일 뒤로 기록) 이 지나면 자동 삭제.
# 대시보드 항목에는 ttl이 없어 지워지지 않는다. 이미 켜져 있으면 update가 오류를 내므로 먼저 확인
TTL_STATUS=$(aws dynamodb describe-time-to-live --table-name "$DDB_TABLE" \
  --query 'TimeToLiveDescription.TimeToLiveStatus' --output text)
if [ "$TTL_STATUS" = "ENABLED" ] || [ "$TTL_STATUS" = "ENABLING" ]; then
  echo "있음: DynamoDB TTL ($TTL_STATUS)"
else
  aws dynamodb update-time-to-live --table-name "$DDB_TABLE" \
    --time-to-live-specification "Enabled=true,AttributeName=ttl" >/dev/null
  echo "OK: DynamoDB TTL 켬 (속성 ttl)"
fi

# Athena workgroup: 결과 위치 고정 + 쿼리 1회 스캔 1GB 상한 (비용 보호)
if aws athena get-work-group --work-group "$ATHENA_WG" >/dev/null 2>&1; then
  echo "있음: Athena workgroup $ATHENA_WG"
else
  aws athena create-work-group --name "$ATHENA_WG" --configuration \
    "{\"ResultConfiguration\":{\"OutputLocation\":\"s3://${ATHENA_BUCKET}/\"},\"EnforceWorkGroupConfiguration\":true,\"BytesScannedCutoffPerQuery\":1073741824}"
  echo "생성: Athena workgroup $ATHENA_WG"
fi

QID=$(aws athena start-query-execution --work-group "$ATHENA_WG" \
  --query-string "CREATE DATABASE IF NOT EXISTS ${ATHENA_DB}" \
  --query QueryExecutionId --output text)
for _ in $(seq 1 30); do
  STATE=$(aws athena get-query-execution --query-execution-id "$QID" \
    --query QueryExecution.Status.State --output text)
  [ "$STATE" = "SUCCEEDED" ] && break
  if [ "$STATE" = "FAILED" ] || [ "$STATE" = "CANCELLED" ]; then
    echo "실패: Athena DB 생성 ($STATE)"; exit 1
  fi
  sleep 2
done
echo "OK: Athena DB $ATHENA_DB"
echo
echo "C에게 공유: Parquet는 s3://$DATA_BUCKET/data/<테이블명>/ 아래에 올리기"
