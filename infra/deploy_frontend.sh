#!/usr/bin/env bash
# frontend 빌드 → S3 업로드 → CloudFront 캐시 무효화. B만 실행
# 사용법: ./deploy_frontend.sh [빌드폴더명, 기본 dist (Vite). CRA면 build]
source "$(dirname "$0")/config.sh"
BUILD_DIR="${1:-dist}"

DIST_ID=$(cat "$INFRA_DIR/.cloudfront_id")
API_URL=$(cat "$INFRA_DIR/.function_url")

cd "$ROOT_DIR/frontend"
npm install --silent
# A는 코드에서 import.meta.env.VITE_API_URL 로 API 주소를 읽는다
VITE_API_URL="$API_URL" npm run build

aws s3 sync "$BUILD_DIR/" "s3://${FRONT_BUCKET}/" --delete
INV=$(aws cloudfront create-invalidation --distribution-id "$DIST_ID" --paths "/*" \
  --query Invalidation.Id --output text)

echo "OK: 프론트 배포 완료 (invalidation $INV, 1~2분 뒤 반영)"
echo "주소: $(cat "$INFRA_DIR/.cloudfront_url")"
