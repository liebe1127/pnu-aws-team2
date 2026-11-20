#!/usr/bin/env bash
# backend/ + prompts/ + requirements를 묶어 Lambda 코드 갱신. B만 실행
source "$(dirname "$0")/config.sh"

BUILD="$ROOT_DIR/.build/backend"
ZIP="$ROOT_DIR/.build/backend.zip"
rm -rf "$BUILD" "$ZIP"
mkdir -p "$BUILD"

# Lambda(Linux x86_64, Python 3.12)용 바이너리로 설치. Mac에서 그냥 pip install 하면 import 에러 남
if [ -f "$ROOT_DIR/backend/requirements.txt" ]; then
  echo "의존성 설치 중..."
  python3 -m pip install -r "$ROOT_DIR/backend/requirements.txt" -t "$BUILD" \
    --platform manylinux2014_x86_64 --implementation cp --python-version 3.12 \
    --only-binary=:all: --upgrade --quiet
fi

rsync -a --exclude '__pycache__' --exclude '.gitkeep' --exclude 'requirements.txt' \
  "$ROOT_DIR/backend/" "$BUILD/"
if [ -d "$ROOT_DIR/prompts" ]; then
  rsync -a --exclude '.gitkeep' "$ROOT_DIR/prompts/" "$BUILD/prompts/"
fi

(cd "$BUILD" && zip -qr "$ZIP" . -x '*.pyc' -x '*/__pycache__/*')
echo "패키지 크기: $(du -h "$ZIP" | cut -f1)"

# zip 직접 업로드는 50MB 제한이 있어 S3 경유
aws s3 cp "$ZIP" "s3://${DATA_BUCKET}/deploy/backend.zip" --quiet
aws lambda update-function-code --function-name "$FUNC_NAME" \
  --s3-bucket "$DATA_BUCKET" --s3-key deploy/backend.zip >/dev/null
aws lambda wait function-updated-v2 --function-name "$FUNC_NAME"

echo "OK: $FUNC_NAME 배포 완료 ($(date '+%H:%M:%S'))"
echo "로그: aws logs tail $LOG_GROUP --follow --region $AWS_REGION"
