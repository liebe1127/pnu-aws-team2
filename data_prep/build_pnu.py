"""부산대 장전캠퍼스 2026-01~10 월·일·시간 가상 전기·가스 데이터 생성 (spec: .kiro/specs/pnu-synthetic-data).

입력 (--src, 저장소 밖 자료 폴더):
    csv/부산대_장전캠_건물목록.csv          건물 64개 + 연면적 (부산대 시설과 건물현황)
    csv/전남대_건물별_전기사용량_2020_01-10.csv  짝 건물 월 사용량 (전남대 공개 표)
    csv/부산_2026년_1-10월_기후특성_요약.csv   부울경 월평균기온·평년차
    csv/부산대_IT관_강의실시간표_2026_전체통합.csv
    csv/01.전기에너지_*.csv, csv/02. 가스에너지_*.csv   국토부 건물에너지 (장전동, 2025-01~2026-07 월별)
    csv/부산대_부산캠퍼스_건물현황_시설과.csv  캠퍼스 전체 연면적 (가스 몫 계산)
    floorplan/IT관_층별도면.json
    python data_prep/build_pnu.py --src "../data"
출력: data/pnu/*.csv·parquet + meta_pnu.json + anomalies.json, 짝 표는 <src>/csv/부산대_전남대_짝표.csv 에도 저장
일·시간 단위는 월 값을 BDG2 실제 건물(부산과 기후 비슷한 사이트)의 실제 하루 기록 모양으로 나눈 것 (build_pnu_time.py, BDG2 data/*.parquet 필요)

건물 월 전기 E(b,m) = k(b) × C(b,m) × A(묶음,m) × T(m)   (design.md 3.1)
  → 캠퍼스 월별 모양을 부산대 실측(장전동 산30 전기)으로 맞춤. 10개월 합·건물 사이 비율은 유지 (design.md 3.5)
건물 월 가스 = 장전동 산30 가스 실측 × (64개 건물 연면적 ÷ 캠퍼스 연면적) × 건물 연면적 비율
IT관 방 월 사용량 = 상시(서버 고정 + 용도별 면적) + 활동(수업 시간 × 면적), 매월 방 합계 = IT관 값 (design.md 3.2)
모든 값은 가상 데이터다. 실제 부산대 사용량이 아니다.
"""
from __future__ import annotations

import argparse
import calendar
import json
import re
from pathlib import Path

import holidays
import numpy as np
import pandas as pd

from build_pnu_time import split_time, validate_time

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "pnu"
MONTHS = [f"2026-{m:02d}" for m in range(1, 11)]
IT_CODE = "102"
LABEL = "가상 데이터 (부산대 장전캠 실측 월 총량·모양 + 전남대 건물 비율 + BDG2 하루 기록 기반)"
PNU_LOT = "부산광역시 금정구 장전동 산30"  # 장전캠 지번 (도로명 부산대학로63번길 2-1)
ENERGY_FILES = {"electricity": "01.전기에너지_*.csv", "gas": "02.*가스에너지_*.csv"}

