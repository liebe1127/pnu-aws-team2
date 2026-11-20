"""4번 이상 탐지·원인 설명, 5번 유사 건물 비교 (C 소유).

agent가 부르는 tool 3개. 숫자는 모두 여기서 계산하고, 반환값은 집계된 값만 짧게 준다.
    find_anomalies(start_date, end_date, meter, limit)   기간 안에서 기온 보정 후 이상하게 많이 쓴 건물
    explain_anomaly(building_id, date, meter)            그날 왜 많았는지 근거 (residual, 유사 건물 분위, 야간 기저)
    similar_buildings(building_id, limit)                같은 군집의 비슷한 규모 건물과 비교

반환: {"summary": 한국어 한두 줄, "rows": [dict], "sql": [실행한 SQL]}  — rows는 WidgetSpec data로 바로 쓸 수 있다.

쿼리 실행: 기본은 Athena (ATHENA_DB, ATHENA_WG 환경변수).
LOCAL_PARQUET_DIR 환경변수가 있으면 로컬 Parquet를 DuckDB로 읽는다 (data_prep/output, 개발용).
"""
import os
import re
import time
from datetime import date, timedelta

try:
    from strands import tool
except ImportError:  # 로컬 테스트처럼 strands가 없을 때는 그냥 함수로 쓴다
    def tool(f):
        return f

DB = os.environ.get("ATHENA_DB", "team2")
METERS = {"electricity", "chilledwater", "steam", "hotwater", "gas"}
Z_THRESHOLD = 3.0
_ID = re.compile(r"^[A-Za-z0-9_]+$")


# ---------- 쿼리 실행 ----------

def _run(sql):
    if os.environ.get("LOCAL_PARQUET_DIR"):
        return _run_duckdb(sql)
    return _run_athena(sql)


_duck = None


def _run_duckdb(sql):
    global _duck
    if _duck is None:
        import duckdb
        root = os.environ["LOCAL_PARQUET_DIR"]
        _duck = duckdb.connect()
        _duck.execute(f"CREATE SCHEMA {DB}")
        for t in os.listdir(root):
            _duck.execute(f"CREATE VIEW {DB}.{t} AS SELECT * FROM read_parquet("
                          f"'{root}/{t}/**/*.parquet', hive_partitioning = true)")
    cur = _duck.execute(sql)
    cols = [c[0] for c in cur.description]
    return [dict(zip(cols, r)) for r in cur.fetchall()]


_athena = None
_CAST = {"double": float, "float": float, "real": float, "bigint": int, "integer": int,
         "int": int, "smallint": int, "boolean": lambda v: v == "true"}


def _run_athena(sql):
    global _athena
    if _athena is None:
        import boto3
        _athena = boto3.client("athena")
    qid = _athena.start_query_execution(
        QueryString=sql, QueryExecutionContext={"Database": DB},
        WorkGroup=os.environ.get("ATHENA_WG", "team2-wg"))["QueryExecutionId"]
    while True:
        st = _athena.get_query_execution(QueryExecutionId=qid)["QueryExecution"]["Status"]
        if st["State"] in ("SUCCEEDED", "FAILED", "CANCELLED"):
            break
        time.sleep(0.5)
    if st["State"] != "SUCCEEDED":
        raise RuntimeError(f"Athena 쿼리 실패: {st.get('StateChangeReason', st['State'])}")
    res = _athena.get_query_results(QueryExecutionId=qid)["ResultSet"]
    meta = res["ResultSetMetadata"]["ColumnInfo"]
    rows = []
    for r in res["Rows"][1:]:  # 첫 행은 헤더
        row = {}
        for c, v in zip(meta, r["Data"]):
            raw = v.get("VarCharValue")
            row[c["Name"]] = None if raw is None else _CAST.get(c["Type"], str)(raw)
        rows.append(row)
    return rows


# ---------- 입력 검사 (LLM이 넘기는 값이 SQL에 들어가므로 형식을 고정한다) ----------

def _check_id(building_id):
    if not _ID.match(building_id or ""):
        raise ValueError(f"building_id 형식이 아님: {building_id}")
    return building_id


def _check_meter(meter):
    if meter not in METERS:
        raise ValueError(f"meter는 {sorted(METERS)} 중 하나")
    return meter


def _check_date(d):
    return date.fromisoformat(str(d)[:10]).isoformat()


def _r(rows, nd=2):
    return [{k: round(v, nd) if isinstance(v, float) else (v.isoformat() if isinstance(v, date) else v)
             for k, v in row.items()} for row in rows]


# ---------- tools ----------

