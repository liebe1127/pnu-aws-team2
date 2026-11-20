"""부산대 월별 가상 데이터 → 일·시간 단위 (build_pnu.py가 부른다, spec design.md 3.4).

월 합계는 그대로 두고, 날·시간 모양은 BDG2 실제 건물의 실제 하루 기록을 가져온다 (무작위 값 없음).
1) 부산과 기후가 비슷한 BDG2 사이트: 1~10월 월평균 기온 차이(RMSE)가 CLIMATE_RMSE_MAX ℃ 이하
2) 부산대 건물마다 같은 종류(실험·강의·학생회관)이고 면적이 가까운 BDG2 대학 건물 1개를 짝짓는다
3) 2026년 하루마다 그 건물의 실제 하루를 붙인다: 같은 요일 종류·학기/방학 상태 중 그날 부산 기온과 BDG2 그날 기온이
   가장 가까운 날 (계절이 너무 멀면 감점). 공휴일 = 일요일 기록. 부산 기온 = <src>/csv/부산대_장전_2026_시간별기온.csv
4) 그 달 합계가 월 값과 같도록 배율만 맞춘다
IT관 방: 상시 몫은 IT관 짝 건물의 실제 시간 모양, 수업 몫은 실제 시간표 30분 슬롯, 서버실 고정 몫은 균등.
심은 이상: A1은 8월 내내 24시간 켜짐, A2는 5월 중 12일 동안 24시간 추가 가동.
"""
from __future__ import annotations

from pathlib import Path

import holidays
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
BDG2 = ROOT / "data"
CLIMATE_RMSE_MAX = 5.0  # ℃
# BDG2 용도 → 종류. K-12·기타 용도는 쓰지 않는다
KIND_USES = {"lab": ["College Laboratory", "Research"],
             "class": ["College Classroom", "Classroom", "Academic", "Other - Education"],
             "student": ["Student Union", "Student Center"]}
LAB_GROUPS = {"공대", "자연대", "약대", "생활과학대학", "공동실험관"}
STUDENT_NAMES = ("학생회관", "문창회관")
MIN_OK_DAYS = 0.9  # 짝 후보: 2016~2017 중 24시간 다 있고 이상값 없는 날이 90% 이상
REUSE_PENALTY = 0.5  # 같은 BDG2 건물을 또 쓰면 점수에 더함 (되도록 다른 건물)
# 날 고르기 점수 (℃ 단위): |기온 차| + 날짜 차/15일 + 학기·방학 다르면 4 + 다른 해면 0.2. 요일 종류는 반드시 같게
DOY_PER_C, BREAK_MISMATCH_C, OTHER_YEAR_C = 15.0, 4.0, 0.2
A2_WINDOW = ("2026-05-11", "2026-05-22")  # 제2공학관 추가 가동 기간 — 가정
DAY = {"월": 0, "화": 1, "수": 2, "목": 3, "금": 4, "토": 5}


def calendar_days(terms) -> pd.DataFrame:
    kr = holidays.KR(years=2026)
    d = pd.DataFrame({"date": pd.date_range("2026-01-01", "2026-10-31")})
    d["month"] = d.date.dt.strftime("%Y-%m")
    d["weekday"] = d.date.dt.day_of_week
    d["is_holiday"] = d.date.dt.date.map(lambda x: x in kr)
    d["term"] = "방학"
    for term, s, e in terms:
        d.loc[d.date.between(s, e), "term"] = term
    d["day_type"] = np.where(d.is_holiday, "공휴일", np.where(d.weekday >= 5, "주말", "평일"))
    return d


def busan_weather(src: Path) -> pd.Series:
    """부산대 장전 2026 시간별 기온 (ERA5 시간값을 기상청 부울경 월평균에 맞춘 것)."""
    w = pd.read_csv(src / "csv/부산대_장전_2026_시간별기온.csv")
    return pd.Series(w.air_temp_c.values, index=pd.to_datetime(w.ts), name="air_temp")


def busan_rmse(src: Path) -> pd.Series:
    """BDG2 사이트별 1~10월 월평균 기온과 부산(부울경 2026) 월평균의 차이(RMSE, ℃)."""
    c = pd.read_csv(src / "csv/부산_2026년_1-10월_기후특성_요약.csv", dtype=str)
    busan = pd.Series(c["부울경_평균기온_C"].astype(float).values, index=c["월"].str[5:].astype(int))
    d = pd.read_parquet(BDG2 / "energy_daily.parquet", columns=["building_id", "meter", "date", "avg_temp"],
                        filters=[("meter", "==", "electricity")])
    d = d.merge(pd.read_parquet(BDG2 / "buildings.parquet", columns=["building_id", "site_id"]))
    clim = d.groupby(["site_id", pd.to_datetime(d.date).dt.month]).avg_temp.mean().unstack()[busan.index]
    return ((clim - busan) ** 2).mean(axis=1).pow(0.5).round(2)


