"""고정 분석 도구. 숫자 계산은 전부 여기서 한다 (LLM은 해석만).

각 도구는 ToolResult를 돌려준다:
  facts   — LLM이 답변을 쓸 때 보는 짧은 사실(집계값만)
  widgets — WidgetSpec 목록 (api-contract.md)
  sql     — 실행한 SQL (trace 표시용)
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import partial
from datetime import date, timedelta

import numpy as np
import pandas as pd

from .. import config, db, profile

_q = partial(db.static_q, tables=db.ANALYTICS_TABLES)

METER_KO = {"electricity": "전기", "steam": "증기(난방)", "chilledwater": "냉수(냉방)", "hotwater": "온수(난방)", "gas": "가스"}


def _meters() -> list[str]:
    """알아듣는 미터 이름: 표준 이름 + 현재 현장 데이터·프로필에 있는 미터."""
    return list(dict.fromkeys(list(METER_KO) + list(config.META.get("meters", [])) + list(profile.prof()["meters"])))


def _mk(m) -> str:
    """미터 표시 이름: 현장 프로필 → 표준 한국어 이름 → 그대로."""
    return (profile.prof()["meters"].get(m) or {}).get("label") or METER_KO.get(m, str(m))


def _mu(m) -> str:
    """미터 단위(프로필, 기본 kWh)."""
    return (profile.prof()["meters"].get(m) or {}).get("unit") or "kWh"


@dataclass
class ToolResult:
    facts: dict
    widgets: list = field(default_factory=list)
    sql: list = field(default_factory=list)


# ---------------- 공통 ----------------
_buildings: dict[str, pd.DataFrame] = {}  # 현장별


def buildings() -> pd.DataFrame:
    ds = profile.cur_id()
    if ds not in _buildings:
        b = _q("SELECT * FROM buildings ORDER BY name")
        if "site" not in b.columns and "site_id" in b.columns:  # C 데이터 열 이름(site_id) → 코드 안에서는 site
            b = b.rename(columns={"site_id": "site"})
        # 옛 열 이름(2017 고정) 호환
        b = b.rename(columns={"elec_kwh_2017": "elec_kwh_year", "kwh_per_sqm_2017": "kwh_per_sqm_year"})
        _buildings[ds] = b
    return _buildings[ds]


def default_site() -> str:
    sites = set(buildings().site) if "site" in buildings().columns else set()
    for cand in (config.META.get("default_site"), config.META.get("site")):
        if cand in sites:
            return cand
    return sorted(sites)[0] if sites else ""


def site_of(site: str | None) -> str:
    """요청 site 검증. 없거나 모르면 기본 site."""
    sites = set(buildings().site) if "site" in buildings().columns else set()
    if site and str(site) in sites:
        return str(site)
    if site:
        for x in sites:  # 대소문자 무시
            if x.lower() == str(site).lower():
                return x
    return default_site()


def _in_site(site: str, col: str = "building_id") -> str:
    """energy_* 표를 site로 거르는 조건(Athena·DuckDB 공통)."""
    return f"AND {col} IN (SELECT building_id FROM buildings WHERE site_id = '{site}')"


def name_of(bid: str) -> str:
    b = buildings()
    r = b[b.building_id == bid]
    return r.name.iloc[0] if len(r) else bid


def resolve_buildings(text: str | list | None, site: str | None = None) -> list[str]:
    """질문/파라미터 속 건물 이름·ID → building_id 목록 (등장 순서).
    'Robin 캠퍼스'처럼 캠퍼스 이름으로 쓰인 단어는 건물로 보지 않고, 같은 이름이면 지금 캠퍼스 건물을 우선한다."""
    if not text:
        return []
    if isinstance(text, list):
        text = " ".join(map(str, text))
    b = buildings()
    sites = set(b.site) if "site" in b.columns else set()
    for x in sites:  # 캠퍼스 이름 + (캠퍼스|site) 표현은 건물 해석에서 지운다
        text = re.sub(rf"(?<![A-Za-z]){x}\s*(캠퍼스|site|사이트)", " ", text, flags=re.I)
    if site and "site" in b.columns:
        b = pd.concat([b[b.site == site], b[b.site != site]])
    spans = []  # (시작, 끝, building_id): 이름·ID가 나온 모든 자리
    low = text.lower()
    for _, r in b.iterrows():
        for key in {r.building_id.lower(), r["name"].lower()}:
            spans += [(m.start(), m.end(), r.building_id)
                      for m in re.finditer(rf"(?<![a-z]){re.escape(key)}(?![a-z])", low)]
    # 다른 건물 이름 안에 들어 있는 자리는 뺀다('제2법학관' 속 '법학관', '경암체육관 교수연구동' 속 '경암체육관')
    kept = [s for s in spans if not any(o[2] != s[2] and o[0] <= s[0] and s[1] <= o[1] and o[1] - o[0] > s[1] - s[0]
                                       for o in spans)]
    found = {}
    for st, _, bid in kept:
        found[bid] = min(st, found.get(bid, st))
    out, seen = [], set()
    for bid, _ in sorted(found.items(), key=lambda x: x[1]):
        nm = bid.split("_")[-1].lower()
        if nm not in seen:
            seen.add(nm)
            out.append(bid)
    return out


def _d(s) -> date:
    return pd.Timestamp(s).date()


def today() -> date:
    return _d(config.TODAY)


def period(name: str | None, start: str | None = None, end: str | None = None) -> tuple[date, date]:
    """기간 이름 또는 명시 날짜 → (시작, 끝) 포함 구간. 기준 = config.TODAY."""
    t = today()
    if start and end:
        s, e = _d(start), _d(end)
        return (min(s, e), max(s, e))
    mon = t - timedelta(days=t.weekday())
    n = (name or "last_week").lower()
    if n in ("yesterday", "어제"):
        return t - timedelta(days=1), t - timedelta(days=1)
    if n in ("today", "오늘"):
        return t, t
    if n in ("this_week", "이번주", "이번 주"):
        return mon, t
    if n in ("last_month", "지난달"):
        first = t.replace(day=1)
        lm_end = first - timedelta(days=1)
        return lm_end.replace(day=1), lm_end
    if n in ("this_month", "이번달", "이번 달"):
        return t.replace(day=1), t
    if n in ("last_30d", "최근 30일", "한달"):
        return t - timedelta(days=30), t - timedelta(days=1)
    if n in ("last_7d", "최근 7일", "일주일"):
        return t - timedelta(days=7), t - timedelta(days=1)
    if n in ("this_year", "올해"):
        return t.replace(month=1, day=1), t
    # 기본: 지난주 (월~일)
    return mon - timedelta(days=7), mon - timedelta(days=1)


def _primary() -> str:
    """브리핑·기본 이상 목록·지도의 기준 미터: 프로필 anomaly.primary_meter → 데이터 첫 미터."""
    pm = profile.prof()["anomaly"].get("primary_meter")
    return pm or (config.META.get("meters") or ["electricity"])[0]


def parse_meters(v) -> list[str]:
    """요청의 meter 값('electricity' 또는 'electricity,gas' 또는 목록) → 데이터에 있는 미터 목록. 비면 기준 미터 하나."""
    raw = v if isinstance(v, (list, tuple)) else str(v or "").split(",")
    have = list(config.META.get("meters") or ["electricity"])
    out = [str(m).strip() for m in raw if str(m).strip() in have]
    return list(dict.fromkeys(out)) or [_primary()]


def _unit(m: str) -> str:
    return (profile.prof()["meters"].get(m) or {}).get("unit") or "kWh"


def meters_info() -> list[dict]:
    """화면 체크박스용 미터 정보(이름·단위는 현장 프로필). 기준 미터가 아닌 것은 예상 모델 검증이 덜 돼 '참고용'."""
    pm = _primary()
    return [{"key": m, "label": _mk(m), "unit": _unit(m), "primary": m == pm,
             "reliability": "normal" if m == pm else "reference"}
            for m in (config.META.get("meters") or ["electricity"])]


def meter_caveat(meters: list[str]) -> str | None:
    """기준 미터가 아닌 미터를 고르면 붙이는 안내(현장 공통 문구)."""
    pm = _primary()
    other = [_mk(m) for m in meters if m != pm]
    return (f"{'·'.join(other)}는 기준 미터({_mk(pm)})가 아니라 예상 모델 검증이 덜 됨 — 계절 변화가 이상으로 잡힐 수 있어 참고용"
            if other else None)


def _meter(m: str | None) -> str:
    have = config.META.get("meters") or ["electricity"]
    return m if m in have else have[0]  # 데이터에 없는 미터는 쓰지 않는다(0 kWh 거짓 결과 방지)


def _year_ago(d: date) -> date:
    return (pd.Timestamp(d) - pd.DateOffset(years=1)).date()  # 2/29 → 2/28


def _ids_sql(ids: list[str]) -> str:
    valid = set(buildings().building_id)
    ids = [i for i in ids if i in valid]
    return ",".join(f"'{i}'" for i in ids) or "''"


def _fmt_period(s: date, e: date) -> str:
    return f"{s.isoformat()} ~ {e.isoformat()}"


def _r(x, n=1):
    return None if x is None or (isinstance(x, float) and np.isnan(x)) else round(float(x), n)


def _pct(a, b):
    return None if not b else round((a - b) / b * 100, 1)


def _pct_vs_expected(actual, expected):
    """예상 대비 %. 예상이 실제의 5% 미만이면(예상≈0, 계량 시작·고장 의심) % 대신 None."""
    if expected is None or actual is None or pd.isna(expected) or pd.isna(actual):
        return None
    if expected <= 0 or expected < 0.05 * abs(actual):
        return None
    return _pct(actual, expected)


def _krw(kwh: float) -> int:
    return int(round(kwh * config.PRICE_KRW_PER_KWH, -3))


def _anomaly_ranges(days: pd.DataFrame, z: float = 3.0) -> list[dict]:
    """residual_z > z 인 연속 날짜 구간."""
    out, cur = [], None
    for _, r in days.sort_values("date").iterrows():
        d = r.date.date().isoformat()
        if r.residual_z is not None and r.residual_z > z:
            if cur and (pd.Timestamp(d) - pd.Timestamp(cur["to"])).days == 1:
                cur["to"] = d
            else:
                cur = {"from": d, "to": d, "label": "이상 구간"}
                out.append(cur)
    return out


# ---------------- 1. 순위 ----------------
def ranking(meter=None, start=None, end=None, period_name=None, metric="total", n=5, order="desc",
            use=None, cluster=None, site=None) -> ToolResult:
    meter = _meter(meter)
    site = site_of(site)
    s, e = period(period_name, start, end)
    n = max(1, min(int(n or 5), 30))
    order = "ASC" if str(order).lower() == "asc" else "DESC"
    where = f" AND b.site_id = '{site}'"
    if use:
        where += f" AND b.use = '{str(use).replace(chr(39), '')}'"
    if cluster:
        where += f" AND b.cluster = '{str(cluster).replace(chr(39), '')}'"
    val = "SUM(d.kwh) / MAX(b.sqm)" if metric == "per_sqm" else "SUM(d.kwh)"
    sql = f"""SELECT b.name, b.building_id, b.use, b.cluster, ROUND({val}, 2) AS value, ROUND(SUM(d.kwh), 0) AS total_kwh
