"""C가 넘긴 Parquet 열 이름·타입이 infra/athena/*.sql 과 맞는지 업로드 전에 확인한다.

사용법: python3 infra/check_parquet.py <parquet 루트 폴더>
  <루트>/<테이블명>/*.parquet 구조. pyarrow 필요 (없으면 건너뜀, 종료코드 0)
종료코드: 0 = 통과 또는 검사 불가, 1 = 불일치 있음
"""
import re
import sys
from pathlib import Path

ATHENA_DIR = Path(__file__).resolve().parent / "athena"
COL_RE = re.compile(r"^\s*`?(\w+)`?\s+(\w+)\s*,?\s*$")


def expected_columns(sql_path):
    cols = {}
    inside = False
    for line in sql_path.read_text().splitlines():
        if line.rstrip().endswith("("):
            inside = True
            continue
        if inside and line.strip().startswith(")"):
            break
        m = COL_RE.match(line) if inside else None
        if m:
            cols[m.group(1)] = m.group(2).lower()
    return cols


def athena_type(pa, t):
    """pyarrow 타입 → Athena 타입 이름. 모르면 문자열 그대로."""
    if pa.types.is_string(t) or pa.types.is_large_string(t) or pa.types.is_dictionary(t):
        return "string"
    if pa.types.is_float64(t):
        return "double"
    if pa.types.is_float32(t):
        return "float"
    if pa.types.is_int64(t):
        return "bigint"
    if pa.types.is_int32(t):
        return "int"
    if pa.types.is_boolean(t):
        return "boolean"
    if pa.types.is_date32(t):
        return "date"
    if pa.types.is_timestamp(t):
        return "timestamp_ns" if t.unit == "ns" else "timestamp"
    return str(t)


def main():
    if len(sys.argv) != 2:
        print(__doc__)
        return 1
    try:
        import pyarrow as pa
        import pyarrow.parquet as pq
    except ModuleNotFoundError:
        print("주의: pyarrow가 없어 열 검사를 건너뜀 (pip install pyarrow 하면 검사됨)")
        return 0

    root = Path(sys.argv[1])
    problems = []
    for sql in sorted(ATHENA_DIR.glob("*.sql")):
        table = sql.stem
        files = sorted((root / table).rglob("*.parquet"))  # meter=gas/ 같은 파티션 폴더 포함
        if not files:
            print(f"- {table}: 파일 없음 (건너뜀)")
            continue
        want = expected_columns(sql)
        for f in files:
            schema = pq.read_schema(f)
            name = f.relative_to(root / table).as_posix()
            have = {n: athena_type(pa, schema.field(n).type) for n in schema.names}
            for col, typ in want.items():
                if col not in have:
                    problems.append(f"{table}/{name}: 열 없음 '{col}' ({typ})")
                elif have[col] == "timestamp_ns" and typ == "timestamp":
                    problems.append(
                        f"{table}/{name}: '{col}' 가 나노초 timestamp. "
                        "to_parquet(..., coerce_timestamps='ms', allow_truncated_timestamps=True) 로 저장"
                    )
                elif have[col] != typ:
                    problems.append(f"{table}/{name}: '{col}' 타입 {have[col]} ≠ 기대 {typ}")
            extra = sorted(set(have) - set(want) - {"__index_level_0__"})
            if extra:
                print(f"  참고 {table}/{name}: 정의에 없는 열 {extra} (Athena에서 안 보임)")
        print(f"- {table}: 파일 {len(files)}개 확인")

    if problems:
        print("\n불일치:")
        for p in problems:
            print("  " + p)
        print("\n해결: C가 Parquet를 고치거나, 열이 바뀐 거면 data-schema.md 와 infra/athena/<테이블>.sql 을 같이 고친 뒤 --recreate")
        return 1
    print("OK: 열 이름·타입 일치")
    return 0


if __name__ == "__main__":
    sys.exit(main())
