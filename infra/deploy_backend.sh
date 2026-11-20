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

# backend/ 는 패키지로 넣고(상대 import), 최상위 handler.py 가 Lambda 진입점(handler.handler)을 넘겨준다
rsync -a --exclude '__pycache__' --exclude '.gitkeep' --exclude 'requirements.txt' --exclude 'meta/' \
  "$ROOT_DIR/backend/" "$BUILD/backend/"
printf 'from backend.handler import lambda_handler as handler  # noqa: F401\n' > "$BUILD/handler.py"
# 기준일·데이터 품질 등 메타 JSON (분석 데이터 자체는 Athena)
mkdir -p "$BUILD/backend/meta"
cp "$ROOT_DIR/data/meta.json" "$BUILD/backend/meta/"
[ -f "$ROOT_DIR/data/busan_meta.json" ] && cp "$ROOT_DIR/data/busan_meta.json" "$BUILD/backend/meta/"
# 2층 표(bs_*)가 있는지 Lambda가 알 수 있게 빈 표시 파일
for t in bs_stores bs_lots bs_subway_daily bs_subway_hourly bs_energy; do
  [ -f "$ROOT_DIR/data/$t.parquet" ] && : > "$BUILD/backend/meta/$t.parquet"
done
if [ -d "$ROOT_DIR/prompts" ]; then
  rsync -a --exclude '.gitkeep' "$ROOT_DIR/prompts/" "$BUILD/prompts/"
fi

if command -v zip >/dev/null; then
  (cd "$BUILD" && zip -qr "$ZIP" . -x '*.pyc' -x '*/__pycache__/*')
else  # zip이 없는 환경(WSL 등): 파이썬 표준 zipfile
  python3 -c "import os,sys,zipfile; b,z=sys.argv[1:]; zf=zipfile.ZipFile(z,'w',zipfile.ZIP_DEFLATED)
[zf.write(os.path.join(r,f),os.path.relpath(os.path.join(r,f),b)) for r,_,fs in os.walk(b) if '__pycache__' not in r for f in fs if not f.endswith('.pyc')]; zf.close()" "$BUILD" "$ZIP"
fi
echo "패키지 크기: $(du -h "$ZIP" | cut -f1)"

# zip 직접 업로드는 50MB 제한이 있어 S3 경유
aws s3 cp "$ZIP" "s3://${DATA_BUCKET}/deploy/backend.zip" --quiet
aws lambda update-function-code --function-name "$FUNC_NAME" \
  --s3-bucket "$DATA_BUCKET" --s3-key deploy/backend.zip >/dev/null
aws lambda wait function-updated-v2 --function-name "$FUNC_NAME"

echo "OK: $FUNC_NAME 배포 완료 ($(date '+%H:%M:%S'))"
echo "로그: aws logs tail $LOG_GROUP --follow --region $AWS_REGION"