FROM energy_daily d JOIN buildings b ON b.building_id = d.building_id
WHERE d.meter = '{meter}' AND d.date BETWEEN DATE '{s}' AND DATE '{e}'{where}
GROUP BY b.name, b.building_id, b.use, b.cluster HAVING SUM(d.kwh) > 0
ORDER BY {val} {order} LIMIT {n}"""  # 반올림 전 값으로 정렬 (반올림 값은 0.00 동점이 생겨 순서가 흔들린다)
    df = _q(sql)
    unit = "kWh/m²" if metric == "per_sqm" else "kWh"
    label = f"{_mk(meter)} {'면적당 ' if metric == 'per_sqm' else ''}사용량"
    title = f"{_fmt_period(s, e)} {label} {'상위' if order == 'DESC' else '하위'} {n}"
    rows = [{"building": r["name"], "value": _r(r.value, 2), "use": r.use, "cluster": r.cluster} for _, r in df.iterrows()]
    widgets = []
    if len(df):
        top = df.iloc[0]
        widgets.append({"type": "kpi", "title": "요약", "size": "sm", "data": [
            {"label": f"1위 {top['name']}", "value": _r(top.value, 1), "unit": unit, "sub": top.use},
            {"label": f"상위 {len(df)}개 합계", "value": _r(df.total_kwh.sum(), 0), "unit": "kWh",
             "sub": f"약 {_krw(df.total_kwh.sum()):,}원" if meter == "electricity" else _mk(meter)},
        ]})
    widgets.append({"type": "bar", "title": title, "size": "md", "x": "building", "y": "value", "unit": unit, "data": rows})
    widgets.append({"type": "table", "title": "상세", "size": "sm", "x": "building", "y": ["building", "value", "use", "cluster"],
                    "data": rows})
    facts = {"site": site, "period": _fmt_period(s, e), "meter": _mk(meter), "metric": label, "unit": unit,
             "order": order, "rows": rows}
    return ToolResult(facts, widgets, [sql])


# ---------------- 2. 추이 ----------------
def trend(building_ids=None, meter=None, start=None, end=None, period_name=None, grain="day", site=None) -> ToolResult:
    meter = _meter(meter)
    site = site_of(site)
    ids = [i for i in (building_ids or []) if i in set(buildings().building_id)][:5]
    s, e = period(period_name, start, end)
    if (e - s).days < 6 and grain == "day" and period_name in (None, "yesterday", "today"):
        grain = "hour"
    if not ids:  # 캠퍼스 전체
        sql = f"""SELECT date, ROUND(SUM(kwh), 0) AS actual, ROUND(SUM(expected_kwh), 0) AS expected
FROM energy_daily WHERE meter = '{meter}' AND date BETWEEN DATE '{s}' AND DATE '{e}' {_in_site(site)} GROUP BY date ORDER BY date"""
        df = _q(sql)
        data = [{"date": r.date.date().isoformat(), "실제": _r(r.actual, 0), "예상": _r(r.expected, 0)} for _, r in df.iterrows()]
        total, exp = df.actual.sum(), df.expected.sum()
        w = [{"type": "kpi", "title": f"{site} 캠퍼스 합계", "size": "sm", "data": [
                {"label": "실제 사용량", "value": _r(total, 0), "unit": "kWh", "delta_pct": _pct(total, exp), "sub": "예상 대비"}]},
             {"type": "line", "title": f"{site} 캠퍼스 {_mk(meter)} 일별 추이 (실제 vs 예상)", "size": "lg", "x": "date",
              "y": ["실제", "예상"], "unit": "kWh", "data": data}]
        return ToolResult({"scope": f"{site} 캠퍼스 전체", "period": _fmt_period(s, e), "meter": _mk(meter),
                           "total_kwh": _r(total, 0), "expected_kwh": _r(exp, 0), "vs_expected_pct": _pct(total, exp),
                           "days": len(df)}, w, [sql])
    if grain == "hour":
        sql = f"""SELECT h.ts, b.name, ROUND(h.value, 1) AS value FROM energy_hourly h JOIN buildings b ON b.building_id = h.building_id
WHERE h.building_id IN ({_ids_sql(ids)}) AND h.meter = '{meter}' AND NOT h.is_outlier
  AND h.ts >= TIMESTAMP '{s} 00:00:00' AND h.ts < TIMESTAMP '{e + timedelta(days=1)} 00:00:00' ORDER BY h.ts"""
        df = _q(sql)
        pv = df.pivot_table(index="ts", columns="name", values="value").reset_index()
        names = [c for c in pv.columns if c != "ts"]
        data = [{"time": r.ts.strftime("%m-%d %H시"), **{n: _r(r[n]) for n in names}} for _, r in pv.iterrows()]
        w = [{"type": "line", "title": f"{', '.join(names)} 시간별 {_mk(meter)} ({_fmt_period(s, e)})", "size": "lg",
              "x": "time", "y": names, "unit": "kWh", "data": data}]
        facts = {"period": _fmt_period(s, e), "meter": _mk(meter), "grain": "hour",
                 "buildings": {n: {"total": _r(df[df.name == n].value.sum(), 0), "peak": _r(df[df.name == n].value.max())} for n in names}}
        return ToolResult(facts, w, [sql])
    sql = f"""SELECT d.date, b.name, ROUND(d.kwh, 1) AS actual, ROUND(d.expected_kwh, 1) AS expected, ROUND(d.residual_z, 2) AS residual_z
