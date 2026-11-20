#!/usr/bin/env bash
# frontend 빌드 → S3 업로드 → CloudFront 캐시 무효화. B만 실행
# 사용법: ./deploy_frontend.sh [빌드폴더명, 기본 out (Next.js 정적 export)]
source "$(dirname "$0")/config.sh"
BUILD_DIR="${1:-out}"   # Next.js 정적 export 결과

DIST_ID=$(cat "$INFRA_DIR/.cloudfront_id")
# 09_api_origin.sh가 만든 infra/.api_url(= CloudFront /api/) 이 있으면 같은 출처로 호출. 없으면 예전처럼 Function URL 직접
# (롤백 = infra/.api_url 삭제 후 재배포. 단 직접 호출 차단(.origin_verify=on)을 먼저 끈 뒤에)
if [ -s "$INFRA_DIR/.api_url" ]; then
  API_URL=$(cat "$INFRA_DIR/.api_url")
else
  API_URL=$(cat "$INFRA_DIR/.function_url")
fi
echo "API 주소(빌드에 넣음): $API_URL"

cd "$ROOT_DIR/frontend"
if command -v pnpm >/dev/null; then pnpm install --silent; else npm install --silent; fi
# 화면은 NEXT_PUBLIC_API_URL 로 API 주소를 읽는다 (빌드 시점에 박힘). 비밀값(API 키 등)은 빌드에 넣지 않는다(공개 JS에 노출됨)
# IT관 3D(/itgwan): 팀 가상 데이터(/twin)의 한 주와 발표 연출 방. 기본 = 8월 방학 주간 + 310 SW실습실(C 이상 시나리오 A1)
ITGWAN_WEEK="${ITGWAN_WEEK:-2026-08-24}"
ITGWAN_FOCUS_ROOM="${ITGWAN_FOCUS_ROOM:-310}"
NEXT_PUBLIC_API_URL="$API_URL" NEXT_PUBLIC_MOCK= \
NEXT_PUBLIC_ITGWAN_DATA_URL="${API_URL}twin?start=${ITGWAN_WEEK}&days=7" \
NEXT_PUBLIC_ITGWAN_FOCUS_ROOM="$ITGWAN_FOCUS_ROOM" \
  npm run build

# 캐시: 이름에 해시가 붙는 _next/static = 1년(바뀌면 이름이 바뀜), 나머지(HTML·JSON·이미지) = 매번 확인(no-cache).
# 캐시 설정이 없으면 브라우저가 옛 HTML을 들고 있어 배포 후에도 예전 화면이 보인다.
aws s3 sync "$BUILD_DIR/_next/static/" "s3://${FRONT_BUCKET}/_next/static/" --only-show-errors \
  --cache-control "public, max-age=31536000, immutable"
aws s3 cp "$BUILD_DIR/" "s3://${FRONT_BUCKET}/" --recursive --exclude "_next/static/*" --only-show-errors \
  --cache-control "no-cache"
aws s3 sync "$BUILD_DIR/" "s3://${FRONT_BUCKET}/" --delete --exclude "_next/static/*" --only-show-errors  # 지운 파일 정리
INV=$(aws cloudfront create-invalidation --distribution-id "$DIST_ID" --paths "/*" \
  --query Invalidation.Id --output text)

echo "OK: 프론트 배포 완료 (invalidation $INV, 1~2분 뒤 반영)"
echo "주소: $(cat "$INFRA_DIR/.cloudfront_url")"