# 전남대 묶음 (design.md 1.6). 값이 이상하거나 건물이 바뀐 사범대2호관/교육융합관, 프라임홀, 수의대2호관(빈 값)은 쓰지 않는다
CNU_GROUPS = {
    "공대": ["공대1호관 등 4동", "공대2,6호관 등 3동", "공대3호관", "공대4,7호관", "공대5호관"],
    "자연대": ["자연대1호관", "자연대2호관", "자연대3호관", "자연대4호관", "기초과학특성화과학관"],
    "공동실험관": ["공동실험관"],
    "정보전산원": ["정보전산원"],
    "도서관": ["도서관본관", "도서관별관, 열람실"],
    "인문대": ["인문대1호관", "인문대2호관", "인문대3호관"],
    "사회과학대학": ["사회과학대학"],
    "경영대": ["경영대1,2호관"],
    "법과대학": ["법과대학", "법학전문대학원"],
    "약대": ["약대1호관", "약대2호관"],
    "사범대": ["사범대1호관", "사범대3호관", "사범대4호관", "사범대5호관"],
    "예술대": ["예술대1호관", "예술대2호관", "예술대3호관", "조소신관"],
    "생활과학대학": ["생활과학대학"],
    "언어교육원": ["언어교육원"],
}
# 부산대 건물코드 → (묶음, 짝 근거). "가정" = 같은 용도 전남대 건물이 없어 가장 가까운 묶음을 쓴 것
PNU_MATCH = {
    **{c: ("공대", "공과대학 건물") for c in ["102", "103", "105", "107", "108", "201", "206", "207", "208",
                                          "303", "401", "405", "406", "407", "408", "410", "410-1"]},
    **{c: ("자연대", "자연과학 강의·연구동") for c in ["308", "309", "313", "414", "416", "501", "606", "607", "709"]},
    **{c: ("자연대", "가정: 산학·연구동") for c in ["506", "508"]},
    **{c: ("공동실험관", "공동 실험·기기동") for c in ["311", "312"]},
    "314": ("공대", "가정: 전산 실습동 (전남대 정보전산원은 데이터센터라 맞지 않음)"),
    **{c: ("도서관", "도서관") for c in ["420", "515"]},
    **{c: ("인문대", "인문 강의·연구동") for c in ["306", "307", "418"]},
    **{c: ("인문대", "가정: 체육·기숙·보육 시설") for c in ["511", "705", "706", "315", "211"]},
    **{c: ("사회과학대학", "사회과학 강의동") for c in ["421", "422"]},
    **{c: ("사회과학대학", "가정: 행정·학생복지·군사 시설") for c in ["205", "708", "310", "507", "605"]},
    **{c: ("경영대", "경영·경제") for c in ["514", "516"]},
    **{c: ("법과대학", "법학") for c in ["608", "609"]},
    "503": ("약대", "약학"),
    **{c: ("사범대", "사범") for c in ["417", "701"]},
    **{c: ("예술대", "예술·미술·음악·조형") for c in ["601", "703", "703-1", "704", "707"]},
    **{c: ("생활과학대학", "생활과학") for c in ["602", "603"]},
    **{c: ("언어교육원", "어학·국제") for c in ["209", "210"]},
}
# 면적이 다른 건물에 포함된 경우: 코드 → (본 건물, 나눠 갖는 비율) — 가정
AREA_SPLIT = {"605": ("606", 0.15), "705": ("706", 0.30)}
K_RANGE = (0.01, 4.0)
SHAPE_MIX = 0.5  # 월별 모양 = 묶음 평균 모양과 짝 건물 하나의 모양을 반반 섞는다 (같은 묶음 건물끼리 똑같지 않게)
COVID_A_RANGE = (0.8, 1.3)  # 2019/2020 비율로 정한 코로나 보정 계수의 허용 범위
TEMP_COEF = 0.03  # 평년보다 1℃ 덥(추우)면 냉(난)방 달 사용량 3% 증가 — 가정
COOL_MONTHS, HEAT_MONTHS = {6, 7, 8, 9}, {1, 2}

# IT관 방 분배 (design.md 3.2) — 모두 가정값
IT_FLOORS = 11  # 지하 1 + 지상 10
FIXED_KW = {"105": 25.0, "102": 3.0}  # 서버실, MDF실 상시 kW
USE_INTENSITY = {"연구실": 2.0, "실습실": 1.5, "설비": 1.0, "교수연구실": 1.0, "사무실": 1.0, "공용": 0.8,
                 "강의실": 0.4, "세미나실": 0.4, "화장실": 0.3, "코어": 0.3, "외부": 0.0}
CLASS_KW_PER_SQM = 0.05  # 수업 중 추가 부하 50 W/㎡ (조명 10 + 냉난방 30 + 기기 10) — 가정, 125㎡ 강의실 ≈ 6 kW
THESIS_WEIGHT = 0.3  # '논문연구' 슬롯은 실제 재실이 아니므로 낮게
TERMS = [("1학기", "2026-03-03", "2026-06-22"), ("여름계절수업", "2026-06-25", "2026-07-21"),
         ("2학기", "2026-09-01", "2026-10-31")]  # 여름도약(07-22~08-18)은 IT관 시간표가 없어 방학 처리