FROM energy_daily d JOIN buildings b ON b.building_id = d.building_id
WHERE d.building_id IN ({_ids_sql(ids)}) AND d.meter = '{meter}' AND d.date BETWEEN DATE '{s}' AND DATE '{e}' ORDER BY d.date"""
    df = _q(sql)
    names = list(dict.fromkeys(df.name))
    widgets, facts = [], {"period": _fmt_period(s, e), "meter": _mk(meter), "buildings": {}}
    if len(names) == 1:
        nm = names[0]
        data = [{"date": r.date.date().isoformat(), "실제": _r(r.actual), "예상": _r(r.expected)} for _, r in df.iterrows()]
        ranges = _anomaly_ranges(df)
        total, exp = df.actual.sum(), df.expected.sum()
        ly = _sum_kwh(ids[0], meter, _year_ago(s), _year_ago(e))
        widgets.append({"type": "kpi", "title": f"{nm} 요약", "size": "sm", "data": [
            {"label": "기간 사용량", "value": _r(total, 0), "unit": "kWh", "delta_pct": _pct(total, exp), "sub": "예상 대비"},
            {"label": "작년 같은 기간", "value": _r(ly, 0), "unit": "kWh", "delta_pct": _pct(total, ly), "sub": "올해가 작년 대비"}]})
        widgets.append({"type": "line", "title": f"{nm} 일별 {_mk(meter)} (실제 vs 예상)", "size": "lg", "x": "date",
                        "y": ["실제", "예상"], "unit": "kWh", "data": data, "highlight": ranges[0] if ranges else None})
        facts["buildings"][nm] = {"total_kwh": _r(total, 0), "expected_kwh": _r(exp, 0), "vs_expected_pct": _pct(total, exp),
                                  "last_year_kwh": _r(ly, 0), "vs_last_year_pct": _pct(total, ly),
                                  "anomaly_ranges": ranges, "max_day": df.loc[df.actual.idxmax()].date.date().isoformat() if len(df) else None}
    else:
        pv = df.pivot_table(index="date", columns="name", values="actual").reset_index()
        data = [{"date": r.date.date().isoformat(), **{n: _r(r[n]) for n in names}} for _, r in pv.iterrows()]
        widgets.append({"type": "line", "title": f"{', '.join(names)} 일별 {_mk(meter)}", "size": "lg", "x": "date",
                        "y": names, "unit": "kWh", "data": data})
        tot = [{"building": n, "value": _r(df[df.name == n].actual.sum(), 0)} for n in names]
        widgets.append({"type": "bar", "title": "기간 합계 비교", "size": "md", "x": "building", "y": "value", "unit": "kWh", "data": tot})
        for n in names:
            facts["buildings"][n] = {"total_kwh": _r(df[df.name == n].actual.sum(), 0)}
    return ToolResult(facts, widgets, [sql])


def _sum_kwh(bid, meter, s, e) -> float:
    r = _q(f"SELECT SUM(kwh) v FROM energy_daily WHERE building_id = '{bid}' AND meter = '{meter}' "
             f"AND date BETWEEN DATE '{s}' AND DATE '{e}'")
    v = r.v.iloc[0]
    return float(v) if v is not None and not pd.isna(v) else 0.0


# ---------------- 3. 기간 비교 ----------------
def compare_period(building_ids=None, meter=None, start=None, end=None, period_name=None, vs="last_year",
                   site=None) -> ToolResult:
    meter = _meter(meter)
    site = site_of(site)
    s, e = period(period_name, start, end)
    if vs == "previous":
        span = (e - s).days + 1
        s2, e2, vs_label = s - timedelta(days=span), s - timedelta(days=1), "직전 같은 길이 기간"
    else:
        s2, e2, vs_label = _year_ago(s), _year_ago(e), "작년 같은 기간"
    ids = [i for i in (building_ids or []) if i in set(buildings().building_id)][:5]
    filt = f"AND building_id IN ({_ids_sql(ids)})" if ids else _in_site(site)
    scope = ", ".join(name_of(i) for i in ids) if ids else f"{site} 캠퍼스 전체"
    sql = f"""SELECT CASE WHEN date BETWEEN DATE '{s}' AND DATE '{e}' THEN 'now' ELSE 'before' END AS p,
  ROUND(SUM(kwh), 0) AS kwh, ROUND(AVG(avg_temp), 1) AS temp
FROM energy_daily WHERE meter = '{meter}' {filt}
  AND (date BETWEEN DATE '{s}' AND DATE '{e}' OR date BETWEEN DATE '{s2}' AND DATE '{e2}') GROUP BY 1"""
    df = _q(sql).set_index("p")
    now = float(df.kwh.get("now", 0) or 0)
    # 비교 기간이 데이터 범위 밖이면 0이 아니라 '데이터 없음'이다 (0 막대·0% 같은 거짓 비교를 만들지 않는다)
    p0, p1 = (pd.Timestamp(x).date() for x in config.META["period"])
    if e2 < p0 or s2 > p1 or "before" not in df.index or pd.isna(df.kwh.get("before")):
        return ToolResult({"error": f"{vs_label}({_fmt_period(s2, e2)}) 데이터가 없어 비교할 수 없습니다. 보유 기간은 {p0} ~ {p1}입니다.",
                           "scope": scope, "period": _fmt_period(s, e), "now_kwh": _r(now, 0),
                           "hint": "직전 기간과 비교(vs=previous)는 가능합니다"}, [], [sql])
    before = float(df.kwh.get("before", 0) or 0)
    t_now, t_before = df.temp.get("now"), df.temp.get("before")
    facts = {"scope": scope, "meter": _mk(meter), "period": _fmt_period(s, e), "compare_to": f"{vs_label} ({_fmt_period(s2, e2)})",
             "now_kwh": _r(now, 0), "before_kwh": _r(before, 0), "change_pct": _pct(now, before),
             **({"avg_temp_now": _r(t_now), "avg_temp_before": _r(t_before)} if config.HAS_WEATHER else {})}
    w = [{"type": "kpi", "title": f"{scope} {_mk(meter)}", "size": "sm", "data": [
            {"label": "이번 기간", "value": _r(now, 0), "unit": "kWh", "delta_pct": _pct(now, before), "sub": f"{vs_label} 대비"},
            *([{"label": "평균 기온", "value": _r(t_now), "unit": "℃", "sub": f"{vs_label} {_r(t_before)}℃"}] if config.HAS_WEATHER else [])]},
         {"type": "bar", "title": f"{scope}: 이번 기간 vs {vs_label}", "size": "md", "x": "period", "y": "kwh", "unit": "kWh",
          "data": [{"period": f"{vs_label}", "kwh": _r(before, 0)}, {"period": "이번 기간", "kwh": _r(now, 0)}]}]
    return ToolResult(facts, w, [sql])


# ---------------- 4. 이상 탐지 ----------------
def anomalies(start=None, end=None, period_name=None, meter=None, building_ids=None, top=5, z=3.0, site=None,
              reliable_only=False) -> ToolResult:
    s, e = period(period_name, start, end)
    site = site_of(site)
    # 미터를 말하지 않으면 주 미터(전기)만 본다. 가스 예상 모델은 난방 시작·종료 같은 계절 변화를 잘 못 맞춰 오탐이 많다(docs/evaluation.md)
    meter = meter if meter in _meters() else _primary()
    mfilt = f"AND d.meter = '{meter}'"
    bfilt = f"AND d.building_id IN ({_ids_sql(building_ids)})" if building_ids else f"AND b.site_id = '{site}'"
    top = max(1, min(int(top or 5), 20))
    limit = top * 3 if reliable_only else top
    sql = f"""SELECT b.name, d.building_id, d.meter, COUNT(*) FILTER (WHERE d.residual_z > {z}) AS anomaly_days,
  ROUND(MAX(d.residual_z), 1) AS max_z, ROUND(SUM(GREATEST(d.residual, 0)) FILTER (WHERE d.residual_z > {z}), 0) AS excess_kwh,
  ROUND(SUM(d.expected_kwh) FILTER (WHERE d.residual_z > {z}), 0) AS expected_kwh
