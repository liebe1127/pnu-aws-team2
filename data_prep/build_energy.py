"""BDG2 원본 CSV → Athena용 Parquet (team2_energy, team2_energy_daily, team2_building).

사용법:
    python data_prep/build_energy.py --bdg2 ../building-data-genome-project-2/data --out data_prep/output

출력 (S3에는 out 아래 구조 그대로 s3://team2-data-<계정ID>/data/ 에 올린다):
    team2_energy/meter=<meter>/part.parquet   건물×시간×미터, meter 파티션
    team2_energy_daily/part.parquet           건물×일×미터
    team2_building/part.parquet               건물
"""
import argparse
from pathlib import Path

import holidays
import pandas as pd

USE = "Education"
# 에너지 미터만 쓴다. water·irrigation은 단위가 kWh가 아니고, solar는 발전량이라 합계에 섞이면 안 된다
METERS = ["electricity", "chilledwater", "steam", "hotwater", "gas"]
# 건물×미터별 99분위의 몇 배를 넘으면 계량 오류로 본다
OUTLIER_FACTOR = 5
# 시간당 1 kWh/m²를 넘는 값은 실제 kWh일 수 없다 (실험실 건물도 연 1,000 kWh/m² 안팎).
# BDG2 일부 열 미터(Eagle 사이트 냉수·온수 등)는 단위가 kWh가 아니거나 중간에 단위가 바뀐다
MAX_KWH_PER_SQM_H = 1.0
# 이상치가 이 비율을 넘는 건물×미터는 단위 자체가 다르다고 보고 통째로 뺀다
DROP_SERIES_SHARE = 0.5
TZ_COUNTRY = {"US": "US", "Europe/London": "GB", "Europe/Dublin": "IE"}


def load_buildings(bdg2: Path) -> pd.DataFrame:
    md = pd.read_csv(bdg2 / "metadata" / "metadata.csv")
    md = md[md.primaryspaceusage == USE]
    b = pd.DataFrame({
        "building_id": md.building_id,
        "site_id": md.site_id,
        "primary_use": md.primaryspaceusage,
        "sub_use": md.sub_primaryspaceusage.fillna("Unknown"),
        "sqm": md.sqm.astype("float64"),
        "lat": md.lat,
        "lng": md.lng,
        "timezone": md.timezone,
        "year_built": md.yearbuilt.astype("Int32"),
    })
    b["meters"] = md[METERS].eq("Yes").apply(lambda r: ",".join(m for m in METERS if r[m]), axis=1)
    return b.reset_index(drop=True)


def load_weather(bdg2: Path, sites) -> pd.DataFrame:
    """사이트별로 1시간 격자를 채우고 기온 결측은 시간 보간."""
    w = pd.read_csv(bdg2 / "weather" / "weather.csv", parse_dates=["timestamp"],
                    usecols=["timestamp", "site_id", "airTemperature"])
    hours = pd.date_range("2016-01-01", "2017-12-31 23:00", freq="h")
    out = []
    for site in sites:
        s = w[w.site_id == site].set_index("timestamp").airTemperature.reindex(hours)
        s = s.interpolate(limit_direction="both")
        out.append(pd.DataFrame({"timestamp": hours, "site_id": site, "air_temp": s.values}))
    return pd.concat(out, ignore_index=True)


def holiday_dates(buildings: pd.DataFrame) -> pd.DataFrame:
    """사이트별 공휴일 (site_id, date). 방학은 데이터가 없어 넣지 않는다."""
    rows = []
    for site, tz in buildings.groupby("site_id").timezone.first().items():
        country = TZ_COUNTRY["US" if tz.startswith("US/") else tz]
        for d in holidays.country_holidays(country, years=[2016, 2017]):
            rows.append((site, pd.Timestamp(d)))
    return pd.DataFrame(rows, columns=["site_id", "date"]).drop_duplicates()


