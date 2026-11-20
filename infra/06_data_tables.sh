#!/usr/bin/env bash
# C의 Parquet를 S3에 올리고 Athena 테이블(infra/athena/*.sql)을 만든다. B만 실행
#
# 사용법:
#   ./infra/06_data_tables.sh                     테이블만 생성 (데이터 없이, D가 스키마 확인용)
#   ./infra/06_data_tables.sh <폴더>              <폴더>/<테이블명>/*.parquet 업로드 + 테이블 생성 + 행 수 확인
#   ./infra/06_data_tables.sh <폴더> --replace    S3에만 있는 옛 파일을 지우고 폴더와 똑같이 맞춤 (재전처리 후)
#   ./infra/06_data_tables.sh <폴더> --recreate   테이블 정의를 다시 만듦 (열이 바뀌었을 때. S3 데이터는 지우지 않음)
#   <폴더> 안에 일부 테이블 폴더만 있어도 된다. 없는 테이블은 업로드를 건너뛴다.
source "$(dirname "$0")/config.sh"

SRC="${1:-}"
REPLACE=false
RECREATE=false
for a in "${@:2}"; do
  case "$a" in
    --replace) REPLACE=true ;;
    --recreate) RECREATE=true ;;
    *) echo "모르는 옵션: $a"; exit 1 ;;
  esac
done

if [ -n "$SRC" ]; then
  [ -d "$SRC" ] || { echo "폴더 없음: $SRC"; exit 1; }
  echo "== 열 검사 =="
  "${PYTHON:-python3}" "$INFRA_DIR/check_parquet.py" "$SRC" || { echo "업로드 중단: 위 불일치를 먼저 해결"; exit 1; }
  echo
fi

for SQL in "$INFRA_DIR"/athena/*.sql; do
  T="$(basename "$SQL" .sql)"
  DEST="s3://${DATA_BUCKET}/data/${T}/"

  if [ -n "$SRC" ] && [ -d "$SRC/$T" ]; then
    # 같은 폴더에 옛 파일이 남아 있으면 행이 중복되므로 확인
    STALE=$(aws s3 sync "$SRC/$T/" "$DEST" --exclude '*' --include '*.parquet' --delete --dryrun \
      | grep -c '^(dryrun) delete:' || true)
    if [ "$STALE" -gt 0 ] && [ "$REPLACE" = false ]; then
      echo "중단: $DEST 에 로컬에 없는 옛 파일 ${STALE}개가 있어 행이 중복됨. 맞추려면 --replace"
      exit 1
    fi
    if [ "$REPLACE" = true ]; then
      aws s3 sync "$SRC/$T/" "$DEST" --exclude '*' --include '*.parquet' --delete --only-show-errors
    else
      aws s3 sync "$SRC/$T/" "$DEST" --exclude '*' --include '*.parquet' --only-show-errors
    fi
    echo "업로드: $T → $DEST"
  fi

  if [ "$RECREATE" = true ]; then
    athena_run "DROP TABLE IF EXISTS ${T}" >/dev/null
  fi
  athena_run "$(sed "s/__DATA_BUCKET__/${DATA_BUCKET}/g" "$SQL")" >/dev/null
  # meter=gas/ 같은 파티션 폴더를 쓰는 테이블은 파티션 목록을 S3에서 다시 읽는다
  if grep -q "PARTITIONED BY" "$SQL"; then
    athena_run "MSCK REPAIR TABLE ${T}" >/dev/null
  fi
  QID=$(athena_run "SELECT count(*) FROM ${T}")
  ROWS=$(aws athena get-query-results --query-execution-id "$QID" \
    --query 'ResultSet.Rows[1].Data[0].VarCharValue' --output text)
  echo "테이블: ${ATHENA_DB}.${T}  행 ${ROWS}"
done

echo
echo "OK: Athena 테이블 준비 완료 (DB ${ATHENA_DB}, workgroup ${ATHENA_WG})"