FROM energy_daily d JOIN buildings b ON b.building_id = d.building_id
WHERE d.date BETWEEN DATE '{s}' AND DATE '{e}' {mfilt} {bfilt}
GROUP BY b.name, d.building_id, d.meter HAVING COUNT(*) FILTER (WHERE d.residual_z > {z}) > 0
ORDER BY excess_kwh DESC LIMIT 200"""
    df = _q(sql)  # 전체를 받아 '전체 N곳 중 상위 top'을 정확히 말한다 (예전엔 LIMIT 뒤 행 수를 전체 건수처럼 썼다)
    rows = [{"building": r["name"], "building_id": r.building_id, "meter": _mk(r.meter), "meter_key": r.meter,
             "anomaly_days": int(r.anomaly_days),
             "max_z": _r(r.max_z), "excess_kwh": _r(r.excess_kwh, 0),
             "excess_pct": _pct_vs_expected((r.excess_kwh or 0) + (r.expected_kwh or 0), r.expected_kwh),
             "note": None if _pct_vs_expected((r.excess_kwh or 0) + (r.expected_kwh or 0), r.expected_kwh) is not None
             else "예상값이 거의 0 — 계량 시작·고장 의심"} for _, r in df.iterrows()]
    if reliable_only:  # 예상≈0(계량 시작·고장 의심) 행은 브리핑 후보에서 뺀다
        rows = [r for r in rows if r["excess_pct"] is not None]
    total = len(rows)
    rows = rows[:top]
    w = []
    if rows:
        w.append({"type": "kpi", "title": "이상 요약", "size": "sm", "data": [
            {"label": "이상 건물·미터", "value": total, "unit": "건", "sub": _fmt_period(s, e) + (f" · 상위 {len(rows)}건 표시" if total > len(rows) else "")},
            {"label": f"최대 초과 {rows[0]['building']}", "value": rows[0]["excess_kwh"], "unit": "kWh",
             "delta_pct": rows[0]["excess_pct"], "sub": f"{rows[0]['meter']} · 예상 대비"}]})
        w.append({"type": "bar", "title": "예상보다 더 쓴 양 (이상일 합계)", "size": "md", "x": "label", "y": "excess_kwh", "unit": "kWh",
                  "data": _bar_rows(rows, str(s))})
        w.append({"type": "table", "title": "이상 목록", "size": "lg", "x": "building",
                  "y": ["building", "meter", "anomaly_days", "max_z", "excess_kwh", "excess_pct"], "data": rows})
    facts = {"site": site, "period": _fmt_period(s, e), "threshold_z": z, "count": total, "shown": len(rows), "rows": rows,
             "meter_scope": _mk(meter),
             **({} if config.HAS_WEATHER else {"caveat": "기온 데이터가 없어 여름·겨울 계절 변화도 이상으로 잡힐 수 있음(특히 7월). 급증 여부는 원인 조사로 확인"}),
             **({"caveat_meter": ("가스 예상 모델은 난방 시작·종료 같은 계절 변화를 잘 못 맞춰 오탐이 많음 — 참고용" if meter == "gas"
                                  else f"{_mk(meter)}는 기준 미터가 아니라 예상 모델 검증이 덜 됨 — 참고용")} if meter != _primary() else {}),
             "method": f"{config.ADJ}{'(난방도·냉방도 포함)' if config.HAS_WEATHER else ''}으로 보정한 예상 사용량 대비 잔차 z>3"}
    return ToolResult(facts, w, [sql])


def _bar_rows(rows: list, period: str) -> list:
    """막대 행(api-contract v3): label=건물 이름(전기 외 미터만 덧붙임), code=건물 번호, month=기간 시작 달."""
    return [{"label": r["building"] if r.get("meter") in (None, "전기", _mk(_primary())) else f"{r['building']}·{r['meter']}",
             "code": r.get("building_id"), "month": str(period)[:7], "excess_kwh": r["excess_kwh"]} for r in rows]


def _rewidget(a: ToolResult, rows: list) -> ToolResult:
    """걸러진 이상 행으로 KPI·막대 위젯을 다시 만든다(브리핑용)."""
    w = [{"type": "kpi", "title": "이상 요약", "size": "sm", "data": [
            {"label": "우선 확인", "value": len(rows), "unit": "건", "sub": a.facts.get("period", "")},
            {"label": f"최대 초과 {rows[0]['building']}", "value": rows[0]["excess_kwh"], "unit": "kWh",
             "sub": f"{rows[0]['meter']} · 이상일 합계"}]},
         {"type": "bar", "title": "예상보다 더 쓴 양 (이상일 합계)", "size": "md", "x": "label", "y": "excess_kwh", "unit": "kWh",
          "data": _bar_rows(rows, a.facts.get("period", ""))}]
    return ToolResult(a.facts, w, a.sql)


# ---------------- 5. 원인 설명 ----------------
def explain(building_ids=None, meter=None, start=None, end=None, period_name=None) -> ToolResult:
    ids = [i for i in (building_ids or []) if i in set(buildings().building_id)]
    if not ids:
        return ToolResult({"error": "건물을 찾지 못했습니다. 건물 이름을 알려 주세요."})
    bid = ids[0]
    nm = name_of(bid)
    s, e = period(period_name, start, end)
    b0, b1 = s - timedelta(days=28), s - timedelta(days=1)  # 비교 기준: 직전 4주
    sqls = []
    # (a) 미터별 실제 vs 예상
    sql_m = f"""SELECT meter, ROUND(SUM(kwh), 0) AS actual, ROUND(SUM(expected_kwh), 0) AS expected,
  ROUND(MAX(residual_z), 1) AS max_z, ROUND(AVG(avg_temp), 1) AS temp
FROM energy_daily WHERE building_id = '{bid}' AND date BETWEEN DATE '{s}' AND DATE '{e}' GROUP BY meter"""
    m = _q(sql_m)
    sqls.append(sql_m)
    if meter not in _meters():  # 미터 지정 없으면 기준 미터(브리핑·목록·지도와 같은 미터), 그 미터가 없을 때만 가장 많이 초과한 미터
        m["excess_pct"] = (m.actual - m.expected) / m.expected.replace(0, np.nan) * 100
        pm = _primary()
        meter = pm if pm in set(m.meter) else (m.sort_values("excess_pct", ascending=False).meter.iloc[0] if len(m) else "electricity")
    by_meter = [{"meter": _mk(r.meter), "actual": _r(r.actual, 0), "expected": _r(r.expected, 0),
                 "excess_pct": _pct(r.actual, r.expected), "max_z": _r(r.max_z)} for _, r in m.iterrows()]
    # (b) 일별
    sql_d = f"""SELECT date, kwh, expected_kwh, residual_z, avg_temp, is_weekend FROM energy_daily
WHERE building_id = '{bid}' AND meter = '{meter}' AND date BETWEEN DATE '{b0}' AND DATE '{e}' ORDER BY date"""
    d = _q(sql_d)
    sqls.append(sql_d)
    cur = d[d.date >= pd.Timestamp(s)]
    base = d[d.date < pd.Timestamp(s)]
    measured = cur[cur.kwh.notna()]  # 실측이 있는 날만 예상과 비교(결측일의 예상을 더하지 않는다)
    actual, expected = measured.kwh.sum(), measured.expected_kwh.sum()
    missing_days = int(len(cur) - len(measured))
    # (c) 시간대 프로필: 기간 vs 직전 4주 (평일)
    sql_h = f"""SELECT CASE WHEN ts >= TIMESTAMP '{s} 00:00:00' THEN 'now' ELSE 'base' END AS p, HOUR(ts) AS h, AVG(value) AS v
