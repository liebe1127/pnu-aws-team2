"""에너지 원본 → 앱 분석 테이블 (data/*.parquet + data/meta.json).

입력 폴더만 바꾸면 된다. 형식은 data_prep/adapters.py 가 자동 판별한다.
    python data_prep/build.py                          # data_prep/raw (BDG2 원본)
    python data_prep/build.py --input my_csv_folder    # 표준 CSV: buildings.csv · meters.csv · weather.csv (docs/data-format.md)
    python data_prep/build.py --input ../building-data-genome-project-2/data   # BDG2 저장소
출력 폴더는 --out (기본 data/). 기간·기준일·캠퍼스·미터는 데이터에서 정해진다.
""" 
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import sys

import holidays

sys.path.insert(0, str(Path(__file__).resolve().parent))  # adapters
import adapters  # noqa: E402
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
ZERO_RUN_H = 24  # 전기 0이 24시간 이상 연속 = 계량 고장
# 시간당 1 kWh/m² 초과는 실제 kWh일 수 없다 (실험실도 연 1,000 kWh/m² 안팎).
# 이런 값이 절반 넘는 건물×미터는 단위가 다르다고 보고 통째로 뺀다 (Eagle site 냉수·온수 등)
MAX_KWH_PER_SQM_H = 1.0
BAD_UNIT_SHARE = 0.5
TZ_COUNTRY = {"Europe/London": "GB", "Europe/Dublin": "IE"}  # 나머지(US/*)는 US


# ---------- 1. 원본 읽기: adapters.load() → 공통 형식 ----------
def hourly_weather(w: pd.DataFrame, sites, hours: pd.DatetimeIndex) -> pd.DataFrame:
    """site별 시간 기온(빈 시간은 보간). 기상 자료가 없는 site는 기준 온도(보정 없음)."""
    parts = []
    for site in sites:
        s = w[w.site_id == site].drop_duplicates("ts").set_index("ts").air_temp if len(w) else pd.Series(dtype=float)
        s = s.reindex(hours).interpolate(limit_direction="both") if s.notna().any() else pd.Series(BASE_TEMP_C, index=hours)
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
    sqm = sqm.where(sqm > 0)  # 면적 미상·0 → 단위 검사 생략
    over = long.value / sqm > MAX_KWH_PER_SQM_H
    bad_share = over.groupby([long.building_id, long.meter]).mean()
    bad = bad_share[bad_share > BAD_UNIT_SHARE].index
    bad_unit = pd.MultiIndex.from_frame(long[["building_id", "meter"]]).isin(bad)
    dropped = bad.to_frame(index=False).groupby("meter").size().to_dict()
    long, over = long[~bad_unit].reset_index(drop=True), over[~bad_unit].reset_index(drop=True)
    g = long.groupby(["building_id", "meter"], sort=False)

    q99 = g.value.transform(lambda s: s.quantile(0.99))
    spike = (long.value > q99 * SPIKE_FACTOR) | over

    is_zero = (long.value == 0) & (long.meter == "electricity")
    run_id = (is_zero != is_zero.shift()).cumsum()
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
def _in_ranges(md: pd.Index, ranges) -> np.ndarray:
    """'MM-DD' 구간 목록(연말을 넘는 구간 포함)에 속하는지."""
    out = np.zeros(len(md), bool)
    for a, b in ranges or []:
        out |= ((md >= a) & (md <= b)) if a <= b else ((md >= a) | (md <= b))
    return out


def calendar(buildings: pd.DataFrame, days: pd.DatetimeIndex, cfg: dict) -> pd.DataFrame:
    """site × 날짜 달력. 공휴일은 site 나라 기준(영국은 잉글랜드 지역 공휴일 포함), 방학·휴관은 dataset.json."""
    md = days.strftime("%m-%d")
    years = sorted(set(days.year))
    parts = []
    for site, country in buildings.groupby("site_id").country.first().items():
        try:
            hol = set(holidays.country_holidays(country, subdiv="ENG" if country == "GB" else None, years=years))
        except NotImplementedError:
            hol = set()
        d = pd.DataFrame({"site_id": site, "date": days})
        # 현장 프로필이 주말·공휴일 보정을 끌 수 있다(온실·축사엔 의미 없음): dataset.json weekend/holiday = false
        d["is_weekend"] = (d.date.dt.day_of_week >= 5) & bool(cfg.get("weekend", True))
        d["is_holiday"] = (d.date.dt.date.isin(hol) & bool(cfg.get("holiday", True))) | _in_ranges(md, cfg.get("closures"))
        d["is_break"] = _in_ranges(md, cfg.get("breaks"))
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
HEATING = {"steam", "hotwater", "gas"}
COOLING = {"chilledwater"}
MIN_DAYS = 60  # 건물×미터 모델에 필요한 최소 측정일
HAS_WEATHER = True  # main()에서 입력에 맞춰 바꾼다


