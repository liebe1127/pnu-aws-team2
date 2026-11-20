"""조회 엔진. 고정 도구는 정적 Parquet, 자유 SQL은 설정된 DuckDB/Athena를 사용한다."""
from __future__ import annotations

import os
import re
import threading
import time

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import pandas as pd

from . import config

TABLES = {
    "energy_hourly": "energy_hourly.parquet",
    "energy_daily": "energy_daily.parquet",
    "buildings": "buildings.parquet",
    "load_shape": "load_shape.parquet",
    "model_coefs": "model_coefs.parquet",
    # IT관 디지털 트윈(호실 단위, 있을 때만)
    "it_rooms": "it_rooms.parquet",
    "it_room_hourly": "it_room_hourly.parquet",
    "it_room_daily": "it_room_daily.parquet",
    "it_room_monthly": "it_room_monthly.parquet",
}

SCHEMA_DOC = """\
테이블 (SQL 방언: {dialect}. 날짜 리터럴은 DATE '{date_example}', 요일은 EXTRACT(DOW FROM x), JOIN은 ON 사용)
- energy_daily: 건물×미터×일. building_id, meter({meters}), date(TIMESTAMP, 자정),
  kwh(일 사용량, 이상값 제외), expected_kwh(보정 예상: {adj}), residual(kwh-expected_kwh), residual_z(표준화 잔차, 3 이상이면 이상),
  avg_temp(℃), hdd, cdd(난방도·냉방도, 기준 18℃){weather_note}, is_weekend, is_holiday, is_break(방학)
- energy_hourly: 건물×미터×시간. building_id, ts(TIMESTAMP), meter, value(kWh), is_outlier(BOOLEAN, 합계에서 제외), air_temp
- buildings: 건물. building_id, name(건물 이름), site_id(캠퍼스 이름), use(용도),
  sqm(연면적 m²), cluster(패턴 묶음: 24시간 가동형|주간 강의형|냉방 민감형|주말 사용형), weekend_ratio(주말 시간당 평균 ÷ 평일 시간당 평균), night_ratio(0~4시 평균 ÷ 하루 평균, 24시간 모양 기준),
  elec_kwh_year, kwh_per_sqm_year(최근 1년 전기), base_load_kw(평일 새벽 중앙값)
- it_rooms: IT관 호실. room_id('310' 등), floor, name, use, area_sqm / it_room_hourly: room_id, ts, kwh
- it_room_daily: room_id, date, kwh, class_hours(수업 시간), day_type(평일|주말|공휴일), term(1학기|2학기|여름계절수업|방학)
- it_room_monthly: room_id, month('2026-08'), kwh, class_hours
규칙: SELECT만. 캠퍼스별 비교는 buildings.site_id로 GROUP BY. 일·주·월 질문은 energy_daily 사용. energy_hourly는 is_outlier = false 조건 필수. 건물 이름 표시는 buildings.name을 JOIN.
제한: CROSS JOIN 금지, JOIN은 4개까지, 서브쿼리는 3단계까지, SQL 4000자 이하.
"""

_FORBIDDEN = re.compile(r"\b(insert|update|delete|drop|create|alter|copy|attach|detach|install|load|pragma|set|call|export|import)\b", re.I)


_uses: dict[str, str] = {}  # 현장별 buildings.use 값 목록


def schema_doc() -> str:
    """LLM용 표 설명. buildings.use 실제 값 목록을 붙인다('공학'처럼 없는 값을 지어내 0건이 나오지 않게)."""
    from . import profile

    ds = profile.cur_id()
    if ds not in _uses:
        try:
            u = static_q("SELECT use, COUNT(*) AS n FROM buildings GROUP BY use ORDER BY n DESC", ANALYTICS_TABLES)
            _uses[ds] = ", ".join(f"'{x}'" for x in u["use"].astype(str))
        except Exception:  # noqa: BLE001
            _uses[ds] = ""
    uses = _uses[ds]
    meters = "|".join(f"'{m}'" for m in config.META.get("meters", ["electricity"]))
    note = "" if config.HAS_WEATHER else " — 이 데이터셋엔 기온 데이터가 없다(값이 고정). 기온 열로 분석하지 말 것"
    doc = SCHEMA_DOC.replace("{meters}", meters).replace("{weather_note}", note).replace("{adj}", config.ADJ).replace("{date_example}", f"{config.TODAY[:7]}-01").replace("{dialect}", "Amazon Athena(Trino)" if config.QUERY_ENGINE == "athena" else "DuckDB")
    doc = profile.localize(doc)
    if not uses:
        return doc
    if ds == profile.DEFAULT:
        return doc + f"buildings.use 실제 값(단과대 구분. 이 값 그대로 use = '공대' 처럼 정확히 비교하고 LIKE를 쓰지 않는다): {uses}\n"
    return doc + f"buildings.use 실제 값(이 값 그대로 = 로 정확히 비교하고 LIKE를 쓰지 않는다): {uses}\n"