FROM energy_hourly WHERE building_id = '{bid}' AND meter = '{meter}' AND NOT is_outlier AND EXTRACT(DOW FROM ts) BETWEEN 1 AND 5
  AND ts >= TIMESTAMP '{b0} 00:00:00' AND ts < TIMESTAMP '{e + timedelta(days=1)} 00:00:00' GROUP BY 1, 2 ORDER BY 2"""
    h = _q(sql_h).pivot_table(index="h", columns="p", values="v")
    sqls.append(sql_h)
    causes = []
    hourly = []
    if {"now", "base"} <= set(h.columns):
        h["diff"] = h.now - h.base
        night = h.loc[0:4]
        day = h.loc[9:17]
        night_chg = _pct(night.now.mean(), night.base.mean())
        day_chg = _pct(day.now.mean(), day.base.mean())
        total_diff = h["diff"].clip(lower=0).sum() or 1
        night_share = h.loc[list(range(0, 6)) + list(range(22, 24)), "diff"].clip(lower=0).sum() / total_diff
        hot = h[h["diff"] > 0.15 * h.base.mean()].index.tolist()
        hot_range = ("하루 종일" if len(hot) >= 18 else f"{min(hot)}~{max(hot) + 1}시") if hot else None
        if night_chg is not None and night_chg > 10 and night_share > 0.35:
            causes.append({"type": "기본 부하 상승", "evidence": f"새벽(0~5시) 평균이 직전 4주보다 {night_chg}% 높음 — 야간에도 설비가 켜져 있을 가능성"})
        if day_chg is not None and day_chg > 10 and hot:
            if hot_range == "하루 종일":
                causes.append({"type": "하루 종일 증가", "evidence": f"특정 시간대가 아니라 하루 종일 직전 4주 평일보다 많음 (새벽 {"—" if night_chg is None else f"{night_chg:+}%"}, 주간 {day_chg:+}%) — 상시 가동 설비·운영 일정 변화 점검"})
            else:
                causes.append({"type": "특정 시간대 집중", "evidence": f"{hot_range} 사용이 직전 4주 평일보다 크게 증가 (주간 평균 +{day_chg}%)"})
        hourly = [{"hour": f"{int(i)}시", "이번 기간": _r(r.now), "직전 4주": _r(r.base)} for i, r in h.iterrows()]
    else:
        night_chg = day_chg = None
        hot_range = None
    temp_now, temp_base = cur.avg_temp.mean(), base.avg_temp.mean()
    base_actual = base.kwh.mean() * len(cur) if len(base) else None
    exp_change = _pct(expected, base.expected_kwh.mean() * len(cur)) if len(base) else None
    excess_pct = _pct_vs_expected(actual, expected)
    dtemp = (temp_now - temp_base) if len(base) else 0
    if meter == "chilledwater" and excess_pct and excess_pct > 10 and dtemp < -2:
        causes.insert(0, {"type": "기온과 반대로 냉방 증가", "evidence": f"평균 기온이 {_r(temp_base)}℃→{_r(temp_now)}℃로 내려갔는데 냉수(냉방) 사용은 예상보다 {excess_pct}% 많음 — 냉동기 운전 스케줄·밸브 점검 필요"})
    if meter == "steam" and excess_pct and excess_pct > 10 and dtemp > 2:
        causes.insert(0, {"type": "기온과 반대로 난방 증가", "evidence": f"평균 기온이 {_r(temp_base)}℃→{_r(temp_now)}℃로 올랐는데 증기(난방) 사용은 예상보다 {excess_pct}% 많음 — 보일러·난방 스케줄 점검 필요"})
    if exp_change is not None and abs(exp_change) >= 8 and (excess_pct is None or abs(excess_pct) < 10):
        causes.append({"type": "기온·일정 영향(정상 범위)" if config.HAS_WEATHER else "학사일정 영향(정상 범위)",
                       "evidence": (f"평균 기온 {_r(temp_now)}℃ (직전 4주 {_r(temp_base)}℃) — " if config.HAS_WEATHER else "")
                       + f"변화의 대부분이 {config.ADJ}으로 설명됨(모델 예상 변화 {exp_change:+}%)"})
    if excess_pct is not None and excess_pct > 5 and not [c for c in causes if not c["type"].endswith("영향(정상 범위)")]:
        causes.append({"type": "전반적 증가", "evidence": f"하루 전체에 걸쳐 예상보다 {excess_pct}% 많음 — 사용 시간·인원 증가 또는 설비 효율 저하 점검"})
    ranges = _anomaly_ranges(cur)
    data = [{"date": r.date.date().isoformat(), "실제": _r(r.kwh), "예상": _r(r.expected_kwh)} for _, r in d.iterrows()]
    w = [{"type": "kpi", "title": f"{nm} {_mk(meter)} ({_fmt_period(s, e)})", "size": "sm", "data": [
            {"label": "실제", "value": _r(actual, 0), "unit": "kWh", "delta_pct": excess_pct, "sub": "예상 대비"},
            {"label": f"예상({config.ADJ} 보정)", "value": _r(expected, 0), "unit": "kWh"},
            {"label": "초과분 비용", "value": _krw(max(actual - expected, 0)) if meter == "electricity" else None,
             "unit": "원" if meter == "electricity" else "", "sub": "가정 단가" if meter == "electricity" else "전기만 환산"}]},
         {"type": "line", "title": f"{nm} 일별 {_mk(meter)}: 실제 vs 예상 (직전 4주 포함)", "size": "lg", "x": "date",
          "y": ["실제", "예상"], "unit": "kWh", "data": data,
          "highlight": ranges[0] if ranges else {"from": s.isoformat(), "to": e.isoformat(), "label": "분석 기간"}}]
    if hourly:
        w.append({"type": "line", "title": "평일 시간대별 평균: 이번 기간 vs 직전 4주", "size": "md", "x": "hour",
                  "y": ["이번 기간", "직전 4주"], "unit": "kWh", "data": hourly})
    if len(by_meter) > 1:
        w.append({"type": "bar", "title": "미터별 예상 대비 증감", "size": "sm", "x": "meter", "y": "excess_pct", "unit": "%",
                  "data": [{"meter": r["meter"], "excess_pct": r["excess_pct"]} for r in by_meter]})
    facts = {"building": nm, "period": _fmt_period(s, e), "meter": _mk(meter),
             "actual_kwh": _r(actual, 0), "expected_kwh": _r(expected, 0), "excess_pct": excess_pct,
             "measured_days": int(len(measured)), "missing_days": missing_days,
             "anomaly_ranges": ranges, "by_meter": by_meter, "night_change_pct": night_chg, "day_change_pct": day_chg,
             "hot_hours": hot_range, **({"avg_temp": _r(temp_now), "avg_temp_prev4w": _r(temp_base)} if config.HAS_WEATHER
                                       else {"weather": "기온 데이터 없음 — 기온 영향은 판단하지 않는다"}),
             "expected_basis": config.ADJ,
             "prev4w_daily_avg_kwh": _r(base.kwh.mean(), 0) if len(base) else None,
             "cause_candidates": causes or [{"type": "뚜렷한 이상 없음", "evidence": f"예상 대비 {excess_pct}%"}],
             "note": "설비별 데이터가 없어 원인은 '후보'로 제시"}
    # 급증인가? 예상 대비로는 많아도 직전 4주와 비슷하면 '갑자기 늘어난 것'이 아니라 기준선(예상) 치우침일 수 있다
    ch = max((v for v in (day_chg, night_chg) if v is not None), default=None)
    facts["vs_prev4w_pct"] = ch
    facts["sudden"] = bool(ch is not None and ch >= _sudden_pct())
    if (excess_pct or 0) > 5 and not facts["sudden"]:
        facts["caveat"] = (f"직전 4주 대비 변화는 {ch}%로 작아 급증은 아님 — 예상(기준선)이 이 시기를 낮게 잡은 치우침일 수 있음"
                           if ch is not None else "직전 4주 비교가 없어 급증 여부를 판단할 수 없음")
        for x in w:  # 그래프의 '이상 구간' 표시도 같은 뜻으로
            hl = x.get("highlight")
            if isinstance(hl, dict) and hl.get("label") == "이상 구간":
                x["highlight"] = {**hl, "label": "예상 초과(급증 아님)"}
    return ToolResult(facts, w, sqls)


# ---------------- 6. 유사 건물 비교 ----------------
def similar(building_ids=None, meter=None, start=None, end=None, period_name=None) -> ToolResult:
    ids = [i for i in (building_ids or []) if i in set(buildings().building_id)]
    picked_note = None
    if not ids:
        # 대상 없이 '비슷한 건물이랑 비교' → 같은 기간 우선 조사(이상 1순위) 건물로 정하고 그 사실을 답에 밝힌다
        # 첫 화면 브리핑과 같은 대상(급증 기준 1순위)·같은 기간을 쓴다 — 화면마다 '먼저 볼 것'이 달라지지 않게
        b0 = briefing().facts
        top = b0.get("top3") or []
        if not top:
            return ToolResult({"error": "비교할 건물을 알려 주세요 (지금 우선 조사 건물이 없습니다)."})
        hit = buildings()[buildings().name == top[0]["building"]]
        if hit.empty:
            return ToolResult({"error": "비교할 건물을 알려 주세요."})
        ids = [hit.building_id.iloc[0]]
        if " ~ " in str(b0.get("period")):  # 대상과 함께 기간도 브리핑 기간으로(이상이 난 그 기간에 비교해야 의미가 있다)
            start, end = (x.strip() for x in b0["period"].split(" ~ "))
            period_name = None
        picked_note = f"대상을 말하지 않아 첫 화면 우선 조사 건물({top[0]['building']}, {b0.get('period')}) 기준으로 비교"
    bid = ids[0]
    meter = _meter(meter) if meter else _primary()  # 미터를 말하지 않으면 현장 기준 미터(온실 = 난방)
    s, e = period(period_name, start, end)
    b = buildings()
    me = b[b.building_id == bid].iloc[0]
    has_cluster = isinstance(me.cluster, str)
    # 패턴 묶음이 없는 동(예: 조명 0인 온실)은 같은 현장 전체와 비교한다(예전: 오류로 끝남)
    same_site = (not has_cluster) or int(((b.cluster == me.cluster) & (b.site == me.site)).sum()) >= 5
    sfilt = f"AND b.site_id = '{me.site}'" if same_site else ""
    cfilt = f"b.cluster = '{me.cluster}' AND" if has_cluster else ""
    group_label = me.cluster if has_cluster else f"{me.site} 전체"
    sql = f"""SELECT b.name, b.building_id, b.use, b.sqm, ROUND(SUM(d.kwh) / MAX(b.sqm), 3) AS kwh_per_sqm
