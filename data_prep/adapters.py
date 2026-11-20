"""입력 데이터 어댑터: 어떤 원본이든 공통 형식(Dataset)으로 바꾼다. build.py는 Dataset만 본다.

지원 형식 (폴더를 자동 판별)
1. 표준 CSV (새 데이터는 이 형식만 맞추면 된다 — docs/data-format.md)
   buildings.csv : building_id, site, use, sqm  [+ name, country]
   meters.csv    : building_id, timestamp, meter, value(kWh)        ← long 형식
   weather.csv   : site, timestamp, air_temp(℃)                      ← 없으면 기온 보정 없이 동작
   dataset.json  : (선택) 이름·나라·방학·기본 캠퍼스 등
   열 이름은 한국어 별칭도 받는다(건물ID, 캠퍼스, 용도, 연면적, 시각, 미터, 사용량, 기온 …).
2. BDG2: metadata.csv + 미터별 wide CSV(<meter>.csv 또는 meters/cleaned/<meter>_cleaned.csv) + weather.csv
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import pandas as pd

# 앱이 아는 미터 이름. 다른 이름도 그대로 통과하지만 화면에는 원래 이름으로 보인다.
METER_ALIASES = {
    "전기": "electricity", "전력": "electricity", "elec": "electricity", "electric": "electricity",
    "냉수": "chilledwater", "냉방": "chilledwater", "chilled_water": "chilledwater",
    "증기": "steam", "스팀": "steam",
    "온수": "hotwater", "hot_water": "hotwater", "난방": "hotwater",
    "가스": "gas", "도시가스": "gas",
}
COL_ALIASES = {
    "building_id": ["building_id", "건물id", "건물ID", "건물_id", "bid", "id"],
    "name": ["name", "건물명", "이름", "building_name"],
    "site": ["site", "site_id", "캠퍼스", "사이트", "campus"],
    "use": ["use", "용도", "primary_use", "usage"],
    "sqm": ["sqm", "연면적", "면적", "area_m2", "floor_area"],
    "country": ["country", "나라", "국가"],
    "timezone": ["timezone", "tz", "시간대"],
    "timestamp": ["timestamp", "ts", "time", "datetime", "시각", "일시", "측정시각"],
    "meter": ["meter", "미터", "에너지원", "energy_type"],
    "value": ["value", "kwh", "사용량", "usage_kwh", "consumption"],
    "air_temp": ["air_temp", "airTemperature", "temp", "temperature", "기온"],
}
TZ_COUNTRY = {"Europe/London": "GB", "Europe/Dublin": "IE", "Asia/Seoul": "KR"}
BDG2_METERS = ["electricity", "steam", "chilledwater", "hotwater", "gas"]
KNOWN_METERS = BDG2_METERS
DEFAULT_CONFIG = {
    "name": "에너지 데이터",
    "country": "US",
    # 학기 외 기간(방학) — 교육 건물은 기온보다 학사일정 영향이 크다. 다른 용도면 [] 로 끈다
    "breaks": [["05-15", "08-20"], ["12-16", "01-15"]],
    # 공휴일 외에 운영을 쉬는 기간(연말연시 등)
    "closures": [["12-23", "01-02"]],
    "default_site": None,
    "today": None,
}


@dataclass
class Dataset:
    buildings: pd.DataFrame  # building_id, name, site_id, use, sqm, country
    long: pd.DataFrame  # building_id, site_id, ts, meter, value
    weather: pd.DataFrame  # site_id, ts, air_temp (비어 있을 수 있음)
    config: dict = field(default_factory=dict)
    source: str = ""


def _rename(df: pd.DataFrame, want: list[str], where: str) -> pd.DataFrame:
    low = {c.lower().strip(): c for c in df.columns}
    ren = {}
    for key in want:
        for alias in COL_ALIASES.get(key, [key]):
            if alias.lower() in low:
                ren[low[alias.lower()]] = key
                break
    df = df.rename(columns=ren)
    return df


def _need(df: pd.DataFrame, cols: list[str], where: str) -> None:
    miss = [c for c in cols if c not in df.columns]
    if miss:
        raise ValueError(f"{where}: 필요한 열이 없습니다 {miss} (가진 열: {list(df.columns)})")


def load_config(folder: Path) -> dict:
    cfg = dict(DEFAULT_CONFIG)
    f = folder / "dataset.json"
    if f.exists():
        cfg.update(json.loads(f.read_text()))
    return cfg


# ---------------- 1. 표준 CSV ----------------
def _read(f: Path) -> pd.DataFrame:
    """모든 열을 문자열로 읽는다('001' 같은 ID 보존). 숫자는 필요한 열만 변환."""
    return pd.read_csv(f, dtype=str, keep_default_na=True)


def _parse_ts(col: pd.Series, tz: str) -> pd.Series:
    """시각 파싱. 형식이 섞여 있어도 행마다 읽는다. 시간대가 붙은 값(+09:00, Z)은 캠퍼스 현지 시각으로 바꿔 시간대를 떼고,
    시간대 없는 값은 이미 현지 시각으로 본다."""
    s = col.astype(str).str.strip()
    aware = s.str.contains(r"(?:Z|[+-]\d{2}:?\d{2})$", regex=True)
    out = pd.Series(pd.NaT, index=s.index, dtype="datetime64[ns]")
    if (~aware).any():
        out[~aware] = pd.to_datetime(s[~aware], format="mixed", errors="coerce")
    if aware.any():
        out[aware] = pd.to_datetime(s[aware], format="mixed", utc=True, errors="coerce").dt.tz_convert(tz).dt.tz_localize(None)
    return out


def load_standard(folder: Path) -> Dataset:
    cfg = load_config(folder)
    tz = cfg.get("timezone", "Asia/Seoul")
    b = _rename(_read(folder / "buildings.csv"), list(COL_ALIASES), "buildings.csv")
    _need(b, ["building_id", "site", "use", "sqm"], "buildings.csv")
    b["building_id"] = b.building_id.astype(str).str.strip()
    b["site"] = b.site.astype(str).str.strip()
    b["sqm"] = pd.to_numeric(b.sqm, errors="coerce")
    bad_sqm = ~(b.sqm > 0) | ~np.isfinite(b.sqm)
    if bad_sqm.any():
        print(f"경고: 연면적이 0·음수·빈 값인 건물 {int(bad_sqm.sum())}개 → 면적당 지표·단위 검사에서 제외 (예: {b.building_id[bad_sqm].tolist()[:3]})")
        b.loc[bad_sqm, "sqm"] = np.nan
    if b.building_id.duplicated().any():
        raise ValueError(f"buildings.csv: building_id 중복 {b.building_id[b.building_id.duplicated()].tolist()[:5]}")
    if "name" not in b.columns:
        b["name"] = b.building_id
    if "country" not in b.columns:
        b["country"] = b["timezone"].map(TZ_COUNTRY) if "timezone" in b.columns else None
    b["country"] = b["country"].fillna(cfg["country"])
    b = b.rename(columns={"site": "site_id"})[["building_id", "name", "site_id", "use", "sqm", "country"]]
    if b.name.duplicated().any():  # 이름이 겹치면 '이름(캠퍼스)'로 구분
        dup = b.name.duplicated(keep=False)
        b.loc[dup, "name"] = b.loc[dup, "name"] + "(" + b.loc[dup, "site_id"] + ")"

    m = _rename(_read(folder / "meters.csv"), ["building_id", "timestamp", "meter", "value"], "meters.csv")
    _need(m, ["building_id", "timestamp", "meter", "value"], "meters.csv")
    m["building_id"] = m.building_id.astype(str).str.strip()
    m["meter"] = m.meter.astype(str).str.strip().map(lambda x: METER_ALIASES.get(x, METER_ALIASES.get(x.lower(), x.lower())))
    unknown_m = sorted(set(m.meter) - set(KNOWN_METERS) - set(cfg.get("extra_meters", [])))
    if unknown_m:
        raise ValueError(f"meters.csv: 모르는 미터 이름 {unknown_m} — 전기·냉수·증기·온수·가스 중 하나로 쓰거나 "
                         f"dataset.json의 extra_meters에 등록하세요")
    m["raw_ts"] = _parse_ts(m.timestamp, tz)
    m["value"] = pd.to_numeric(m.value, errors="coerce")
    bad_ts = m.raw_ts.isna()
    if bad_ts.any():
        print(f"경고: 읽을 수 없는 시각 {int(bad_ts.sum())}행 건너뜀 (예: {m.timestamp[bad_ts].tolist()[:2]})")
        m = m[~bad_ts]
    dup = m.duplicated(["building_id", "meter", "raw_ts"])
    if dup.any():
        print(f"경고: 같은 건물·미터·시각 중복 {int(dup.sum())}행 → 첫 행만 사용")
        m = m[~dup]
    # 원래 측정 간격(예: 15분)을 알아내 시간마다 표본이 다 있을 때만 합계를 인정한다(빠진 표본을 0으로 보지 않음)
    m = m.sort_values(["building_id", "meter", "raw_ts"])
    step = m.groupby(["building_id", "meter"]).raw_ts.diff().dt.total_seconds()
    per = step.groupby([m.building_id, m.meter]).transform("median").fillna(3600).clip(lower=60, upper=3600)
    m["need"] = (3600 / per).round().astype(int)
    m["ts"] = m.raw_ts.dt.floor("h")
    h = m.groupby(["building_id", "meter", "ts"], as_index=False).agg(value=("value", lambda v: v.sum(min_count=1)),
                                                                     n=("value", "count"), need=("need", "first"))
    short = h.n < h.need
    if short.any():
        print(f"안내: 표본이 덜 찬 시간 {int(short.sum())}개는 결측으로 처리(보간 대상)")
    h.loc[short, "value"] = np.nan
    m = h[["building_id", "meter", "ts", "value"]]
    long = m.merge(b[["building_id", "site_id"]], on="building_id", how="inner")
    unknown = set(m.building_id) - set(b.building_id)
    if unknown:
        print(f"경고: buildings.csv에 없는 건물 {len(unknown)}개의 미터는 건너뜀 (예: {sorted(unknown)[:3]})")

    wf = folder / "weather.csv"
    if wf.exists():
        w = _rename(_read(wf), ["site", "timestamp", "air_temp"], "weather.csv")
        _need(w, ["site", "timestamp", "air_temp"], "weather.csv")
        w = pd.DataFrame({"site_id": w.site.astype(str).str.strip(), "ts": _parse_ts(w.timestamp, tz).dt.floor("h"),
                          "air_temp": pd.to_numeric(w.air_temp, errors="coerce")})
        w = w.groupby(["site_id", "ts"], as_index=False).air_temp.mean()
    else:
        print("안내: weather.csv 없음 → 기온 보정 없이 주말·휴일·방학만으로 예상 사용량을 만든다")
        w = pd.DataFrame(columns=["site_id", "ts", "air_temp"])
    cfg["has_weather"] = bool(len(w))
    return Dataset(b, long[["building_id", "site_id", "ts", "meter", "value"]], w, cfg, f"표준 CSV ({folder})")


# ---------------- 2. BDG2 ----------------
def _bdg2_path(folder: Path, kind: str) -> Path:
    for p in (folder / f"{kind}.csv", folder / kind / f"{kind}.csv", folder / "meters" / "cleaned" / f"{kind}_cleaned.csv",
              folder / "meters" / "raw" / f"{kind}.csv"):
        if p.exists():
            return p
    return folder / f"{kind}.csv"


def load_bdg2(folder: Path, use: str | None = "Education") -> Dataset:
    cfg = load_config(folder)
    cfg.setdefault("name", "BDG2")
    if cfg.get("name") == DEFAULT_CONFIG["name"]:
        cfg["name"] = f"BDG2 {use or ''} 건물".strip()
    m = pd.read_csv(_bdg2_path(folder, "metadata"))
    b = m[m.primaryspaceusage == use].copy() if use else m.copy()
    b["name"] = b.building_id.str.split("_").str[-1]
    b["country"] = b.timezone.map(TZ_COUNTRY).fillna("US")
    b = b.rename(columns={"sub_primaryspaceusage": "use"})[["building_id", "name", "site_id", "use", "sqm", "country"]]
    if b.name.duplicated().any():
        dup = b.name.duplicated(keep=False)
        b.loc[dup, "name"] = b.loc[dup, "name"] + "(" + b.loc[dup, "site_id"] + ")"
    ids = set(b.building_id)
    parts = []
    for meter in BDG2_METERS:
        f = _bdg2_path(folder, meter)
        if not f.exists():
            continue
        cols = [c for c in pd.read_csv(f, nrows=0).columns if c in ids]
        if not cols:
            continue
        w = pd.read_csv(f, usecols=["timestamp"] + cols, parse_dates=["timestamp"])
        long = w.melt(id_vars="timestamp", var_name="building_id", value_name="value").rename(columns={"timestamp": "ts"})
        long["meter"] = meter
        parts.append(long)
    long = pd.concat(parts, ignore_index=True).merge(b[["building_id", "site_id"]], on="building_id")
    wr = pd.read_csv(_bdg2_path(folder, "weather"), usecols=["timestamp", "site_id", "airTemperature"], parse_dates=["timestamp"])
    w = wr.rename(columns={"timestamp": "ts", "airTemperature": "air_temp"})
    w = w[w.site_id.isin(set(b.site_id))].drop_duplicates(["site_id", "ts"])
    cfg["has_weather"] = True
    return Dataset(b, long[["building_id", "site_id", "ts", "meter", "value"]], w, cfg, f"BDG2 ({folder})")


def load(folder: Path | str, use: str | None = "Education") -> Dataset:
    """폴더 안 파일로 형식을 판별해 읽는다."""
    folder = Path(folder)
    if (folder / "buildings.csv").exists() and (folder / "meters.csv").exists():
        return load_standard(folder)
    if _bdg2_path(folder, "metadata").exists():
        return load_bdg2(folder, use)
    raise FileNotFoundError(f"{folder}: buildings.csv+meters.csv(표준) 또는 metadata.csv(BDG2)가 없습니다")
