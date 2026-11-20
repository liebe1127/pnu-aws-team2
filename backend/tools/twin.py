"""IT관 가상 디지털 트윈 조회 (C 데이터 `it_room_hourly`). LLM 없이 바로 계산한다.

데이터는 가상이다: 부산대 학사일정·시간표·도면으로 만든 방별 사용량(방별 합계 = IT관 합계). 화면·답변에 '가상'으로 표시.
화면(/itgwan)이 읽는 형식 A: {"start": "...", "hours": N, "rooms": {room_id: [kWh × N]}}
"""
from __future__ import annotations

from copy import deepcopy
from datetime import date, datetime, timedelta
from functools import partial

import json

import numpy as np
import pandas as pd

from .. import config, db, profile
from .analytics import ToolResult, _pct, _r

_q = partial(db.static_q, tables=db.TWIN_TABLES)

MAX_DAYS = 7


@profile.ds_cache(maxsize=1)  # 데이터는 배포 사이에 바뀌지 않는다
def unit_level() -> bool:
    """호실 표(it_room_hourly)가 없는 현장 = 도면의 구역 하나가 동(building) 하나다(예: 온실 칸).
    그때 3D 색칠·이상 목록은 동 단위 데이터(energy_hourly·브리핑)를 구역 id = building_id 로 쓴다."""
    return not (config.DATA_DIR / db.TABLES["it_room_hourly"]).is_file()


def _uq(sql: str):
    return db.static_q(sql, db.ANALYTICS_TABLES)


def period() -> tuple[date, date]:
    """트윈 데이터 기간 = it_room_hourly에 실제로 있는 첫날~마지막 날. 표를 못 읽으면 data/meta.json period."""
    try:
        r = (_uq("SELECT MIN(ts) AS a, MAX(ts) AS b FROM energy_hourly") if unit_level()
             else _q("SELECT MIN(ts) AS a, MAX(ts) AS b FROM it_room_hourly"))
        a, b = r.a.iloc[0], r.b.iloc[0]
        if pd.notna(a) and pd.notna(b):
            return pd.Timestamp(a).date(), pd.Timestamp(b).date()
    except db.QueryError:
        pass
    return date.fromisoformat(config.PERIOD[0]), date.fromisoformat(config.PERIOD[1])


def default_week_start() -> date:
    """start 없이 부르면 데이터의 마지막 주(월요일 시작, 기간 첫날보다 앞서지 않게)."""
    first, last = period()
    return max(first, last - timedelta(days=last.weekday()))


class TwinError(ValueError):
    pass


def week(start: str | None, days: int | str | None = 7) -> dict:
    """start(YYYY-MM-DD)부터 days일(1~7) 동안 방별 시간 사용량."""
    try:
        d0 = date.fromisoformat(start) if start else default_week_start()
    except ValueError as e:
        raise TwinError("start는 YYYY-MM-DD 형식이어야 합니다") from e
    try:
        n = max(1, min(MAX_DAYS, int(days or MAX_DAYS)))
    except (TypeError, ValueError) as e:
        raise TwinError("days는 1~7 사이 숫자여야 합니다") from e
    first, last = period()
    if d0 < first or d0 > last:
        raise TwinError(f"데이터 기간은 {first} ~ {last} 입니다")
    return deepcopy(_week(d0, n))