SEMESTER_MONTHS = ["2026-03", "2026-04", "2026-05", "2026-06", "2026-09", "2026-10"]
DAY = {"월": 0, "화": 1, "수": 2, "목": 3, "금": 4, "토": 5}

# 데모용 심은 이상 (design.md 3.3). 정답은 anomalies.json
ANOMALIES = [
    {"id": "A1", "level": "room", "building_code": IT_CODE, "room_id": "310", "month": "2026-08",
     "story": "방학(8월, 수업 0시간)인데 IT관 310 SW실습실 사용량이 학기 중 최고 달보다 많음",
     "rule": "8월 값 = 학기 달(3~6·9~10월) 최댓값 × 1.5, 늘어난 만큼 IT관 합계도 증가"},
    # A3: IT관 강의·연구층(3~10층) 공조가 수업 없는 시간에도 돈다. 2026-11-21 데모 조정: 예전 A2(405 5월 × 2.0)는 근거 없는
    # 한 건물 배율이라 다른 건물을 다 가려서 뺐고, 이상을 시간표·부하 가정으로 설명되는 IT관으로 옮겼다 (design.md 3.3)
    {"id": "A3", "level": "floors", "building_code": IT_CODE, "floors": [3, 4, 5, 6, 7, 8, 9, 10], "month": "2026-10",
     "start": "2026-10-19", "end": "2026-10-31",
     "uses": ["강의실", "실습실", "연구실", "교수연구실", "세미나실", "사무실"], "w_per_sqm": 30.0,
     "story": "10월 19일(월)부터 IT관 3~10층 냉난방이 밤·주말에도 꺼지지 않음 (공조 야간 정지 스케줄 누락, 지난주 야간 사용량 급증)",
     "rule": "3~10층 냉난방 대상 방(강의·실습·연구·교수연구·세미나·사무)에 수업 없는 시간(평일 23~8시, 주말·공휴일)마다 "
             "면적 × 30 W/㎡ 추가 (30 W/㎡ = 수업 중 냉난방 부하 가정과 같은 값, CLASS_KW_PER_SQM 분해)"},
]
AFTER_HOURS = (23, 8)  # 평일 이 시각부터 다음 날 이 시각 전까지 + 주말·공휴일 하루 종일 = 수업 없는 시간 (A3, 시간표 마지막 수업 22:00~22:30)


def after_hours(start: str, end: str) -> pd.DatetimeIndex:
    """start~end 중 수업 없는 시간(평일 23~8시, 주말·공휴일). 대상 층 방은 시간표에 이 시간 수업이 없다(split_time에서 확인)."""
    kr = holidays.KR(years=2026)
    h = pd.date_range(start, pd.Timestamp(end) + pd.Timedelta(hours=23), freq="h")
    off = (h.day_of_week >= 5) | pd.Index(h.date).map(lambda d: d in kr).to_numpy()
    return h[off | (h.hour >= AFTER_HOURS[0]) | (h.hour < AFTER_HOURS[1])]


def n_buildings(name: str) -> int:
    """전남대 표의 '공대1호관 등 4동', '공대4,7호관'처럼 여러 동을 합친 값을 동 수로 나누기 위해."""
    if m := re.search(r"등 (\d+)동", name):
        return int(m.group(1))
    if m := re.search(r"(\d+(?:,\d+)+)호관", name):
        return len(m.group(1).split(","))
    return 1


def load_cnu(src: Path) -> pd.DataFrame:
    d = pd.read_csv(src / "csv/전남대_건물별_전기사용량_2020_01-10.csv")
    d["n"] = d["건물명"].map(n_buildings)
    d["kwh"] = d["사용량_kwh"] / d["n"]
    d["kwh_prev"] = d["전년동월_사용량_kwh"] / d["n"]
    d["month"] = d["연월"].str[5:].astype(int)
    member = {b: g for g, bs in CNU_GROUPS.items() for b in bs}
    d["group"] = d["건물명"].map(member)
    d = d.dropna(subset=["group", "kwh"])
    assert set(d["group"]) == set(CNU_GROUPS), "전남대 묶음 중 값이 없는 묶음이 있다"
    return d


