"""이상 탐지·유사 건물용 테이블 (team2_daily_model, team2_building_profile).

build_energy.py 결과를 읽는다:
    python data_prep/build_model.py --out data_prep/output

출력:
    team2_daily_model/part.parquet        건물×일×미터, 기준일까지
    team2_building_profile/part.parquet   건물 (전기 기준)
"""
import argparse
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.cluster import KMeans
from sklearn.preprocessing import StandardScaler

AS_OF = pd.Timestamp("2017-12-15")
BASE_TEMP = 18.0      # 냉난방 기준 기온 (°C)
MIN_HOURS = 20        # 하루 중 값이 이보다 적으면 일 합계를 믿지 않는다
MIN_DAYS = 60         # 회귀에 필요한 최소 일수
N_CLUSTERS = 6
# 계량기가 멈춰 0(또는 0 근처)만 찍힌 건물×미터는 회귀가 엉뚱한 이상을 만든다 → 모델에서 뺀다
MAX_ZERO_SHARE = 0.6        # 전체 기간 중 0인 날 비율
MAX_RECENT_ZERO_SHARE = 0.5  # 기준일 직전 90일 중 0인 날 비율
# 사용량이 아주 작은 건물은 MAD가 0에 가까워 z가 수백까지 튄다 → 평소 많은 날(90분위) 사용량의 5%를 하한으로 둔다
MIN_SCALE_SHARE = 0.05


def design(d: pd.DataFrame) -> np.ndarray:
    """기온(난방·냉방 도일) + 주말 + 공휴일 + 월. 월은 방학처럼 기온으로 설명 안 되는 계절 변화를 흡수한다."""
    month = pd.get_dummies(pd.Categorical(d.month, categories=range(1, 13)), drop_first=True)
    return np.column_stack([
        np.ones(len(d)),
        np.maximum(BASE_TEMP - d.avg_temp, 0),
        np.maximum(d.avg_temp - BASE_TEMP, 0),
        d.is_weekend, d.is_holiday,
        month.to_numpy(dtype=float),
    ]).astype(float)


def fit_group(g: pd.DataFrame):
    if len(g) < MIN_DAYS:
        return None
    # 0 근처 값도 멈춘 것으로 본다. 냉수·난방은 계절에 따라 실제로 꺼지므로 최근 90일 규칙은 전기에만 쓴다
    positive = g.total_kwh[g.total_kwh > 0]
    if positive.empty:
        return None
    typical = positive.quantile(0.9)  # 0이 대부분이어도 '쓸 때 쓰는 양'을 기준으로 삼는다
    zero = g.total_kwh < 0.02 * typical
    recent = g.date > AS_OF - pd.Timedelta(days=90)
    if zero.mean() > MAX_ZERO_SHARE:
        return None
    if g.meter.iat[0] == "electricity" and zero[recent].mean() > MAX_RECENT_ZERO_SHARE:
        return None
    X, y = design(g), g.total_kwh.to_numpy()
    coef, *_ = np.linalg.lstsq(X, y, rcond=None)
    expected = np.maximum(X @ coef, 0)
    residual = y - expected
    # 이상치에 흔들리지 않게 MAD로 표준편차를 추정한다
    scale = max(1.4826 * np.median(np.abs(residual - np.median(residual))), MIN_SCALE_SHARE * typical)
    z = residual / scale if scale > 0 else np.zeros_like(residual)
    return g.assign(expected_kwh=expected, residual=residual, residual_z=z), coef


def build_daily_model(daily: pd.DataFrame):
    d = daily[(daily.hours >= MIN_HOURS) & (daily.date <= AS_OF)].copy()
    d["month"] = d.date.dt.month
    parts, coefs = [], []
    for (bid, meter), g in d.groupby(["building_id", "meter"]):
        r = fit_group(g)
        if r is None:
            continue
        parts.append(r[0])
        coefs.append({"building_id": bid, "meter": meter,
                      "heating_slope": r[1][1], "cooling_slope": r[1][2], "weekend_effect": r[1][3]})
    m = pd.concat(parts, ignore_index=True).rename(columns={"total_kwh": "actual_kwh"})
    m["date"] = m.date.dt.date
    m = m[["building_id", "site_id", "meter", "date", "actual_kwh", "expected_kwh",
           "residual", "residual_z", "avg_temp", "is_holiday", "is_weekend"]]
    return m, pd.DataFrame(coefs)


