#!/usr/bin/env bash
# Lambda team2-api 최초 생성 + Function URL(CORS) 발급. 이후 코드 갱신은 deploy_backend.sh
source "$(dirname "$0")/config.sh"

ROLE_ARN=$(aws iam get-role --role-name "$ROLE_NAME" --query Role.Arn --output text)
MODEL_ID=$(cat "$INFRA_DIR/.model_id" 2>/dev/null || echo "")
[ -z "$MODEL_ID" ] && echo "주의: infra/.model_id 없음 (01_bedrock_check.sh 먼저 권장). 빈 값으로 진행"

# Bedrock Guardrail (07_guardrail.sh가 만든 값. 없으면 빈 값 → 코드가 가드레일 없이 호출)
GUARDRAIL_ID=$(cat "$INFRA_DIR/.guardrail_id" 2>/dev/null || echo "")
GUARDRAIL_VERSION=$(cat "$INFRA_DIR/.guardrail_version" 2>/dev/null || echo "")

ENV_JSON=$(printf '{"Variables":{"MODEL_ID":"%s","ATHENA_DB":"%s","ATHENA_WG":"%s","DATA_BUCKET":"%s","DDB_TABLE":"%s","AS_OF_DATE":"%s","GUARDRAIL_ID":"%s","GUARDRAIL_VERSION":"%s"}}' \
  "$MODEL_ID" "$ATHENA_DB" "$ATHENA_WG" "$DATA_BUCKET" "$DDB_TABLE" "$AS_OF_DATE" "$GUARDRAIL_ID" "$GUARDRAIL_VERSION")

if aws lambda get-function --function-name "$FUNC_NAME" >/dev/null 2>&1; then
  echo "있음: Lambda $FUNC_NAME (환경변수만 갱신)"
  aws lambda update-function-configuration --function-name "$FUNC_NAME" \
    --environment "$ENV_JSON" --timeout 90 --memory-size 1024 >/dev/null
  aws lambda wait function-updated-v2 --function-name "$FUNC_NAME"
else
  # 로그 그룹을 먼저 만들어 보관 기간 3일 (로그 비용 방지)
  aws logs create-log-group --log-group-name "$LOG_GROUP" 2>/dev/null || true
  aws logs put-retention-policy --log-group-name "$LOG_GROUP" --retention-in-days 3

  TMP=$(mktemp -d)
  rsync -a --exclude '__pycache__' --exclude '.gitkeep' "$ROOT_DIR/backend/" "$TMP/"
  (cd "$TMP" && zip -qr "$TMP.zip" .)

  # 방금 만든 IAM 역할은 전파에 몇 초 걸려서 재시도
  for i in $(seq 1 6); do
    if aws lambda create-function --function-name "$FUNC_NAME" \
        --runtime python3.12 --architectures x86_64 \
        --handler handler.handler --role "$ROLE_ARN" \
        --zip-file "fileb://$TMP.zip" \
        --timeout 90 --memory-size 1024 \
        --environment "$ENV_JSON" >/dev/null 2>"$TMP.err"; then
      break
    fi
    if grep -q "cannot be assumed" "$TMP.err" && [ "$i" -lt 6 ]; then
      echo "IAM 전파 대기 중... ($i)"; sleep 10
    else
      cat "$TMP.err"; exit 1
    fi
  done
  aws lambda wait function-active-v2 --function-name "$FUNC_NAME"
  echo "생성: Lambda $FUNC_NAME"
fi

# 동시 실행 상한: 공개 URL을 누가 반복 호출해도 Bedrock·Athena 비용이 한없이 늘지 않게.
# 넘치는 요청은 429(TooManyRequests)로 거절된다. 데모 녹화 중 동시 요청이 많으면 숫자를 올린다.
RESERVED_CONCURRENCY="${RESERVED_CONCURRENCY:-5}"
aws lambda put-function-concurrency --function-name "$FUNC_NAME" \
  --reserved-concurrent-executions "$RESERVED_CONCURRENCY" >/dev/null
echo "동시 실행 상한: $RESERVED_CONCURRENCY"

# Function URL (인증 NONE, CORS 허용)
# api-contract v2: DELETE /dashboard, x-api-key 헤더(TEAM2_API_KEY 설정 시)
CORS='{"AllowOrigins":["*"],"AllowMethods":["GET","POST","DELETE"],"AllowHeaders":["content-type","x-api-key"],"MaxAge":3600}'
if aws lambda get-function-url-config --function-name "$FUNC_NAME" >/dev/null 2>&1; then
  aws lambda update-function-url-config --function-name "$FUNC_NAME" --cors "$CORS" >/dev/null
else
  aws lambda create-function-url-config --function-name "$FUNC_NAME" \
    --auth-type NONE --cors "$CORS" >/dev/null
  aws lambda add-permission --function-name "$FUNC_NAME" \
    --statement-id FunctionURLAllowPublicAccess \
    --action lambda:InvokeFunctionUrl --principal "*" \
    --function-url-auth-type NONE >/dev/null
fi

# 2025-10 이후 새 Function URL은 lambda:InvokeFunction 권한도 필요 (없으면 403 Forbidden).
# InvokedViaFunctionUrl 조건으로 URL을 통한 호출에만 허용한다.
if ! aws lambda get-policy --function-name "$FUNC_NAME" --query Policy --output text 2>/dev/null \
    | grep -q FunctionURLInvokeAllowPublicAccess; then
  aws lambda add-permission --function-name "$FUNC_NAME" \
    --statement-id FunctionURLInvokeAllowPublicAccess \
    --action lambda:InvokeFunction --principal "*" \
    --invoked-via-function-url >/dev/null
fi

URL=$(aws lambda get-function-url-config --function-name "$FUNC_NAME" --query FunctionUrl --output text)
echo "$URL" > "$INFRA_DIR/.function_url"
echo
echo "OK: Function URL = $URL  (infra/.function_url 저장, A·D에게 공유)"
echo "테스트:"
echo "  curl -s -X POST ${URL}ask -H 'content-type: application/json' -d '{\"question\":\"테스트\",\"userId\":\"u1\"}'"