@tool
def find_anomalies(start_date: str, end_date: str, meter: str = "electricity", limit: int = 5) -> dict:
    """기간 안에서 기온·주말·공휴일을 보정하고도 예상보다 많이 쓴 건물을 찾는다.

    Args:
        start_date: 시작일 YYYY-MM-DD (포함)
        end_date: 종료일 YYYY-MM-DD (포함)
        meter: electricity | chilledwater | steam | hotwater | gas
        limit: 최대 건물 수 (1~20)
    """
    s, e, m = _check_date(start_date), _check_date(end_date), _check_meter(meter)
    limit = max(1, min(int(limit), 20))
    sql = f"""
SELECT d.building_id, p.sub_use,
       COUNT(*) AS anomaly_days,
       MAX(d.residual_z) AS max_z,
       SUM(d.actual_kwh) AS actual_kwh,
       SUM(d.expected_kwh) AS expected_kwh,
       SUM(d.residual) AS excess_kwh
FROM {DB}.team2_daily_model d
LEFT JOIN {DB}.team2_building_profile p ON p.building_id = d.building_id
WHERE d.meter = '{m}' AND d."date" BETWEEN DATE '{s}' AND DATE '{e}' AND d.residual_z > {Z_THRESHOLD}
GROUP BY d.building_id, p.sub_use
ORDER BY max_z DESC
LIMIT {limit}"""
    rows = _r(_run(sql))
    for r in rows:
        r["excess_pct"] = round(r["excess_kwh"] / r["expected_kwh"] * 100, 1) if r["expected_kwh"] else None
    if rows:
        top = rows[0]
        summary = (f"{s}~{e} {m} 이상 건물 {len(rows)}곳. 가장 큰 곳은 {top['building_id']} "
                   f"(이상일 {top['anomaly_days']}일, 예상보다 {top['excess_kwh']:,.0f} kWh 많음, 최대 z={top['max_z']})")
    else:
        summary = f"{s}~{e} {m}에서 기온 보정 후 이상(z>{Z_THRESHOLD})으로 볼 건물이 없다."
    return {"summary": summary, "rows": rows, "sql": [sql.strip()]}


