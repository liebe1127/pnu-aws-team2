#!/usr/bin/env bash
# 서울 리전에서 Claude 호출이 되는지 확인
# 1) 인자 없이 실행 → 쓸 수 있는 Claude inference profile 목록
# 2) ./01_bedrock_check.sh <profile id> → 실제 호출 테스트, 성공하면 infra/.model_id에 저장
source "$(dirname "$0")/config.sh"
MODEL_ID="${1:-}"

if [ -z "$MODEL_ID" ]; then
  echo "== $AWS_REGION 에서 쓸 수 있는 Claude inference profile =="
  aws bedrock list-inference-profiles \
    --query "inferenceProfileSummaries[?contains(inferenceProfileId,'claude')].inferenceProfileId" \
    --output table
  echo
  echo "위 목록에서 하나 골라 다시 실행: ./01_bedrock_check.sh <id>"
  echo "목록이 비어 있으면 Bedrock 콘솔 > Model access 확인 후 운영진에게 문의"
  exit 0
fi

aws bedrock-runtime converse --model-id "$MODEL_ID" \
  --messages '[{"role":"user","content":[{"text":"한 문장으로 인사해줘"}]}]' \
  --query 'output.message.content[0].text' --output text

echo "$MODEL_ID" > "$INFRA_DIR/.model_id"
echo "OK: $MODEL_ID 호출 성공 → infra/.model_id 저장 (D에게 공유)"