def group_tables(cnu: pd.DataFrame):
    level = cnu.pivot_table(index="group", columns="month", values="kwh", aggfunc="mean")
    # 코로나 보정: 묶음 합계로 2019/2020 비율. 1~2월은 코로나 전이라 1.0, 원본 전년 값 오류를 줄이려 범위로 자른다
    s = cnu.groupby(["group", "month"])[["kwh", "kwh_prev"]].sum()
    a = (s["kwh_prev"] / s["kwh"]).unstack().clip(*COVID_A_RANGE)
    a[[1, 2]] = 1.0
    shape = cnu.pivot_table(index="건물명", columns="month", values="kwh")
    shape = shape.div(shape.mean(axis=1), axis=0)
    return level, a, shape


def temp_factor(src: Path) -> pd.Series:
    c = pd.read_csv(src / "csv/부산_2026년_1-10월_기후특성_요약.csv", dtype=str)
    anom = pd.to_numeric(c["평년비교_C"].replace("+", "1.0"), errors="coerce").fillna(0.0)  # "+"만 있는 달은 +1.0 (가정)
    t = {}
    for m, x in zip(c["월"].str[5:].astype(int), anom):
        t[m] = 1 + TEMP_COEF * (max(x, 0) if m in COOL_MONTHS else max(-x, 0) if m in HEAT_MONTHS else 0)
    return pd.Series(t).reindex(range(1, 11)).fillna(1.0)


def buildings(src: Path) -> pd.DataFrame:
    b = pd.read_csv(src / "csv/부산대_장전캠_건물목록.csv", dtype={"건물코드": str})
    b = b.rename(columns={"건물코드": "building_code", "건물명": "name", "연면적_sqm": "sqm"})
    missing = set(b.building_code) ^ set(PNU_MATCH)
    assert not missing, f"짝 표와 건물 목록이 다르다: {missing}"
    for code, (host, share) in AREA_SPLIT.items():
        host_sqm = b.loc[b.building_code == host, "sqm"].iloc[0]
        b.loc[b.building_code == code, "sqm"] = host_sqm * share
        b.loc[b.building_code == host, "sqm"] = host_sqm * (1 - share)
    assert b.sqm.notna().all()
    b["cnu_group"] = b.building_code.map(lambda c: PNU_MATCH[c][0])
    b["match_basis"] = b.building_code.map(lambda c: PNU_MATCH[c][1])
    b["assumed"] = b.match_basis.str.startswith("가정")
    # k = 연면적 ÷ 같은 묶음 '본래 짝' 건물들의 연면적 중앙값 (가정 건물은 중앙값 계산에서 뺀다)
    med = b[~b.assumed].groupby("cnu_group").sqm.median()
    b["k"] = (b.sqm / b.cnu_group.map(med)).clip(*K_RANGE).round(3)
    return b.sort_values("building_code").reset_index(drop=True)


def assign_members(b: pd.DataFrame) -> pd.Series:
    """묶음 안에서 연면적 순서대로 전남대 건물을 돌아가며 하나씩 짝짓는다 (월별 모양 다양화)."""
    out = {}
    for g, grp in b.groupby("cnu_group"):
        mem = CNU_GROUPS[g]
        for i, code in enumerate(grp.sort_values("sqm", ascending=False).building_code):
            out[code] = mem[i % len(mem)]
    return pd.Series(out)


