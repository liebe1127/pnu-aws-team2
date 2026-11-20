"""data/*.parquet → data/athena/<테이블>/part-0.parquet (Athena용: 타임스탬프 ms) + infra/athena/<테이블>.sql

사용: python data_prep/export_athena.py [--src data] → (B 권한) ./infra/06_data_tables.sh data/athena --replace --recreate
부산대 가상 데이터는 <src>/<표>.parquet 이 없으면 <src>/pnu/<표>.parquet (build_pnu.py 출력)에서 읽는다.
"""
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data"
DST = SRC / "athena"
SQL = ROOT / "infra" / "athena"
TABLES = ["energy_hourly", "energy_daily", "buildings", "load_shape", "model_coefs",
          "it_rooms", "it_room_hourly", "it_room_daily", "it_room_monthly",  # IT관 호실(있을 때만)
          "pnu_buildings", "pnu_monthly", "pnu_daily", "pnu_hourly"]  # 부산대 건물 전기·가스(있을 때만)
HIVE_RESERVED = {"date", "timestamp", "hour", "value", "floor", "store", "month", "order", "user"}


def athena_type(t: pa.DataType) -> str:
    if pa.types.is_timestamp(t):
        return "timestamp"
    if pa.types.is_date(t):
        return "date"
    if pa.types.is_boolean(t):
        return "boolean"
    if pa.types.is_integer(t):
        return "bigint"
    if pa.types.is_floating(t):
        return "double"
    return "string"


def main() -> None:
    import argparse

    global SRC, DST
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", type=Path, default=SRC, help="build.py 출력 폴더 (기본 data/)")
    ap.add_argument("--dst", type=Path, default=None, help="Athena 업로드 폴더 (기본 <src>/athena)")
    a = ap.parse_args()
    SRC, DST = a.src, a.dst or a.src / "athena"
    SQL.mkdir(parents=True, exist_ok=True)
    for t in TABLES:
        f = SRC / f"{t}.parquet"
        if not f.exists():
            f = SRC / "pnu" / f"{t}.parquet"
        if not f.exists():
            print("건너뜀(없음):", t)
            continue
        tbl = pq.read_table(f)
        fields = []
        for fld in tbl.schema:
            typ = fld.type
            if pa.types.is_timestamp(typ):
                typ = pa.timestamp("ms")
            elif pa.types.is_integer(typ):
                typ = pa.int64()
            elif pa.types.is_dictionary(typ) or pa.types.is_large_string(typ) or pa.types.is_null(typ):
                typ = pa.string()
            fields.append(pa.field(fld.name, typ))
        tbl = tbl.cast(pa.schema(fields), safe=False)
        out = DST / t
        out.mkdir(parents=True, exist_ok=True)
        pq.write_table(tbl, out / "part-0.parquet", coerce_timestamps="ms", allow_truncated_timestamps=True)
        cols = ",\n".join(
            f"  {'`' + c.name + '`' if c.name.lower() in HIVE_RESERVED else c.name:<16} {athena_type(c.type)}" for c in tbl.schema)
        (SQL / f"{t}.sql").write_text(
            f"CREATE EXTERNAL TABLE IF NOT EXISTS {t} (\n{cols}\n)\nSTORED AS PARQUET\n"
            f"LOCATION 's3://__DATA_BUCKET__/data/{t}/'\n")
        print(f"{t}: {tbl.num_rows}행, {len(tbl.schema)}열")


if __name__ == "__main__":
    main()
