"""data/*.parquet → data/athena/<테이블>/part-0.parquet (Athena용: 타임스탬프 ms) + infra/athena/<테이블>.sql

사용: python data_prep/export_athena.py → (B 권한) ./infra/06_data_tables.sh data/athena --replace --recreate
부산대 월별 가상 데이터(data/pnu/, build_pnu.py)가 있으면 pnu_* · it_* 테이블도 같이 만든다.
"""
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "data"
DST = SRC / "athena"
SQL = ROOT / "infra" / "athena"
TABLES = {t: SRC for t in ["energy_hourly", "energy_daily", "buildings", "load_shape", "model_coefs"]}
TABLES |= {t: SRC / "pnu" for t in ["pnu_buildings", "pnu_monthly", "pnu_daily", "pnu_hourly",
                                     "it_rooms", "it_room_monthly", "it_room_daily", "it_room_hourly"]}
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
    SQL.mkdir(parents=True, exist_ok=True)
    for t, src in TABLES.items():
        f = src / f"{t}.parquet"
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
