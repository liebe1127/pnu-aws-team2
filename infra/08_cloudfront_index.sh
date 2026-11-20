#!/usr/bin/env bash
# CloudFront Function team2-index-rewrite: /itgwan/, /itgwan 같은 폴더 경로를 /itgwan/index.html 로 바꿔 S3에서 찾는다.
# (S3+OAC는 웹서버처럼 index.html을 자동으로 붙이지 않아, 없는 키 → 403 → 기본 화면으로 떨어진다)
# 여러 번 실행해도 안전
source "$(dirname "$0")/config.sh"

DIST_ID=$(cat "$INFRA_DIR/.cloudfront_id")
FN="${PREFIX}-index-rewrite"
CODE=$(mktemp)
cat > "$CODE" <<'JS'
function handler(event) {
  var req = event.request;
  var uri = req.uri;
  if (uri.endsWith('/')) {
    req.uri = uri + 'index.html';
  } else if (uri.split('/').pop().indexOf('.') === -1) {
    req.uri = uri + '/index.html';
  }
  return req;
}
JS

if aws cloudfront describe-function --name "$FN" >/dev/null 2>&1; then
  ETAG=$(aws cloudfront describe-function --name "$FN" --query ETag --output text)
  ETAG=$(aws cloudfront update-function --name "$FN" --if-match "$ETAG" \
    --function-config '{"Comment":"folder path -> index.html","Runtime":"cloudfront-js-2.0"}' \
    --function-code "fileb://$CODE" --query ETag --output text)
  echo "갱신: CloudFront Function $FN"
else
  ETAG=$(aws cloudfront create-function --name "$FN" \
    --function-config '{"Comment":"folder path -> index.html","Runtime":"cloudfront-js-2.0"}' \
    --function-code "fileb://$CODE" --query ETag --output text)
  echo "생성: CloudFront Function $FN"
fi
aws cloudfront publish-function --name "$FN" --if-match "$ETAG" >/dev/null
FN_ARN=$(aws cloudfront describe-function --name "$FN" --stage LIVE --query FunctionSummary.FunctionMetadata.FunctionARN --output text)

# 배포의 기본 동작(viewer-request)에 연결
CFG=$(mktemp)
aws cloudfront get-distribution-config --id "$DIST_ID" > "$CFG"
DETAG=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['ETag'])" "$CFG")
python3 - "$CFG" "$FN_ARN" > "$CFG.new" <<'PY'
import json, sys
c = json.load(open(sys.argv[1]))["DistributionConfig"]
b = c["DefaultCacheBehavior"]
fa = [x for x in b.get("FunctionAssociations", {}).get("Items", []) if x["EventType"] != "viewer-request"]
fa.append({"FunctionARN": sys.argv[2], "EventType": "viewer-request"})
b["FunctionAssociations"] = {"Quantity": len(fa), "Items": fa}
print(json.dumps(c))
PY
aws cloudfront update-distribution --id "$DIST_ID" --if-match "$DETAG" --distribution-config "file://$CFG.new" >/dev/null
echo "OK: $FN → 배포 $DIST_ID 연결 (반영 2~5분)"
