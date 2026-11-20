"""7·8번용 가상 데이터. 실제 데이터가 아니다 — 화면·답변에서 '가상'으로 표시해야 한다.

    python data_prep/build_virtual.py

- IT관 = BDG2 Moose_education_Marina (대학 강의동 6,000㎡, 12/09~10 주말 이상 사용이 실제로 있음)
- 캠퍼스 = BDG2 Moose 사이트 건물 (전기 미터가 있는 13개). BDG2 위치는 익명화돼 모두 같은 좌표라 핀 위치는 임의 배치
- 방별 IDU 전력 합계 = 해당 시각 IT관 실제 전기 사용량. 평소보다 많은 부분은 비어 있는 방 두 곳(303 실습실, 309 세미나실)에 몰아 준다
  → "어느 방이 문제인가" 데모가 실제 이상 시각과 맞는다

출력:
    output/team2_idu_status/part.parquet   IDU×시간 (2017-11-15 ~ 2017-12-15)
    static/floorplan.json, static/campus_pins.json   → A가 frontend/public/ 에 복사
"""
import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

IT_BUILDING = "Moose_education_Marina"
CAMPUS_SITE = "Moose"
START, END = pd.Timestamp("2017-11-15"), pd.Timestamp("2017-12-15 23:00")
HISTORY_DAYS = 28
CULPRITS = ["303", "309"]   # 이상 사용량을 받는 방 (비어 있을 때만)
SEED = 7

# room_id, 용도, x, y, w, h (층 평면 0~100 좌표), 켜졌을 때 면적당 강도
ROOMS = [
    ("301", "강의실", 0, 0, 20, 42, 1.0),
    ("302", "강의실", 20, 0, 20, 42, 1.0),
    ("303", "실습실", 40, 0, 22, 42, 1.6),
    ("304", "실습실", 62, 0, 20, 42, 1.6),
    ("305", "서버실", 82, 0, 18, 42, 3.0),
    ("306", "교수연구실", 0, 58, 12, 42, 0.8),
    ("307", "교수연구실", 12, 58, 12, 42, 0.8),
    ("308", "대학원연구실", 24, 58, 20, 42, 1.2),
    ("309", "세미나실", 44, 58, 16, 42, 1.0),
    ("310", "학과사무실", 60, 58, 16, 42, 0.9),
    ("311", "학생라운지", 76, 58, 24, 42, 0.7),
]

# 캠퍼스 핀 이름 (면적 큰 순서). IT관은 따로 지정
CAMPUS_NAMES = ["본관", "중앙도서관", "공학관", "자연과학관", "인문관", "사회과학관", "경영관",
                "학생회관", "기계관", "화학관", "예술관", "약학관"]


def occupancy(room_use, ts, off_day, rng):
    """시간별 재실 여부. 수업·근무 시간표를 날짜마다 무작위로 만든다 (seed 고정)."""
    h = ts.hour
    if room_use == "서버실":
        return False
    if off_day:
        if room_use == "대학원연구실":
            return 13 <= h < 19 and rng.random() < 0.5
        if room_use == "학생라운지":
            return 10 <= h < 18 and rng.random() < 0.3
        return False
    if room_use == "강의실":
        return any(s <= h < s + 2 for s in (9, 11, 14, 16)) and rng.random() < 0.75
    if room_use == "실습실":
        return 9 <= h < 21 and rng.random() < 0.7
    if room_use == "교수연구실":
        return 9 <= h < 19 and rng.random() < 0.8
    if room_use == "대학원연구실":
        return 9 <= h < 23 and rng.random() < 0.85
    if room_use == "세미나실":
        return h in (10, 11, 15, 16) and rng.random() < 0.4
    if room_use == "학과사무실":
        return 9 <= h < 18
    if room_use == "학생라운지":
        return 8 <= h < 22 and rng.random() < 0.6
    return False