class QueryError(Exception):
    pass


class QueryTimeout(QueryError):
    """시간 제한을 넘겨 쿼리를 멈춤. 같은 SQL을 다시 시도해도 또 넘길 가능성이 커서 agent는 재시도하지 않는다."""


# Athena 쿼리 대기 상한(초). /ask 전체가 화면 제한 45초(frontend/src/lib/api.ts)·CloudFront origin 60초 안에 끝나야 한다.
# 질문 이해·SQL 작성·답변 LLM 호출에 20초 남짓을 남기려고 30초로 둔다. 넘으면 StopQueryExecution(스캔 비용도 멈춤).
ATHENA_TIMEOUT_S = float(os.environ.get("ATHENA_TIMEOUT_S", "30"))


# LLM이 쓴 SQL의 크기 상한. 정상 질문(집계 + JOIN 1~2개 + CTE 1~2개)은 1,500자·JOIN 2개·서브쿼리 2단계 안팎이다.
# 넘는 SQL은 실수이거나 프롬프트 주입으로 만든 무거운 쿼리(스캔 비용·Lambda 시간)로 보고 실행 전에 거절한다.
MAX_SQL_CHARS = 4000
MAX_JOINS = 4
MAX_SUBQUERY_DEPTH = 3  # 바깥 SELECT = 0, (SELECT …) 한 겹마다 +1. CTE 본문 AS (SELECT …)도 한 겹으로 센다
_STRING_LIT = re.compile(r"""'(?:[^']|'')*'|"(?:[^"]|"")*\"""")  # 문자열·따옴표 식별자 안의 단어는 키워드로 세지 않는다


def _subquery_depth(s: str) -> int:
    """(SELECT …)·(WITH …) 괄호가 몇 겹 겹쳤는지. 함수 호출·산술 괄호(SUM(x) 등)는 세지 않는다."""
    stack: list[bool] = []
    deepest = 0
    for m in re.finditer(r"\((?=\s*(select|with)\b)|\(|\)", s, re.I):
        if m.group(0) == ")":
            if stack:
                stack.pop()
            continue
        stack.append(m.group(1) is not None)
        deepest = max(deepest, sum(stack))
    return deepest


def guard_sql(sql: str, limit: int = config.SQL_ROW_LIMIT) -> str:
    s = sql.strip().rstrip(";").strip()
    if len(s) > MAX_SQL_CHARS:
        raise QueryError(f"SQL이 너무 깁니다 (최대 {MAX_SQL_CHARS}자)")
    if ";" in s:
        raise QueryError("SQL 문은 하나만 허용합니다")
    if not re.match(r"^(select|with)\b", s, re.I):
        raise QueryError("SELECT 문만 허용합니다")
    if _FORBIDDEN.search(s):
        raise QueryError("허용되지 않은 키워드가 있습니다")
    if re.search(r"read_(csv|parquet|json)|'\s*/|http", s, re.I):
        raise QueryError("파일·외부 접근은 허용되지 않습니다")
    if "--" in s or "/*" in s:
        raise QueryError("SQL 주석은 허용되지 않습니다")
    bare = _STRING_LIT.sub("''", s)
    if re.search(r"\bcross\s+join\b", bare, re.I):
        raise QueryError("CROSS JOIN은 허용되지 않습니다. JOIN … ON 조건을 쓰세요")
    if len(re.findall(r"\bjoin\b", bare, re.I)) > MAX_JOINS:
        raise QueryError(f"JOIN은 {MAX_JOINS}개까지 허용합니다")
    if _subquery_depth(bare) > MAX_SUBQUERY_DEPTH:
        raise QueryError(f"서브쿼리는 {MAX_SUBQUERY_DEPTH}단계까지 허용합니다")
    return f"SELECT * FROM ({s}) AS q LIMIT {limit}"  # 안쪽 LIMIT과 무관하게 항상 바깥에서 제한


