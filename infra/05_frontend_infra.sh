#!/usr/bin/env bash
# 프론트 배포용 CloudFront (OAC로 S3 비공개 유지) 생성. 한 번만 실행
source "$(dirname "$0")/config.sh"

if [ -f "$INFRA_DIR/.cloudfront_id" ]; then
  echo "있음: CloudFront $(cat "$INFRA_DIR/.cloudfront_id") → $(cat "$INFRA_DIR/.cloudfront_url")"
  exit 0
fi

OAC_ID=$(aws cloudfront create-origin-access-control --origin-access-control-config \
  "{\"Name\":\"${PREFIX}-oac-${ACCOUNT_ID}\",\"SigningProtocol\":\"sigv4\",\"SigningBehavior\":\"always\",\"OriginAccessControlOriginType\":\"s3\"}" \
  --query OriginAccessControl.Id --output text)

ORIGIN_DOMAIN="${FRONT_BUCKET}.s3.${AWS_REGION}.amazonaws.com"
# CachePolicyId 658327ea-... = AWS 관리형 CachingOptimized
# ResponseHeadersPolicyId 67f7725c-... = AWS 관리형 SecurityHeadersPolicy (HSTS, nosniff, X-Frame-Options, Referrer-Policy. CSP 없음)
#   ID는 AWS 문서 기준 값(이 계정에서 미확인). 이미 만든 배포는 09_api_origin.sh가 이름으로 찾아 붙인다
# 오류 페이지(403/404 → index.html)는 두지 않는다: 배포 전체에 적용되어 /api/* 의 JSON 오류까지 HTML 200으로 바뀐다.
#   화면 폴더 경로는 08_cloudfront_index.sh의 CloudFront Function이 index.html로 바꾼다 (05 다음에 08 실행)
CONFIG=$(cat <<EOF
{
  "CallerReference": "${PREFIX}-$(date +%s)",
  "Comment": "${PREFIX} frontend",
  "Enabled": true,
  "DefaultRootObject": "index.html",
  "PriceClass": "PriceClass_200",
  "Origins": {"Quantity": 1, "Items": [{
    "Id": "s3-front",
    "DomainName": "${ORIGIN_DOMAIN}",
    "S3OriginConfig": {"OriginAccessIdentity": ""},
    "OriginAccessControlId": "${OAC_ID}"
  }]},
  "DefaultCacheBehavior": {
    "TargetOriginId": "s3-front",
    "ViewerProtocolPolicy": "redirect-to-https",
    "CachePolicyId": "658327ea-f89d-4fab-a63d-7e88639e58f6",
    "Compress": true,
    "ResponseHeadersPolicyId": "67f7725c-6f97-4210-82d7-5512b31e9d03",
    "AllowedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"],
      "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}}
  }
}
EOF
)

read -r DIST_ID DIST_DOMAIN < <(aws cloudfront create-distribution --distribution-config "$CONFIG" \
  --query 'Distribution.[Id,DomainName]' --output text)

# 이 CloudFront 배포만 버킷을 읽을 수 있게
BUCKET_POLICY=$(cat <<EOF
{"Version":"2012-10-17","Statement":[{"Sid":"AllowCloudFrontOnly","Effect":"Allow",
 "Principal":{"Service":"cloudfront.amazonaws.com"},"Action":"s3:GetObject",
 "Resource":"arn:aws:s3:::${FRONT_BUCKET}/*",
 "Condition":{"StringEquals":{"AWS:SourceArn":"arn:aws:cloudfront::${ACCOUNT_ID}:distribution/${DIST_ID}"}}}]}
EOF
)
aws s3api put-bucket-policy --bucket "$FRONT_BUCKET" --policy "$BUCKET_POLICY"

# A의 빌드가 나오기 전 임시 페이지
echo '<!doctype html><meta charset="utf-8"><h1>team2 배포 확인용 페이지</h1>' | \
  aws s3 cp - "s3://${FRONT_BUCKET}/index.html" --content-type "text/html; charset=utf-8"

echo "$DIST_ID" > "$INFRA_DIR/.cloudfront_id"
echo "https://$DIST_DOMAIN" > "$INFRA_DIR/.cloudfront_url"
echo
echo "OK: CloudFront $DIST_ID → https://$DIST_DOMAIN"
echo "전 세계 배포까지 5~10분 걸림. 그 뒤 주소를 열어 임시 페이지가 보이면 성공"
echo "다음: ./infra/08_cloudfront_index.sh (폴더 경로 → index.html. 이게 없으면 /dashboard/ 등이 403)"
