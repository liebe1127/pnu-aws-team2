#!/usr/bin/env bash
# CloudFront에 /api/* 경로 추가 → Lambda Function URL. CloudFront가 비밀 헤더 x-origin-verify 를 붙여 보낸다. B만 실행
# 여러 번 실행해도 안전. 비밀값은 SSM SecureString($ORIGIN_SECRET_PARAM)에 한 번 만들고 화면·git에 남기지 않는다.
# 이 스크립트만으로는 차단되지 않는다. Lambda 검사는 infra/.origin_verify=on 후 04_lambda_create.sh 재실행 때 켜진다.
#
# 함께 바꾸는 것
#   1. 보안 응답 헤더: AWS 관리형 SecurityHeadersPolicy(HSTS, nosniff, X-Frame-Options SAMEORIGIN, Referrer-Policy)를
#      기본 동작과 /api/* 에 붙인다. CSP는 넣지 않는다(three.js·Recharts 인라인 스타일 등이 깨질 수 있음).
#   2. CustomErrorResponses(403/404 → /index.html 200) 제거: 이 설정은 배포 전체에 적용되어 /api/* 의 JSON 404
#      (없는 경로, /twin/room 없는 방)까지 HTML 200으로 바꾼다. 화면 경로는 08_cloudfront_index.sh의 함수
#      (폴더 경로 → index.html)가 처리하므로, 그 함수가 기본 동작에 붙어 있을 때만 지운다.
#      유지하려면 KEEP_ERROR_PAGES=1 ./infra/09_api_origin.sh (이때는 /api/* 404가 HTML 200으로 보인다)
source "$(dirname "$0")/config.sh"

DIST_ID=$(cat "$INFRA_DIR/.cloudfront_id")
CF_URL=$(cat "$INFRA_DIR/.cloudfront_url")
FN_HOST=$(sed -E 's#^https://##; s#/.*$##' "$INFRA_DIR/.function_url")

umask 077
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 1. 비밀값: 없을 때만 생성 (64자 hex). 값은 파일(600)로만 넘기고 명령줄 인자·화면에 쓰지 않는다
if aws ssm get-parameter --name "$ORIGIN_SECRET_PARAM" >/dev/null 2>&1; then
  echo "있음: SSM $ORIGIN_SECRET_PARAM"
else
  printf '{"Name":"%s","Type":"SecureString","Value":"%s","Description":"team2 CloudFront to Lambda origin header"}' \
    "$ORIGIN_SECRET_PARAM" "$(openssl rand -hex 32)" > "$TMP/param.json"
  aws ssm put-parameter --cli-input-json "file://$TMP/param.json" >/dev/null
  echo "생성: SSM $ORIGIN_SECRET_PARAM"
fi
SECRET=$(aws ssm get-parameter --name "$ORIGIN_SECRET_PARAM" --with-decryption --query Parameter.Value --output text)

# 2. 관리형 SecurityHeadersPolicy ID: 이름으로 찾고, 못 찾으면 문서에 나온 고정 ID
HEADERS_POLICY_ID=$(aws cloudfront list-response-headers-policies --type managed \
  --query "ResponseHeadersPolicyList.Items[?ResponseHeadersPolicy.ResponseHeadersPolicyConfig.Name=='Managed-SecurityHeadersPolicy'].ResponseHeadersPolicy.Id | [0]" \
  --output text 2>/dev/null || echo None)
if [ -z "$HEADERS_POLICY_ID" ] || [ "$HEADERS_POLICY_ID" = "None" ]; then
  HEADERS_POLICY_ID="67f7725c-6f97-4210-82d7-5512b31e9d03"  # Managed-SecurityHeadersPolicy (AWS 문서 기준 값, 이 계정에서 미확인)
fi
echo "보안 헤더 정책: $HEADERS_POLICY_ID"

# 3. 배포 설정에 Lambda origin + /api/* 동작 추가(있으면 교체), 보안 헤더, 오류 페이지 처리
aws cloudfront get-distribution-config --id "$DIST_ID" > "$TMP/cfg.json"
ETAG=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['ETag'])" "$TMP/cfg.json")
SECRET="$SECRET" python3 - "$TMP/cfg.json" "$FN_HOST" "$HEADERS_POLICY_ID" "${KEEP_ERROR_PAGES:-}" \
  > "$TMP/new.json" <<'PY'