def kind_of(r) -> str:
    if any(k in r["name"] for k in STUDENT_NAMES):  # r.name은 행 번호라 ["name"]
        return "student"
    return "lab" if r["cnu_group"] in LAB_GROUPS else "class"


def pick_templates(b: pd.DataFrame, rmse: pd.Series) -> tuple[pd.DataFrame, pd.DataFrame]:
    """부산대 건물 → BDG2 짝 건물. 반환: 짝 표, 후보 건물의 일별 유효 기록."""
    cand = pd.read_parquet(BDG2 / "buildings.parquet", columns=["building_id", "site_id", "use", "sqm"])
    sites = rmse[rmse <= CLIMATE_RMSE_MAX].index
    cand = cand[cand.site_id.isin(sites) & cand.use.isin(sum(KIND_USES.values(), []))]
    h = pd.read_parquet(BDG2 / "energy_hourly.parquet", columns=["building_id", "ts", "meter", "value", "is_outlier"],
                        filters=[("meter", "==", "electricity"), ("building_id", "in", cand.building_id.tolist())])
    h["day"], h["hour"] = h.ts.dt.normalize(), h.ts.dt.hour
    g = h.groupby(["building_id", "day"]).agg(n=("value", "size"), bad=("is_outlier", "sum"), s=("value", "sum"))
    good = g[(g.n == 24) & (g.bad == 0) & (g.s > 0)].index
    ok = pd.Series(1, index=good).groupby(level=0).size() / g.groupby(level=0).size()
    cand = cand[cand.building_id.map(ok).fillna(0) >= MIN_OK_DAYS].copy()
    cand["climate_rmse"] = cand.site_id.map(rmse)
    cand["kind"] = cand.use.map({u: k for k, us in KIND_USES.items() for u in us})

    used: dict[str, int] = {}
    rows = []
    for r in b.assign(kind=b.apply(kind_of, axis=1)).sort_values("sqm", ascending=False).itertuples():
        c = cand[cand.kind == r.kind]
        score = (np.log(c.sqm / r.sqm).abs() + 0.1 * c.climate_rmse
                 + REUSE_PENALTY * c.building_id.map(used).fillna(0))
        t = c.loc[score.idxmin()]
        rows.append({"building_code": r.building_code, "name": r.name, "kind": r.kind, "sqm": r.sqm,
                     "bdg2_building": t.building_id, "bdg2_site": t.site_id, "bdg2_use": t.use,
                     "bdg2_sqm": t.sqm, "climate_rmse": t.climate_rmse, "reuse": used.get(t.building_id, 0)})
        used[t.building_id] = used.get(t.building_id, 0) + 1
    tm = pd.DataFrame(rows)
    hv = h[h.building_id.isin(tm.bdg2_building) & h.set_index(["building_id", "day"]).index.isin(good)]
    prof = hv.pivot_table(index=["building_id", "day"], columns="hour", values="value")
    t = pd.read_parquet(BDG2 / "energy_daily.parquet", columns=["building_id", "meter", "date", "avg_temp"],
                        filters=[("meter", "==", "electricity"), ("building_id", "in", tm.bdg2_building.unique().tolist())])
    prof["avg_temp"] = t.set_index(["building_id", pd.to_datetime(t.date)]).avg_temp.reindex(prof.index).to_numpy()
    prof = prof.dropna(subset=["avg_temp"])
    return tm, prof


