"""조회 엔진. 로컬·Lambda = DuckDB가 Parquet를 직접 읽음. Athena 어댑터는 같은 인터페이스."""
from __future__ import annotations

import re
import threading
import time

import pandas as pd

from . import config

TABLES = {
    "energy_hourly": "energy_hourly.parquet",
    "energy_daily": "energy_daily.parquet",
    "buildings": "buildings.parquet",
    "load_shape": "load_shape.parquet",
    "model_coefs": "model_coefs.parquet",
    # 2층: 부산대 정문 상권(있을 때만 로드)
    "bs_stores": "bs_stores.parquet",
    "bs_lots": "bs_lots.parquet",
    "bs_subway_daily": "bs_subway_daily.parquet",
    "bs_subway_hourly": "bs_subway_hourly.parquet",
    "bs_energy": "bs_energy.parquet",
}

SCHEMA_DOC = """\
테이블 (SQL 방언: {dialect}. 날짜 리터럴은 DATE '2017-12-01', 요일은 EXTRACT(DOW FROM x), JOIN은 ON 사용)
- energy_daily: 건물×미터×일. building_id, meter('electricity'|'chilledwater'|'steam'|'hotwater'|'gas'), date(TIMESTAMP, 자정),
  kwh(일 사용량, 이상값 제외), expected_kwh(기온·주말·휴일·방학 보정 예상), residual(kwh-expected_kwh), residual_z(표준화 잔차, 3 이상이면 이상),
  avg_temp(℃), hdd, cdd(난방도·냉방도, 기준 18℃), is_weekend, is_holiday, is_break(방학)
- energy_hourly: 건물×미터×시간. building_id, ts(TIMESTAMP), meter, value(kWh), is_outlier(BOOLEAN, 합계에서 제외), air_temp
- buildings: 건물. building_id, name(짧은 이름, 예 'Delia'), site(캠퍼스 이름, 예 'Bull','Fox','Lamb' — 15개), region('us'|'eu'), use(용도),
  sqm(연면적 m²), cluster(패턴 묶음: 24시간 가동형|주간 강의형|냉방 민감형|주말 사용형), weekend_ratio, night_ratio,
  elec_kwh_2017, kwh_per_sqm_2017, base_load_kw(평일 새벽 중앙값)
- bs_stores: 부산대 정문 상권(장전동) 상가. store, category(업종 대분류), subcategory, address, floor, lat, lng, lot(지번 키)
- bs_lots: 지번(건물 대지)별. lot, address, building_name, stores(상가 수), main_category, food_share
- bs_subway_daily: station('부산대'|'장전'|'온천장'), date, riders(하루 승하차 합), month, is_weekend, is_term(학기 중)
규칙: SELECT만. 캠퍼스별 비교는 buildings.site로 GROUP BY. 일·주·월 질문은 energy_daily 사용. energy_hourly는 is_outlier = false 조건 필수. 건물 이름 표시는 buildings.name을 JOIN.
"""

_FORBIDDEN = re.compile(r"\b(insert|update|delete|drop|create|alter|copy|attach|detach|install|load|pragma|set|call|export|import)\b", re.I)


def schema_doc() -> str:
    return SCHEMA_DOC.replace("{dialect}", "Amazon Athena(Trino)" if config.QUERY_ENGINE == "athena" else "DuckDB")


class QueryError(Exception):
    pass


def guard_sql(sql: str, limit: int = config.SQL_ROW_LIMIT) -> str:
    s = sql.strip().rstrip(";").strip()
    if ";" in s:
        raise QueryError("SQL 문은 하나만 허용합니다")
    if not re.match(r"^(select|with)\b", s, re.I):
        raise QueryError("SELECT 문만 허용합니다")
    if _FORBIDDEN.search(s):
        raise QueryError("허용되지 않은 키워드가 있습니다")
    if re.search(r"read_(csv|parquet|json)|'\s*/|http", s, re.I):
        raise QueryError("파일·외부 접근은 허용되지 않습니다")
    if not re.search(r"\blimit\s+\d+\s*$", s, re.I):
        s = f"SELECT * FROM ({s}) AS q LIMIT {limit}"
    return s


class DuckDBEngine:
    def __init__(self) -> None:
        import duckdb

        self.con = duckdb.connect(":memory:")
        for name, f in TABLES.items():
            if not (config.DATA_DIR / f).exists():
                continue
            path = (config.DATA_DIR / f).as_posix()
            self.con.execute(f"CREATE TABLE {name} AS SELECT * FROM read_parquet('{path}')")
        self.con.execute("SET enable_external_access = false")
        self.lock = threading.Lock()

    def query(self, sql: str) -> pd.DataFrame:
        with self.lock:
            try:
                return self.con.execute(sql).df()
            except Exception as e:  # noqa: BLE001
                raise QueryError(str(e).split("\n")[0]) from e


class AthenaEngine:
    """배포 옵션. 같은 테이블 이름의 Athena 테이블(S3 Parquet)을 조회한다. (로컬 미검증)"""

    def __init__(self) -> None:
        import boto3

        self.client = boto3.client("athena", region_name=config.AWS_REGION)

    def query(self, sql: str) -> pd.DataFrame:
        qid = self.client.start_query_execution(
            QueryString=sql,
            QueryExecutionContext={"Database": config.ATHENA_DB},
            WorkGroup=config.ATHENA_WORKGROUP,
            **({"ResultConfiguration": {"OutputLocation": config.ATHENA_OUTPUT}} if config.ATHENA_OUTPUT else {}),
        )["QueryExecutionId"]
        while True:
            st = self.client.get_query_execution(QueryExecutionId=qid)["QueryExecution"]["Status"]
            if st["State"] in ("SUCCEEDED", "FAILED", "CANCELLED"):
                break
            time.sleep(0.3)
        if st["State"] != "SUCCEEDED":
            raise QueryError(st.get("StateChangeReason", st["State"]))
        cols, types, rows, token = None, None, [], None
        while True:
            kw = {"QueryExecutionId": qid, "MaxResults": 1000, **({"NextToken": token} if token else {})}
            res = self.client.get_query_results(**kw)
            if cols is None:
                meta = res["ResultSet"]["ResultSetMetadata"]["ColumnInfo"]
                cols, types = [c["Name"] for c in meta], [c["Type"].lower() for c in meta]
                page = res["ResultSet"]["Rows"][1:]  # 첫 행 = 열 이름
            else:
                page = res["ResultSet"]["Rows"]
            rows += [[c.get("VarCharValue") for c in r["Data"]] for r in page]
            token = res.get("NextToken")
            if not token:
                break
        df = pd.DataFrame(rows, columns=cols)
        for c, t in zip(cols, types):
            if t in ("double", "float", "real", "decimal", "bigint", "integer", "int", "smallint", "tinyint"):
                df[c] = pd.to_numeric(df[c], errors="coerce")
            elif t == "boolean":
                df[c] = df[c].map({"true": True, "false": False})
            elif t.startswith("timestamp") or t == "date":
                df[c] = pd.to_datetime(df[c], errors="coerce")
        return df


_engine = None


def engine():
    global _engine
    if _engine is None:
        _engine = AthenaEngine() if config.QUERY_ENGINE == "athena" else DuckDBEngine()
    return _engine


def q(sql: str) -> pd.DataFrame:
    """내부 도구용(신뢰된 SQL)."""
    return engine().query(sql)


def run_user_sql(sql: str) -> tuple[pd.DataFrame, str]:
    """LLM이 쓴 SQL: 가드 통과 후 실행."""
    safe = guard_sql(sql)
    return engine().query(safe), safe