def build_profile(daily: pd.DataFrame, hourly_elec: pd.DataFrame, coefs: pd.DataFrame,
                  buildings: pd.DataFrame) -> pd.DataFrame:
    """전기 기준 건물 특성. 유사 건물 비교는 같은 cluster_id끼리 한다."""
    e = daily[(daily.meter == "electricity") & (daily.hours >= MIN_HOURS) & (daily.date <= AS_OF)]
    workday = e[~e.is_weekend & ~e.is_holiday].groupby("building_id").total_kwh.mean()
    weekend = e[e.is_weekend].groupby("building_id").total_kwh.mean()
    p = pd.DataFrame({
        "avg_daily_kwh": e.groupby("building_id").total_kwh.mean(),
        "weekend_ratio": weekend / workday,
    })
    h = hourly_elec[~hourly_elec.is_outlier & (hourly_elec.timestamp <= AS_OF)]
    p["base_load"] = h.groupby("building_id").value.quantile(0.05)          # 밤·휴일 최저 수준 (kWh/h)
    p["peak_load"] = h.groupby("building_id").value.quantile(0.95)
    c = coefs[coefs.meter == "electricity"].set_index("building_id")
    p["slope_per_degc"] = c.cooling_slope                                  # 기준 기온 위 1°C당 kWh/일
    p["heating_slope"] = c.heating_slope
    p = p.join(buildings.set_index("building_id")[["site_id", "primary_use", "sub_use", "sqm"]], how="inner")
    p["kwh_per_sqm"] = p.avg_daily_kwh / p.sqm
    p["base_ratio"] = p.base_load / p.peak_load.where(p.peak_load > 0)
    p = p.dropna(subset=["kwh_per_sqm", "weekend_ratio", "base_ratio", "slope_per_degc"])

    # 규모와 상관없이 사용 패턴이 비슷한 건물끼리 묶는다
    feats = np.column_stack([
        np.log1p(p.kwh_per_sqm * 1000),
        p.weekend_ratio.clip(0, 2),
        p.base_ratio.clip(0, 1),
        (p.slope_per_degc / p.sqm * 1000).clip(-50, 50),
    ])
    p["cluster_id"] = KMeans(N_CLUSTERS, n_init=10, random_state=0).fit_predict(
        StandardScaler().fit_transform(feats))
    p["usage_pctl"] = p.groupby("cluster_id").kwh_per_sqm.rank(pct=True).round(3)
    return p.reset_index()[["building_id", "site_id", "primary_use", "sub_use", "sqm", "cluster_id",
                            "avg_daily_kwh", "kwh_per_sqm", "usage_pctl", "base_load", "peak_load",
                            "weekend_ratio", "slope_per_degc", "heating_slope"]]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / "output")
    args = ap.parse_args()

    daily = pd.read_parquet(args.out / "team2_energy_daily")
    daily["date"] = pd.to_datetime(daily.date)
    buildings = pd.read_parquet(args.out / "team2_building")
    hourly_elec = pd.read_parquet(args.out / "team2_energy" / "meter=electricity",
                                  columns=["timestamp", "building_id", "value", "is_outlier"])

    model, coefs = build_daily_model(daily)
    path = args.out / "team2_daily_model" / "part.parquet"
    path.parent.mkdir(parents=True, exist_ok=True)
    model.to_parquet(path, index=False)
    print(f"team2_daily_model: {len(model):,} 행, |z|>3 {(model.residual_z.abs() > 3).sum():,}")

    profile = build_profile(daily, hourly_elec, coefs, buildings)
    path = args.out / "team2_building_profile" / "part.parquet"
    path.parent.mkdir(parents=True, exist_ok=True)
    profile.to_parquet(path, index=False)
    print(f"team2_building_profile: {len(profile)} 건물, 군집별 {profile.cluster_id.value_counts().sort_index().tolist()}")


if __name__ == "__main__":
    main()