def building_monthly(b, level, a, shape, t) -> pd.DataFrame:
    gshape = level.div(level.mean(axis=1), axis=0)
    rows = []
    for r in b.itertuples():
        mem = r.cnu_member
        for m in range(1, 11):
            mix = (1 - SHAPE_MIX) + SHAPE_MIX * shape.loc[mem, m] / gshape.loc[r.cnu_group, m]
            kwh = r.k * level.loc[r.cnu_group, m] * mix * a.loc[r.cnu_group, m] * t[m]
            rows.append({"building_code": r.building_code, "month": MONTHS[m - 1], "kwh": round(float(kwh), 1)})
    return pd.DataFrame(rows)


def class_days() -> pd.DataFrame:
    kr = holidays.KR(years=2026)
    days = pd.DataFrame({"date": pd.date_range("2026-01-01", "2026-10-31")})
    days["term"] = None
    for term, s, e in TERMS:
        days.loc[days.date.between(s, e), "term"] = term
    days["weekday"] = days.date.dt.day_of_week
    days.loc[days.date.dt.date.map(lambda x: x in kr), "term"] = None
    days["month"] = days.date.dt.strftime("%Y-%m")
    return days.dropna(subset=["term"])


def room_class_hours(src: Path) -> pd.DataFrame:
    """방 × 월 수업 시간 (30분 슬롯 × 가중치). 교수 이름 등 과목 정보는 가중치 판단에만 쓰고 저장하지 않는다."""
    tt = pd.read_csv(src / "csv/부산대_IT관_강의실시간표_2026_전체통합.csv", dtype={"강의실코드": str})
    tt["w"] = np.where(tt["과목정보"].str.contains("논문연구", na=False), THESIS_WEIGHT, 1.0)
    slot = tt.groupby(["학기", "강의실코드", "요일", "시간"]).w.max().reset_index()  # 같은 슬롯 중복 수업은 한 번
    per_wd = slot.groupby(["학기", "강의실코드", "요일"]).w.sum().mul(0.5).reset_index(name="hours")
    per_wd["weekday"] = per_wd["요일"].map(DAY)
    days = class_days()
    j = days.merge(per_wd, left_on=["term", "weekday"], right_on=["학기", "weekday"])
    return j.groupby(["강의실코드", "month"]).hours.sum().rename_axis(["room_id", "month"]).reset_index()


def it_rooms(src: Path, it_sqm: float) -> pd.DataFrame:
    fp = json.load(open(src / "floorplan/IT관_층별도면.json", encoding="utf-8"))
    floor_sqm = it_sqm / IT_FLOORS
    rows = [{**{k: r[k] for k in ["room_id", "floor", "name", "use", "x", "y", "w", "h"]},
             "area_sqm": round(r["w"] * r["h"] * floor_sqm, 1)} for f in fp["floors"] for r in f["rooms"]]
    df = pd.DataFrame(rows)
    df["room_id"] = df.room_id.astype(str)
    dup = df.room_id.duplicated(keep=False)  # 층마다 있는 '남화장실' 등은 '4F 남화장실'로 (IT관 3D 화면과 같은 규칙)
    df.loc[dup, "room_id"] = df.floor.astype(str) + "F " + df.room_id
    assert df.room_id.is_unique
    return df


def room_monthly(rooms: pd.DataFrame, it_month: pd.Series, ch: pd.DataFrame) -> pd.DataFrame:
    hours_in = {mo: calendar.monthrange(2026, int(mo[5:]))[1] * 24 for mo in MONTHS}
    base_w = rooms.use.map(USE_INTENSITY) * rooms.area_sqm
    base_w[rooms.room_id.isin(FIXED_KW)] = 0.0
    out = []
    for mo in MONTHS:
        total = it_month[mo]
        fixed = {rid: kw * hours_in[mo] for rid, kw in FIXED_KW.items()}
        h = rooms.room_id.map(ch[ch.month == mo].set_index("room_id").hours).fillna(0.0)
        act = h * rooms.area_sqm * CLASS_KW_PER_SQM
        base_total = total - act.sum() - sum(fixed.values())
        assert base_total > 0, f"{mo}: 상시 부하가 음수 — 고정·수업 부하 가정이 IT관 월 값보다 크다"
        kwh = base_total * base_w / base_w.sum() + act + rooms.room_id.map(fixed).fillna(0.0)
        out.append(pd.DataFrame({"room_id": rooms.room_id, "month": mo, "kwh": kwh.round(2), "class_hours": h,
                                 "kwh_fixed": rooms.room_id.map(fixed).fillna(0.0),
                                 "kwh_base": base_total * base_w / base_w.sum(),
                                 "kwh_class": act}))
    rm = pd.concat(out, ignore_index=True)
    return rm


