"""BDG2 → 가상 캠퍼스(Bull site, Education) 분석 테이블 생성.

입력: data_prep/raw/{metadata,electricity,steam,chilledwater,weather}.csv (BDG2 원본)
출력: data/*.parquet + data/meta.json

표준 형식(long): building_id, ts, meter, value — 다른 데이터(예: 부산대)는 이 형식으로 바꾸는 변환기만 추가하면 된다.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
import pandas as pd
from pandas.tseries.holiday import USFederalHolidayCalendar
from sklearn.cluster import KMeans
from sklearn.linear_model import HuberRegressor
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data_prep" / "raw"
OUT = ROOT / "data"
SITE = "Bull"
USE = "Education"
METERS = ["electricity", "steam", "chilledwater"]
BASE_TEMP_C = 18.0
SPIKE_FACTOR = 8.0  # 건물·미터별 99백분위의 8배 초과 = 급등 이상값
ZERO_RUN_H = 24  # 전기 0이 24시간 이상 연속 = 계량 고장


# ---------- 1. 원본 읽기 → 표준 long 형식 ----------
def load_buildings() -> pd.DataFrame:
    m = pd.read_csv(RAW / "metadata.csv")
    b = m[(m.site_id == SITE) & (m.primaryspaceusage == USE)].copy()
    b["name"] = b.building_id.str.split("_").str[-1]
    return b[["building_id", "name", "sub_primaryspaceusage", "sqm"]].rename(
        columns={"sub_primaryspaceusage": "use"}
    )


def bdg2_to_long(buildings: pd.DataFrame) -> pd.DataFrame:
    """BDG2 wide CSV(행=시간, 열=건물) → long(building_id, ts, meter, value)."""
    ids = set(buildings.building_id)
    parts = []
    for meter in METERS:
        cols = pd.read_csv(RAW / f"{meter}.csv", nrows=0).columns
        use = ["timestamp"] + [c for c in cols if c in ids]
        w = pd.read_csv(RAW / f"{meter}.csv", usecols=use, parse_dates=["timestamp"])
        long = w.melt(id_vars="timestamp", var_name="building_id", value_name="value")
        long["meter"] = meter
        parts.append(long.rename(columns={"timestamp": "ts"}))
    return pd.concat(parts, ignore_index=True)


def load_weather() -> pd.DataFrame:
    w = pd.read_csv(RAW / "weather.csv", parse_dates=["timestamp"])
    w = w[w.site_id == SITE][["timestamp", "airTemperature"]].rename(
        columns={"timestamp": "ts", "airTemperature": "air_temp"}
    )
    full = pd.DataFrame({"ts": pd.date_range("2016-01-01", "2017-12-31 23:00", freq="h")})
    w = full.merge(w.drop_duplicates("ts"), on="ts", how="left")
    w["air_temp"] = w.air_temp.interpolate(limit_direction="both")
    return w


# ---------- 2. 정리: 결측 보간 · 이상값 표시 ----------
def clean(long: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    long = long.sort_values(["building_id", "meter", "ts"]).reset_index(drop=True)
    g = long.groupby(["building_id", "meter"], sort=False)
    raw_missing = int(long.value.isna().sum())

    # 짧은 결측(≤3시간)만 선형 보간
    long["value"] = g.value.transform(lambda s: s.interpolate(limit=3, limit_area="inside"))
    filled = raw_missing - int(long.value.isna().sum())

    q99 = g.value.transform(lambda s: s.quantile(0.99))
    spike = long.value > q99 * SPIKE_FACTOR

    is_zero = (long.value == 0) & (long.meter == "electricity")
    run_id = (is_zero != is_zero.shift()).cumsum()
    run_len = is_zero.groupby(run_id).transform("size")
    zero_run = is_zero & (run_len >= ZERO_RUN_H)

    long["is_outlier"] = spike | zero_run | (long.value < 0)
    # 미터가 아예 없는 건물(전부 NaN) 행 제거
    has = g.value.transform(lambda s: s.notna().any())
    long = long[has].reset_index(drop=True)
    quality = {
        "missing_raw": raw_missing,
        "missing_filled": int(filled),
        "outliers_spike": int(spike.sum()),
        "outliers_zero_run": int(zero_run.sum()),
    }
    return long, quality


# ---------- 3. 일 단위 집계 + 달력 ----------
def calendar(dates: pd.Series) -> pd.DataFrame:
    hol = set(USFederalHolidayCalendar().holidays("2016-01-01", "2017-12-31").date)
    d = pd.DataFrame({"date": pd.to_datetime(dates.unique())})
    md = d.date.dt.strftime("%m-%d")
    winter_break = (md >= "12-23") | (md <= "01-02")
    d["is_weekend"] = d.date.dt.day_of_week >= 5
    d["is_holiday"] = d.date.dt.date.isin(hol) | winter_break
    # 학기 외 기간(방학): 여름 05-15~08-20, 겨울 12-16~01-15 — 교육 건물은 기온보다 학사일정 영향이 크다
    d["is_break"] = ((md >= "05-15") & (md <= "08-20")) | (md >= "12-16") | (md <= "01-15")
    return d


def daily(long: pd.DataFrame, weather: pd.DataFrame) -> pd.DataFrame:
    x = long.copy()
    x["date"] = x.ts.dt.normalize()
    x.loc[x.is_outlier, "value"] = np.nan
    agg = x.groupby(["building_id", "meter", "date"]).value.agg(kwh="sum", n="count").reset_index()
    agg.loc[agg.n < 20, "kwh"] = np.nan  # 하루 20시간 미만 측정이면 결측
    agg = agg.drop(columns="n")
    wd = weather.assign(date=weather.ts.dt.normalize()).groupby("date").air_temp.mean().rename("avg_temp")
    agg = agg.merge(wd.reset_index(), on="date", how="left")
    agg["hdd"] = (BASE_TEMP_C - agg.avg_temp).clip(lower=0)
    agg["cdd"] = (agg.avg_temp - BASE_TEMP_C).clip(lower=0)
    agg = agg.merge(calendar(agg.date), on="date", how="left")
    return agg


# ---------- 4. 기대 사용량 모델 (난방도·냉방도·주말·휴일) ----------
FEATS = ["hdd", "cdd", "is_weekend", "is_holiday", "is_break"]


def fit_expected(d: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    rows, coefs = [], []
    for (bid, meter), g in d.groupby(["building_id", "meter"]):
        g = g.copy()
        ok = g.kwh.notna()
        if ok.sum() < 200 or g.loc[ok, "kwh"].sum() <= 0:
            continue
        X = g[FEATS].astype(float).values
        model = HuberRegressor(max_iter=500).fit(X[ok], g.loc[ok, "kwh"].values)
        g["expected_kwh"] = np.clip(model.predict(X), 0, None)
        g["residual"] = g.kwh - g.expected_kwh
        r = g.loc[ok, "residual"]
        scale = 1.4826 * np.median(np.abs(r - np.median(r))) or r.std() or 1.0
        g["residual_z"] = g.residual / scale
        # 원인 분해용: 기온 기여분 = 기온 항만의 예측
        g["temp_part"] = model.coef_[0] * g.hdd + model.coef_[1] * g.cdd
        rows.append(g)
        coefs.append(
            {"building_id": bid, "meter": meter, "intercept": model.intercept_,
             "coef_hdd": model.coef_[0], "coef_cdd": model.coef_[1],
             "coef_weekend": model.coef_[2], "coef_holiday": model.coef_[3], "coef_break": model.coef_[4],
             "resid_scale": scale}
        )
    return pd.concat(rows, ignore_index=True), pd.DataFrame(coefs)


# ---------- 5. 건물 프로필 + 패턴 묶음 ----------
def profiles(long: pd.DataFrame, d: pd.DataFrame, coefs: pd.DataFrame, b: pd.DataFrame) -> pd.DataFrame:
    e = long[(long.meter == "electricity") & ~long.is_outlier & long.value.notna()].copy()
    e["hour"] = e.ts.dt.hour
    e["dow"] = e.ts.dt.day_of_week
    cal = calendar(e.ts.dt.normalize())
    e = e.merge(cal, left_on=e.ts.dt.normalize(), right_on="date", how="left")
    wk = e[~e.is_weekend & ~e.is_holiday]
    prof = wk.groupby(["building_id", "hour"]).value.mean().unstack()
    prof = prof.div(prof.mean(axis=1), axis=0)  # 평균 1로 정규화한 24시간 모양
    prof.columns = [f"h{h:02d}" for h in prof.columns]

    wkday = wk.groupby("building_id").value.mean()
    wkend = e[e.is_weekend].groupby("building_id").value.mean()
    feat = pd.DataFrame({
        "weekend_ratio": wkend / wkday,
        "night_ratio": prof[[f"h{h:02d}" for h in range(0, 5)]].mean(axis=1)
        / prof[[f"h{h:02d}" for h in range(10, 16)]].mean(axis=1),
    })
    ce = coefs[coefs.meter == "electricity"].set_index("building_id")
    mean_daily = d[d.meter == "electricity"].groupby("building_id").kwh.mean()
    feat["cool_sens"] = ce.coef_cdd / mean_daily  # 냉방도 1℃당 일사용량 증가 비율
    feat["heat_sens"] = ce.coef_hdd / mean_daily
    feat = feat.join(prof).dropna()

    cols = ["weekend_ratio", "night_ratio", "cool_sens", "heat_sens"] + list(prof.columns)
    Xs = StandardScaler().fit_transform(feat[cols])
    Xs[:, :4] *= 2.0  # 해석 가능한 요약 특징에 가중
    km = KMeans(n_clusters=4, n_init=20, random_state=7).fit(Xs)
    feat["cluster_id"] = km.labels_
    feat["cluster"] = name_clusters(feat)

    out = b.set_index("building_id").join(feat[["weekend_ratio", "night_ratio", "cool_sens", "heat_sens", "cluster_id", "cluster"]], how="inner")
    annual = d[(d.meter == "electricity") & (d.date.dt.year == 2017)].groupby("building_id").kwh.sum()
    out["elec_kwh_2017"] = annual
    out["kwh_per_sqm_2017"] = annual / out.sqm
    out["base_load_kw"] = e[e.hour.between(0, 4) & ~e.is_weekend].groupby("building_id").value.median()
    return out.reset_index(), prof.reset_index()


def name_clusters(feat: pd.DataFrame) -> pd.Series:
    c = feat.groupby("cluster_id")[["weekend_ratio", "night_ratio", "cool_sens"]].mean()
    names: dict[int, str] = {}
    left = list(c.index)
    k = c.night_ratio.idxmax(); names[k] = "24시간 가동형"; left.remove(k)
    k = (c.loc[left, "weekend_ratio"] + c.loc[left, "night_ratio"]).idxmin(); names[k] = "주간 강의형"; left.remove(k)
    k = c.loc[left, "cool_sens"].idxmax(); names[k] = "냉방 민감형"; left.remove(k)
    for k in left:
        names[k] = "주말 사용형"
    return feat.cluster_id.map(names)


def pin_layout(ids: list[str]) -> dict[str, tuple[float, float]]:
    """좌표가 site 하나뿐이라 가상 배치(결정적). 발표에서 가상 배치라고 밝힌다."""
    n = len(ids)
    cols = int(np.ceil(np.sqrt(n * 1.6)))
    pos = {}
    for i, bid in enumerate(sorted(ids)):
        h = int(hashlib.md5(bid.encode()).hexdigest()[:4], 16) / 0xFFFF
        r, c = divmod(i, cols)
        pos[bid] = (round(6 + c * (88 / max(cols - 1, 1)) + (h - 0.5) * 4, 1),
                    round(8 + r * (84 / max((n - 1) // cols, 1)) + (h - 0.5) * 4, 1))
    return pos


def pick_today(model: pd.DataFrame) -> str:
    """'지난주'에 이상이 뚜렷하도록 기준일 선택: 2017-09~12 학기 중 주(휴일 없는 주)."""
    e = model[(model.meter == "electricity") & (model.date >= "2017-09-04") & (model.date <= "2017-12-17")]
    e = e.assign(week=e.date - pd.to_timedelta(e.date.dt.day_of_week, unit="D"))
    hol_weeks = set(e[e.is_holiday & ~e.is_weekend].week)
    s = e[~e.week.isin(hol_weeks)].groupby("week").residual_z.apply(lambda z: (z > 3).sum())
    best = s.idxmax()  # 해당 주 월요일
    today = best + pd.Timedelta(days=7)  # 다음 주 월요일 = 오늘 → '지난주' = 이상이 가장 많은 주
    return today.strftime("%Y-%m-%d")


def main() -> None:
    OUT.mkdir(exist_ok=True)
    b = load_buildings()
    long = bdg2_to_long(b)
    weather = load_weather()
    long, quality = clean(long)
    long = long.merge(weather, on="ts", how="left")
    d = daily(long, weather)
    model, coefs = fit_expected(d)
    prof, shape = profiles(long, d, coefs, b)
    pos = pin_layout(prof.building_id.tolist())
    prof["x_pct"] = prof.building_id.map(lambda i: pos[i][0])
    prof["y_pct"] = prof.building_id.map(lambda i: pos[i][1])
    keep = set(prof.building_id)
    long = long[long.building_id.isin(keep)]
    model = model[model.building_id.isin(keep)]

    long[["building_id", "ts", "meter", "value", "is_outlier", "air_temp"]].to_parquet(OUT / "energy_hourly.parquet", index=False)
    model.to_parquet(OUT / "energy_daily.parquet", index=False)
    coefs[coefs.building_id.isin(keep)].to_parquet(OUT / "model_coefs.parquet", index=False)
    prof.to_parquet(OUT / "buildings.parquet", index=False)
    shape[shape.building_id.isin(keep)].to_parquet(OUT / "load_shape.parquet", index=False)

    today = pick_today(model)
    meta = {
        "today": today, "site": SITE, "period": ["2016-01-01", "2017-12-31"], "meters": METERS,
        "unit_note": "BDG2 원본 단위(kWh, 증기·냉수는 열량 환산값으로 가정)",
        "data_quality": {"rows": int(len(long)), "buildings": int(len(keep)), **quality},
        "clusters": prof.cluster.value_counts().to_dict(),
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
