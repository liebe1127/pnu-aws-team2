#!/usr/bin/env bash
# Bedrock Guardrail team2-guardrail 생성(또는 갱신) + 고정 버전 발행. 여러 번 실행해도 안전
# 결과: infra/.guardrail_id, infra/.guardrail_version → 04_lambda_create.sh가 Lambda 환경변수로 넣음
#
# 막는 것
#   입력: 프롬프트 공격(지시 무시·시스템 프롬프트 빼내기), 혐오·모욕·성적·폭력·범죄 내용
#   출력: 같은 유해 내용, 이메일·전화번호는 가림(익명화)
# 막지 않는 것: 에너지와 무관한 질문(에이전트가 안내 문구로 답함), 숫자 검증(도구 코드가 담당)
source "$(dirname "$0")/config.sh"

NAME="${PREFIX}-guardrail"
TIER="${GUARDRAIL_TIER:-STANDARD}"   # STANDARD = 한국어 등 다국어 필터. 안 되면 GUARDRAIL_TIER=CLASSIC

BLOCK_IN="요청을 처리할 수 없습니다. 캠퍼스 건물 에너지에 대해 다시 질문해 주세요."
BLOCK_OUT="답변에 표시할 수 없는 내용이 있어 막았습니다. 질문을 바꿔 다시 시도해 주세요."

f() { # type input_strength output_strength
  printf '{"type":"%s","inputStrength":"%s","outputStrength":"%s"}' "$1" "$2" "$3"
}
CONTENT=$(printf '{"filtersConfig":[%s,%s,%s,%s,%s,%s],"tierConfig":{"tierName":"%s"}}' \
  "$(f HATE MEDIUM MEDIUM)" "$(f INSULTS MEDIUM MEDIUM)" "$(f SEXUAL HIGH HIGH)" \
  "$(f VIOLENCE MEDIUM MEDIUM)" "$(f MISCONDUCT MEDIUM MEDIUM)" "$(f PROMPT_ATTACK HIGH NONE)" "$TIER")
PII='{"piiEntitiesConfig":[{"type":"EMAIL","action":"ANONYMIZE"},{"type":"PHONE","action":"ANONYMIZE"}]}'

EXTRA=()
if [ "$TIER" = "STANDARD" ]; then
  EXTRA=(--cross-region-config "guardrailProfileIdentifier=apac.guardrail.v1:0")
fi

GID=$(aws bedrock list-guardrails --query "guardrails[?name=='${NAME}'].id | [0]" --output text)
if [ -z "$GID" ] || [ "$GID" = "None" ]; then
  GID=$(aws bedrock create-guardrail --name "$NAME" \
    --description "team2 에너지 에이전트 입력·출력 필터" \
    --content-policy-config "$CONTENT" --sensitive-information-policy-config "$PII" \
    --blocked-input-messaging "$BLOCK_IN" --blocked-outputs-messaging "$BLOCK_OUT" \
    "${EXTRA[@]}" --query guardrailId --output text)
  echo "생성: Guardrail $NAME ($GID, $TIER)"
else
  aws bedrock update-guardrail --guardrail-identifier "$GID" --name "$NAME" \
    --description "team2 에너지 에이전트 입력·출력 필터" \
    --content-policy-config "$CONTENT" --sensitive-information-policy-config "$PII" \
    --blocked-input-messaging "$BLOCK_IN" --blocked-outputs-messaging "$BLOCK_OUT" \
    "${EXTRA[@]}" >/dev/null
  echo "갱신: Guardrail $NAME ($GID, $TIER)"
fi

for _ in $(seq 1 30); do
  ST=$(aws bedrock get-guardrail --guardrail-identifier "$GID" --query status --output text)
  [ "$ST" = "READY" ] && break
  [ "$ST" = "FAILED" ] && { echo "실패: Guardrail 상태 FAILED"; exit 1; }
  sleep 2
done

# 고정 버전 발행 (DRAFT는 계속 바뀌므로 Lambda는 번호 버전을 쓴다)
VER=$(aws bedrock create-guardrail-version --guardrail-identifier "$GID" \
  --description "$(date '+%Y-%m-%d %H:%M')" --query version --output text)

echo "$GID" > "$INFRA_DIR/.guardrail_id"
echo "$VER" > "$INFRA_DIR/.guardrail_version"
echo "OK: Guardrail $GID 버전 $VER → infra/.guardrail_id, .guardrail_version"
echo "다음: ./infra/03_iam.sh (ApplyGuardrail 권한) → ./infra/04_lambda_create.sh (환경변수)"