import json, os, sys
c = json.load(open(sys.argv[1]))["DistributionConfig"]
fn_host, headers_policy, keep_errors = sys.argv[2], sys.argv[3], sys.argv[4] == "1"
note = lambda m: print(m, file=sys.stderr)

origin = {
    "Id": "lambda-api", "DomainName": fn_host, "OriginPath": "",
    "CustomHeaders": {"Quantity": 1, "Items": [{"HeaderName": "x-origin-verify", "HeaderValue": os.environ["SECRET"]}]},
    "CustomOriginConfig": {"HTTPPort": 80, "HTTPSPort": 443, "OriginProtocolPolicy": "https-only",
                           "OriginSslProtocols": {"Quantity": 1, "Items": ["TLSv1.2"]},
                           "OriginReadTimeout": 60, "OriginKeepaliveTimeout": 5},  # /ask는 기본 30초를 넘을 수 있다
    "ConnectionAttempts": 3, "ConnectionTimeout": 10,
    "OriginShield": {"Enabled": False}, "OriginAccessControlId": "",
}
origins = [o for o in c["Origins"]["Items"] if o["Id"] != "lambda-api"] + [origin]
c["Origins"] = {"Quantity": len(origins), "Items": origins}

api = {
    "PathPattern": "/api/*", "TargetOriginId": "lambda-api",
    "ViewerProtocolPolicy": "https-only",  # POST를 redirect하면 본문이 사라진다
    "AllowedMethods": {"Quantity": 7, "Items": ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"],
                       "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}},
    "CachePolicyId": "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",          # 관리형 CachingDisabled
    "OriginRequestPolicyId": "b689b0a8-53d0-40ab-baf2-68738e2966ac",  # 관리형 AllViewerExceptHostHeader (쿼리·헤더 전달, Host는 Lambda 도메인)
    "ResponseHeadersPolicyId": headers_policy,
    "Compress": False, "SmoothStreaming": False, "FieldLevelEncryptionId": "",
    "TrustedSigners": {"Enabled": False, "Quantity": 0}, "TrustedKeyGroups": {"Enabled": False, "Quantity": 0},
    "LambdaFunctionAssociations": {"Quantity": 0}, "FunctionAssociations": {"Quantity": 0},  # index-rewrite 함수는 붙이지 않는다
}
rest = [b for b in (c.get("CacheBehaviors") or {}).get("Items") or [] if b["PathPattern"] != "/api/*"]
c["CacheBehaviors"] = {"Quantity": len(rest) + 1, "Items": [api] + rest}

d = c["DefaultCacheBehavior"]
d["ResponseHeadersPolicyId"] = headers_policy

fa = (d.get("FunctionAssociations") or {}).get("Items") or []
has_rewrite = any(x.get("EventType") == "viewer-request" and "index-rewrite" in x.get("FunctionARN", "") for x in fa)
errs = (c.get("CustomErrorResponses") or {}).get("Items") or []
if errs and keep_errors:
    note("유지: CustomErrorResponses (KEEP_ERROR_PAGES=1). /api/* 의 403/404도 index.html 200으로 바뀐다")
elif errs and not has_rewrite:
    note("유지: CustomErrorResponses. 기본 동작에 team2-index-rewrite 함수가 없어 지우면 화면 경로가 깨질 수 있다 "
         "→ 08_cloudfront_index.sh 실행 후 이 스크립트를 다시 실행. 그 전까지 /api/* 404는 HTML 200으로 보인다")
elif errs:
    c["CustomErrorResponses"] = {"Quantity": 0}
    note("제거: CustomErrorResponses(403/404 → index.html). /api/* 오류가 JSON 그대로 전달된다")
print(json.dumps(c))
PY
# 요청·응답에 비밀값이 들어 있으므로 출력을 버린다
aws cloudfront update-distribution --id "$DIST_ID" --if-match "$ETAG" \
  --distribution-config "file://$TMP/new.json" >/dev/null
echo "갱신: CloudFront $DIST_ID (/api/* → $FN_HOST). 반영 대기 중 (5~10분)..."
aws cloudfront wait distribution-deployed --id "$DIST_ID"

echo "$CF_URL/api/" > "$INFRA_DIR/.api_url"
echo "OK: API 주소 = $CF_URL/api/ (infra/.api_url)"
echo "다음: ./infra/deploy_frontend.sh → 화면 확인 → echo on > infra/.origin_verify && ./infra/04_lambda_create.sh"
