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

# Bedrock 호출 권한은 infra/.model_id 의 모델 하나로 좁힌다 (예전: Resource "*"). 계산은 bedrock_resources.py
#   추론 프로필(global.·apac. 등 접두어)이면: 프로필 ARN + 그 프로필이 가리키는 foundation-model ARN
#   (리전 간 추론은 요청을 다른 리전 모델로 보내므로 foundation-model은 리전 *, global 프로필은 리전 없는 ARN도 넣는다)
#   근거: AWS Bedrock 리전 간 추론 IAM 예시(기억 기반, 이 계정에서 미확인 → 03 실행 후 /ask 1회로 확인)
#   foundation-model ID는 get-inference-profile 로 실제 값을 읽는다. 실패하면 접두어를 뗀 ID에 * 를 붙여 쓴다.
#   모델을 바꾸면(.model_id 수정) 03_iam.sh 를 다시 실행해야 한다. 안 하면 Bedrock AccessDenied → 규칙 기반 답변
MODEL_ID=$(tr -d '[:space:]' 2>/dev/null < "$INFRA_DIR/.model_id" || true)
[ -n "$MODEL_ID" ] || { echo "실패: infra/.model_id 없음 (01_bedrock_check.sh 먼저)"; exit 1; }
FM_ARNS=$(aws bedrock get-inference-profile --inference-profile-identifier "$MODEL_ID" \
  --query 'models[].modelArn' --output text 2>/dev/null || true)
BEDROCK_RESOURCES=$(python3 "$INFRA_DIR/bedrock_resources.py" "$MODEL_ID" "$AWS_REGION" "$ACCOUNT_ID" $FM_ARNS)
echo "Bedrock 권한 대상: $BEDROCK_RESOURCES"

POLICY=$(sed \
  -e "s/__REGION__/${AWS_REGION}/g" \
  -e "s/__ACCOUNT_ID__/${ACCOUNT_ID}/g" \
  -e "s/__ATHENA_WG__/${ATHENA_WG}/g" \
  -e "s/__ATHENA_DB__/${ATHENA_DB}/g" \
  -e "s/__DATA_BUCKET__/${DATA_BUCKET}/g" \
  -e "s/__ATHENA_BUCKET__/${ATHENA_BUCKET}/g" \
  -e "s/__DDB_TABLE__/${DDB_TABLE}/g" \
  -e "s/__GUARDRAIL_ID__/${GUARDRAIL_ID}/g" \
  -e "s|\"__BEDROCK_RESOURCES__\"|${BEDROCK_RESOURCES}|g" \
  "$INFRA_DIR/lambda-policy.json")

aws iam put-role-policy --role-name "$ROLE_NAME" \
  --policy-name "${PREFIX}-lambda-access" --policy-document "$POLICY"

echo "OK: 권한 연결 완료"
