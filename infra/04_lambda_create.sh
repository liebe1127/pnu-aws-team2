#!/usr/bin/env bash
# Lambda team2-api 최초 생성 + Function URL(CORS) 발급. 이후 코드 갱신은 deploy_backend.sh
# 다시 실행하면 환경변수는 기존 값에 아래 값만 덮어 합친다(콘솔에서 넣은 Langfuse 키·TEAM2_TODAY 등은 유지).
# 값은 화면에 출력하지 않는다.
source "$(dirname "$0")/config.sh"

umask 077
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

ROLE_ARN=$(aws iam get-role --role-name "$ROLE_NAME" --query Role.Arn --output text)
MODEL_ID=$(cat "$INFRA_DIR/.model_id" 2>/dev/null || echo "")
[ -z "$MODEL_ID" ] && echo "주의: infra/.model_id 없음 (01_bedrock_check.sh 먼저 권장). 빈 값으로 진행"

# Bedrock Guardrail (07_guardrail.sh가 만든 값. 없으면 빈 값 → 코드가 가드레일 없이 호출)
GUARDRAIL_ID=$(cat "$INFRA_DIR/.guardrail_id" 2>/dev/null || echo "")
GUARDRAIL_VERSION=$(cat "$INFRA_DIR/.guardrail_version" 2>/dev/null || echo "")

# CloudFront → Lambda 비밀 헤더 값 (09_api_origin.sh가 SSM에 만든다). infra/.origin_verify 가 on 일 때만 넣는다.
# on 이 아니면 TEAM2_ORIGIN_SECRET 키를 지워 검사를 끈다(롤백 = off 로 바꾸고 이 스크립트 재실행).
ORIGIN_VERIFY=$(tr -d '[:space:]' 2>/dev/null < "$INFRA_DIR/.origin_verify" || true)
ORIGIN_SECRET=""
if [ "$ORIGIN_VERIFY" = "on" ]; then
  ORIGIN_SECRET=$(aws ssm get-parameter --name "$ORIGIN_SECRET_PARAM" --with-decryption \
    --query Parameter.Value --output text)
  [ -n "$ORIGIN_SECRET" ] || { echo "실패: SSM $ORIGIN_SECRET_PARAM 값이 비어 있음 (09_api_origin.sh 먼저)"; exit 1; }
  echo "직접 호출 차단: 켬 (infra/.origin_verify=on)"
else
  echo "직접 호출 차단: 끔 (infra/.origin_verify=${ORIGIN_VERIFY:-없음})"
fi

# 기존 환경변수(있으면) + 이 스크립트가 관리하는 값 → $WORK/env.json (권한 600, 끝나면 삭제)
# 관리 값이 비어 있으면(예: 이 컴퓨터에 .model_id 파일 없음) 기존 값을 지우지 않고 유지한다
if aws lambda get-function --function-name "$FUNC_NAME" >/dev/null 2>&1; then
  FUNC_EXISTS=true
  aws lambda get-function-configuration --function-name "$FUNC_NAME" \
    --query 'Environment.Variables' --output json > "$WORK/old.json"
else
  FUNC_EXISTS=false
  echo '{}' > "$WORK/old.json"
fi
MODEL_ID="$MODEL_ID" ATHENA_DB="$ATHENA_DB" ATHENA_WG="$ATHENA_WG" DATA_BUCKET="$DATA_BUCKET" DDB_TABLE="$DDB_TABLE" \
AS_OF_DATE="$AS_OF_DATE" GUARDRAIL_ID="$GUARDRAIL_ID" GUARDRAIL_VERSION="$GUARDRAIL_VERSION" \
ORIGIN_SECRET="$ORIGIN_SECRET" python3 "$INFRA_DIR/lambda_env_merge.py" "$WORK/old.json" > "$WORK/env.json"

# 로그 그룹 보관 기간 3일 (로그 비용 방지). 함수가 이미 있어도 매번 적용한다
aws logs create-log-group --log-group-name "$LOG_GROUP" 2>/dev/null || true
aws logs put-retention-policy --log-group-name "$LOG_GROUP" --retention-in-days 3

if [ "$FUNC_EXISTS" = true ]; then
  echo "있음: Lambda $FUNC_NAME (환경변수 병합 갱신)"
  aws lambda update-function-configuration --function-name "$FUNC_NAME" \
    --environment "file://$WORK/env.json" --timeout 90 --memory-size "${LAMBDA_MEMORY:-2048}" >/dev/null
  aws lambda wait function-updated-v2 --function-name "$FUNC_NAME"
else
  TMP=$(mktemp -d)
  rsync -a --exclude '__pycache__' --exclude '.gitkeep' "$ROOT_DIR/backend/" "$TMP/"
  (cd "$TMP" && zip -qr "$TMP.zip" .)

  # 방금 만든 IAM 역할은 전파에 몇 초 걸려서 재시도
  for i in $(seq 1 6); do
    if aws lambda create-function --function-name "$FUNC_NAME" \
        --runtime python3.12 --architectures x86_64 \
        --handler handler.handler --role "$ROLE_ARN" \
        --zip-file "fileb://$TMP.zip" \
        --timeout 90 --memory-size "${LAMBDA_MEMORY:-2048}" \
        --environment "file://$WORK/env.json" >/dev/null 2>"$TMP.err"; then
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

# Function URL (인증 NONE. 직접 호출 차단은 위 TEAM2_ORIGIN_SECRET 검사가 한다)
# api-contract: DELETE /dashboard, x-api-key 헤더(TEAM2_API_KEY 설정 시)
# 화면은 CloudFront /api/* 로 같은 출처 호출. 브라우저 교차 출처 허용은 CloudFront 주소 하나로 좁힌다(없으면 예전처럼 *)
# 로컬 프론트(localhost)에서 배포 API를 직접 부르는 개발 흐름은 이 설정 뒤 CORS로 막힌다 → 로컬 백엔드를 쓴다
ALLOW_ORIGIN=$(tr -d '[:space:]' 2>/dev/null < "$INFRA_DIR/.cloudfront_url" || true)
ALLOW_ORIGIN="${ALLOW_ORIGIN:-*}"
CORS=$(printf '{"AllowOrigins":["%s"],"AllowMethods":["GET","POST","DELETE"],"AllowHeaders":["content-type","x-api-key"],"MaxAge":3600}' "$ALLOW_ORIGIN")
echo "CORS 허용 출처: $ALLOW_ORIGIN"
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