def plant(bm: pd.DataFrame, rm: pd.DataFrame, rooms: pd.DataFrame) -> list[dict]:
    """심은 만큼을 kwh_extra(그 달 균등)·kwh_after(수업 없는 시간)에 따로 적어 둔다 (일·시간 나누기용, 저장하지 않음).
    방 이상은 IT관 건물 값에도 더하고 건물 kwh_extra에도 적는다(캠퍼스 월 모양 검사에서 빼도록)."""
    rec = []
    bm["kwh_extra"], rm["kwh_extra"], rm["kwh_after"] = 0.0, 0.0, 0.0
    for a in ANOMALIES:
        if a["level"] == "room":
            sel = (rm.room_id == a["room_id"])
            before = rm.loc[sel & (rm.month == a["month"]), "kwh"].iloc[0]
            target = 1.5 * rm.loc[sel & rm.month.isin(SEMESTER_MONTHS), "kwh"].max()
            delta = round(target - before, 2)
            rm.loc[sel & (rm.month == a["month"]), ["kwh", "kwh_extra"]] = [before + delta, delta]
            bsel = (bm.building_code == a["building_code"]) & (bm.month == a["month"])
            bm.loc[bsel, "kwh"] += delta
            bm.loc[bsel, "kwh_extra"] += delta
        elif a["level"] == "floors":
            n = len(after_hours(a["start"], a["end"]))
            target = rooms[rooms.floor.isin(a["floors"]) & rooms.use.isin(a["uses"])]
            add = (target.set_index("room_id").area_sqm * a["w_per_sqm"] / 1000 * n).round(2)
            sel = (rm.month == a["month"]) & rm.room_id.isin(add.index)
            rm.loc[sel, "kwh_after"] = rm.loc[sel, "room_id"].map(add).to_numpy()
            rm.loc[sel, "kwh"] = (rm.loc[sel, "kwh"] + rm.loc[sel, "kwh_after"]).round(2)
            bsel = (bm.building_code == a["building_code"]) & (bm.month == a["month"])
            before = bm.loc[bsel, "kwh"].iloc[0]
            delta = round(float(add.sum()), 1)
            bm.loc[bsel, "kwh"] += delta
            bm.loc[bsel, "kwh_extra"] += delta
            rec.append({**a, "rooms": sorted(add.index), "after_hours": n, "kwh_before": round(float(before), 1),
                        "kwh_added": delta, "pct_added": round(delta / before * 100, 1)})
            continue
        else:
            sel = (bm.building_code == a["building_code"]) & (bm.month == a["month"])
            before = bm.loc[sel, "kwh"].iloc[0]
            delta = round(before * (a["factor"] - 1), 1)
            bm.loc[sel, ["kwh", "kwh_extra"]] = [before + delta, delta]
        rec.append({**a, "kwh_before": round(float(before), 1), "kwh_added": round(float(delta), 1)})
    return rec


def pnu_actual(src: Path) -> pd.DataFrame:
    """국토부 건물에너지 (장전동 산30) 월 사용량 kWh. index YYYYMM, 열 electricity·gas."""
    out = {}
    for meter, pat in ENERGY_FILES.items():
        d = pd.concat([pd.read_csv(f, encoding="utf-8-sig", dtype=str) for f in sorted((src / "csv").glob(pat))])
        d.columns = [c.strip("\ufeff") for c in d.columns]
        d = d[d["대지위치"].str.strip() == PNU_LOT].drop_duplicates("사용년월")
        out[meter] = d.set_index("사용년월")["사용량(KWh)"].astype(float)
    a = pd.DataFrame(out).sort_index()
    need = [f"2025{m:02d}" for m in range(1, 13)] + [f"2026{m:02d}" for m in range(1, 8)]
    assert set(need) <= set(a.index), "건물에너지 파일에 2025-01~2026-07이 다 없다"
    return a