def map_days(days: pd.DataFrame, bid: str, prof: pd.DataFrame, reuse: int) -> pd.DataFrame:
    """2026년 하루마다 BDG2 건물 bid의 실제 하루 하나: 같은 요일 종류, 그날 기온이 가장 가깝고 계절·학기 상태가 맞는 날.
    같은 BDG2 건물을 두 번째로 쓰는 부산대 건물은 다른 해(2016 ↔ 2017)를 먼저 고른다."""
    cd = pd.DataFrame({"day": prof.loc[bid].index, "temp": prof.loc[bid].avg_temp.to_numpy()})
    us = holidays.US(years=[2016, 2017])
    md = cd.day.dt.strftime("%m-%d")
    cd["brk"] = ((md >= "05-15") & (md <= "08-20")) | (md >= "12-16") | (md <= "01-15")  # build.py와 같은 BDG2 방학 정의
    cd["dowc"] = np.where(cd.day.dt.date.map(lambda x: x in us), 6, cd.day.dt.day_of_week)
    cd["doy"] = cd.day.dt.day_of_year
    pref_year = 2017 if reuse % 2 == 0 else 2016
    k = days.assign(dowc=np.where(days.is_holiday, 6, days.weekday), brk=days.term == "방학",
                    doy=days.date.dt.day_of_year)
    doy = np.abs(k.doy.to_numpy()[:, None] - cd.doy.to_numpy()[None, :])
    doy = np.minimum(doy, 365 - doy)
    dd = np.abs(k.temp.to_numpy()[:, None] - cd.temp.to_numpy()[None, :]) + doy / DOY_PER_C
    dd += 1000 * (k.dowc.to_numpy()[:, None] != cd.dowc.to_numpy()[None, :])  # 요일 종류는 꼭 맞춘다
    dd += BREAK_MISMATCH_C * (k.brk.to_numpy()[:, None] != cd.brk.to_numpy()[None, :])
    dd += OTHER_YEAR_C * (cd.day.dt.year.to_numpy()[None, :] != pref_year)
    pick = []
    for row in dd:  # 같은 BDG2 하루를 두 번 쓰지 않는다 (똑같은 날이 반복되면 티가 난다)
        row = row.copy()
        row[pick] = np.inf
        pick.append(int(row.argmin()))
    return pd.DataFrame({"date": k.date.to_numpy(), "busan_temp": k.temp.round(1).to_numpy(),
                         "bdg2_date": cd.day.to_numpy()[pick], "bdg2_temp": cd.temp.round(1).to_numpy()[pick]})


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
               it_code: str) -> tuple[dict[str, pd.DataFrame], pd.DataFrame]:
    days = calendar_days(terms)
    wx = busan_weather(src)
    days["temp"] = wx.groupby(wx.index.normalize()).mean().reindex(days.date).to_numpy()
    rmse = busan_rmse(src)
    tm, prof = pick_templates(b, rmse)
    hours = pd.date_range("2026-01-01", "2026-10-31 23:00", freq="h")

    # 1) 건물: 실제 하루 기록을 이어 붙여 시간 모양 → 월 합계(심은 추가분 제외)에 맞춰 배율
    shape, day_rows = {}, []
    for r in tm.itertuples():
        mp = map_days(days, r.bdg2_building, prof, r.reuse)
        v = prof.loc[r.bdg2_building].loc[mp.bdg2_date, list(range(24))].to_numpy().ravel()
        shape[r.building_code] = pd.Series(v, index=hours)
        day_rows.append(mp.assign(building_code=r.building_code, bdg2_building=r.bdg2_building))
    sh = pd.DataFrame(shape)
    month = hours.strftime("%Y-%m")
    norm = sh / sh.groupby(month).transform("sum")  # 그 달 합 = 1
    target = bm.assign(normal=bm.kwh - bm.kwh_extra).pivot(index="month", columns="building_code", values="normal")
    h = norm * target.loc[month].set_axis(hours)
    h = h.rename_axis("ts").reset_index().melt(id_vars="ts", var_name="building_code", value_name="kwh")
    ex = bm[(bm.kwh_extra > 0) & (bm.building_code != it_code)]
    if len(ex):
        h = pd.concat([h, _flat(ex, "building_code", "kwh_extra", *A2_WINDOW)])

    # 2) IT관 방: 상시 몫 = IT관 짝 건물 시간 모양, 수업 몫 = 시간표 슬롯, 고정·A1 = 균등
    p = norm[it_code].rename("p").rename_axis("ts").reset_index().assign(month=month)
    base = rm[["room_id", "month", "kwh_base"]].merge(p, on="month")
    rh = [base.assign(kwh=base.kwh_base * base.p)[["room_id", "ts", "kwh"]],
          _flat(rm, "room_id", "kwh_fixed"), _flat(rm, "room_id", "kwh_extra")]
    sl = class_slots(src, terms, thesis_weight, days).merge(rm[["room_id", "month", "kwh_class"]])
    sl["kwh"] = sl.kwh_class * sl.w / sl.groupby(["room_id", "month"]).w.transform("sum")
    rh.append(sl[["room_id", "ts", "kwh"]])
    rh = pd.concat(rh).groupby(["room_id", "ts"], as_index=False).kwh.sum()
    grid = pd.MultiIndex.from_product([rm.room_id.unique(), hours], names=["room_id", "ts"])
    rh = rh.set_index(["room_id", "ts"]).reindex(grid, fill_value=0.0).reset_index()

    # IT관 건물 시간 값 = 방 합계
    h = h[h.building_code != it_code]
    it_h = rh.groupby("ts", as_index=False).kwh.sum().assign(building_code=it_code)
    h = pd.concat([h, it_h]).groupby(["building_code", "ts"], as_index=False).kwh.sum()

    # 일 단위 = 시간 합계
    dinfo = days.set_index("date")[["day_type", "term", "temp"]].rename(columns={"temp": "avg_temp"})
    dinfo["avg_temp"] = dinfo.avg_temp.round(1)
    h["air_temp"] = h.ts.map(wx)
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
    tables = {"pnu_daily": pd_, "pnu_hourly": h[["building_code", "ts", "kwh", "air_temp"]],
              "it_room_daily": rd_[["room_id", "date", "kwh", "class_hours", "day_type", "term", "avg_temp"]],
              "it_room_hourly": rh[["room_id", "ts", "kwh"]]}
    tm["site_climate_rmse_c"] = tm.bdg2_site.map(rmse)
    return tables, tm, pd.concat(day_rows, ignore_index=True)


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