def build_meter(bdg2: Path, meter: str, buildings: pd.DataFrame, weather: pd.DataFrame) -> pd.DataFrame:
    wide = pd.read_csv(bdg2 / "meters" / "cleaned" / f"{meter}_cleaned.csv", parse_dates=["timestamp"])
    cols = [c for c in wide.columns if c in set(buildings.building_id)]
    long = wide[["timestamp"] + cols].melt(id_vars="timestamp", var_name="building_id", value_name="value")
    long = long.dropna(subset=["value"])
    long["meter"] = meter

    long = long.merge(buildings[["building_id", "site_id", "primary_use", "sub_use", "sqm"]], on="building_id")
    long["kwh_per_sqm"] = long.value / long.sqm

    p99 = long.groupby("building_id").value.quantile(0.99).rename("p99")
    long = long.join(p99, on="building_id")
    long["is_outlier"] = ((long.p99 > 0) & (long.value > long.p99 * OUTLIER_FACTOR)) | \
                         (long.kwh_per_sqm > MAX_KWH_PER_SQM_H)
    long = long.drop(columns="p99")

    bad_share = long.groupby("building_id").is_outlier.mean()
    dropped = bad_share[bad_share > DROP_SERIES_SHARE].index
    if len(dropped):
        print(f"  {meter}: 단위가 kWh가 아닌 건물 {len(dropped)}개 제외")
    long = long[~long.building_id.isin(dropped)]

    long = long.merge(weather, on=["site_id", "timestamp"], how="left")
    return long[["timestamp", "building_id", "site_id", "meter", "value", "kwh_per_sqm",
                 "air_temp", "primary_use", "sub_use", "sqm", "is_outlier"]]


def to_daily(hourly: pd.DataFrame, hol: pd.DataFrame) -> pd.DataFrame:
    h = hourly.assign(date=hourly.timestamp.dt.normalize(),
                      clean=hourly.value.where(~hourly.is_outlier, 0.0))
    d = h.groupby(["date", "building_id", "site_id", "meter"], as_index=False, observed=True).agg(
        total_kwh=("clean", "sum"), avg_temp=("air_temp", "mean"), hours=("value", "size"),
        sqm=("sqm", "first"))
    d["kwh_per_sqm"] = d.total_kwh / d.sqm
    d["is_weekend"] = d.date.dt.day_of_week >= 5
    d["is_holiday"] = pd.MultiIndex.from_frame(d[["site_id", "date"]]).isin(
        pd.MultiIndex.from_frame(hol))
    d["date"] = d.date.dt.date
    return d[["date", "building_id", "site_id", "meter", "total_kwh", "kwh_per_sqm",
              "avg_temp", "hours", "is_holiday", "is_weekend"]]


def write(df: pd.DataFrame, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    # Athena는 ns 단위 timestamp를 못 읽는다
    df.to_parquet(path, index=False, coerce_timestamps="ms", allow_truncated_timestamps=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bdg2", type=Path, required=True, help="BDG2 저장소의 data 폴더")
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / "output")
    args = ap.parse_args()

    buildings = load_buildings(args.bdg2)
    weather = load_weather(args.bdg2, buildings.site_id.unique())
    hol = holiday_dates(buildings)
    write(buildings, args.out / "team2_building" / "part.parquet")
    print(f"team2_building: {len(buildings)} 건물")

    daily = []
    for meter in METERS:
        hourly = build_meter(args.bdg2, meter, buildings, weather)
        write(hourly.drop(columns="meter"), args.out / "team2_energy" / f"meter={meter}" / "part.parquet")
        daily.append(to_daily(hourly, hol))
        print(f"team2_energy meter={meter}: {len(hourly):,} 행, "
              f"건물 {hourly.building_id.nunique()}, 이상치 {hourly.is_outlier.sum():,}")
        del hourly

    daily = pd.concat(daily, ignore_index=True)
    write(daily, args.out / "team2_energy_daily" / "part.parquet")
    print(f"team2_energy_daily: {len(daily):,} 행")


if __name__ == "__main__":
    main()