class DuckDBEngine:
    def __init__(self, tables=None) -> None:
        import duckdb

        # Keep per-group static engines within the 1 GiB Lambda budget.
        options = {"threads": 2, "memory_limit": "128MB"} if tables is not None else {}
        self.con = duckdb.connect(":memory:", config=options)
        for name in TABLES if tables is None else tables:
            f = TABLES[name]
            if not (config.DATA_DIR / f).exists():
                continue
            path = (config.DATA_DIR / f).as_posix().replace("'", "''")
            self.con.execute(f"CREATE TABLE {name} AS SELECT * FROM read_parquet('{path}')")
        self.con.execute("SET enable_external_access = false")
        # 이후 SET으로 설정(외부 접근 등)을 다시 바꾸지 못하게 잠근다. guard_sql도 SET을 막지만 이중 방어.
        # DuckDB 0.10 미만에는 이 옵션이 없다 → 그때는 잠그지 않고 진행 (requirements는 duckdb==2.0.0, 로컬에서 확인함)
        try:
            self.con.execute("SET lock_configuration = true")
        except Exception:  # noqa: BLE001
            pass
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
        import pandas as pd

        qid = self.client.start_query_execution(
            QueryString=sql,
            QueryExecutionContext={"Database": config.ATHENA_DB},
            WorkGroup=config.ATHENA_WORKGROUP,
            **({"ResultConfiguration": {"OutputLocation": config.ATHENA_OUTPUT}} if config.ATHENA_OUTPUT else {}),
        )["QueryExecutionId"]
        deadline = time.monotonic() + ATHENA_TIMEOUT_S
        while True:
            st = self.client.get_query_execution(QueryExecutionId=qid)["QueryExecution"]["Status"]
            if st["State"] in ("SUCCEEDED", "FAILED", "CANCELLED"):
                break
            if time.monotonic() >= deadline:
                try:
                    self.client.stop_query_execution(QueryExecutionId=qid)
                except Exception:  # noqa: BLE001  멈추기 실패는 로그만. workgroup 1GB 스캔 상한이 남아 있다
                    import traceback
                    traceback.print_exc()
                raise QueryTimeout(f"조회 시간이 {int(ATHENA_TIMEOUT_S)}초를 넘어 중단했습니다")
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


_engines: dict[str, object] = {}  # 현장 데이터 폴더 → 엔진
_engine_lock = threading.Lock()
_static_engines = {}
_static_lock = threading.Lock()


def engine():
    """현재 현장의 조회 엔진. Athena 표는 기본 현장(pnu)만 있으므로 다른 현장은 항상 패키지 Parquet(DuckDB)."""
    from . import profile

    athena = config.QUERY_ENGINE == "athena" and profile.cur_id() == profile.DEFAULT
    key = "athena" if athena else str(config.DATA_DIR)
    if key not in _engines:
        with _engine_lock:
            if key not in _engines:
                _engines[key] = AthenaEngine() if athena else DuckDBEngine()
    return _engines[key]


def q(sql: str) -> pd.DataFrame:
    """내부 도구용(신뢰된 SQL)."""
    return engine().query(sql)


def run_user_sql(sql: str) -> tuple[pd.DataFrame, str]:
    """LLM이 쓴 SQL: 가드 통과 후 실행."""
    safe = guard_sql(sql)
    return engine().query(safe), safe


# Only fixed tools opt into these package snapshots. User SQL always uses engine().
ANALYTICS_TABLES = ("buildings", "energy_daily", "energy_hourly", "load_shape", "model_coefs")
TWIN_TABLES = ("it_rooms", "it_room_hourly", "it_room_daily", "it_room_monthly")


def static_q(sql: str, tables: tuple[str, ...]) -> pd.DataFrame:
    """Trusted SQL over packaged immutable tables; older packages retain the configured engine."""
    from . import profile

    if config.QUERY_ENGINE == "duckdb" or profile.cur_id() != profile.DEFAULT:
        return q(sql)  # 다른 현장의 engine()은 이미 그 현장 Parquet(DuckDB)
    if not all((config.DATA_DIR / TABLES[t]).is_file() for t in tables):
        return q(sql)
    key = (str(config.DATA_DIR), tables)
    with _static_lock:
        if key not in _static_engines:
            _static_engines[key] = DuckDBEngine(tables)
        local = _static_engines[key]
    return local.query(sql)
