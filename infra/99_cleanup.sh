#!/usr/bin/env bash
# 해커톤 종료 후 team2 리소스 전부 삭제. 만든 순서의 반대로 지운다. B만 실행
#
# 사용법:
#   ./infra/99_cleanup.sh                          무엇을 지울지 목록만 출력 (아무것도 지우지 않음)
#   ./infra/99_cleanup.sh --delete                 실제 삭제. 'team2 삭제' 를 직접 입력해야 진행
#   ./infra/99_cleanup.sh --delete --with-budget   Budget(비용 알림)까지 삭제
#
# Budget은 기본으로 남긴다: 리소스를 지운 뒤에도 그달 청구가 마감될 때까지 알림이 와야 한다.
# 청구가 마감된 다음 달에 --with-budget 으로 따로 지운다(Budget 자체는 무료 한도 안).
#
# 되돌릴 수 없다: S3 데이터(C의 Parquet 포함), 저장된 대시보드, 로그가 모두 사라진다.
source "$(dirname "$0")/config.sh"

DELETE=false
WITH_BUDGET=false
for ARG in "$@"; do
  case "$ARG" in
    --delete) DELETE=true ;;
    --with-budget) WITH_BUDGET=true ;;
    *) echo "모르는 옵션: $ARG (--delete, --with-budget)"; exit 1 ;;
  esac
done

run() {
  if [ "$DELETE" = true ]; then "$@"; else echo "  [미리보기] $*"; fi
}
exists() { "$@" >/dev/null 2>&1; }

if [ "$DELETE" = true ]; then
  echo "계정 $ACCOUNT_ID 의 team2 리소스를 모두 삭제합니다. 되돌릴 수 없습니다."
  read -r -p "계속하려면 'team2 삭제' 입력: " ANSWER
  [ "$ANSWER" = "team2 삭제" ] || { echo "취소"; exit 1; }
else
  echo "== 미리보기 (아무것도 지우지 않음). 실제 삭제는 --delete =="
fi

# 1. CloudFront: 비활성화 → 배포 완료 대기(10~15분) → 삭제, 그 다음 OAC
if [ -f "$INFRA_DIR/.cloudfront_id" ]; then
  DIST_ID=$(cat "$INFRA_DIR/.cloudfront_id")
  if exists aws cloudfront get-distribution --id "$DIST_ID"; then
    echo "CloudFront $DIST_ID"
    if [ "$DELETE" = true ]; then
      TMP=$(mktemp)
      aws cloudfront get-distribution-config --id "$DIST_ID" > "$TMP"
      ETAG=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['ETag'])" "$TMP")
      ENABLED=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['DistributionConfig']['Enabled'])" "$TMP")
      if [ "$ENABLED" = "True" ]; then
        python3 -c "import json,sys;c=json.load(open(sys.argv[1]))['DistributionConfig'];c['Enabled']=False;print(json.dumps(c))" "$TMP" > "$TMP.cfg"
        ETAG=$(aws cloudfront update-distribution --id "$DIST_ID" --if-match "$ETAG" \
          --distribution-config "file://$TMP.cfg" --query ETag --output text)
      fi
      echo "  비활성화 반영 대기 중 (10~15분)..."
      aws cloudfront wait distribution-deployed --id "$DIST_ID"
      ETAG=$(aws cloudfront get-distribution --id "$DIST_ID" --query ETag --output text)
      aws cloudfront delete-distribution --id "$DIST_ID" --if-match "$ETAG"
      echo "  삭제됨"
    else
      echo "  [미리보기] 비활성화 → 대기 → delete-distribution $DIST_ID"
    fi
  fi
fi
OAC_ID=$(aws cloudfront list-origin-access-controls \
  --query "OriginAccessControlList.Items[?Name=='${PREFIX}-oac-${ACCOUNT_ID}'].Id | [0]" --output text 2>/dev/null || echo None)
if [ -n "$OAC_ID" ] && [ "$OAC_ID" != "None" ]; then
  echo "CloudFront OAC $OAC_ID"
  if [ "$DELETE" = true ]; then
    OAC_ETAG=$(aws cloudfront get-origin-access-control --id "$OAC_ID" --query ETag --output text)
    aws cloudfront delete-origin-access-control --id "$OAC_ID" --if-match "$OAC_ETAG"
  else
    echo "  [미리보기] delete-origin-access-control $OAC_ID"
  fi
fi

# 1-2. CloudFront Function (08_cloudfront_index.sh). 배포에 연결된 동안은 지울 수 없어 배포 삭제 뒤에 지운다
FN_NAME="${PREFIX}-index-rewrite"
if exists aws cloudfront describe-function --name "$FN_NAME"; then
  echo "CloudFront Function $FN_NAME"
  if [ "$DELETE" = true ]; then
    FN_ETAG=$(aws cloudfront describe-function --name "$FN_NAME" --query ETag --output text)
    aws cloudfront delete-function --name "$FN_NAME" --if-match "$FN_ETAG"
  else
    echo "  [미리보기] delete-function $FN_NAME"
  fi
