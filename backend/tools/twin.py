"""IT관 가상 디지털 트윈 조회 (C 데이터 `it_room_hourly`). LLM 없이 바로 계산한다.

데이터는 가상이다: 부산대 학사일정·시간표·도면으로 만든 방별 사용량(방별 합계 = IT관 합계). 화면·답변에 '가상'으로 표시.
화면(/itgwan)이 읽는 형식 A: {"start": "...", "hours": N, "rooms": {room_id: [kWh × N]}}
"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from functools import lru_cache

from .. import db

MAX_DAYS = 7
PERIOD = (date(2026, 1, 1), date(2026, 10, 31))  # meta_pnu.json period
TERM_MONTHS = ("2026-03", "2026-04", "2026-05", "2026-06", "2026-09", "2026-10")  # 1·2학기
NOT_ROOMS = ("설비", "코어", "화장실", "외부", "공용")  # 사람이 쓰는 방이 아닌 것
REL_LIMIT = 1.2  # 계절 보정 후 자기 학기 최대 달보다 20% 이상


class TwinError(ValueError):
    pass


def week(start: str | None, days: int | str | None = 7) -> dict:
    """start(YYYY-MM-DD)부터 days일(1~7) 동안 방별 시간 사용량."""
    try:
        d0 = date.fromisoformat(start) if start else date(2026, 8, 3)
    except ValueError as e:
        raise TwinError("start는 YYYY-MM-DD 형식이어야 합니다") from e
    try:
        n = max(1, min(MAX_DAYS, int(days or MAX_DAYS)))
    except (TypeError, ValueError) as e:
        raise TwinError("days는 1~7 사이 숫자여야 합니다") from e
    if d0 < PERIOD[0] or d0 > PERIOD[1]:
        raise TwinError(f"데이터 기간은 {PERIOD[0]} ~ {PERIOD[1]} 입니다")
    return _week(d0, n)


@lru_cache(maxsize=32)  # 데이터가 바뀌지 않으므로 Lambda가 살아 있는 동안 같은 주는 다시 조회하지 않음
def _week(d0: date, n: int) -> dict:
    d1 = min(d0 + timedelta(days=n), PERIOD[1] + timedelta(days=1))
    hours = int((d1 - d0).days * 24)

    # 날짜는 위에서 date로 검증한 값만 SQL에 들어간다
    df = db.q(
        "SELECT room_id, ts, kwh FROM it_room_hourly "
        f"WHERE ts >= TIMESTAMP '{d0.isoformat()} 00:00:00' AND ts < TIMESTAMP '{d1.isoformat()} 00:00:00'"
    )
    t0 = datetime.combine(d0, datetime.min.time())
    rooms: dict[str, list[float]] = {}
    for room_id, ts, kwh in df[["room_id", "ts", "kwh"]].itertuples(index=False):
        k = int((ts.to_pydatetime().replace(tzinfo=None) - t0).total_seconds() // 3600)
        if 0 <= k < hours:
            rooms.setdefault(str(room_id), [0.0] * hours)[k] = round(float(kwh), 3)
    return {"start": t0.strftime("%Y-%m-%dT%H:%M"), "hours": hours, "rooms": rooms, "virtual": True,
            "source": "가상 데이터 (팀 생성: 부산대 학사일정·시간표·도면 기반)",
            "anomalies": month_anomalies(d0.strftime("%Y-%m"))}


@lru_cache(maxsize=16)
def month_anomalies(month: str) -> list[dict]:
    """수업이 없는 달에, 계절(냉난방) 효과를 빼도 자기 학기 최대 달보다 많이 쓴 방.

    ratio = 이번 달 / 그 방의 학기 중 최대 달, season = 같은 달 전체 방 ratio의 중앙값(냉난방 계절 효과),
    rel = ratio / season. 수업 시간 0 이고 rel >= 1.2 이면 이상. (C 시나리오 A1: 8월 310이 여기에 걸린다)
    """
    m = db.q("SELECT room_id, month, kwh, class_hours FROM it_room_monthly")
    use = db.q("SELECT room_id, use FROM it_rooms").set_index("room_id")["use"]
    m = m[~m.room_id.map(use).isin(NOT_ROOMS)]
    mx = m[m.month.isin(TERM_MONTHS)].groupby("room_id").kwh.max()
    cur = m[m.month == month].set_index("room_id")
    if cur.empty:
        return []
    ratio = (cur.kwh / mx.reindex(cur.index)).dropna()
    ratio = ratio[ratio.index.map(lambda r: mx.get(r, 0) > 0)]
    season = float(ratio.median())
    out = []
    for room_id, r in ratio.items():
        rel = r / season if season > 0 else 0
        if cur.class_hours[room_id] == 0 and rel >= REL_LIMIT:
            extra = float(cur.kwh[room_id] - season * mx[room_id])
            out.append({"room_id": str(room_id), "kind": "usual", "month": month, "use": use.get(room_id),
                        "kwh": round(float(cur.kwh[room_id]), 1), "term_max_kwh": round(float(mx[room_id]), 1),
                        "season_factor": round(season, 2), "pct": round((rel - 1) * 100), "extra_kwh": round(extra)})
    return sorted(out, key=lambda a: -a["extra_kwh"])


# ---------------- 부산대 장전캠퍼스 /meta (api-contract v3) ----------------
PNU_META = {"today": "2026-10-31", "campus": "부산대 장전캠퍼스", "period": ["2026-01-01", "2026-10-31"],
            "meters": ["electricity"], "rows": 466944}  # C meta_pnu.json


def _floors(v) -> tuple[int | None, int | None]:
    """pnu_buildings.floors "지하/지상" (예 "1/10") → (지상, 지하)."""
    try:
        below, above = (int(x) for x in str(v).split("/"))
        return above, below
    except (TypeError, ValueError):
        return None, None


@lru_cache(maxsize=1)
def pnu_meta() -> dict:
    b = db.q("SELECT building_code, name, cnu_group, sqm, floors FROM pnu_buildings ORDER BY building_code")
    buildings = []
    for code, name, group, sqm, floors in b[["building_code", "name", "cnu_group", "sqm", "floors"]].itertuples(index=False):
        above, below = _floors(floors)
        buildings.append({"building_code": str(code), "name": name, "use": group,
                          "sqm": None if sqm != sqm else float(sqm), "floors_above": above, "floors_below": below})
    return {"today": PNU_META["today"], "campus": PNU_META["campus"], "period": PNU_META["period"],
            "meters": PNU_META["meters"], "buildings": buildings, "virtual": True,
            "data_quality": {"rows": PNU_META["rows"], "buildings": len(buildings)}}


def pnu_meta_or_none() -> dict | None:
    """pnu_buildings 테이블이 없는 환경(다른 데이터셋으로 바꿔 끼운 경우)에서는 None."""
    try:
        m = pnu_meta()
    except Exception:  # noqa: BLE001  테이블 없음 등
        return None
    return m if m["buildings"] else None
