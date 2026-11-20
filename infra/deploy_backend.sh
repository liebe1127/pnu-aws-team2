#!/usr/bin/env bash
# backend/ + prompts/ + requirements를 묶어 Lambda 코드 갱신. B만 실행
source "$(dirname "$0")/config.sh"

BUILD="$ROOT_DIR/.build/backend"
ZIP="$ROOT_DIR/.build/backend.zip"
rm -rf "$BUILD" "$ZIP"
mkdir -p "$BUILD"

# Lambda Python 3.12 = AL2023(glibc 2.34). DuckDB 검증 버전의 manylinux_2_28 wheel과 기존 wheel 모두 허용.
if [ -f "$ROOT_DIR/backend/requirements.txt" ]; then
  echo "의존성 설치 중..."
  python3 -m pip install -r "$ROOT_DIR/backend/requirements.txt" -t "$BUILD" \
    --platform manylinux_2_28_x86_64 --platform manylinux2014_x86_64 --implementation cp --python-version 3.12 \
    --only-binary=:all: --upgrade --quiet
  # 라이브러리 자체 테스트 폴더(pandas 약 43MB, numpy 약 26MB)는 실행에 쓰지 않는다 → 250MiB 제한 여유 확보
  rm -rf "$BUILD/pandas/tests"
  find "$BUILD/numpy" -type d -name tests -prune -exec rm -rf {} +
fi

# backend/ 는 패키지로 넣고(상대 import), 최상위 handler.py 가 Lambda 진입점(handler.handler)을 넘겨준다
rsync -a --exclude '__pycache__' --exclude '.gitkeep' --exclude 'requirements.txt' --exclude 'meta/' \
  "$ROOT_DIR/backend/" "$BUILD/backend/"
printf 'from backend.handler import lambda_handler as handler  # noqa: F401\n' > "$BUILD/handler.py"
# 기준일·메타와 동일 snapshot의 정적 조회 표. 자유 SQL은 Athena를 계속 사용한다.
mkdir -p "$BUILD/backend/meta"
cp "$ROOT_DIR/data/meta.json" "$BUILD/backend/meta/"
[ -f "$ROOT_DIR/data/twin_anomalies.json" ] && cp "$ROOT_DIR/data/twin_anomalies.json" "$BUILD/backend/meta/"  # IT관 트윈: 팀이 심은 이상·기준일
# 필수 파일 누락 시 오래된 Athena 경로로 조용히 배포하지 않고 중단한다.
for table in buildings energy_daily energy_hourly load_shape model_coefs it_rooms it_room_hourly it_room_daily it_room_monthly; do
  if [ ! -f "$ROOT_DIR/data/$table.parquet" ]; then
    echo "Missing static data: data/$table.parquet" >&2
    exit 1
  fi
  cp "$ROOT_DIR/data/$table.parquet" "$BUILD/backend/meta/"
done
# 다른 현장(onboard 결과 data/sites/<id>/)도 같은 패키지에. 앱이 쓰는 표·메타·프로필·도면만(보고서·겹침 그림 제외)
SITE_IDS=()
if [ -d "$ROOT_DIR/data/sites" ]; then
  for d in "$ROOT_DIR"/data/sites/*/; do
    id=$(basename "$d")
    [ -f "$d/meta.json" ] || continue
    mkdir -p "$BUILD/backend/meta/sites/$id"
    cp "$d"/*.parquet "$d"/meta.json "$BUILD/backend/meta/sites/$id/"
    for f in profile.json floorplan.json twin_anomalies.json; do [ -f "$d/$f" ] && cp "$d/$f" "$BUILD/backend/meta/sites/$id/"; done
    SITE_IDS+=("$id")
  done
  echo "현장 ${#SITE_IDS[@]}개 포함: ${SITE_IDS[*]:-없음}"
fi
# 첫 화면 응답(/meta, /briefing, /twin/anomalies, /twin 주별)을 미리 계산 → 새 Lambda 인스턴스(콜드 스타트)도 계산·LLM 없이 바로 응답
# 위에서 넣은 것과 같은 data/*.parquet 로 계산한다 (06_data_tables.sh 로 같은 data/athena 를 올린 뒤 배포)
if [ "${SKIP_PRECOMPUTE:-}" != "1" ]; then
  echo "첫 화면 응답 미리 계산 중..."
  # 미리 계산은 pandas·numpy가 있는 프로젝트 가상환경으로 (시스템 python3엔 없음)
  PYTHON="${PYTHON:-$( [ -x "$ROOT_DIR/.venv/bin/python" ] && echo "$ROOT_DIR/.venv/bin/python" || echo python3)}"
  "$PYTHON" "$ROOT_DIR/infra/precompute.py" "$BUILD/backend/meta/precomputed"
  for id in "${SITE_IDS[@]}"; do  # 현장마다 그 현장 폴더의 precomputed (handler가 dataset별로 찾는다)
    "$PYTHON" "$ROOT_DIR/infra/precompute.py" "$BUILD/backend/meta/sites/$id/precomputed" --dataset "$id"
  done
fi

if [ -d "$ROOT_DIR/prompts" ]; then
  rsync -a --exclude '.gitkeep' "$ROOT_DIR/prompts/" "$BUILD/prompts/"
fi

# Lambda zip의 압축 해제 크기 제한(250 MiB). 업로드 전에 검사한다.
python3 - "$BUILD" <<'PY_SIZE'
from pathlib import Path
import sys
size = sum(p.stat().st_size for p in Path(sys.argv[1]).rglob("*")
           if p.is_file() and p.suffix != ".pyc" and "__pycache__" not in p.parts)
if size >= 250 * 1024 * 1024:
    raise SystemExit(f"Lambda package exceeds 250 MiB: {size / 1024**2:.1f} MiB")
PY_SIZE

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