fi
# 보안 응답 헤더 정책(09)은 AWS 관리형이라 지울 것이 없다. /api/* 동작·origin은 배포와 함께 사라진다.

# 2. Lambda + Function URL + 로그
if exists aws lambda get-function --function-name "$FUNC_NAME"; then
  echo "Lambda $FUNC_NAME"
  exists aws lambda get-function-url-config --function-name "$FUNC_NAME" && \
    run aws lambda delete-function-url-config --function-name "$FUNC_NAME"
  run aws lambda delete-function --function-name "$FUNC_NAME"
fi
if [ "$(aws logs describe-log-groups --log-group-name-prefix "$LOG_GROUP" \
      --query 'length(logGroups)' --output text)" != "0" ]; then
  echo "로그 그룹 $LOG_GROUP"
  run aws logs delete-log-group --log-group-name "$LOG_GROUP"
fi

# 2-2. Bedrock Guardrail (07_guardrail.sh, 모든 버전 함께 삭제)
GR_ID=$(aws bedrock list-guardrails --query "guardrails[?name=='${PREFIX}-guardrail'].id | [0]" --output text 2>/dev/null || echo None)
if [ -n "$GR_ID" ] && [ "$GR_ID" != "None" ]; then
  echo "Bedrock Guardrail ${PREFIX}-guardrail ($GR_ID)"
  run aws bedrock delete-guardrail --guardrail-identifier "$GR_ID"
fi

# 2-3. CloudFront→Lambda 비밀 헤더 값 (SSM, 09_api_origin.sh)
if exists aws ssm get-parameter --name "$ORIGIN_SECRET_PARAM"; then
  echo "SSM $ORIGIN_SECRET_PARAM"
  run aws ssm delete-parameter --name "$ORIGIN_SECRET_PARAM"
fi

# 3. IAM 역할
if exists aws iam get-role --role-name "$ROLE_NAME"; then
  echo "IAM role $ROLE_NAME"
  for P in $(aws iam list-attached-role-policies --role-name "$ROLE_NAME" \
      --query 'AttachedPolicies[].PolicyArn' --output text); do
    run aws iam detach-role-policy --role-name "$ROLE_NAME" --policy-arn "$P"
  done
  for P in $(aws iam list-role-policies --role-name "$ROLE_NAME" --query 'PolicyNames' --output text); do
    run aws iam delete-role-policy --role-name "$ROLE_NAME" --policy-name "$P"
  done
  run aws iam delete-role --role-name "$ROLE_NAME"
fi

# 4. Athena workgroup + Glue DB(테이블 정의 포함)
if exists aws athena get-work-group --work-group "$ATHENA_WG"; then
  echo "Athena workgroup $ATHENA_WG"
  run aws athena delete-work-group --work-group "$ATHENA_WG" --recursive-delete-option
fi
if exists aws glue get-database --name "$ATHENA_DB"; then
  echo "Glue DB $ATHENA_DB (테이블 $(aws glue get-tables --database-name "$ATHENA_DB" --query 'length(TableList)' --output text)개)"
  run aws glue delete-database --name "$ATHENA_DB"
fi

# 5. DynamoDB
if exists aws dynamodb describe-table --table-name "$DDB_TABLE"; then
  echo "DynamoDB $DDB_TABLE (항목 약 $(aws dynamodb describe-table --table-name "$DDB_TABLE" --query Table.ItemCount --output text)개)"
  run aws dynamodb delete-table --table-name "$DDB_TABLE"
fi

# 6. S3 버킷 (비우고 삭제)
for B in "$FRONT_BUCKET" "$ATHENA_BUCKET" "$DATA_BUCKET"; do
  if exists aws s3api head-bucket --bucket "$B"; then
    echo "S3 $B (객체 $(aws s3 ls "s3://$B" --recursive | wc -l | tr -d ' ')개)"
    run aws s3 rm "s3://$B" --recursive --only-show-errors
    run aws s3api delete-bucket --bucket "$B"
  fi
done

# 7. 비용 알림: --with-budget 일 때만
if exists aws budgets describe-budget --account-id "$ACCOUNT_ID" --budget-name "${PREFIX}-hackathon"; then
  if [ "$WITH_BUDGET" = true ]; then
    echo "Budget ${PREFIX}-hackathon"
    run aws budgets delete-budget --account-id "$ACCOUNT_ID" --budget-name "${PREFIX}-hackathon"
  else
    echo "Budget ${PREFIX}-hackathon: 남김 (청구 마감 뒤 --with-budget 으로 삭제)"
  fi
fi

echo
if [ "$DELETE" = true ]; then
  echo "OK: team2 리소스 삭제 완료. infra/.function_url·.api_url·.origin_verify 등 공유 파일은 git에 남아 있으니 필요하면 지운다."
else
  echo "미리보기 끝. 실제 삭제: ./infra/99_cleanup.sh --delete"
fi