MIN_DAYS_CUR = MIN_DAYS  # main()이 dataset.json min_days 로 바꾼다


def fit_expected(d: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    rows, coefs = [], []
    for (bid, meter), g in d.groupby(["building_id", "meter"]):
        g = g.copy()
        ok = g.kwh.notna()
        if ok.sum() < MIN_DAYS_CUR or g.loc[ok, "kwh"].sum() <= 0:
            continue
        # 계량기가 멈춰 0 근처만 찍힌 기간이 길면 회귀가 엉뚱한 이상을 만든다.
        # 단, 난방(증기·온수·가스)은 겨울에만, 냉방은 여름에만 쓰는 게 정상이라 '쓰는 계절' 날짜에서만 본다
        pos = g.loc[ok & (g.kwh > 0), "kwh"]
        typical = pos.quantile(0.9) if len(pos) else 0.0
        if meter in HEATING | COOLING and not HAS_WEATHER:
            pass  # 기온이 없으면 '쓰는 계절'을 알 수 없어 계절 미터는 제거 판정을 하지 않는다
        else:
            season = ok & (g.hdd > 3) if meter in HEATING else ok & (g.cdd > 3) if meter in COOLING else ok
            if season.sum() < 20:
                season = ok
            if (g.loc[season, "kwh"] < 0.02 * typical).mean() > 0.6:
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
    if not rows:
        raise SystemExit(f"예상 사용량 모델을 만들 수 있는 건물·미터가 없습니다 — 건물·미터마다 측정 일수가 {MIN_DAYS_CUR}일 이상이어야 합니다"
                         f" (짧은 데이터면 dataset.json/site.yaml 의 min_days 로 낮출 수 있음, 단 정확도는 떨어짐)")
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
    # 주말 구분을 끈 현장(온실·축사)은 주말 행이 없다 → 주말 비율은 중립값 1 (NaN이면 모든 건물이 묶음에서 빠진다)
    feat = pd.DataFrame({
        "weekend_ratio": (wkend / wkday) if len(wkend) else pd.Series(1.0, index=wkday.index),
        "night_ratio": prof[[f"h{h:02d}" for h in range(0, 5)]].mean(axis=1)
        / prof[[f"h{h:02d}" for h in range(10, 16)]].mean(axis=1),
    })
    ce = coefs[coefs.meter == "electricity"].set_index("building_id")
    mean_daily = d[d.meter == "electricity"].groupby("building_id").kwh.mean()
    feat["cool_sens"] = ce.coef_cdd / mean_daily  # 냉방도 1℃당 일사용량 증가 비율
    feat["heat_sens"] = ce.coef_hdd / mean_daily
    feat = feat.join(prof).replace([np.inf, -np.inf], np.nan).dropna()

    cols = ["weekend_ratio", "night_ratio", "cool_sens", "heat_sens"] + list(prof.columns)
    if feat.empty:  # 전기 프로필이 하나도 없으면 묶음 없이 진행
        feat["cluster_id"], feat["cluster"] = pd.Series(dtype=float), pd.Series(dtype=object)
        out = b.drop(columns=["country"]).set_index("building_id").join(
            feat[["weekend_ratio", "night_ratio", "cool_sens", "heat_sens", "cluster_id", "cluster"]], how="left")
        out["elec_kwh_year"] = np.nan; out["kwh_per_sqm_year"] = np.nan; out["base_load_kw"] = np.nan
        return out.reset_index(), prof.reset_index()
    Xs = StandardScaler().fit_transform(feat[cols].clip(feat[cols].quantile(0.01), feat[cols].quantile(0.99), axis=1))
    Xs[:, :4] *= 2.0  # 해석 가능한 요약 특징에 가중
    km = KMeans(n_clusters=min(4, len(feat)), n_init=20, random_state=7).fit(Xs)
    feat["cluster_id"] = km.labels_
    feat["cluster"] = name_clusters(feat)

    out = b.drop(columns=["country"]).set_index("building_id").join(
        feat[["weekend_ratio", "night_ratio", "cool_sens", "heat_sens", "cluster_id", "cluster"]], how="left")
    # 전기 프로필이 없는 건물(가스만 있음·전기 측정 부족)도 남긴다 — 패턴 묶음만 비어 있다
    last = d.date.max()
    annual = d[(d.meter == "electricity") & (d.date > last - pd.Timedelta(days=365))].groupby("building_id").kwh.sum()
    out["elec_kwh_year"] = annual  # 최근 1년 전기
    out["kwh_per_sqm_year"] = annual / out.sqm
    out["base_load_kw"] = e[e.hour.between(0, 4) & ~e.is_weekend].groupby("building_id").value.median()
    return out.reset_index(), prof.loc[prof.index.isin(feat.index)].reset_index()


# 묶음(패턴) 이름 규칙. 키 = 묶음을 고르는 기준, 값 = 기본(캠퍼스) 이름. 현장 프로필 cluster_names로 바꿔 끼운다.
CLUSTER_RULES = {
    "always_on": "24시간 가동형",    # 야간 비중이 가장 큰 묶음
    "daytime": "주간 강의형",        # 주말+야간 비중이 가장 작은 묶음
    "cooling": "냉방 민감형",        # 냉방 민감도 최대 (기온 있을 때만)
    "heating": None,                 # 난방 민감도 최대 (프로필이 이름을 줄 때만 — 캠퍼스 기본엔 없음)
    "weekend": "주말 사용형",        # 남은 묶음 중 주말 비중 최대
    "night_standby": "야간 대기형",  # 남은 묶음 중 야간 비중이 중앙값 이상
    "weekday": "평일 중심형",        # 나머지
}
CLUSTER_FEATURE_DESC = {  # 중립 이름(패턴 A/B…)일 때 붙이는 특징 설명
    "always_on": "밤에도 낮과 비슷하게 씀", "daytime": "낮에 몰리고 밤·주말엔 줄어듦", "cooling": "더울수록 많이 씀",
    "heating": "추울수록 많이 씀", "weekend": "주말에도 평일과 비슷하게 씀", "night_standby": "밤 사용 비중이 큼",
    "weekday": "주말·밤 사용이 적은 편",
}
CLUSTER_CFG: dict = {}  # main()이 dataset.json의 cluster_names·cluster_neutral로 채운다


def name_clusters(feat: pd.DataFrame) -> pd.Series:
    """묶음 이름. 기본(설정 없음)은 캠퍼스 이름 그대로. dataset.json(현장 프로필)이
    cluster_names {규칙 키: 이름}를 주면 그 이름, cluster_neutral이면 이름 없는 규칙은 '패턴 A/B…(특징)'."""
    alias = {"night": "always_on", "day": "daytime", "temp": "heating", "heat": "heating", "cool": "cooling",
             "flat": "weekend", "standby": "night_standby"}  # 프로필에서 쓰기 쉬운 짧은 키
    names_cfg = {alias.get(k, k): v for k, v in (CLUSTER_CFG.get("cluster_names") or {}).items()}
    neutral = bool(CLUSTER_CFG.get("cluster_neutral"))
    letters = iter("ABCDEFGH")

    def label(key: str) -> str | None:
        if key in names_cfg:
            return names_cfg[key]
        if neutral:
            return f"패턴 {next(letters)}({CLUSTER_FEATURE_DESC[key]})"
        return CLUSTER_RULES[key]

    c = feat.groupby("cluster_id")[["weekend_ratio", "night_ratio", "cool_sens", "heat_sens"]].mean()
    names: dict[int, str] = {}
    left = list(c.index)
    picks = [("always_on", lambda x: x.night_ratio.idxmax()),
             ("daytime", lambda x: (x.weekend_ratio + x.night_ratio).idxmin())]
    if HAS_WEATHER:  # 기온이 없으면 기온 이름을 붙이지 않는다
        picks.append(("cooling", lambda x: x.cool_sens.idxmax()))
        if "heating" in names_cfg:
            picks.append(("heating", lambda x: x.heat_sens.idxmax()))
    for key, pick in picks:
        if not left:
            break
        k = pick(c.loc[left]); names[k] = label(key); left.remove(k)
    # 남은 묶음은 서로 '상대' 비교로 이름을 붙인다(절대 기준이면 모든 건물이 한 이름이 될 수 있다)
    rest = c.loc[left].sort_values("weekend_ratio", ascending=False)
    for i, k in enumerate(rest.index):
        key = "weekend" if i == 0 else ("night_standby" if rest.loc[k, "night_ratio"] >= c.night_ratio.median() else "weekday")
        names[k] = label(key)
    if len(set(names.values())) < len(names):  # 이름이 겹치면 번호로 구분
        seen: dict[str, int] = {}
        for k in sorted(names):
            n = names[k]; seen[n] = seen.get(n, 0) + 1
            if list(names.values()).count(n) > 1:
                names[k] = f"{n} {seen[n]}"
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


def pick_today(model: pd.DataFrame, site: str | None = None) -> str:
    """'지난주'에 이상이 뚜렷하도록 기준일 선택: 데이터 마지막 16주 중 휴일 없는 주(기본 캠퍼스 기준)."""
    e = model[model.meter == "electricity"]
    if site and "site_id" in e.columns and (e.site_id == site).any():
        e = e[e.site_id == site]
    end = e.date.max()
    e = e[(e.date >= end - pd.Timedelta(weeks=16)) & (e.date <= end - pd.Timedelta(days=7))]
    e = e.assign(week=e.date - pd.to_timedelta(e.date.dt.day_of_week, unit="D"))
    hol_weeks = set(e[e.is_holiday].week)  # 공휴일·휴관(연말연시)이 낀 주는 제외
    s = e[~e.week.isin(hol_weeks)].groupby("week").residual_z.apply(lambda z: (z > 3).sum())
    if s.empty or s.max() == 0:
        return (end + pd.Timedelta(days=1)).strftime("%Y-%m-%d")
    return (s.idxmax() + pd.Timedelta(days=7)).strftime("%Y-%m-%d")  # 다음 주 월요일 = 오늘


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", "--bdg2", dest="input", type=Path, default=RAW, help="입력 폴더 (표준 CSV 또는 BDG2)")
    ap.add_argument("--out", type=Path, default=OUT, help="출력 폴더 (기본 data/)")
    ap.add_argument("--use", default=USE, help="BDG2일 때 고를 용도 (기본 Education, 'all'이면 전체)")
    args = ap.parse_args()
    out_dir = args.out
    out_dir.mkdir(parents=True, exist_ok=True)

    ds = adapters.load(args.input, None if args.use == "all" else args.use)
    cfg, b, long = ds.config, ds.buildings, ds.long
    global HAS_WEATHER
    HAS_WEATHER = bool(cfg.get("has_weather", True))
    global MIN_DAYS_CUR
    MIN_DAYS_CUR = int(cfg.get("min_days", MIN_DAYS))
    CLUSTER_CFG.clear()
    CLUSTER_CFG.update({k: cfg[k] for k in ("cluster_names", "cluster_neutral") if k in cfg})
    if long.empty:
        raise SystemExit("미터 데이터가 없습니다 (buildings.csv의 building_id와 meters.csv가 맞는지 확인)")
    print(f"입력: {ds.source} · 건물 {len(b)} · 미터 {sorted(long.meter.unique())}")
    start, end = long.ts.min().floor("D"), long.ts.max().floor("D") + pd.Timedelta(hours=23)
    hours = pd.date_range(start, end, freq="h")
    days = pd.date_range(start, end.floor("D"), freq="D")
    weather = hourly_weather(ds.weather, b.site_id.unique(), hours)
    cal = calendar(b, days, cfg)
    long, quality = clean(long, b)
    long = long.merge(weather, on=["site_id", "ts"], how="left")
    d = daily(long, weather, cal)
    model, coefs = fit_expected(d)
    prof, shape = profiles(long, d, coefs, b, cal)
    prof = prof[prof.building_id.isin(set(model.building_id))].reset_index(drop=True)
    pos = pin_layout(prof)
    prof["x_pct"] = prof.building_id.map(lambda i: pos[i][0])
    prof["y_pct"] = prof.building_id.map(lambda i: pos[i][1])
    keep = set(prof.building_id) & set(model.building_id)  # 모델이 하나라도 있는 건물
    long = long[long.building_id.isin(keep)]
    model = model[model.building_id.isin(keep)]

    long[["building_id", "ts", "meter", "value", "is_outlier", "air_temp"]].to_parquet(out_dir / "energy_hourly.parquet", index=False)
    model.drop(columns="site_id").to_parquet(out_dir / "energy_daily.parquet", index=False)
    coefs[coefs.building_id.isin(keep)].to_parquet(out_dir / "model_coefs.parquet", index=False)
    prof.to_parquet(out_dir / "buildings.parquet", index=False)
    shape.to_parquet(out_dir / "load_shape.parquet", index=False)

    sites = prof.site_id.value_counts()
    default_site = cfg.get("default_site") if cfg.get("default_site") in sites.index else (
        "Bull" if "Bull" in sites.index else sites.index[0])
    today = cfg.get("today") or pick_today(model, default_site)
    meters = [m for m in sorted(set(long.meter), key=lambda x: (adapters.BDG2_METERS + [x]).index(x))]
    meta = {
        "name": cfg.get("name"), "source": ds.source,
        "today": today, "site": default_site, "default_site": default_site, "sites": sorted(sites.index),
        "period": [start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")], "meters": meters, "has_weather": HAS_WEATHER,
        "unit_note": cfg.get("unit_note", "kWh(증기·냉수·온수·가스는 열량 환산값으로 가정). 단위가 다른 건물×미터는 제외"),
        "data_quality": {"rows": int(len(long)), "buildings": int(len(keep)), **quality},
        "clusters": prof.cluster.dropna().value_counts().to_dict(),
        **({k: cfg[k] for k in ("domain", "break_label", "weekend", "holiday") if k in cfg}),
    }
    (out_dir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2))
    print(json.dumps({k: v for k, v in meta.items() if k != "sites"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
