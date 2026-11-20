"""BDG2 → 교육 건물 분석 테이블 생성 (Education 전체, site 15개).

입력: BDG2 저장소의 data 폴더 (metadata/metadata.csv, meters/cleaned/<meter>_cleaned.csv, weather/weather.csv)
    python data_prep/build.py --bdg2 ../building-data-genome-project-2/data
    (--bdg2 없으면 data_prep/raw/{metadata,<meter>,weather}.csv 를 읽는다)
출력: data/*.parquet + data/meta.json

표준 형식(long): building_id, ts, meter, value — 다른 데이터(예: 부산대)는 이 형식으로 바꾸는 변환기만 추가하면 된다.
ts는 각 site의 현지 시각. 날씨·공휴일은 site별로 붙인다.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import holidays
import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.linear_model import HuberRegressor
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data_prep" / "raw"
OUT = ROOT / "data"
USE = "Education"
# water·irrigation은 단위가 kWh가 아니고 solar는 발전량이라 뺀다
METERS = ["electricity", "steam", "chilledwater", "hotwater", "gas"]
BASE_TEMP_C = 18.0
SPIKE_FACTOR = 8.0  # 건물·미터별 99백분위의 8배 초과 = 급등 이상값
ZERO_RUN_H = 24  # 전기 0(또는 0 근처)이 24시간 이상 연속 = 계량 고장
# BDG2 cleaned는 0을 지워 두었지만, 0.001 kWh처럼 0에 가까운 값만 찍히는 멈춘 계량기가 남아 있다 (Lamb site 등).
# 건물 평소 전기(양수 중앙값)의 2% 미만을 '0 근처'로 본다
NEAR_ZERO_SHARE = 0.02
# 시간당 1 kWh/m² 초과는 실제 kWh일 수 없다 (실험실도 연 1,000 kWh/m² 안팎).
# 이런 값이 절반 넘는 건물×미터는 단위가 다르다고 보고 통째로 뺀다 (Eagle site 냉수·온수 등)
MAX_KWH_PER_SQM_H = 1.0
BAD_UNIT_SHARE = 0.5
TZ_COUNTRY = {"Europe/London": "GB", "Europe/Dublin": "IE"}  # 나머지(US/*)는 US


# ---------- 1. 원본 읽기 → 표준 long 형식 ----------
def src_path(kind: str, bdg2: Path | None) -> Path:
    if bdg2 is None:
        return RAW / f"{kind}.csv"
    if kind in ("metadata", "weather"):
        return bdg2 / kind / f"{kind}.csv"
    return bdg2 / "meters" / "cleaned" / f"{kind}_cleaned.csv"


def load_buildings(bdg2: Path | None) -> pd.DataFrame:
    m = pd.read_csv(src_path("metadata", bdg2))
    b = m[m.primaryspaceusage == USE].copy()
    b["name"] = b.building_id.str.split("_").str[-1]  # 617개 안에서 겹치지 않는다
    return b[["building_id", "name", "site_id", "timezone", "sub_primaryspaceusage", "sqm"]].rename(
        columns={"sub_primaryspaceusage": "use"}
    )


def bdg2_to_long(buildings: pd.DataFrame, bdg2: Path | None) -> pd.DataFrame:
    """BDG2 wide CSV(행=시간, 열=건물) → long(building_id, ts, meter, value)."""
    ids = set(buildings.building_id)
    parts = []
    for meter in METERS:
        f = src_path(meter, bdg2)
        cols = pd.read_csv(f, nrows=0).columns
        use = ["timestamp"] + [c for c in cols if c in ids]
        w = pd.read_csv(f, usecols=use, parse_dates=["timestamp"])
        long = w.melt(id_vars="timestamp", var_name="building_id", value_name="value")
        long["meter"] = meter
        parts.append(long.rename(columns={"timestamp": "ts"}))
    long = pd.concat(parts, ignore_index=True)
    return long.merge(buildings[["building_id", "site_id"]], on="building_id")


def load_weather(sites, bdg2: Path | None) -> pd.DataFrame:
    w = pd.read_csv(src_path("weather", bdg2), parse_dates=["timestamp"])
    hours = pd.date_range("2016-01-01", "2017-12-31 23:00", freq="h")
    parts = []
    for site in sites:
        s = w[w.site_id == site].drop_duplicates("timestamp").set_index("timestamp").airTemperature
        s = s.reindex(hours).interpolate(limit_direction="both")
        parts.append(pd.DataFrame({"site_id": site, "ts": hours, "air_temp": s.values}))
    return pd.concat(parts, ignore_index=True)


# ---------- 2. 정리: 결측 보간 · 이상값 표시 · 단위 오류 제외 ----------
def clean(long: pd.DataFrame, buildings: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    long = long.sort_values(["building_id", "meter", "ts"]).reset_index(drop=True)
    # 미터가 아예 없는 건물(전부 NaN) 행 제거
    has = long.groupby(["building_id", "meter"], sort=False).value.transform(lambda s: s.notna().any())
    long = long[has].reset_index(drop=True)
    g = long.groupby(["building_id", "meter"], sort=False)
    raw_missing = int(long.value.isna().sum())

    # 짧은 결측(≤3시간)만 선형 보간
    long["value"] = g.value.transform(lambda s: s.interpolate(limit=3, limit_area="inside"))
    filled = raw_missing - int(long.value.isna().sum())

    sqm = long.building_id.map(buildings.set_index("building_id").sqm)
    over = long.value / sqm > MAX_KWH_PER_SQM_H
    bad_share = over.groupby([long.building_id, long.meter]).mean()
    bad = bad_share[bad_share > BAD_UNIT_SHARE].index
    bad_unit = pd.MultiIndex.from_frame(long[["building_id", "meter"]]).isin(bad)
    dropped = bad.to_frame(index=False).groupby("meter").size().to_dict()
    long, over = long[~bad_unit].reset_index(drop=True), over[~bad_unit].reset_index(drop=True)
    g = long.groupby(["building_id", "meter"], sort=False)

    q99 = g.value.transform(lambda s: s.quantile(0.99))
    spike = (long.value > q99 * SPIKE_FACTOR) | over

    typical = g.value.transform(lambda s: s[s > 0].median())
    is_zero = (long.value < typical * NEAR_ZERO_SHARE) & (long.meter == "electricity")
    new_series = (long.building_id != long.building_id.shift()) | (long.meter != long.meter.shift())
    run_id = ((is_zero != is_zero.shift()) | new_series).cumsum()
    run_len = is_zero.groupby(run_id).transform("size")
    zero_run = is_zero & (run_len >= ZERO_RUN_H)

    long["is_outlier"] = spike | zero_run | (long.value < 0)
    quality = {
        "missing_raw": raw_missing,
        "missing_filled": int(filled),
        "outliers_spike": int(spike.sum()),
        "outliers_zero_run": int(zero_run.sum()),
        "dropped_bad_unit": {k: int(v) for k, v in dropped.items()},
    }
    return long, quality


# ---------- 3. 일 단위 집계 + 달력 ----------
def calendar(buildings: pd.DataFrame) -> pd.DataFrame:
    """site × 날짜 달력. 공휴일은 site 나라 기준(US/GB/IE)."""
    days = pd.date_range("2016-01-01", "2017-12-31", freq="D")
    md = days.strftime("%m-%d")
    parts = []
    for site, tz in buildings.groupby("site_id").timezone.first().items():
        hol = set(holidays.country_holidays(TZ_COUNTRY.get(tz, "US"), years=[2016, 2017]))
        d = pd.DataFrame({"site_id": site, "date": days})
        winter_break = (md >= "12-23") | (md <= "01-02")
        d["is_weekend"] = d.date.dt.day_of_week >= 5
        d["is_holiday"] = d.date.dt.date.isin(hol) | winter_break
        # 학기 외 기간(방학): 여름 05-15~08-20, 겨울 12-16~01-15 — 교육 건물은 기온보다 학사일정 영향이 크다
        # (영국·아일랜드 site도 같은 근사를 쓴다)
        d["is_break"] = ((md >= "05-15") & (md <= "08-20")) | (md >= "12-16") | (md <= "01-15")
        parts.append(d)
    return pd.concat(parts, ignore_index=True)


def daily(long: pd.DataFrame, weather: pd.DataFrame, cal: pd.DataFrame) -> pd.DataFrame:
    x = long[["building_id", "site_id", "meter", "ts", "value", "is_outlier"]].copy()
    x["date"] = x.ts.dt.normalize()
    x.loc[x.is_outlier, "value"] = np.nan
    agg = x.groupby(["building_id", "site_id", "meter", "date"]).value.agg(kwh="sum", n="count").reset_index()
    agg.loc[agg.n < 20, "kwh"] = np.nan  # 하루 20시간 미만 측정이면 결측
    agg = agg.drop(columns="n")
    wd = weather.assign(date=weather.ts.dt.normalize()).groupby(["site_id", "date"]).air_temp.mean().rename("avg_temp")
    agg = agg.merge(wd.reset_index(), on=["site_id", "date"], how="left")
    agg["hdd"] = (BASE_TEMP_C - agg.avg_temp).clip(lower=0)
    agg["cdd"] = (agg.avg_temp - BASE_TEMP_C).clip(lower=0)
    agg = agg.merge(cal, on=["site_id", "date"], how="left")
    return agg


# ---------- 4. 기대 사용량 모델 (난방도·냉방도·주말·휴일·방학) ----------
FEATS = ["hdd", "cdd", "is_weekend", "is_holiday", "is_break"]


def fit_expected(d: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    rows, coefs = [], []
    for (bid, meter), g in d.groupby(["building_id", "meter"]):
        g = g.copy()
        ok = g.kwh.notna()
        if ok.sum() < 200 or g.loc[ok, "kwh"].sum() <= 0:
            continue
        # 계량기가 멈춰 0 근처만 찍힌 기간이 길면 회귀가 엉뚱한 이상을 만든다
        pos = g.loc[ok & (g.kwh > 0), "kwh"]
        typical = pos.quantile(0.9) if len(pos) else 0.0
        if (g.loc[ok, "kwh"] < 0.02 * typical).mean() > 0.6:
            continue
        X = g[FEATS].astype(float).values
        model = HuberRegressor(max_iter=500).fit(X[ok], g.loc[ok, "kwh"].values)
        g["expected_kwh"] = np.clip(model.predict(X), 0, None)
        g["residual"] = g.kwh - g.expected_kwh
        r = g.loc[ok, "residual"]
        # 사용량이 아주 작은 건물은 MAD가 0에 가까워 z가 수백까지 튄다 → 평소 사용량의 5%를 하한으로
        scale = max(1.4826 * np.median(np.abs(r - np.median(r))), 0.05 * typical) or r.std() or 1.0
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
def profiles(long: pd.DataFrame, d: pd.DataFrame, coefs: pd.DataFrame, b: pd.DataFrame,
             cal: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    e = long[(long.meter == "electricity") & ~long.is_outlier & long.value.notna()].copy()
    e["hour"] = e.ts.dt.hour
    e["date"] = e.ts.dt.normalize()
    e = e.merge(cal, on=["site_id", "date"], how="left")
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
    feat = feat.join(prof).replace([np.inf, -np.inf], np.nan).dropna()

    cols = ["weekend_ratio", "night_ratio", "cool_sens", "heat_sens"] + list(prof.columns)
    Xs = StandardScaler().fit_transform(feat[cols].clip(feat[cols].quantile(0.01), feat[cols].quantile(0.99), axis=1))
    Xs[:, :4] *= 2.0  # 해석 가능한 요약 특징에 가중
    km = KMeans(n_clusters=4, n_init=20, random_state=7).fit(Xs)
    feat["cluster_id"] = km.labels_
    feat["cluster"] = name_clusters(feat)

    out = b.drop(columns="timezone").set_index("building_id").join(
        feat[["weekend_ratio", "night_ratio", "cool_sens", "heat_sens", "cluster_id", "cluster"]], how="inner")
    annual = d[(d.meter == "electricity") & (d.date.dt.year == 2017)].groupby("building_id").kwh.sum()
    out["elec_kwh_2017"] = annual
    out["kwh_per_sqm_2017"] = annual / out.sqm
    out["base_load_kw"] = e[e.hour.between(0, 4) & ~e.is_weekend].groupby("building_id").value.median()
    return out.reset_index(), prof.loc[prof.index.isin(feat.index)].reset_index()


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


def pin_layout(b: pd.DataFrame) -> dict[str, tuple[float, float]]:
    """좌표가 site마다 한 점뿐이라 가상 배치(결정적). site별로 구역을 나눠 모아 둔다. 발표에서 가상 배치라고 밝힌다."""
    sites = sorted(b.site_id.unique())
    gcols = int(np.ceil(np.sqrt(len(sites) * 1.6)))
    grows = int(np.ceil(len(sites) / gcols))
    cw, ch = 96 / gcols, 92 / grows
    pos = {}
    for si, site in enumerate(sites):
        gx, gy = 2 + (si % gcols) * cw, 4 + (si // gcols) * ch
        ids = sorted(b[b.site_id == site].building_id)
        n = len(ids)
        cols = int(np.ceil(np.sqrt(n * 1.6)))
        rows = int(np.ceil(n / cols))
        for i, bid in enumerate(ids):
            h = int(hashlib.md5(bid.encode()).hexdigest()[:4], 16) / 0xFFFF
            r, c = divmod(i, cols)
            pos[bid] = (round(gx + cw * (0.1 + 0.8 * (c + 0.5) / cols) + (h - 0.5) * cw * 0.04, 1),
                        round(gy + ch * (0.1 + 0.8 * (r + 0.5) / rows) + (h - 0.5) * ch * 0.04, 1))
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
    ap = argparse.ArgumentParser()
    ap.add_argument("--bdg2", type=Path, help="BDG2 저장소의 data 폴더 (없으면 data_prep/raw)")
    args = ap.parse_args()

    OUT.mkdir(exist_ok=True)
    b = load_buildings(args.bdg2)
    long = bdg2_to_long(b, args.bdg2)
    weather = load_weather(b.site_id.unique(), args.bdg2)
    cal = calendar(b)
    long, quality = clean(long, b)
    long = long.merge(weather, on=["site_id", "ts"], how="left")
    d = daily(long, weather, cal)
    model, coefs = fit_expected(d)
    prof, shape = profiles(long, d, coefs, b, cal)
    pos = pin_layout(prof)
    prof["x_pct"] = prof.building_id.map(lambda i: pos[i][0])
    prof["y_pct"] = prof.building_id.map(lambda i: pos[i][1])
    keep = set(prof.building_id)
    long = long[long.building_id.isin(keep)]
    model = model[model.building_id.isin(keep)]

    long[["building_id", "ts", "meter", "value", "is_outlier", "air_temp"]].to_parquet(OUT / "energy_hourly.parquet", index=False)
    model.drop(columns="site_id").to_parquet(OUT / "energy_daily.parquet", index=False)
    coefs[coefs.building_id.isin(keep)].to_parquet(OUT / "model_coefs.parquet", index=False)
    prof.to_parquet(OUT / "buildings.parquet", index=False)
    shape.to_parquet(OUT / "load_shape.parquet", index=False)

    today = pick_today(model)
    meters = [m for m in METERS if m in set(long.meter)]
    meta = {
        "today": today, "site": f"{prof.site_id.nunique()}개", "sites": sorted(prof.site_id.unique()),
        "period": ["2016-01-01", "2017-12-31"], "meters": meters,
        "unit_note": "BDG2 cleaned 단위(kWh, 증기·냉수·온수·가스는 열량 환산값으로 가정). 단위가 다른 건물×미터는 제외",
        "data_quality": {"rows": int(len(long)), "buildings": int(len(keep)), **quality},
        "clusters": prof.cluster.value_counts().to_dict(),
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