FROM energy_daily d JOIN buildings b ON b.building_id = d.building_id
WHERE {cfilt} 1=1 {sfilt} AND d.meter = '{meter}' AND d.date BETWEEN DATE '{s}' AND DATE '{e}'
GROUP BY b.name, b.building_id, b.use, b.sqm HAVING SUM(d.kwh) > 0 ORDER BY kwh_per_sqm DESC"""
    df = _q(sql)
    if bid not in set(df.building_id):
        return ToolResult({"error": f"{me['name']}의 {_mk(meter)} 데이터가 해당 기간에 없습니다."}, [], [sql])
    df["rank"] = range(1, len(df) + 1)
    mine = df[df.building_id == bid].iloc[0]
    pct_rank = round((1 - (mine["rank"] - 1) / max(len(df) - 1, 1)) * 100)  # 100 = 가장 많이 씀
    median = df.kwh_per_sqm.median()
    rows = [{"building": r["name"], "kwh_per_sqm": _r(r.kwh_per_sqm, 3), "is_target": r.building_id == bid} for _, r in df.iterrows()]
    w = [{"type": "kpi", "title": f"{me['name']} vs {group_label}", "size": "sm", "data": [
            {"label": "면적당 사용량", "value": _r(mine.kwh_per_sqm, 3), "unit": "kWh/m²", "delta_pct": _pct(mine.kwh_per_sqm, median), "sub": "묶음 중앙값 대비"},
            {"label": "묶음 내 순위", "value": int(mine["rank"]), "unit": f"/ {len(df)}위", "sub": "1위 = 가장 많이 씀"}]},
         {"type": "bar", "title": f"{group_label} 건물 면적당 {_mk(meter)} ({_fmt_period(s, e)})", "size": "md",
          "x": "building", "y": "면적당 kWh", "unit": "kWh/m²",
          "data": [{"building": r["building"], "면적당 kWh": r["kwh_per_sqm"], "is_target": r["is_target"]} for r in rows]}]
    n_sites = int(b.site.nunique())
    site_label = me.site if str(me.site).endswith("캠퍼스") else f"{me.site} 캠퍼스"
    peer_scope = site_label if same_site or n_sites == 1 else f"전체 {n_sites}개 캠퍼스"
    facts = {"building": me["name"], "site": me.site, "peer_scope": peer_scope,
             "cluster": group_label, "cluster_size": len(df), "meter": _mk(meter),
             "period": _fmt_period(s, e), "kwh_per_sqm": _r(mine.kwh_per_sqm, 3), "cluster_median": _r(median, 3),
             "vs_median_pct": _pct(mine.kwh_per_sqm, median), "rank": int(mine["rank"]), "percentile_high": pct_rank,
             "cluster_desc": CLUSTER_DESC.get(me.cluster, "") if has_cluster else "패턴 묶음이 없어 같은 현장 전체와 비교",
             "peers_top3": rows[:3]}
    if picked_note:
        facts["assumption"] = picked_note
    return ToolResult(facts, w, [sql])


CLUSTER_DESC = {
    "24시간 가동형": "밤·주말에도 낮과 비슷하게 쓰는 건물(주로 실험·연구동)",
    "주간 강의형": "평일 낮에 집중되고 밤·주말엔 크게 줄어드는 건물",
    "냉방 민감형": "더운 날 사용량이 크게 느는 건물",
    "주말 사용형": "다른 묶음보다 주말 사용이 평일에 가까운 건물",
    "평일 중심형": "다른 묶음보다 주말·밤 사용이 적은 편인 건물",
    "야간 대기형": "다른 묶음보다 밤 사용(대기 전력) 비중이 큰 건물",
}


def clusters(site=None) -> ToolResult:
    sf = f"WHERE site_id = '{site_of(site)}'" if site else ""
    sql = f"""SELECT cluster, COUNT(*) AS n, ROUND(AVG(night_ratio), 2) AS night_ratio, ROUND(AVG(weekend_ratio), 2) AS weekend_ratio,
  ROUND(AVG(kwh_per_sqm_year), 1) AS kwh_per_sqm_year
FROM buildings {sf} GROUP BY cluster ORDER BY n DESC"""
    df = _q(sql)
    hcols = ", ".join(f"s.h{h:02d}" for h in range(24))
    shape_sql = f"SELECT b.cluster, {hcols} FROM load_shape s JOIN buildings b ON b.building_id = s.building_id" + (
        f" WHERE b.site_id = '{site_of(site)}'" if site else "")
    sh = _q(shape_sql).groupby("cluster").mean(numeric_only=True)
    data = [{"hour": f"{h}시", **{c: _r(sh.loc[c, f"h{h:02d}"], 2) for c in sh.index}} for h in range(24)]
    rows = [{"cluster": r.cluster, "n": int(r.n), "night_ratio": r.night_ratio, "weekend_ratio": r.weekend_ratio,
             "kwh_per_sqm_year": r.kwh_per_sqm_year, "desc": CLUSTER_DESC.get(r.cluster, "")} for _, r in df.iterrows()]
    w = [{"type": "line", "title": "묶음별 평일 24시간 사용 모양 (평균=1)", "size": "lg", "x": "hour", "y": list(sh.index), "unit": "배", "data": data},
         {"type": "table", "title": "소비 패턴 묶음", "size": "lg", "x": "cluster",
          "y": ["cluster", "n", "night_ratio", "weekend_ratio", "kwh_per_sqm_year", "desc"], "data": rows}]
    return ToolResult({"clusters": rows, "method": "평일 24시간 곡선 모양 + 주말/평일 비 + 야간/주간 비" + (" + 기온 민감도" if config.HAS_WEATHER else "") + "로 K-means 4묶음"}, w, [sql, shape_sql])


# ---------------- 7. 절감 추정 ----------------
NIGHT_HOURS = 8  # 22~6시


def saving(building_ids=None, site=None) -> ToolResult:
    ids = [i for i in (building_ids or []) if i in set(buildings().building_id)]
    b = buildings()
    site = site_of(site)
    if not ids:  # 캠퍼스 전체 상위 기회
        cand = []
        for _, r in b[b.site == site].iterrows():
            res = _saving_one(r)
            if res["saving_kwh_month"] > 0:
                cand.append(res)
        cand.sort(key=lambda x: -x["saving_kwh_month"])
        top = cand[:5]
        total = sum(c["saving_kwh_month"] for c in cand)
        w = [{"type": "kpi", "title": "캠퍼스 야간 기본 부하 절감 여지", "size": "sm", "data": [
                {"label": "월 절감 가능", "value": round(total), "unit": "kWh", "sub": f"약 {_krw(total):,}원/월 (가정 단가)"},
                {"label": "대상 건물", "value": len(cand), "unit": "개"}]},
             {"type": "bar", "title": "건물별 월 절감 가능량 (같은 묶음 중앙값까지 낮출 때)", "size": "md", "x": "building",
              "y": "saving_kwh_month", "unit": "kWh", "data": top}]
        return ToolResult({"scope": f"{site} 캠퍼스 전체", "total_saving_kwh_month": round(total), "total_saving_krw_month": _krw(total),
                           "top": top, "assumption": f"야간({NIGHT_HOURS}시간) 기본 부하를 같은 묶음 면적당 중앙값까지 낮춘다고 가정, 단가 {config.PRICE_KRW_PER_KWH:.0f}원/kWh(가정)"},
                          w, ["(buildings.base_load_kw, sqm, cluster 기반 계산)"])
    r = b[b.building_id == ids[0]].iloc[0]
    res = _saving_one(r)
    if res["saving_kwh_month"] == 0:  # 이 건물은 이미 묶음 수준 이하 → 캠퍼스 상위 기회를 함께 보여 준다
        camp = saving(None, site=r.site)
        res["note"] = f"{r['name']}의 야간 기본 부하는 같은 묶음 기준 이하라 절감 여지가 작음. 대신 캠퍼스 상위 절감 후보를 함께 제시"
        camp.facts = {"this_building": res, **camp.facts}
        return camp
    w = [{"type": "kpi", "title": f"{r['name']} 절감 추정", "size": "sm", "data": [
            {"label": "야간 기본 부하", "value": res["base_load_kw"], "unit": "kW", "sub": f"묶음 기준 {res['target_kw']} kW"},
            {"label": "월 절감 가능", "value": res["saving_kwh_month"], "unit": "kWh", "sub": f"약 {res['saving_krw_month']:,}원/월"}]},
         {"type": "bar", "title": f"{r['name']} 야간 기본 부하 vs 같은 묶음 기준", "size": "md", "x": "label", "y": "kw", "unit": "kW",
          "data": [{"label": "현재", "kw": res["base_load_kw"]}, {"label": "묶음 중앙값 수준", "kw": res["target_kw"]}]}]
    res["assumption"] = f"야간({NIGHT_HOURS}시간)×30일, 같은 묶음({r.cluster}) 면적당 기본 부하 중앙값까지 낮출 때, 단가 {config.PRICE_KRW_PER_KWH:.0f}원/kWh(가정)"
    return ToolResult(res, w, ["(buildings.base_load_kw, sqm, cluster 기반 계산)"])


def _saving_one(r) -> dict:
    b = buildings()
    if not (pd.notna(r.sqm) and r.sqm > 0 and pd.notna(r.base_load_kw) and isinstance(r.cluster, str)):
        return {"building": r["name"], "cluster": r.cluster, "base_load_kw": _r(r.base_load_kw), "target_kw": None,
                "saving_kwh_month": 0, "saving_krw_month": 0}
    peers = b[(b.cluster == r.cluster) & (b.site == r.site)]
    if len(peers) < 5:
        peers = b[b.cluster == r.cluster]
    target_per_sqm = (peers.base_load_kw / peers.sqm.where(peers.sqm > 0)).median()
    if pd.isna(target_per_sqm):
        return {"building": r["name"], "cluster": r.cluster, "base_load_kw": _r(r.base_load_kw), "target_kw": None,
                "saving_kwh_month": 0, "saving_krw_month": 0}
    target = target_per_sqm * r.sqm
    gap = max(float(r.base_load_kw) - float(target), 0)
    kwh = round(gap * NIGHT_HOURS * 30)
    return {"building": r["name"], "cluster": r.cluster, "base_load_kw": _r(r.base_load_kw), "target_kw": _r(target),
            "saving_kwh_month": kwh, "saving_krw_month": _krw(kwh)}


# ---------------- 8. 캠퍼스 맵 ----------------
def meter_series(building_id: str, meters: list[str], period_str: str) -> dict | None:
    """선택한 미터들의 일별 실제 vs 예상 꺾은선(미터별 색은 화면이 시리즈 순서로 정한다)."""
    try:
        s, e = (date.fromisoformat(x.strip()) for x in str(period_str).split(" ~ "))
    except ValueError:
        return None
    b0 = s - timedelta(days=28)
    ms = ", ".join(f"'{m}'" for m in meters)
    d = _q(f"""SELECT date, meter, kwh, expected_kwh FROM energy_daily
