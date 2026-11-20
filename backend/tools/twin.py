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
            "source": "가상 데이터 (팀 생성: 부산대 학사일정·시간표·도면 기반)"}