def months_2026(s: pd.Series) -> tuple[pd.Series, float]:
    """2026-01~07은 실측, 08~10은 2025년 같은 달 × (2026 ÷ 2025, 1~7월 합)."""
    r = s[[f"2026{m:02d}" for m in range(1, 8)]].sum() / s[[f"2025{m:02d}" for m in range(1, 8)]].sum()
    return pd.Series([s[f"2026{m:02d}"] if m <= 7 else s[f"2025{m:02d}"] * r for m in range(1, 11)], index=MONTHS), r


def calibrate_electricity(bm: pd.DataFrame, shape: pd.Series) -> pd.Series:
    """캠퍼스 월별 모양을 부산대 실측 모양으로. 10개월 합과 그달 건물 사이 비율은 그대로 (달마다 같은 배율)."""
    camp = bm.groupby("month").kwh.sum()
    f = camp.sum() * shape / shape.sum() / camp
    bm["kwh"] = (bm.kwh * bm.month.map(f)).round(1)
    return f


def gas_monthly(src: Path, b: pd.DataFrame, campus: pd.Series) -> tuple[pd.DataFrame, float]:
    """산30 가스(캠퍼스 전체) × 64개 건물 연면적 몫 → 건물별은 연면적 비율 (용도별 차이 근거 없음, 가정)."""
    off = pd.read_csv(src / "csv/부산대_부산캠퍼스_건물현황_시설과.csv", dtype=str)
    sqm = pd.to_numeric(off["연면적(㎡)"].str.replace(",", ""), errors="coerce")
    it_sqm = b.loc[b.building_code == IT_CODE, "sqm"].iloc[0]  # 시설과 표 102는 옛 제1부속공장 면적
    cover = b.sqm.sum() / (sqm.sum() - sqm[off["건물번호"] == IT_CODE].sum() + it_sqm)
    share = b.set_index("building_code").sqm / b.sqm.sum()
    gm = pd.DataFrame([{"building_code": c, "month": m, "kwh": round(campus[m] * cover * w, 1)}
                       for m in MONTHS for c, w in share.items()])
    return gm, cover