@tool
def explain_anomaly(building_id: str, date: str, meter: str = "electricity") -> dict:
    """특정 건물이 특정 날 왜 많이 썼는지 근거를 계산한다.

    근거: 기온 보정 예상 대비 초과량, 같은 군집 건물 중 그날 면적당 사용량 분위,
    새벽(0~6시) 사용량과 최근 4주 평소 새벽 비교, 주말·공휴일 여부, 직전 7일 평균.

    Args:
        building_id: BDG2 건물 ID (예: Lamb_education_Eula)
        date: 날짜 YYYY-MM-DD
        meter: electricity | chilledwater | steam | hotwater | gas
    """
    b, d, m = _check_id(building_id), _check_date(date), _check_meter(meter)
    week_ago = (_date_of(d) - timedelta(days=7)).isoformat()
    day_before = (_date_of(d) - timedelta(days=1)).isoformat()
    month_ago = (_date_of(d) - timedelta(days=28)).isoformat()
    sqls = {
        "day": f"""
SELECT actual_kwh, expected_kwh, residual, residual_z, avg_temp, is_holiday, is_weekend
FROM {DB}.team2_daily_model
WHERE building_id = '{b}' AND meter = '{m}' AND "date" = DATE '{d}'
LIMIT 1""",
        "prev": f"""
SELECT AVG(actual_kwh) AS prev7_avg_kwh, AVG(residual_z) AS prev7_avg_z
FROM {DB}.team2_daily_model
WHERE building_id = '{b}' AND meter = '{m}' AND "date" BETWEEN DATE '{week_ago}' AND DATE '{day_before}'
LIMIT 1""",
        "peer": f"""
SELECT building_id, peer_rank, peers FROM (
  SELECT e.building_id,
         PERCENT_RANK() OVER (ORDER BY e.kwh_per_sqm) AS peer_rank,
         COUNT(*) OVER () AS peers
  FROM {DB}.team2_energy_daily e
  JOIN {DB}.team2_building_profile p ON p.building_id = e.building_id
  WHERE e.meter = '{m}' AND e."date" = DATE '{d}'
    AND p.cluster_id = (SELECT cluster_id FROM {DB}.team2_building_profile WHERE building_id = '{b}')
) t WHERE building_id = '{b}'
LIMIT 1""",
        # 새벽(0~6시) 평균을 그날 포함 최근 4주 날짜별로 구해 평소 새벽과 비교한다
        "night": f"""
SELECT CAST("timestamp" AS DATE) AS day, AVG(value) AS night_avg
FROM {DB}.team2_energy
WHERE meter = '{m}' AND building_id = '{b}'
  AND "timestamp" >= TIMESTAMP '{month_ago} 00:00:00' AND "timestamp" < TIMESTAMP '{d} 06:00:00'
  AND hour("timestamp") < 6 AND NOT is_outlier
GROUP BY CAST("timestamp" AS DATE)
ORDER BY day
LIMIT 40""",
    }
    res = {k: _r(_run(q)) for k, q in sqls.items()}
    if not res["day"]:
        return {"summary": f"{b} {d} {m} 데이터가 없다 (데이터가 부족한 날이거나 기준일 이후).",
                "rows": [], "sql": [q.strip() for q in sqls.values()]}

    row = {**res["day"][0], **(res["prev"][0] if res["prev"] else {})}
    if res["peer"]:
        row["peer_pctl"] = round(res["peer"][0]["peer_rank"] * 100, 1)
        row["peers"] = res["peer"][0]["peers"]
    nights = {r["day"]: r["night_avg"] for r in res["night"]}
    usual = sorted(v for k, v in nights.items() if k != d)
    if d in nights and len(usual) >= 7:
        row["night_avg"] = nights[d]
        row["usual_night_avg"] = round(usual[len(usual) // 2], 2)

    reasons = []
    if row["expected_kwh"]:
        reasons.append(f"기온 {row['avg_temp']}°C를 보정한 예상 {row['expected_kwh']:,.0f} kWh보다 "
                       f"{row['residual'] / row['expected_kwh'] * 100:+.0f}% (z={row['residual_z']})")
    if row.get("is_holiday") or row.get("is_weekend"):
        reasons.append(("공휴일" if row["is_holiday"] else "주말") + "인데 평일처럼 썼다")
    if "peer_pctl" in row:
        top = max(100 - row["peer_pctl"], 1)
        reasons.append(f"비슷한 건물 {row['peers']}곳 중 면적당 사용량 상위 {top:.0f}%"
                       + (" 이내" if top == 1 else ""))
    if row.get("usual_night_avg"):
        ratio = row["night_avg"] / row["usual_night_avg"]
        row["night_vs_usual"] = round(ratio, 2)
        if ratio > 1.3:
            reasons.append(f"새벽(0~6시) 사용량이 최근 4주 평소 새벽의 {ratio:.1f}배 — 야간 설비 미정지 가능성")
    if row.get("prev7_avg_kwh"):
        reasons.append(f"직전 7일 평균 {row['prev7_avg_kwh']:,.0f} kWh 대비 {row['actual_kwh'] / row['prev7_avg_kwh']:.1f}배")

    summary = f"{b} {d} {m} 실제 {row['actual_kwh']:,.0f} kWh. " + " / ".join(reasons)
    return {"summary": summary, "rows": [row], "reasons": reasons,
            "sql": [q.strip() for q in sqls.values()]}


@tool
def similar_buildings(building_id: str, limit: int = 5) -> dict:
    """같은 사용 패턴 군집에서 규모가 비슷한 건물을 찾아 면적당 전기 사용량을 비교한다.

    Args:
        building_id: BDG2 건물 ID
        limit: 비교할 건물 수 (1~10)
    """
    b = _check_id(building_id)
    limit = max(1, min(int(limit), 10))
    sql = f"""
WITH me AS (SELECT * FROM {DB}.team2_building_profile WHERE building_id = '{b}')
SELECT p.building_id, p.site_id, p.sub_use, p.sqm, p.kwh_per_sqm, p.usage_pctl,
       p.weekend_ratio, p.base_load, p.slope_per_degc,
       p.building_id = me.building_id AS is_target
FROM {DB}.team2_building_profile p, me
WHERE p.cluster_id = me.cluster_id
ORDER BY p.building_id = me.building_id DESC, ABS(LN(p.sqm / me.sqm))
LIMIT {limit + 1}"""
    rows = _r(_run(sql), 4)
    if not rows or not rows[0]["is_target"]:
        return {"summary": f"{b}의 건물 특성 데이터가 없다.", "rows": [], "sql": [sql.strip()]}

    me, peers = rows[0], rows[1:]
    peer_vals = sorted(p["kwh_per_sqm"] for p in peers)
    median = peer_vals[len(peer_vals) // 2] if peer_vals else None
    diff = (me["kwh_per_sqm"] / median - 1) * 100 if median else None
    summary = (f"{b}는 같은 군집에서 면적당 사용량 {me['usage_pctl'] * 100:.0f}분위. "
               f"규모가 비슷한 {len(peers)}곳 중앙값 대비 {diff:+.0f}%." if diff is not None
               else f"{b}와 비교할 건물이 없다.")
    return {"summary": summary, "rows": rows, "sql": [sql.strip()]}


def _date_of(s):
    return date.fromisoformat(s)


TOOLS = [find_anomalies, explain_anomaly, similar_buildings]