@profile.ds_cache(maxsize=32)  # 데이터가 바뀌지 않으므로 Lambda가 살아 있는 동안 같은 주는 다시 조회하지 않음
def _week(d0: date, n: int) -> dict:
    d1 = min(d0 + timedelta(days=n), period()[1] + timedelta(days=1))
    hours = int((d1 - d0).days * 24)

    # 날짜는 위에서 date로 검증한 값만 SQL에 들어간다
    rng = f"ts >= TIMESTAMP '{d0.isoformat()} 00:00:00' AND ts < TIMESTAMP '{d1.isoformat()} 00:00:00'"
    if unit_level():  # 구역 = 동: 기준 미터의 동별 시간 사용량
        from . import analytics as A
        df = _uq(f"SELECT building_id AS room_id, ts, value AS kwh FROM energy_hourly "
                 f"WHERE meter = '{A._primary()}' AND is_outlier = false AND {rng}")
    else:
        df = _q(f"SELECT room_id, ts, kwh FROM it_room_hourly WHERE {rng}")
    t0 = datetime.combine(d0, datetime.min.time())
    rooms: dict[str, list[float]] = {}
    offsets = ((df.ts - pd.Timestamp(t0)).dt.total_seconds() // 3600).astype(int)
    for room_id, k, kwh in zip(df.room_id, offsets, df.kwh):
        if 0 <= k < hours:
            rid = str(room_id)
            if rid not in rooms:
                rooms[rid] = [0.0] * hours
            rooms[rid][k] = round(float(kwh), 3)
    src = (profile.prof().get("data_label") or "현장 데이터") if unit_level() else "가상 데이터 (팀 생성: 부산대 학사일정·시간표·도면 기반)"
    return {"start": t0.strftime("%Y-%m-%dT%H:%M"), "hours": hours, "rooms": rooms, "virtual": True, "source": src}


# ================= 호실 상세 · 이상 목록 · 에이전트 도구 (D) =================


LEVEL = {"idle": 0, "normal": 1, "warn": 2, "alert": 3}
TERM_MONTHS_EXCLUDE = {"방학"}  # 학기 최고 달 비교에서 뺄 학기 구분


def _ok_id(room_id) -> str:
    rid = str(room_id or "").strip().replace("호", "")
    if rid not in set(rooms().room_id):
        raise ValueError(f"IT관에 {rid}호가 없습니다")
    return rid


def _d(s) -> date:
    try:
        t = pd.Timestamp(s)
    except (ValueError, TypeError) as e:
        raise TwinError(f"날짜 형식이 틀렸습니다: {s}") from e
    if pd.isna(t):
        raise TwinError(f"날짜 형식이 틀렸습니다: {s}")
    return t.date()


def _day_in(s) -> date:
    """조회용 날짜: 형식 오류 = TwinError(400), 데이터 기간 밖 = ValueError(404)."""
    d = _d(s)
    first, last = period()
    if d < first or d > last:
        raise ValueError(f"{d} 데이터가 없습니다 (기간 {first} ~ {last})")
    return d


@profile.ds_cache(maxsize=1)
def _term_of() -> dict:
    """월 → 그 달 '날짜 수'가 가장 많은 학기 구분 (DISTINCT로 빈도를 지우지 않는다)."""
    t = _q("""SELECT SUBSTR(CAST(date AS VARCHAR), 1, 7) AS month, term, COUNT(DISTINCT date) AS n
FROM it_room_daily GROUP BY SUBSTR(CAST(date AS VARCHAR), 1, 7), term""")
    return t.sort_values("n").groupby("month").term.last().to_dict()


_rooms: dict[str, pd.DataFrame] = {}  # 현장별


def rooms() -> pd.DataFrame:
    ds = profile.cur_id()
    if ds not in _rooms:
        r = _q("SELECT room_id, floor, name, use, x, y, w, h, area_sqm FROM it_rooms ORDER BY floor, room_id")
        r["room_id"] = r.room_id.astype(str)
        _rooms[ds] = r
    return _rooms[ds]


@profile.ds_cache(maxsize=1)
def meta() -> dict:
    p = config.DATA_DIR / "twin_anomalies.json"
    return json.loads(p.read_text()) if p.exists() else {}


def label() -> str:
    return meta().get("label") or "가상 데이터"


def twin_today() -> date:
    return _d(meta().get("today") or config.TODAY)


def _hourly(start: date, end_excl: date, room_id: str | None = None) -> pd.DataFrame:
    rf = f"AND room_id = '{room_id}'" if room_id else ""
    sql = f"""SELECT room_id, ts, kwh FROM it_room_hourly
WHERE ts >= TIMESTAMP '{start} 00:00:00' AND ts < TIMESTAMP '{end_excl} 00:00:00' {rf}"""
    h = _q(sql)
    h["room_id"] = h.room_id.astype(str)
    return h


def _usual(h_hist: pd.DataFrame) -> pd.DataFrame:
    """같은 요일·시각의 평균(최근 4주) → room_id, dow, hour, usual."""
    if h_hist.empty:
        return pd.DataFrame(columns=["room_id", "dow", "hour", "usual"])
    x = h_hist.assign(dow=h_hist.ts.dt.day_of_week, hour=h_hist.ts.dt.hour)
    return x.groupby(["room_id", "dow", "hour"], as_index=False).kwh.mean().rename(columns={"kwh": "usual"})


def _level(kwh: np.ndarray, usual: np.ndarray, peak: np.ndarray) -> np.ndarray:
    """규칙 하나: 방 평소 최대의 3% 미만 = 미사용, 평소의 1.8배 이상이면서 0.3 kWh 이상 많음 = 이상, 1.3배 = 주의."""
    u = np.nan_to_num(usual, nan=0.0)
    lv = np.full(len(kwh), LEVEL["normal"])
    lv[kwh < 0.03 * np.maximum(peak, 1e-6)] = LEVEL["idle"]
    lv[(kwh > 1.3 * u) & (kwh - u > 0.15)] = LEVEL["warn"]
    lv[(kwh > 1.8 * u) & (kwh - u > 0.3)] = LEVEL["alert"]
    return lv


def room_detail(room_id, day=None) -> dict:
    """GET /twin/room — 하루 24시간 실제 vs 평소 + 월 맥락(이 달 vs 학기 최고 달, 같은 용도 중앙값)."""
    rid = _ok_id(room_id)
    d = _day_in(day) if day else twin_today()
    return deepcopy(_room_detail(rid, d))


@profile.ds_cache(maxsize=256)
def _room_detail(rid: str, d: date) -> dict:
    r = rooms().set_index("room_id").loc[rid]
    h = _hourly(d - timedelta(days=28), d + timedelta(days=1), rid)
    cur, hist = h[h.ts >= pd.Timestamp(d)], h[h.ts < pd.Timestamp(d)]
    hist = hist[hist.ts.dt.day_of_week == d.weekday()]
    usual = hist.groupby(hist.ts.dt.hour).kwh.mean()
    hourly = [{"hour": int(t.hour), "kwh": _r(v, 3), "usual_kwh": _r(usual.get(t.hour, np.nan), 3)}
              for t, v in cur.set_index("ts").kwh.items()]
    day_kwh, usual_kwh = float(cur.kwh.sum()), float(usual.sum()) if len(usual) else None
    dd = _q(f"SELECT class_hours, day_type, term FROM it_room_daily WHERE room_id = '{rid}' AND date = DATE '{d}'")
    mo = month_context(rid, d.strftime("%Y-%m"))
    return {"room_id": rid, "name": r["name"], "use": r.use, "floor": int(r.floor), "virtual": True, "label": label(),
            "date": d.isoformat(),
            "summary": {"day_kwh": _r(day_kwh, 2), "usual_kwh": _r(usual_kwh, 2), "vs_usual_pct": _pct(day_kwh, usual_kwh),
                        "class_hours": _r(dd.class_hours.iloc[0]) if len(dd) else None,
                        "day_type": dd.day_type.iloc[0] if len(dd) else None, "term": dd.term.iloc[0] if len(dd) else None},
            "hourly": hourly, "month": mo}


def month_context(rid: str, month: str) -> dict:
    m = _q(f"""SELECT m.room_id, m.month, m.kwh, m.class_hours, r.use FROM it_room_monthly m
JOIN it_rooms r ON r.room_id = m.room_id""")
    m["room_id"] = m.room_id.astype(str)
    me = m[m.room_id == rid]
    if me.empty or month not in set(me.month):
        return {}
    term_of = _term_of()
    in_term = me[me.month.map(lambda x: term_of.get(x, "") not in TERM_MONTHS_EXCLUDE)]
    tm = in_term.loc[in_term.kwh.idxmax()] if len(in_term) else None
    cur = me[me.month == month].iloc[0]
    use = cur.use
    peers = m[(m.month == month) & (m.use == use) & (m.room_id != rid)].kwh
    return {"month": month, "term": term_of.get(month), "kwh": _r(cur.kwh, 1), "class_hours": _r(cur.class_hours),
            "term_max_month": None if tm is None else tm.month, "term_max_kwh": None if tm is None else _r(tm.kwh, 1),
            "vs_term_max_pct": None if tm is None else _pct(cur.kwh, tm.kwh),
            "peers_use": use, "peers_n": int(len(peers)), "peers_median_kwh": _r(peers.median(), 1) if len(peers) else None}


def anomalies(top: int = 8) -> list[dict]:
    """GET /twin/anomalies — 마지막 주 새벽 사용이 직전 4주보다 급증한 방 묶음(최근 이상, 맨 앞)
    + 방학 달인데 학기 최고 달보다 많이 쓴 방(수업 0시간) + 같은 용도 대비 과다(점수순)."""
    try:
        top = max(1, min(int(top), 50))
    except (TypeError, ValueError) as e:
        raise TwinError("top은 1~50 정수입니다") from e
    if unit_level():
        return [dict(a) for a in _unit_anomalies()[:top]]
    return [dict(a) for a in (_night_anomalies() + _all_anomalies())[:top]]


NIGHT_RATIO = 1.3  # 새벽(0~5시) 평균 kW가 직전 4주의 이 배 이상이면 급증


@profile.ds_cache(maxsize=1)
def _night_anomalies() -> tuple:
    """데이터 마지막 온전한 주(월~일)의 새벽(0~5시) 방 평균 kW ÷ 직전 4주. NIGHT_RATIO 이상인 방이 여럿이면
    한 항목(rooms = 그 방들)으로 묶는다: 층 공조처럼 여러 방이 함께 켜진 이상. 대표 방 = 늘어난 kW가 가장 큰 방."""
    first, last = period()
    we = last - timedelta(days=(last.weekday() + 1) % 7)  # 마지막 일요일
    ws = we - timedelta(days=6)
    b0 = ws - timedelta(days=28)
    if b0 < first:
        return ()
    h = _q(f"""SELECT room_id, ts, kwh FROM it_room_hourly
               WHERE ts >= TIMESTAMP '{b0} 00:00:00' AND ts < TIMESTAMP '{we + timedelta(days=1)} 00:00:00'
               AND EXTRACT(HOUR FROM ts) < 6""")
    if h.empty:
        return ()
    h["room_id"], h["ts"] = h.room_id.astype(str), pd.to_datetime(h.ts)
    now = h[h.ts >= pd.Timestamp(ws)].groupby("room_id").kwh.mean()
    base = h[h.ts < pd.Timestamp(ws)].groupby("room_id").kwh.mean()
    d = pd.DataFrame({"now": now, "base": base}).dropna()
    hit = d[(d.base > 0) & (d.now >= NIGHT_RATIO * d.base)]
    if hit.empty:
        return ()
    rooms = _q("SELECT room_id, name, use, floor FROM it_rooms")
    rooms["room_id"] = rooms.room_id.astype(str)
    rooms = rooms.set_index("room_id").loc[hit.index]
    top = (hit.now - hit.base).idxmax()
    fl = sorted(int(x) for x in rooms.floor.unique())
    pct = _pct(hit.now.sum(), hit.base.sum())
    where = f"{fl[0]}~{fl[-1]}층" if len(fl) > 1 else f"{fl[0]}층"
    inj = {a.get("id") for a in meta().get("injected", []) if a.get("level") == "floors"}
    return ({"room_id": top, "floor": int(rooms.floor[top]), "name": str(rooms.name[top]), "use": str(rooms.use[top]),
             "month": ws.isoformat()[:7], "title": f"{top} {rooms.name[top]} 등 {where} {len(hit)}개 방(새벽 +{pct:.0f}%)",
             "story": f"{ws.month}/{ws.day}~{we.month}/{we.day} 새벽(0~5시) 사용이 직전 4주보다 {pct:.0f}% 많음 — "
                      f"{where} {len(hit)}개 방이 함께 늘어 층 단위 설비(냉난방)가 밤에도 켜져 있을 가능성",
             "metric": "새벽 평균 kW vs 직전 4주", "value": _r(hit.now.sum(), 1), "baseline": _r(hit.base.sum(), 1),
             "pct": pct, "injected": bool(inj), "rooms": sorted(hit.index), "hour": 2,
             "start": ws.isoformat(), "end": we.isoformat()},)


def _plan_floor() -> dict:
    """도면(floorplan.json)의 구역 id → 층. 없으면 빈 사전."""
    f = config.DATA_DIR / "floorplan.json"
    if not f.is_file():
        return {}
    d = json.loads(f.read_text())
    return {str(r.get("room_id")): int(fl.get("floor", 1)) for fl in d.get("floors", []) for r in fl.get("rooms", [])}


@profile.ds_cache(maxsize=4)
def _unit_anomalies() -> tuple:
    """구역 = 동인 현장: 첫 화면 브리핑(급증 기준)의 우선 조사 동을 3D 이상 목록 형식으로."""
    from . import analytics as A
    b = A.briefing()
    floors = _plan_floor()
    s, e = (x.strip() for x in str(b.facts.get("period", " ~ ")).split(" ~ ")) if " ~ " in str(b.facts.get("period")) else (None, None)
    bl = A.buildings()
    out = []
    for t in b.facts.get("top3") or []:
        hit = bl[bl.name == t["building"]]
        if hit.empty:
            continue
        rid = str(hit.building_id.iloc[0])
        pct = float(t.get("excess_pct") or 0)
        ws = (date.fromisoformat(s) - timedelta(days=date.fromisoformat(s).weekday())).isoformat() if s else None
        out.append({"room_id": rid, "floor": floors.get(rid, 1), "name": t["building"], "use": str(hit.use.iloc[0]),
                    "month": (s or "")[:7], "title": f"{t['building']} · {t['meter']} 예상 대비 +{pct:.0f}%",
                    "story": f"{b.facts.get('period')} {t['meter']} 사용이 {A.config.ADJ} 보정 예상보다 {pct:.0f}% 많고 직전 4주 대비로도 급증",
                    "metric": "예상 대비", "value": pct, "baseline": 0, "pct": pct, "injected": False,
                    "start": ws, "end": e})
    return tuple(out)


@profile.ds_cache(maxsize=1)  # 데이터가 바뀌지 않으므로 한 번만 계산
def _all_anomalies() -> tuple:
    m = _q("SELECT m.room_id, m.month, m.kwh, m.class_hours, r.use, r.name, r.floor, r.area_sqm FROM it_room_monthly m JOIN it_rooms r ON r.room_id = m.room_id")
    m["room_id"] = m.room_id.astype(str)
    m["term"] = m.month.map(_term_of())
    term_max = m[m.term != "방학"].groupby("room_id").kwh.max()
    teaching = set(m[(m.term != "방학") & (m.class_hours.fillna(0) > 0)].room_id)  # 학기에 수업이 있는 방만
    # 같은 달·같은 용도 방들의 '면적당' 중앙값(큰 방이 크다는 이유로 이상이 되지 않게)
    m["kpa"] = m.kwh / m.area_sqm.where(m.area_sqm > 0)
    peer_med = m.groupby(["month", "use"]).kpa.transform("median")
    out = []
    for _, r in m.iterrows():
        tmax = term_max.get(r.room_id)
        # 같은 달 같은 용도 방들보다도 많아야 한다(겨울 난방처럼 모든 방이 함께 오른 건 제외)
        if (r.room_id in teaching and r.term == "방학" and tmax and r.kwh > 1.2 * tmax and (r.class_hours or 0) == 0
                and (pd.isna(r.kpa) or pd.isna(peer_med.loc[_]) or r.kpa > 1.3 * peer_med.loc[_])):
            pct = _pct(r.kwh, tmax)
            out.append({"room_id": r.room_id, "floor": int(r.floor), "name": r["name"], "use": r.use, "month": r.month,
                        "title": f"{r.room_id} {r['name']} · 방학 {int(r.month[5:])}월 +{pct:.0f}%",
                        "story": f"방학({int(r.month[5:])}월, 수업 0시간)인데 학기 중 최고 달보다 {pct:.0f}% 많이 사용",
                        "metric": "월 kWh vs 학기 최고 달", "value": _r(r.kwh, 1), "baseline": _r(tmax, 1), "pct": pct,
                        "score": float(pct)})
    out.sort(key=lambda x: -x["score"])
    inj = {a.get("room_id") for a in meta().get("injected", []) if a.get("level") == "room"}
    if out:  # 주별 일 사용량을 한 번에 읽는다(방마다 조회하지 않음)
        ids = ", ".join(f"'{x}'" for x in {a["room_id"] for a in out})
        daily = _q(f"SELECT room_id, date, kwh FROM it_room_daily WHERE room_id IN ({ids})")
        daily["room_id"], daily["date"] = daily.room_id.astype(str), pd.to_datetime(daily.date)
    for a in out:
        a["injected"] = a["room_id"] in inj  # 팀이 주입한 시나리오인지(발표 설명용)
        y, mth = map(int, a["month"].split("-"))
        first = date(y, mth, 1)
        # 그 달 안에서 '평소 대비'가 가장 큰 주의 월요일 → 3D가 여는 주
        a["start"] = _peak_week(daily[daily.room_id == a["room_id"]], first).isoformat()
        a["end"] = (pd.Timestamp(first) + pd.offsets.MonthEnd(0)).date().isoformat()
        a.pop("score")
    return tuple(out)


def _peak_week(d: pd.DataFrame, first: date) -> date:
    last = (pd.Timestamp(first) + pd.offsets.MonthEnd(0)).date()
    d = d[(d.date >= pd.Timestamp(first)) & (d.date <= pd.Timestamp(last))]
    if d.empty:
        return first - timedelta(days=first.weekday())
    wk = d.groupby(d.date - pd.to_timedelta(d.date.dt.day_of_week, unit="D")).kwh.sum()
    return wk.idxmax().date()


# ---------- 에이전트 도구 ----------
def explain_room(room_id=None, date=None, month=None) -> ToolResult:
    try:
        rid = _ok_id(room_id)
    except ValueError as e:
        return ToolResult({"error": str(e)})
    mine = [a for a in anomalies(50) if a["room_id"] == rid]  # 점수순
    if date:
        month = str(date)[:7]
    if not month and mine:
        month = mine[0]["month"]
    hit = next((a for a in mine if a["month"] == month), None)  # 요청한 달의 이상만 붙인다
    try:
        d = _day_in(date) if date else (_d(hit["start"]) if hit else (_day_in(f"{month}-15") if month else twin_today()))
        det = room_detail(rid, d)
    except ValueError as e:
        return ToolResult({"error": str(e)})
    mo = det["month"]
    s = det["summary"]
    data = [{"hour": f"{x['hour']}시", "실제": x["kwh"], "평소": x["usual_kwh"]} for x in det["hourly"]]
    w = [{"type": "kpi", "title": f"IT관 {rid} {det['name']} (가상)", "size": "sm", "data": [
            {"label": f"{mo.get('month', '')} 사용량", "value": mo.get("kwh"), "unit": "kWh",
             "delta_pct": mo.get("vs_term_max_pct"), "sub": f"학기 최고 달({mo.get('term_max_month')}) 대비"},
            {"label": "그 달 수업", "value": mo.get("class_hours"), "unit": "시간", "sub": mo.get("term") or ""},
            {"label": f"{det['date']} 하루", "value": s["day_kwh"], "unit": "kWh", "delta_pct": s["vs_usual_pct"], "sub": "같은 요일 최근 4주 대비"}]},
         {"type": "line", "title": f"{rid} {det['date']} 시간별: 실제 vs 평소", "size": "md", "x": "hour", "y": ["실제", "평소"],
          "unit": "kWh", "data": data},
         floorplan_widget(det["floor"], rid, det["date"])]
    facts = {"room": f"{rid} {det['name']}", "use": det["use"], "floor": det["floor"], "label": det["label"],
             "date": det["date"], "day": s, "month": mo,
             "anomaly": None if not hit else {**{k: v for k, v in hit.items() if k not in ("start", "end")},
                                              "representative_week": hit["start"],
                                              "week_note": "대표 확인 주 = 그 달 안에서 총사용량이 가장 큰 주(이상이 몰린 기간이라는 뜻 아님). 이상 판정 단위는 월"},
             "note": "가상 데이터. 설비 데이터가 없어 원인은 후보로 제시"}
    r = ToolResult(facts, w, ["(it_room_hourly · it_room_daily · it_room_monthly 집계)"])
    r.focus = {"room_id": rid, "floor": det["floor"], "date": det["date"]}
    return r


def twin_overview(month=None) -> ToolResult:
    an = anomalies(5)
    w = [{"type": "table", "title": "IT관 호실 이상 (가상)", "size": "lg", "x": "room_id",
          "y": ["room_id", "name", "month", "value", "baseline", "pct"], "data": an}]
    if an:
        w.insert(0, floorplan_widget(an[0]["floor"], an[0]["room_id"], an[0]["start"]))
    r = ToolResult({"label": label(), "anomalies": an, "rooms": int(len(rooms()))}, w, ["(it_room_monthly 집계)"])
    if an:
        r.focus = {"room_id": an[0]["room_id"], "floor": an[0]["floor"], "date": an[0]["start"]}
    return r


def floorplan_widget(floor: int, highlight: str | None, day) -> dict:
    """spec WidgetSpec floorplan: 층 방 도형(0~1 비율 x,y,w,h) + 그날 사용량."""
    rr = rooms()
    rr = rr[rr.floor == int(floor)]
    d = _d(day)
    dd = _q(f"SELECT room_id, kwh FROM it_room_daily WHERE date = DATE '{d}'")
    dd["room_id"] = dd.room_id.astype(str)
    k = dd.set_index("room_id").kwh
    bad = {a["room_id"] for a in anomalies(50) if a["month"] == d.strftime("%Y-%m")}  # 선택 ≠ 이상: 실제 판정만
    data = [{"room_id": r.room_id, "name": r["name"], "use": r.use, "x": r.x, "y": r.y, "w": r.w, "h": r.h,
             "value": _r(k.get(r.room_id, np.nan), 1), "level": "alert" if r.room_id in bad else "normal"}
            for _, r in rr.iterrows()]
    return {"type": "floorplan", "title": f"IT관 {floor}층 (가상) · {d}", "size": "lg", "floor": int(floor), "data": data,
            "highlight": {"room_id": highlight} if highlight else None}


def room_ranking(floor=None, month=None, top=5) -> ToolResult:
    """IT관 호실 사용량 순위(월 합계). floor 없으면 건물 전체, month 없으면 데이터 마지막 달."""
    m = _q("SELECT m.room_id, m.month, m.kwh, m.class_hours, r.floor, r.name, r.use, r.area_sqm FROM it_room_monthly m JOIN it_rooms r ON r.room_id = m.room_id")
    m["room_id"] = m.room_id.astype(str)
    month = str(month)[:7] if month else max(m.month)
    if month not in set(m.month):
        return ToolResult({"error": f"{month} 데이터가 없습니다 (기간 {min(m.month)} ~ {max(m.month)})"})
    x = m[m.month == month]
    if floor not in (None, ""):
        try:
            floor = int(floor)
        except (TypeError, ValueError):
            return ToolResult({"error": "층은 숫자로 알려 주세요 (예: 9)"})
        x = x[x.floor == floor]
    x = x.sort_values("kwh", ascending=False).head(max(1, min(int(top or 5), 10)))
    if x.empty:
        return ToolResult({"error": f"{floor}층 호실 데이터가 없습니다"})
    rows = [{"room": f"{r.room_id} {r['name']}", "room_id": r.room_id, "floor": int(r.floor), "use": r.use,
             "kwh": _r(r.kwh, 1), "class_hours": _r(r.class_hours), "kwh_per_sqm": _r(r.kwh / r.area_sqm, 2) if r.area_sqm else None}
            for _, r in x.iterrows()]
    scope = f"{floor}층" if floor not in (None, "") else "전체"
    w = [{"type": "bar", "title": f"IT관 {scope} 호실 사용량 순위 · {month} (가상)", "size": "md", "x": "room", "y": "kwh",
          "unit": "kWh", "data": [{"room": r["room"], "kwh": r["kwh"]} for r in rows]},
         {"type": "table", "title": "호실 상세", "size": "md", "x": "room", "y": ["room", "use", "kwh", "kwh_per_sqm", "class_hours"], "data": rows}]
    res = ToolResult({"scope": f"IT관 {scope}", "month": month, "rows": rows, "label": label(),
                      "note": "월 합계 kWh. 큰 방·실습실은 원래 많이 쓰므로 많이 쓴 것 ≠ 이상"}, w, ["(it_room_monthly 집계)"])
    top1 = rows[0]
    res.focus = {"room_id": top1["room_id"], "floor": top1["floor"], "date": f"{month}-15"}
    return res


TOOLS = {"room": explain_room, "twin_overview": twin_overview, "room_ranking": room_ranking}