def validate(b, bm, gm, rooms, rm, shape):
    assert (bm.kwh >= 0).all() and (gm.kwh >= 0).all() and (rm.kwh >= 0).all(), "음수 사용량"
    assert len(bm) == len(b) * 10 and len(gm) == len(b) * 10 and len(rm) == len(rooms) * 10
    it = bm[bm.building_code == IT_CODE].set_index("month").kwh
    diff = (rm.groupby("month").kwh.sum() - it).abs().max()
    assert diff < 1.0, f"IT관 방 합계 ≠ IT관 월 값 (최대 차이 {diff:.2f} kWh)"
    camp = bm.assign(n=bm.kwh - bm.kwh_extra).groupby("month").n.sum()
    sdiff = (camp / camp.sum() - shape / shape.sum()).abs().max()
    assert sdiff < 1e-4, f"캠퍼스 전기 월별 모양 ≠ 부산대 실측 모양 ({sdiff:.5f})"
    gcamp = gm.groupby("month").kwh.sum()
    return {"it_room_sum_max_diff_kwh": round(float(diff), 3), "elec_shape_vs_actual_max_diff": round(float(sdiff), 6),
            "k_range": [float(b.k.min()), float(b.k.max())], "campus_elec_kwh_by_month": bm.groupby("month").kwh.sum().round(0).to_dict(),
            "campus_gas_kwh_by_month": gcamp.round(0).to_dict()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", type=Path, required=True, help="자료 폴더 (csv/, floorplan/ 이 있는 곳)")
    args = ap.parse_args()
    src = args.src
    OUT.mkdir(parents=True, exist_ok=True)

    cnu = load_cnu(src)
    level, a, shape = group_tables(cnu)
    t = temp_factor(src)
    b = buildings(src)
    b["cnu_member"] = b.building_code.map(assign_members(b))
    bm = building_monthly(b, level, a, shape, t)
    actual = pnu_actual(src)
    e_shape, e_ratio = months_2026(actual.electricity)
    g_campus, g_ratio = months_2026(actual.gas)
    e_factor = calibrate_electricity(bm, e_shape)
    gm, gas_cover = gas_monthly(src, b, g_campus)

    it_sqm = b.loc[b.building_code == IT_CODE, "sqm"].iloc[0]
    rooms = it_rooms(src, it_sqm)
    ch = room_class_hours(src)
    rm = room_monthly(rooms, bm[bm.building_code == IT_CODE].set_index("month").kwh, ch)
    planted = plant(bm, rm, rooms)
    checks = validate(b, bm, gm, rooms, rm, e_shape)
    a3 = next((x for x in ANOMALIES if x["level"] == "floors"), None)
    tt, tmpl, tmpl_days = split_time(src, b, bm, gm, rm, TERMS, THESIS_WEIGHT, IT_CODE,
                                     after_hours(a3["start"], a3["end"]) if a3 else None)
    tmpl.to_csv(src / "csv/부산대_BDG2_짝표.csv", index=False, encoding="utf-8-sig")
    tmpl_days.to_csv(OUT / "time_template_days.csv", index=False, encoding="utf-8-sig")
    monthly = pd.concat([bm[["building_code", "month", "kwh"]].assign(meter="electricity"), gm.assign(meter="gas")],
                        ignore_index=True)[["building_code", "meter", "month", "kwh"]]
    checks |= validate_time(monthly, rm, tt, IT_CODE)

    cols = ["building_code", "name", "sqm", "cnu_group", "cnu_member", "match_basis", "assumed", "k"]
    b[cols].to_csv(src / "csv/부산대_전남대_짝표.csv", index=False, encoding="utf-8-sig")
    info = b[cols + ["층수_지하/지상", "준공연도"]].rename(columns={"층수_지하/지상": "floors", "준공연도": "built_year"})
    info["built_year"] = info.built_year.astype("Int64")
    tables = {"pnu_buildings": info, "pnu_monthly": monthly,
              "it_rooms": rooms, "it_room_monthly": rm[["room_id", "month", "kwh", "class_hours"]], **tt,
              "factors": pd.DataFrame({"month": MONTHS, "temp_factor": t.values, "elec_shape_factor": e_factor.values,
                                       "actual_elec_kwh": e_shape.values, "actual_gas_kwh": g_campus.values,
                                       **{f"covid_{g}": a.loc[g].values for g in a.index}})}
    for name, df in tables.items():
        df.to_parquet(OUT / f"{name}.parquet", index=False)
        df.to_csv(OUT / f"{name}.csv", index=False, encoding="utf-8-sig")
    json.dump(planted, open(OUT / "anomalies.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    meta = {"label": LABEL, "campus": "부산대 장전캠퍼스", "period": [MONTHS[0], MONTHS[-1]], "today_month": MONTHS[-1],
            "today": "2026-10-31", "buildings": len(b), "it_rooms": len(rooms),
            "meters": ["electricity", "gas"], "unit": "kWh (월·일·시간 합계, 가스도 kWh 환산값)",
            "ts": "한국 시각, 시작 시각 기준 1시간", "checks": checks,
            "actual_source": {"lot": PNU_LOT, "data": "국토교통부 건물에너지 (공공데이터포털) 2025-01~2026-07",
                              "aug_oct_2026": "2025년 같은 달 × 2026/2025 1~7월 비율",
                              "elec_ratio_2026_2025": round(e_ratio, 4), "gas_ratio_2026_2025": round(g_ratio, 4),
                              "gas_area_cover": round(gas_cover, 4)},
            "spec": ".kiro/specs/pnu-synthetic-data"}
    json.dump(meta, open(OUT / "meta_pnu.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(json.dumps(meta, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
