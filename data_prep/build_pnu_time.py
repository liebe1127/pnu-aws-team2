"""부산대 월별 가상 데이터 → 일·시간 단위로 나누기 (build_pnu.py가 부른다, spec design.md 3.4).

원칙: 월 합계는 그대로 두고 날·시간으로만 나눈다 (일 합계 = 월 값, 시간 합계 = 일 값).
- 날 나누기: 요일·공휴일·방학 평일 비율 (BDG2 교육 건물 실측 중앙값) × 날마다 작은 흔들림
- 시간 나누기: BDG2 용도별 24시간 모양 (평일·주말) × 시간마다 작은 흔들림
- IT관 방: 수업 몫은 실제 시간표 슬롯(30분)에, 상시 몫은 실험동 모양으로, 서버실 고정 몫은 균등하게
- 심은 이상: A1은 8월 내내 24시간 켜짐(밤에도 보임), A2는 5월 중 12일 동안 24시간 추가 가동
"""
from __future__ import annotations

from pathlib import Path

import holidays
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
BDG2_HOURLY = ROOT / "data" / "energy_hourly.parquet"
BDG2_BUILDINGS = ROOT / "data" / "buildings.parquet"
SHAPE_USES = ["College Laboratory", "College Classroom", "Research", "Academic"]
# 전남대 묶음 → BDG2 용도 (24시간 모양·주말 비율을 가져올 곳). 나머지 묶음은 College Classroom
GROUP_SHAPE = {"공대": "College Laboratory", "자연대": "College Laboratory", "약대": "College Laboratory",
               "생활과학대학": "College Laboratory", "공동실험관": "Research", "도서관": "Academic"}
BREAK_WEEKDAY = 0.96  # 방학 평일 ÷ 학기 평일 (BDG2 교육 건물 전기 중앙값 0.963)
DAY_NOISE, HOUR_NOISE = 0.04, 0.03  # 날·시간마다 흔들림 (로그정규 표준편차) — 가정, 합계는 다시 맞춘다
A2_WINDOW = ("2026-05-11", "2026-05-22")  # 제2공학관 추가 가동 기간 — 가정
SEED = 2026
DAY = {"월": 0, "화": 1, "수": 2, "목": 3, "금": 4, "토": 5}


def bdg2_shapes(path: Path) -> pd.DataFrame:
    """BDG2 교육 건물 용도별 24시간 모양 (평일 평균 = 1 기준, 건물 중앙값). 없으면 data/energy_hourly.parquet에서 만든다."""
    if path.exists():
        s = pd.read_csv(path)
    else:
        b = pd.read_parquet(BDG2_BUILDINGS, columns=["building_id", "use"])
        h = pd.read_parquet(BDG2_HOURLY, columns=["building_id", "ts", "meter", "value", "is_outlier"],
                            filters=[("meter", "==", "electricity")])
        h = h[~h.is_outlier].merge(b)
        h = h[h.use.isin(SHAPE_USES)]
        h["hour"], h["weekend"] = h.ts.dt.hour, h.ts.dt.day_of_week >= 5
        p = h.groupby(["use", "building_id", "weekend", "hour"]).value.mean().unstack("hour").reset_index()
        hrs = list(range(24))
        wd = p[~p.weekend].set_index("building_id")[hrs].mean(axis=1)
        p[hrs] = p[hrs].div(p.building_id.map(wd), axis=0)
        s = p.groupby(["use", "weekend"])[hrs].median().reset_index()
        s.columns = [f"h{c:02d}" if isinstance(c, int) else c for c in s.columns]
        s["n_buildings"] = s.use.map(h.groupby("use").building_id.nunique())
        s.round(4).to_csv(path, index=False, encoding="utf-8-sig")
    return s


def calendar_days(terms) -> pd.DataFrame:
    kr = holidays.KR(years=2026)
    d = pd.DataFrame({"date": pd.date_range("2026-01-01", "2026-10-31")})
    d["month"] = d.date.dt.strftime("%Y-%m")
    d["weekday"] = d.date.dt.day_of_week
    d["is_holiday"] = d.date.dt.date.map(lambda x: x in kr)
    d["weekend"] = (d.weekday >= 5) | d.is_holiday
    d["term"] = "방학"
    for term, s, e in terms:
        d.loc[d.date.between(s, e), "term"] = term
    d["day_type"] = np.where(d.is_holiday, "공휴일", np.where(d.weekday >= 5, "주말", "평일"))
    return d