WHERE building_id = '{building_id}' AND meter IN ({ms}) AND date BETWEEN DATE '{b0}' AND DATE '{e}' ORDER BY date""")
    if d.empty:
        return None
    rows: dict[str, dict] = {}
    ys: list[str] = []
    for m in meters:
        k = _mk(m)
        ys += [f"{k} 실제", f"{k} 예상"]
    for _, r in d.iterrows():
        k = _mk(r.meter)
        row = rows.setdefault(pd.Timestamp(r.date).date().isoformat(), {"date": pd.Timestamp(r.date).date().isoformat()})
        row[f"{k} 실제"] = _r(r.kwh, 0)
        row[f"{k} 예상"] = _r(r.expected_kwh, 0)
    cav = meter_caveat(meters)
    return {"type": "line", "title": f"{name_of(building_id)} 미터별 일별: 실제 vs 예상 (직전 4주 포함)", "size": "lg",
            "x": "date", "y": ys, "unit": "kWh", "data": list(rows.values()),
            "highlight": {"from": s.isoformat(), "to": e.isoformat(), "label": "분석 기간"}, "note": cav}


LEVEL_RANK = {"alert": 2, "warn": 1, "normal": 0}


def campus(start=None, end=None, period_name=None, meter=None, site=None, meters=None) -> ToolResult:
    if meters and len(meters) > 1:  # 미터별로 칠하고 건물마다 더 나쁜 미터를 쓴다(행에 meter 표시)
        parts = [campus(start, end, period_name, m, site) for m in meters]
        best = {}
        for part in parts:
            for d in part.widgets[0]["data"]:
                cur = best.get(d["building_id"])
                key = (LEVEL_RANK.get(d["level"], 0), d["value"] if d["value"] is not None else -1e9)
                if cur is None or key > (LEVEL_RANK.get(cur["level"], 0), cur["value"] if cur["value"] is not None else -1e9):
                    best[d["building_id"]] = d
        data = list(best.values())
        cnt = {k: sum(1 for d in data if d["level"] == k) for k in ("alert", "warn", "normal")}
        w = [{**parts[0].widgets[0], "data": data, "title": parts[0].widgets[0]["title"].replace(parts[0].facts["meter"], "·".join(p.facts["meter"] for p in parts)),
              "note": "건물마다 선택한 미터 중 더 이상한 쪽 기준" + (f" · {meter_caveat(meters)}" if meter_caveat(meters) else "")}]
        alerts = sorted([d for d in data if d["level"] == "alert"], key=lambda d: -(d["value"] or 0))
        return ToolResult({"site": parts[0].facts["site"], "period": parts[0].facts["period"], "meter": "·".join(p.facts["meter"] for p in parts),
                           "counts": cnt, "alerts": [{"name": d["name"], "meter": d["meter"], "excess_pct": d["value"]} for d in alerts[:8]]},
                          w, [q for p in parts for q in p.sql])
    if meters:
        meter = meters[0]
    s, e = period(period_name, start, end)
    site = site_of(site)
    meter = meter if meter in _meters() else _primary()  # 이상 목록·브리핑과 같은 기준(가스 모델 오탐을 지도에 섞지 않는다)
    mfilt = f"AND d.meter = '{meter}'"
    label = _mk(meter)
    sql = f"""WITH m AS (
  SELECT d.building_id, d.meter, MAX(d.residual_z) AS max_z,
    SUM(d.kwh) FILTER (WHERE d.kwh IS NOT NULL) AS act,
    SUM(d.expected_kwh) FILTER (WHERE d.kwh IS NOT NULL) AS exp
  FROM energy_daily d WHERE d.date BETWEEN DATE '{s}' AND DATE '{e}' {mfilt} GROUP BY d.building_id, d.meter),
r AS (SELECT m.*, ROW_NUMBER() OVER (PARTITION BY building_id ORDER BY max_z DESC NULLS LAST) AS rn FROM m)
SELECT b.building_id, b.name, b.x_pct, b.y_pct, b.cluster, ROUND(r.max_z, 1) AS max_z, r.act, r.exp, r.meter AS worst_meter
FROM buildings b LEFT JOIN r ON r.building_id = b.building_id AND r.rn = 1
WHERE b.site_id = '{site}'"""
    df = _q(sql)
    # 캠퍼스 기준선: 예상 모델은 달마다 캠퍼스 전체가 같이 틀린다(예: 전기 3월 중앙값 −15%, 9월 +21%, 가스 4월 +32%).
    # 그래서 건물 판정은 "그 기간 캠퍼스 중앙값보다 몇 %p 더 썼나"(rel)로 한다. value(예상 대비 %)는 그대로 둔다
    pcts = {r.building_id: _pct_vs_expected(r.act, r.exp) for _, r in df.iterrows()}
    vals = [v for v in pcts.values() if v is not None]
    base = float(np.median(vals)) if vals else 0.0
    data = []
    for _, r in df.iterrows():
        z = r.max_z if r.max_z is not None and not pd.isna(r.max_z) else 0
        pct = pcts[r.building_id]
        rel = pct - base if pct is not None else None
        ex = rel if rel is not None else 0
        lvl = "alert" if z > 3 and ex >= 15 else "warn" if z > 2 and ex >= 5 else "normal"
        data.append({"building_id": r.building_id, "building_code": r.building_id, "name": r["name"], "x_pct": r.x_pct, "y_pct": r.y_pct,
                     "value": _r(pct), "rel": _r(rel), "level": lvl if not pd.isna(r.max_z) else "normal", "cluster": r.cluster,
                     "meter": _mk(r.worst_meter) if isinstance(r.worst_meter, str) else "",
                     "meter_key": r.worst_meter if isinstance(r.worst_meter, str) else None})
    cnt = {k: sum(1 for d in data if d["level"] == k) for k in ("alert", "warn", "normal")}
    w = [{"type": "campus_map", "title": f"{site} 캠퍼스 {label} 상태 ({_fmt_period(s, e)}) · 핀 위치는 가상 배치", "size": "lg",
          "data": data, "baseline_pct": _r(base),
          "note": f"캠퍼스 기준선(건물 예상 대비 % 중앙값) {base:+.1f}%. 빨강 = 이상(z>3, 기준선보다 +15%p 이상), 주황 = 주의(z>2, +5%p 이상). 건물마다 가장 이상한 미터 기준"}]
    alerts = sorted([d for d in data if d["level"] == "alert"], key=lambda d: -(d["value"] or 0))
    return ToolResult({"site": site, "period": _fmt_period(s, e), "meter": label, "counts": cnt, "baseline_pct": _r(base),
                       "alerts": [{"name": d["name"], "meter": d["meter"], "excess_pct": d["value"], "vs_campus_pp": d["rel"]} for d in alerts[:8]]}, w, [sql])


_SERIES_UNIT = {"month": "month", "week": "week", "day": "day"}


def campus_series(meter=None, unit="month", site=None) -> dict:
    """캠퍼스 지도 시간 막대(LLM 없음): 건물 × 기간(월·주·일)의 예상 대비 %, 기간마다 캠퍼스 기준선(중앙값).
    화면이 막대를 끌면 이 표에서 바로 칠한다. rel(%p) = pct − baseline[i] (campus() 와 같은 판정 기준)"""
    site = site_of(site)
    meter = meter if meter in _meters() else _primary()
    u = _SERIES_UNIT.get(unit or "month", "month")
    df = _q(f"""SELECT d.building_id, date_trunc('{u}', d.date) AS p, SUM(d.kwh) AS act, SUM(d.expected_kwh) AS exp