def build_idu(out: Path) -> pd.DataFrame:
    hourly = pd.read_parquet(out / "team2_energy" / "meter=electricity",
                             filters=[("building_id", "==", IT_BUILDING)],
                             columns=["timestamp", "value", "air_temp", "is_outlier"])
    hourly = hourly[~hourly.is_outlier].set_index("timestamp").sort_index()
    daily = pd.read_parquet(out / "team2_energy_daily", filters=[("building_id", "==", IT_BUILDING),
                                                                 ("meter", "==", "electricity")])
    off_days = set(pd.to_datetime(daily[daily.is_holiday | daily.is_weekend].date))

    # 평소 수준 = 직전 4주 같은 요일 유형(평일/휴일)·같은 시각의 중앙값
    h = hourly.loc[START - pd.Timedelta(days=HISTORY_DAYS):END].copy()
    h["off"] = h.index.normalize().isin(off_days)
    h["hour"] = h.index.hour
    normal = []
    for ts, r in h.loc[START:].iterrows():
        past = h.loc[ts - pd.Timedelta(days=HISTORY_DAYS):ts - pd.Timedelta(hours=1)]
        same = past[(past.hour == r.hour) & (past.off == r.off)].value
        normal.append(same.median() if len(same) else r.value)
    h = h.loc[START:].assign(normal=normal)
    # 이상 모델이 이상으로 본 날(z>2)에만 초과분을 빈 방에 준다. 그 외 날의 작은 흔들림은 평소 사용으로 나눈다
    model = pd.read_parquet(out / "team2_daily_model", filters=[("building_id", "==", IT_BUILDING),
                                                               ("meter", "==", "electricity")])
    anomaly_days = set(pd.to_datetime(model[model.residual_z > 2].date))
    floor = h.normal.quantile(0.05)  # 밤에도 늘 쓰는 기저 (환기·대기전력·서버) → 면적대로 모든 방에

    area = {rid: w * hh * (2.0 if use == "서버실" else 1.0) for rid, use, x, y, w, hh, k in ROOMS}
    rng = np.random.default_rng(SEED)
    setpoint = {rid: (18.0 if use == "서버실" else round(rng.uniform(21, 23.5), 1))
                for rid, use, *_ in ROOMS}
    rows = []
    for ts, r in h.iterrows():
        occ = {rid: occupancy(use, ts, r.off, rng) for rid, use, *_ in ROOMS}
        culprits = [c for c in CULPRITS if not occ[c]]
        excess = max(r.value - r.normal, 0.0) if ts.normalize() in anomaly_days and culprits else 0.0
        share = dict(zip(culprits, [0.7, 0.3] if len(culprits) == 2 else [1.0]))
        rest = r.value - excess
        base = min(rest, floor)
        active = {rid: w * hh * k for rid, use, x, y, w, hh, k in ROOMS if occ[rid]} or area
        for rid, use, *_ in ROOMS:
            extra = excess * share.get(rid, 0.0)
            kwh = (base * area[rid] / sum(area.values())
                   + (rest - base) * active.get(rid, 0.0) / sum(active.values()) + extra)
            on = occ[rid] or use == "서버실" or extra > 0
            sp = setpoint[rid]
            if on:
                indoor = sp + rng.normal(0, 0.4)
            else:  # 꺼진 방은 바깥 기온 쪽으로 서서히 떨어진다
                indoor = sp - min(6.0, max(sp - r.air_temp, 0) * 0.15) + rng.normal(0, 0.3)
            rows.append((ts, IT_BUILDING, rid, f"IDU-3F-{rid}", "ON" if on else "OFF",
                         sp, round(indoor, 1), kwh, bool(occ[rid])))
    idu = pd.DataFrame(rows, columns=["timestamp", "building_id", "room_id", "idu_id", "power_state",
                                      "setpoint_c", "indoor_temp_c", "power_kwh", "occupied"])
    # 방별 합계 = 건물 실제 값 (규칙 확인)
    check = idu.groupby("timestamp").power_kwh.sum() - h.value
    assert check.abs().max() < 1e-6, check.abs().max()
    idu["power_kwh"] = idu.power_kwh.round(3)
    return idu


def floorplan():
    return {
        "building": "IT관",
        "bdg2_id": IT_BUILDING,
        "floor": 3,
        "virtual": True,
        "rooms": [{"room_id": rid, "use": use, "x": x, "y": y, "w": w, "h": hh, "idu_id": f"IDU-3F-{rid}"}
                  for rid, use, x, y, w, hh, _ in ROOMS],
    }


def campus_pins(out: Path):
    b = pd.read_parquet(out / "team2_building")
    b = b[(b.site_id == CAMPUS_SITE) & b.meters.str.contains("electricity")]
    others = b[b.building_id != IT_BUILDING].sort_values("sqm", ascending=False)
    names = dict(zip(others.building_id, CAMPUS_NAMES))
    names[IT_BUILDING] = "IT관"
    pins = []
    ids = [IT_BUILDING] + list(others.building_id)
    for i, bid in enumerate(ids):
        col, row = i % 5, i // 5   # 5열 격자. 실제 지도 이미지에 맞춰 A가 x_pct·y_pct를 고친다
        sub = b.set_index("building_id").sub_use[bid]
        pins.append({"name": names.get(bid, bid), "bdg2_id": bid,
                     "x_pct": 14 + col * 18, "y_pct": 20 + row * 28,
                     "use": "강의·실습동" if bid == IT_BUILDING else
                            {"College Classroom": "강의동", "College Laboratory": "실험동"}.get(sub, "교육시설")})
    return pins


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / "output")
    args = ap.parse_args()
    static = Path(__file__).parent / "static"
    static.mkdir(exist_ok=True)

    idu = build_idu(args.out)
    path = args.out / "team2_idu_status" / "part.parquet"
    path.parent.mkdir(parents=True, exist_ok=True)
    idu.to_parquet(path, index=False, coerce_timestamps="ms", allow_truncated_timestamps=True)
    culprit_on = idu[idu.room_id.isin(CULPRITS) & (idu.power_state == "ON") & ~idu.occupied]
    print(f"team2_idu_status: {len(idu):,} 행, 빈 방 가동 {culprit_on.timestamp.nunique()}시간 "
          f"(날짜 {sorted(culprit_on.timestamp.dt.date.astype(str).unique())[:8]} ...)")

    (static / "floorplan.json").write_text(json.dumps(floorplan(), ensure_ascii=False, indent=2))
    pins = campus_pins(args.out)
    (static / "campus_pins.json").write_text(json.dumps(pins, ensure_ascii=False, indent=2))
    print(f"static: floorplan.json 방 {len(ROOMS)}개, campus_pins.json 핀 {len(pins)}개")


if __name__ == "__main__":
    main()
