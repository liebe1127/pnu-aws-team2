"""BDG2 → 캠퍼스 분석 테이블 생성 (Education 건물, 여러 site).

입력: data_prep/raw/{metadata,weather,electricity,chilledwater,steam,hotwater,gas}.csv (BDG2 원본)
출력: data/*.parquet + data/meta.json  (앱 형식: buildings, energy_daily, energy_hourly, load_shape, model_coefs)

표준 형식(long): building_id, ts, meter, value — 다른 데이터는 이 형식으로 바꾸는 변환기만 추가하면 된다.
메모리 절약: 미터 CSV는 한 번씩만 읽고, site 단위로 정리·모델링한 뒤 시간 단위 표는 파일에 이어 쓴다.
사용: python data_prep/build.py [--sites Bull,Fox] (기본 = 교육 건물이 있는 모든 site)
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
from pandas.tseries.holiday import USFederalHolidayCalendar
from sklearn.cluster import KMeans
from sklearn.linear_model import HuberRegressor
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data_prep" / "raw"
OUT = ROOT / "data"
DEFAULT_SITE = "Bull"  # 발표 기본 캠퍼스 (전기·증기·냉수가 모두 있는 대학 site)
USE = "Education"
METERS = ["electricity", "chilledwater", "steam", "hotwater", "gas"]
BASE_TEMP_C = 18.0
SPIKE_FACTOR = 8.0  # 건물·미터별 99백분위의 8배 초과 = 급등 이상값
ZERO_RUN_H = 24  # 전기 0이 24시간 이상 연속 = 계량 고장
HOURS = pd.date_range("2016-01-01", "2017-12-31 23:00", freq="h")
EU_TZ = ("Europe/London", "Europe/Dublin")
# 영국·아일랜드 부활절 방학(근사)
EU_EASTER = [("2016-03-21", "2016-04-03"), ("2017-04-08", "2017-04-23")]


# ---------- 1. 원본 읽기 ----------
def load_buildings(sites: list[str] | None) -> pd.DataFrame:
    m = pd.read_csv(RAW / "metadata.csv")
    b = m[m.primaryspaceusage == USE].copy()
    if sites:
        b = b[b.site_id.isin(sites)]
    b["name"] = b.building_id.str.split("_").str[-1]  # 617개 중 중복 없음(확인)
    b["region"] = np.where(b.timezone.isin(EU_TZ), "eu", "us")
    return b[["building_id", "name", "site_id", "region", "sub_primaryspaceusage", "sqm", "yearbuilt", "timezone"]].rename(
        columns={"sub_primaryspaceusage": "use", "site_id": "site"})


def load_meters(ids: set[str]) -> dict[str, pd.DataFrame]:
    """미터별 wide 표(행=시간, 열=건물), float32."""
    out = {}
    for meter in METERS:
        f = RAW / f"{meter}.csv"
        if not f.exists():
            print("없음:", f.name)
            continue
        cols = [c for c in pd.read_csv(f, nrows=0).columns if c in ids]
        if not cols:
            continue
        w = pd.read_csv(f, usecols=["timestamp"] + cols, parse_dates=["timestamp"],
                        dtype={c: "float32" for c in cols}).set_index("timestamp").reindex(HOURS)
        out[meter] = w
        print(f"{meter}: 건물 {len(cols)}개")
    return out


def load_weather() -> pd.DataFrame:
    w = pd.read_csv(RAW / "weather.csv", usecols=["timestamp", "site_id", "airTemperature"], parse_dates=["timestamp"])
    w = w.drop_duplicates(["site_id", "timestamp"]).pivot(index="timestamp", columns="site_id", values="airTemperature")
    return w.reindex(HOURS).interpolate(limit_direction="both")


# ---------- 2. 정리: 결측 보간 · 이상값 표시 (site 단위) ----------
def site_long(meters: dict[str, pd.DataFrame], ids: list[str], temp: pd.Series) -> tuple[pd.DataFrame, dict]:
    parts = []
    q = {"missing_raw": 0, "missing_filled": 0, "outliers_spike": 0, "outliers_zero_run": 0}
    for meter, wide in meters.items():
        cols = [c for c in ids if c in wide.columns]
        if not cols:
            continue
        w = wide[cols]
        w = w.loc[:, w.notna().any()]  # 미터가 아예 없는 건물 제외
        if w.empty:
            continue
        q["missing_raw"] += int(w.isna().sum().sum())
        wf = w.interpolate(limit=3, limit_area="inside")  # 짧은 결측(≤3시간)만 보간
        q["missing_filled"] += int(w.isna().sum().sum() - wf.isna().sum().sum())
        spike = wf.gt(wf.quantile(0.99) * SPIKE_FACTOR)
        out = spike | wf.lt(0)
        if meter == "electricity":
            z = wf.eq(0)
            zr = z & _run_len(z).ge(ZERO_RUN_H)
            q["outliers_zero_run"] += int(zr.sum().sum())
            out = out | zr
        q["outliers_spike"] += int(spike.sum().sum())
        long = wf.stack(future_stack=True).rename("value").reset_index()
        long.columns = ["ts", "building_id", "value"]
        long["is_outlier"] = out.stack(future_stack=True).values
        long["meter"] = meter
        parts.append(long)
    long = pd.concat(parts, ignore_index=True)
    long["air_temp"] = long.ts.map(temp).astype("float32")
    return long, q


def _run_len(z: pd.DataFrame) -> pd.DataFrame:
    """열마다 같은 값이 연속된 길이."""
    out = {}
    for c in z.columns:
        s = z[c]
        g = s.ne(s.shift()).cumsum()
        out[c] = g.map(g.value_counts())
    return pd.DataFrame(out, index=z.index)


# ---------- 3. 달력 ----------
def calendar(dates: pd.Series, region: str) -> pd.DataFrame:
    d = pd.DataFrame({"date": pd.to_datetime(pd.Series(dates).unique())})
    md = d.date.dt.strftime("%m-%d")
    xmas = (md >= "12-23") | (md <= "01-02")
    d["is_weekend"] = d.date.dt.day_of_week >= 5
    if region == "eu":
        easter = np.zeros(len(d), bool)
        for a, b in EU_EASTER:
            easter |= (d.date >= a) & (d.date <= b)
        d["is_holiday"] = xmas
        d["is_break"] = ((md >= "06-15") & (md <= "09-20")) | (md >= "12-16") | (md <= "01-08") | easter
    else:
        hol = set(USFederalHolidayCalendar().holidays("2016-01-01", "2017-12-31").date)
        d["is_holiday"] = d.date.dt.date.isin(hol) | xmas
        # 미국 대학: 여름 05-15~08-20, 겨울 12-16~01-15
        d["is_break"] = ((md >= "05-15") & (md <= "08-20")) | (md >= "12-16") | (md <= "01-15")
    return d


def daily(long: pd.DataFrame, temp: pd.Series, region: str) -> pd.DataFrame:
    x = long[["building_id", "meter", "ts", "value", "is_outlier"]].copy()
    x["date"] = x.ts.dt.normalize()
    x.loc[x.is_outlier, "value"] = np.nan
    agg = x.groupby(["building_id", "meter", "date"]).value.agg(kwh="sum", n="count").reset_index()
    agg.loc[agg.n < 20, "kwh"] = np.nan  # 하루 20시간 미만 측정이면 결측
    agg = agg.drop(columns="n")
    td = temp.groupby(temp.index.normalize()).mean().rename("avg_temp")
    agg = agg.merge(td, left_on="date", right_index=True, how="left")
    agg["hdd"] = (BASE_TEMP_C - agg.avg_temp).clip(lower=0)
    agg["cdd"] = (agg.avg_temp - BASE_TEMP_C).clip(lower=0)
    return agg.merge(calendar(agg.date, region), on="date", how="left")


# ---------- 4. 기대 사용량 모델 (난방도·냉방도·주말·휴일·방학) ----------
FEATS = ["hdd", "cdd", "is_weekend", "is_holiday", "is_break"]


def fit_expected(d: pd.DataFrame) -> tuple[pd.DataFrame, list[dict]]:
    rows, coefs = [], []
    for (bid, meter), g in d.groupby(["building_id", "meter"]):
        g = g.copy()
        ok = g.kwh.notna()
        if ok.sum() < 200 or g.loc[ok, "kwh"].sum() <= 0:
            continue
        X = g[FEATS].astype(float).values
        try:
            model = HuberRegressor(max_iter=500).fit(X[ok], g.loc[ok, "kwh"].values)
        except ValueError:
            continue
        g["expected_kwh"] = np.clip(model.predict(X), 0, None)
        g["residual"] = g.kwh - g.expected_kwh
        r = g.loc[ok, "residual"]
        # 잔차 기준 폭(MAD). 0이 많은 미터에서 폭이 0에 가까워 z가 폭발하지 않게 평균 사용량의 5%를 하한으로
        mad = 1.4826 * np.median(np.abs(r - np.median(r)))
        scale = max(mad, 0.05 * float(g.loc[ok, "kwh"].mean()), 1.0)
        g["residual_z"] = g.residual / scale
        g["temp_part"] = model.coef_[0] * g.hdd + model.coef_[1] * g.cdd
        rows.append(g)
        coefs.append({"building_id": bid, "meter": meter, "intercept": model.intercept_,
                      "coef_hdd": model.coef_[0], "coef_cdd": model.coef_[1], "coef_weekend": model.coef_[2],
                      "coef_holiday": model.coef_[3], "coef_break": model.coef_[4], "resid_scale": scale})
    return (pd.concat(rows, ignore_index=True) if rows else pd.DataFrame()), coefs


# ---------- 5. 건물 특징 (site 단위) ----------
def features(long: pd.DataFrame, d: pd.DataFrame, coefs: list[dict], region: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    e = long[(long.meter == "electricity") & ~long.is_outlier & long.value.notna()][["building_id", "ts", "value"]].copy()
    if e.empty:
        return pd.DataFrame(), pd.DataFrame()
    e["hour"] = e.ts.dt.hour
    cal = calendar(e.ts.dt.normalize(), region).set_index("date")
    day = e.ts.dt.normalize()
    e["is_weekend"] = day.map(cal.is_weekend).values
    e["is_holiday"] = day.map(cal.is_holiday).values
    wk = e[~e.is_weekend & ~e.is_holiday]
    prof = wk.groupby(["building_id", "hour"]).value.mean().unstack()
    prof = prof.div(prof.mean(axis=1), axis=0)
    prof.columns = [f"h{h:02d}" for h in prof.columns]
    wkday = wk.groupby("building_id").value.mean()
    wkend = e[e.is_weekend].groupby("building_id").value.mean()
    feat = pd.DataFrame({
        "weekend_ratio": wkend / wkday,
        "night_ratio": prof[[f"h{h:02d}" for h in range(0, 5)]].mean(axis=1) / prof[[f"h{h:02d}" for h in range(10, 16)]].mean(axis=1),
    })
    ce = pd.DataFrame(coefs)
    ce = ce[ce.meter == "electricity"].set_index("building_id") if len(ce) else pd.DataFrame(columns=["coef_cdd", "coef_hdd"])
    mean_daily = d[d.meter == "electricity"].groupby("building_id").kwh.mean()
    feat["cool_sens"] = ce.coef_cdd / mean_daily
    feat["heat_sens"] = ce.coef_hdd / mean_daily
    annual = d[(d.meter == "electricity") & (d.date.dt.year == 2017)].groupby("building_id").kwh.sum()
    feat["elec_kwh_2017"] = annual
    feat["base_load_kw"] = e[e.hour.between(0, 4) & ~e.is_weekend].groupby("building_id").value.median()
    return feat.join(prof), prof.reset_index()


def name_clusters(feat: pd.DataFrame) -> pd.Series:
    c = feat.groupby("cluster_id")[["weekend_ratio", "night_ratio", "cool_sens"]].mean()
    names: dict[int, str] = {}
    left = list(c.index)
    k = c.night_ratio.idxmax(); names[k] = "24시간 가동형"; left.remove(k)
    k = (c.loc[left, "weekend_ratio"] + c.loc[left, "night_ratio"]).idxmin(); names[k] = "주간 강의형"; left.remove(k)
    k = c.loc[left, "cool_sens"].idxmax(); names[k] = "냉방 민감형"; left.remove(k)
    for k in left:  # 남은 묶음은 수치에 맞는 이름
        names[k] = "주말 사용형" if c.loc[k, "weekend_ratio"] >= 0.8 else "평일 중심형"
    return feat.cluster_id.map(names)


def pin_layout(ids: list[str]) -> dict[str, tuple[float, float]]:
    """site마다 좌표가 한 점뿐이라 가상 배치(결정적). 발표에서 가상 배치라고 밝힌다."""
    n = len(ids)
    cols = max(int(np.ceil(np.sqrt(n * 1.6))), 1)
    rows = max((n - 1) // cols, 1)
    pos = {}
    for i, bid in enumerate(sorted(ids)):
        h = int(hashlib.md5(bid.encode()).hexdigest()[:4], 16) / 0xFFFF
        r, c = divmod(i, cols)
        pos[bid] = (round(6 + c * (88 / max(cols - 1, 1)) + (h - 0.5) * 4, 1),
                    round(8 + r * (84 / rows) + (h - 0.5) * 4, 1))
    return pos


def pick_today(model: pd.DataFrame) -> str:
    """'지난주'에 이상이 뚜렷하도록 기준일 선택(기본 site): 2017-09~12 학기 중 주."""
    e = model[(model.meter == "electricity") & (model.date >= "2017-09-04") & (model.date <= "2017-12-17")]
    e = e.assign(week=e.date - pd.to_timedelta(e.date.dt.day_of_week, unit="D"))
    hol_weeks = set(e[e.is_holiday & ~e.is_weekend].week)
    s = e[~e.week.isin(hol_weeks)].groupby("week").residual_z.apply(lambda z: (z > 3).sum())
    return (s.idxmax() + pd.Timedelta(days=7)).strftime("%Y-%m-%d")  # 다음 주 월요일


HOURLY_SCHEMA = pa.schema([("building_id", pa.string()), ("ts", pa.timestamp("ms")), ("meter", pa.string()),
                           ("value", pa.float32()), ("is_outlier", pa.bool_()), ("air_temp", pa.float32())])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sites", default="", help="쉼표 구분 site (기본 = 전체)")
    a = ap.parse_args()
    OUT.mkdir(exist_ok=True)
    b = load_buildings([s for s in a.sites.split(",") if s] or None)
    meters = load_meters(set(b.building_id))
    weather = load_weather()
    writer = pq.ParquetWriter(OUT / "energy_hourly.parquet", HOURLY_SCHEMA)
    dailies, coefs, feats, shapes = [], [], [], []
    quality = {"missing_raw": 0, "missing_filled": 0, "outliers_spike": 0, "outliers_zero_run": 0}
    rows = 0
    for site, bs in b.groupby("site"):
        region = bs.region.iloc[0]
        temp = weather[site] if site in weather else pd.Series(np.nan, index=HOURS)
        long, q = site_long(meters, bs.building_id.tolist(), temp)
        for k in quality:
            quality[k] += q[k]
        d = daily(long, temp, region)
        model, cf = fit_expected(d)
        f, shape = features(long, d, cf, region)
        keep = set(f.dropna(subset=["weekend_ratio", "night_ratio"]).index) if len(f) else set()
        # 전기 프로필이 없는 건물은 제외(패턴·비교 불가)
        long = long[long.building_id.isin(keep)]
        tbl = pa.Table.from_pandas(long[["building_id", "ts", "meter", "value", "is_outlier", "air_temp"]],
                                   schema=HOURLY_SCHEMA, preserve_index=False, safe=False)
        writer.write_table(tbl)
        rows += len(long)
        if len(model):
            dailies.append(model[model.building_id.isin(keep)])
        coefs += [c for c in cf if c["building_id"] in keep]
        if len(f):
            feats.append(f.loc[list(keep)])
            shapes.append(shape[shape.building_id.isin(keep)])
        print(f"{site}: 건물 {len(keep)}/{len(bs)}, 시간 행 {len(long):,}")
        del long, d, model
    writer.close()

    feat = pd.concat(feats)
    feat = feat.replace([np.inf, -np.inf], np.nan)
    cols = ["weekend_ratio", "night_ratio", "cool_sens", "heat_sens"] + [f"h{h:02d}" for h in range(24)]
    X = feat[cols].fillna(feat[cols].median())
    X = X.clip(X.quantile(0.02), X.quantile(0.98), axis=1)  # 극단값 하나가 묶음 하나를 차지하지 않게
    Xs = StandardScaler().fit_transform(X)
    Xs[:, :4] *= 2.0  # 해석 가능한 요약 특징에 가중
    feat["cluster_id"] = KMeans(n_clusters=4, n_init=20, random_state=7).fit(Xs).labels_
    feat["cluster"] = name_clusters(feat)
    out = b.set_index("building_id").join(feat[["weekend_ratio", "night_ratio", "cool_sens", "heat_sens", "cluster_id",
                                                "cluster", "elec_kwh_2017", "base_load_kw"]], how="inner").reset_index()
    out["kwh_per_sqm_2017"] = out.elec_kwh_2017 / out.sqm
    out["x_pct"] = 0.0
    out["y_pct"] = 0.0
    for site, g in out.groupby("site"):
        pos = pin_layout(g.building_id.tolist())
        out.loc[g.index, "x_pct"] = g.building_id.map(lambda i: pos[i][0])
        out.loc[g.index, "y_pct"] = g.building_id.map(lambda i: pos[i][1])
    out = out.drop(columns=["timezone"])

    model = pd.concat(dailies, ignore_index=True)
    model.to_parquet(OUT / "energy_daily.parquet", index=False)
    pd.DataFrame(coefs).to_parquet(OUT / "model_coefs.parquet", index=False)
    out.to_parquet(OUT / "buildings.parquet", index=False)
    pd.concat(shapes, ignore_index=True).to_parquet(OUT / "load_shape.parquet", index=False)

    default = DEFAULT_SITE if DEFAULT_SITE in set(out.site) else out.site.value_counts().index[0]
    today = pick_today(model.merge(out[["building_id", "site"]], on="building_id").query("site == @default"))
    meter_by_site = model.groupby(model.building_id.map(out.set_index("building_id").site)).meter.unique()
    sites = [{"site": s, "buildings": int(n), "meters": sorted(meter_by_site.get(s, [])),
              "region": out[out.site == s].region.iloc[0]} for s, n in out.site.value_counts().sort_index().items()]
    meta = {
        "today": today, "site": default, "default_site": default, "period": ["2016-01-01", "2017-12-31"],
        "meters": METERS, "sites": sites,
        "unit_note": "BDG2 원본 단위(kWh, 증기·냉수·온수·가스는 열량 환산값으로 가정)",
        "data_quality": {"rows": int(rows), "buildings": int(len(out)), "sites": len(sites), **quality},
        "clusters": out.cluster.value_counts().to_dict(),
    }
    (OUT / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))
    print(json.dumps({k: v for k, v in meta.items() if k != "sites"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