def _split_days(units: pd.DataFrame, key: str, days: pd.DataFrame, shapes: pd.DataFrame, rng) -> pd.DataFrame:
    """units: [key, month, kwh, shape_use] → key × 날 kwh (월 합계 유지)."""
    hcols = [f"h{i:02d}" for i in range(24)]
    ratio = shapes.assign(r=shapes[hcols].mean(axis=1)).set_index(["use", "weekend"]).r
    x = units.merge(days, on="month")
    w = x.set_index(["shape_use", "weekend"]).index.map(ratio).to_numpy()
    w = w * np.where(~x.weekend & (x.term == "방학"), BREAK_WEEKDAY, 1.0)
    w = w * rng.lognormal(0, DAY_NOISE, len(x))
    x["w"] = w
    x["kwh"] = x.kwh * x.w / x.groupby([key, "month"]).w.transform("sum")
    return x.drop(columns="w")


def _split_hours(daily: pd.DataFrame, key: str, shapes: pd.DataFrame, rng) -> pd.DataFrame:
    """daily: [key, date, kwh, shape_use, weekend] → key × 시간 kwh (일 합계 유지)."""
    hcols = [f"h{i:02d}" for i in range(24)]
    sh = shapes.set_index(["use", "weekend"])[hcols]
    m = sh.loc[pd.MultiIndex.from_arrays([daily.shape_use, daily.weekend])].to_numpy()
    m = m * rng.lognormal(0, HOUR_NOISE, m.shape)
    m = m / m.sum(axis=1, keepdims=True) * daily.kwh.to_numpy()[:, None]
    out = pd.DataFrame(m, columns=range(24))
    out[key], out["date"] = daily[key].to_numpy(), daily.date.to_numpy()
    out = out.melt(id_vars=[key, "date"], var_name="hour", value_name="kwh")
    out["ts"] = out.date + pd.to_timedelta(out.hour.astype(int), unit="h")
    return out[[key, "ts", "kwh"]]


def _flat(units: pd.DataFrame, key: str, col: str, start=None, end=None) -> pd.DataFrame:
    """units의 col 값을 그 달(또는 start~end) 모든 시간에 똑같이 나눈다."""
    rows = []
    for r in units[units[col] > 0].itertuples():
        s = pd.Timestamp(start or f"{r.month}-01")
        e = pd.Timestamp(end) + pd.Timedelta(hours=23) if end else s + pd.offsets.MonthEnd(0) + pd.Timedelta(hours=23)
        ts = pd.date_range(s, e, freq="h")
        rows.append(pd.DataFrame({key: getattr(r, key), "ts": ts, "kwh": getattr(r, col) / len(ts)}))
    return pd.concat(rows, ignore_index=True) if rows else pd.DataFrame(columns=[key, "ts", "kwh"])


def class_slots(src: Path, terms, thesis_weight: float, days: pd.DataFrame) -> pd.DataFrame:
    """IT관 시간표 → 방 × 30분 슬롯 (날짜 포함). 과목 정보는 가중치에만 쓰고 남기지 않는다."""
    tt = pd.read_csv(src / "csv/부산대_IT관_강의실시간표_2026_전체통합.csv", dtype={"강의실코드": str})
    tt["w"] = np.where(tt["과목정보"].str.contains("논문연구", na=False), thesis_weight, 1.0)
    slot = tt.groupby(["학기", "강의실코드", "요일", "시간"]).w.max().reset_index()
    slot["weekday"] = slot["요일"].map(DAY)
    cd = days[~days.is_holiday & days.term.isin([t for t, _, _ in terms])]
    j = cd.merge(slot, left_on=["term", "weekday"], right_on=["학기", "weekday"])
    j["ts"] = j.date + pd.to_timedelta(j["시간"].str[:2].astype(int), unit="h")
    return j.rename(columns={"강의실코드": "room_id"})[["room_id", "month", "date", "ts", "w"]]