FROM energy_daily d JOIN buildings b ON b.building_id = d.building_id
WHERE b.site_id = '{site}' AND d.meter = '{meter}' AND d.kwh IS NOT NULL GROUP BY 1, 2 ORDER BY 2""")
    periods = sorted(pd.to_datetime(df.p.unique()))
    idx = {p: i for i, p in enumerate(periods)}
    codes = sorted(df.building_id.unique())
    pct = {c: [None] * len(periods) for c in codes}
    for r in df.itertuples():
        pct[r.building_id][idx[pd.Timestamp(r.p)]] = _r(_pct_vs_expected(r.act, r.exp))
    base = []
    for i in range(len(periods)):
        vs = [pct[c][i] for c in codes if pct[c][i] is not None]
        base.append(_r(float(np.median(vs))) if vs else None)
    last = pd.Timestamp(df.p.max()) if len(df) else None
    first = pd.Timestamp((config.META.get("period") or [periods[0] if periods else config.TODAY])[0])  # 주 단위 첫 주가 데이터 시작 전 월요일로 잡히지 않게
    span = {"month": pd.offsets.MonthEnd(0), "week": pd.Timedelta(days=6), "day": pd.Timedelta(0)}[u]
    return {"meter": meter, "label": _mk(meter), "unit": u, "site": site,
            "periods": [{"start": max(p, first).date().isoformat(), "end": min(p + span, pd.Timestamp(config.TODAY)).date().isoformat()} for p in periods],
            "baseline_pct": base, "pct": pct, "today": str(config.TODAY), "last": last.date().isoformat() if last is not None else None}


# ---------------- 9. 데이터 개요 ----------------
def overview(site=None) -> ToolResult:
    meta = config.META
    dq = meta["data_quality"]
    b = buildings()
    sql = "SELECT meter, COUNT(DISTINCT building_id) AS buildings, COUNT(*) AS rows FROM energy_hourly GROUP BY meter"
    m = _q(sql)
    per_site = b.groupby("site").agg(buildings=("building_id", "size"), sqm=("sqm", "sum")).reset_index()
    w = [{"type": "kpi", "title": "통합 데이터", "size": "lg", "data": [
            {"label": "건물", "value": len(b), "unit": "개", "sub": f"{config.DATASET_NAME} · {b.site.nunique()}개 캠퍼스"},
            {"label": "기간", "value": (pd.Timestamp(meta["period"][1]) - pd.Timestamp(meta["period"][0])).days + 1, "unit": "일",
             "sub": f"{meta['period'][0]} ~ {meta['period'][1]} 시간 단위"},
            {"label": "측정 행", "value": dq["rows"], "unit": "행", "sub": f"미터 {m.meter.nunique()}종 + 기상"},
            {"label": "결측 보간", "value": dq["missing_filled"], "unit": "건", "sub": f"원결측 {dq['missing_raw']:,}건 중 3시간 이하 구간만"},
            {"label": "이상값 표시", "value": dq["outliers_spike"] + dq["outliers_zero_run"], "unit": "건",
             "sub": f"급등 {dq['outliers_spike']:,} · 계량 0 연속 {dq['outliers_zero_run']:,}"}]},
         {"type": "table", "title": "미터별 범위", "size": "md", "x": "meter", "y": ["meter", "buildings", "rows"],
          "data": [{"meter": _mk(r.meter), "buildings": int(r.buildings), "rows": int(r.rows)} for _, r in m.iterrows()]},
         {"type": "bar", "title": "캠퍼스(site)별 건물 수", "size": "md", "x": "site", "y": "buildings", "unit": "개",
          "data": [{"site": r.site, "buildings": int(r.buildings)} for _, r in per_site.sort_values("buildings", ascending=False).iterrows()]}]
    return ToolResult({"buildings": len(b), "sites": int(b.site.nunique()), "default_site": default_site(),
                       "period": meta["period"], "today": config.TODAY,
                       "data_quality_note": "missing_filled = 보간으로 채운 건수(남은 결측이 아님)",
                       "data_quality": dq, "unit_note": meta.get("unit_note")}, w, [sql])


# ---------------- 10. 브리핑 ----------------
SUDDEN_PCT = 20  # 브리핑 후보: 직전 4주(평일 새벽·주간) 대비로도 이만큼 늘어야 '급증'. 서서히 흐르는 모델 오차를 거른다


def _sudden_pct() -> float:
    """급증 기준(%) — 현장 프로필 anomaly.sudden_pct (기본 20)."""
    return float(profile.prof()["anomaly"].get("sudden_pct") or SUDDEN_PCT)


def _sudden(ex: "ToolResult") -> bool:
    f = ex.facts
    ch = max((v for v in (f.get("day_change_pct"), f.get("night_change_pct")) if v is not None), default=None)
    return (f.get("excess_pct") or 0) >= 5 and ch is not None and ch >= _sudden_pct()


def _month_win(d) -> dict:
    first = pd.Timestamp(d).replace(day=1)
    return {"start": first.date().isoformat(), "end": (first + pd.offsets.MonthEnd(0)).date().isoformat()}


def briefing(site=None, meters=None) -> ToolResult:
    """오늘 볼 이상: 지난주 → 최근 30일 → 올해 이상이 난 달(급증이 큰 순) 중, 급증 기준까지 통과한 후보가 있는 첫 기간.
    meters = 볼 미터 목록(화면 체크박스). 기본 = 기준 미터(전기) 하나."""
    site = site_of(site)
    meters = parse_meters(meters)
    from concurrent.futures import ThreadPoolExecutor

    def rows_for(top, **win):
        rs = [r for m in meters for r in anomalies(top=top, site=site, reliable_only=True, meter=m, **win).facts["rows"]]
        return sorted(rs, key=lambda r: -(r["excess_kwh"] or 0))[:top]

    def evaluate(win):
        rows = rows_for(6, **win)
        with ThreadPoolExecutor(max_workers=4) as ex_:
            exs = [f.result() for f in [profile.submit(ex_, explain, [r["building_id"]], meter=r["meter_key"], **win) for r in rows]]
        return [(r, ex) for r, ex in zip(rows, exs) if _sudden(ex)][:3]

    wins = [{"period_name": "last_week"}, {"period_name": "last_30d"}]
    for r in rows_for(6, period_name="this_year"):
        peak = _q(f"""SELECT date FROM energy_daily WHERE building_id = '{r["building_id"]}' AND meter = '{r["meter_key"]}'
ORDER BY residual_z DESC LIMIT 1""").date.iloc[0]
        mw = _month_win(peak)
        if mw not in wins:
            wins.append(mw)
    win, picked = wins[0], []
    for w_ in wins:
        picked = evaluate(w_)
        if picked:
            win = w_
            break
    a = anomalies(top=6, site=site, reliable_only=True, meter=meters[0], **win)
    c = campus(site=site, meters=meters, **win)
    rows = [r for r, _ in picked]
    a.facts["rows"] = rows
    a = anomalies(period_name="last_week", top=3, site=site, reliable_only=True, meter=meters[0]) if not rows else _rewidget(a, rows)
    details = [{"building": r["building"], "meter": r["meter"], "excess_pct": ex.facts.get("excess_pct"),
                "vs_prev4w_pct": max(v for v in (ex.facts.get("day_change_pct"), ex.facts.get("night_change_pct")) if v is not None),
                "anomaly_ranges": ex.facts.get("anomaly_ranges"),
                "pct_basis": f"분석 기간 전체, {config.ADJ} 보정 예상 대비 (직전 4주 대비로도 급증한 것만)",
                "cause": [c_["type"] for c_ in ex.facts.get("cause_candidates", [])]} for r, ex in picked]
    w = [dict(x) for x in a.widgets[:1]] + [dict(x) for x in c.widgets] + [dict(x) for x in a.widgets[1:2]]
    # 후속 질문에 붙일 기간 말(지난주가 아니면 그 기간을 그대로 조사하게)
    hint = "" if win.get("period_name") == "last_week" else ("최근 30일" if win.get("period_name") == "last_30d"
                                                             else f"{int(win['start'][5:7])}월")
    for x in w:  # 화면이 후보를 누르면 그대로 물을 질문(기간 포함) — 화면마다 질문을 만들다 기간을 빠뜨리지 않게
        if x.get("y") == "excess_kwh":
            # 가스 등 기준 미터가 아닌 행은 '건물·가스' → '건물 가스 …' (질문 해석이 미터를 알아듣게)
            x["data"] = [{**d, "q": f"{d['label'].replace('·', ' ')}{' ' + hint if hint else ''} 왜 많이 썼어?"} for d in x["data"]]
        elif x.get("type") == "campus_map":  # 지도에서 주의로 칠한 건물을 누르면 칠한 기간으로 조사(기간이 없으면 지난주로 조사됨)
            x["data"] = [{**d, "q": f"{d['name']}{' ' + hint if hint else ''} 왜 많이 썼어?"} if d.get("level") in ("warn", "alert") else d
                         for d in x["data"]]
    return ToolResult({"site": site, "period": a.facts["period"], "period_hint": hint, "count": len(details), "top3": details,
                       "meters": [_mk(x) for x in meters], **({"caveat_meter": meter_caveat(meters)} if meter_caveat(meters) else {}),
                       "rule": f"예상 대비 5% 이상 + 직전 4주 대비 {_sudden_pct():g}% 이상 급증", "campus_counts": c.facts["counts"]},
                      w, a.sql + c.sql)


def campus_monthly(site=None) -> list[dict]:
    """첫 화면 꺾은선용: 캠퍼스 전기 월 합계(가상)."""
    site = site_of(site)
    df = _q(f"""SELECT SUBSTR(CAST(d.date AS VARCHAR), 1, 7) AS month, ROUND(SUM(d.kwh), 0) AS kwh
FROM energy_daily d JOIN buildings b ON b.building_id = d.building_id
WHERE b.site_id = '{site}' AND d.meter = '{_meter(None)}' GROUP BY 1 ORDER BY 1""")
    return [{"month": r.month, "kwh": float(r.kwh)} for _, r in df.iterrows()]


TOOLS = {
    "ranking": ranking, "trend": trend, "compare_period": compare_period, "anomalies": anomalies,
    "explain": explain, "similar": similar, "clusters": clusters, "saving": saving, "campus": campus,
    "overview": overview, "briefing": briefing,
}
