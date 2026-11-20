#!/usr/bin/env bash
# Lambda 실행 역할 team2-lambda-role 생성 + 권한 연결 (여러 번 실행해도 안전)
source "$(dirname "$0")/config.sh"

TRUST='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}'

if aws iam get-role --role-name "$ROLE_NAME" >/dev/null 2>&1; then
  echo "있음: IAM role $ROLE_NAME"
else
  aws iam create-role --role-name "$ROLE_NAME" --assume-role-policy-document "$TRUST" >/dev/null
  echo "생성: IAM role $ROLE_NAME"
fi

# CloudWatch 로그 쓰기
aws iam attach-role-policy --role-name "$ROLE_NAME" \
  --policy-arn arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole

# Bedrock, Athena, Glue, S3, DynamoDB (팀 리소스로 범위 제한)
# Guardrail은 07_guardrail.sh가 만든 것 하나만 (없으면 권한 문장이 아무것도 가리키지 않음)
GUARDRAIL_ID=$(cat "$INFRA_DIR/.guardrail_id" 2>/dev/null || echo "none")
POLICY=$(sed \
  -e "s/__REGION__/${AWS_REGION}/g" \
  -e "s/__ACCOUNT_ID__/${ACCOUNT_ID}/g" \
  -e "s/__ATHENA_WG__/${ATHENA_WG}/g" \
  -e "s/__ATHENA_DB__/${ATHENA_DB}/g" \
  -e "s/__DATA_BUCKET__/${DATA_BUCKET}/g" \
  -e "s/__ATHENA_BUCKET__/${ATHENA_BUCKET}/g" \
  -e "s/__DDB_TABLE__/${DDB_TABLE}/g" \
  -e "s/__GUARDRAIL_ID__/${GUARDRAIL_ID}/g" \
  "$INFRA_DIR/lambda-policy.json")

aws iam put-role-policy --role-name "$ROLE_NAME" \
  --policy-name "${PREFIX}-lambda-access" --policy-document "$POLICY"

echo "OK: 권한 연결 완료"