def split_time(src: Path, b: pd.DataFrame, bm: pd.DataFrame, rm: pd.DataFrame, terms, thesis_weight: float,
               it_code: str, shapes_path: Path) -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(SEED)
    shapes = bdg2_shapes(shapes_path)
    days = calendar_days(terms)

    # 1) IT관 외 건물: 월 → 날 → 시간, A2 추가분은 기간 내 24시간 균등
    units = bm[bm.building_code != it_code].merge(b[["building_code", "cnu_group"]])
    units["shape_use"] = units.cnu_group.map(GROUP_SHAPE).fillna("College Classroom")
    units["normal"] = units.kwh - units.kwh_extra
    d = _split_days(units[["building_code", "month", "normal", "shape_use"]].rename(columns={"normal": "kwh"}),
                    "building_code", days, shapes, rng)
    h = _split_hours(d, "building_code", shapes, rng)
    ex = units[units.kwh_extra > 0]
    if len(ex):
        h = pd.concat([h, _flat(ex, "building_code", "kwh_extra", *A2_WINDOW)])

    # 2) IT관 방: 고정(균등) + 상시(실험동 모양) + 수업(시간표 슬롯) + A1 추가(그 달 24시간 균등)
    base = rm[["room_id", "month", "kwh_base"]].rename(columns={"kwh_base": "kwh"}).assign(shape_use="College Laboratory")
    rd = _split_days(base, "room_id", days, shapes, rng)
    rh = [_split_hours(rd, "room_id", shapes, rng), _flat(rm, "room_id", "kwh_fixed"), _flat(rm, "room_id", "kwh_extra")]
    sl = class_slots(src, terms, thesis_weight, days).merge(rm[["room_id", "month", "kwh_class"]])
    sl["kwh"] = sl.kwh_class * sl.w / sl.groupby(["room_id", "month"]).w.transform("sum")
    rh.append(sl[["room_id", "ts", "kwh"]])
    rh = pd.concat(rh).groupby(["room_id", "ts"], as_index=False).kwh.sum()
    grid = pd.MultiIndex.from_product([rm.room_id.unique(), pd.date_range("2026-01-01", "2026-10-31 23:00", freq="h")],
                                      names=["room_id", "ts"])
    rh = rh.set_index(["room_id", "ts"]).reindex(grid, fill_value=0.0).reset_index()

    # IT관 건물 시간 값 = 방 합계
    it_h = rh.groupby("ts", as_index=False).kwh.sum().assign(building_code=it_code)
    h = pd.concat([h, it_h]).groupby(["building_code", "ts"], as_index=False).kwh.sum()

    # 일 단위 = 시간 합계
    dinfo = days.set_index("date")[["day_type", "term"]]
    ch = class_slots(src, terms, thesis_weight, days).assign(hours=lambda x: x.w * 0.5)
    ch = ch.groupby(["room_id", "date"]).hours.sum()

    def daily(df, key):
        out = df.assign(date=df.ts.dt.normalize()).groupby([key, "date"], as_index=False).kwh.sum()
        return out.join(dinfo, on="date")

    pd_ = daily(h, "building_code")
    rd_ = daily(rh, "room_id")
    rd_["class_hours"] = rd_.set_index(["room_id", "date"]).index.map(ch).fillna(0.0).to_numpy()
    for df in (h, rh):
        df["kwh"] = df.kwh.round(3)
    for df in (pd_, rd_):
        df["kwh"] = df.kwh.round(2)
        df["date"] = df.date.dt.date
    return {"pnu_daily": pd_, "pnu_hourly": h[["building_code", "ts", "kwh"]],
            "it_room_daily": rd_[["room_id", "date", "kwh", "class_hours", "day_type", "term"]],
            "it_room_hourly": rh[["room_id", "ts", "kwh"]]}


def validate_time(bm: pd.DataFrame, rm: pd.DataFrame, t: dict[str, pd.DataFrame], it_code: str) -> dict:
    h, rh = t["pnu_hourly"], t["it_room_hourly"]
    assert (h.kwh >= 0).all() and (rh.kwh >= 0).all(), "음수 사용량 (시간)"
    n_hours = 304 * 24
    assert len(h) == bm.building_code.nunique() * n_hours and len(rh) == rm.room_id.nunique() * n_hours, "시간 행 수"
    mon = h.assign(month=h.ts.dt.strftime("%Y-%m")).groupby(["building_code", "month"]).kwh.sum()
    d1 = (mon - bm.set_index(["building_code", "month"]).kwh).abs().max()
    rmon = rh.assign(month=rh.ts.dt.strftime("%Y-%m")).groupby(["room_id", "month"]).kwh.sum()
    d2 = (rmon - rm.set_index(["room_id", "month"]).kwh).abs().max()
    it = h[h.building_code == it_code].set_index("ts").kwh
    d3 = (rh.groupby("ts").kwh.sum() - it).abs().max()
    assert d1 < 2 and d2 < 2 and d3 < 0.1, f"합계 불일치 건물 {d1:.2f} 방 {d2:.2f} IT관 {d3:.3f}"
    return {"hourly_vs_monthly_max_diff_kwh": round(float(d1), 2), "room_hourly_vs_monthly_max_diff_kwh": round(float(d2), 2),
            "it_room_hourly_sum_vs_building_max_diff_kwh": round(float(d3), 3),
            "rows": {k: len(v) for k, v in t.items()}}
