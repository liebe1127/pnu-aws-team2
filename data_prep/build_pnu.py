"""부산대 장전캠퍼스 2026-01~10 월·일·시간 가상 전력 데이터 생성 (spec: .kiro/specs/pnu-synthetic-data).

입력 (--src, 저장소 밖 자료 폴더):
    csv/부산대_장전캠_건물목록.csv          건물 64개 + 연면적 (부산대 시설과 건물현황)
    csv/전남대_건물별_전기사용량_2020_01-10.csv  짝 건물 월 사용량 (전남대 공개 표)
    csv/부산_2026년_1-10월_기후특성_요약.csv   부울경 월평균기온·평년차
    csv/부산대_IT관_강의실시간표_2026_전체통합.csv
    floorplan/IT관_층별도면.json
    python data_prep/build_pnu.py --src "../data"
출력: data/pnu/*.csv·parquet + meta_pnu.json + anomalies.json, 짝 표는 <src>/csv/부산대_전남대_짝표.csv 에도 저장
일·시간 단위는 월 값을 BDG2 실제 건물(부산과 기후 비슷한 사이트)의 실제 하루 기록 모양으로 나눈 것 (build_pnu_time.py, BDG2 data/*.parquet 필요)

건물 월 사용량 E(b,m) = k(b) × C(b,m) × A(묶음,m) × T(m)   (design.md 3.1)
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
LABEL = "가상 데이터 (전남대 실측 월 사용량 + 부산대 2026 학사일정·기온·연면적 기반)"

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
    {"id": "A2", "level": "building", "building_code": "405", "month": "2026-05", "factor": 2.0,
     "story": "제2공학관(재료관) 5월 사용량 급증", "rule": "5월 값 × 2.0 (그 건물 연중 최대 달이 되도록)"},
]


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


def plant(bm: pd.DataFrame, rm: pd.DataFrame) -> list[dict]:
    """심은 만큼을 kwh_extra에 따로 적어 둔다 (일·시간 나누기용, 저장하지 않음)."""
    rec = []
    bm["kwh_extra"], rm["kwh_extra"] = 0.0, 0.0
    for a in ANOMALIES:
        if a["level"] == "room":
            sel = (rm.room_id == a["room_id"])
            before = rm.loc[sel & (rm.month == a["month"]), "kwh"].iloc[0]
            target = 1.5 * rm.loc[sel & rm.month.isin(SEMESTER_MONTHS), "kwh"].max()
            delta = round(target - before, 2)
            rm.loc[sel & (rm.month == a["month"]), ["kwh", "kwh_extra"]] = [before + delta, delta]
            bm.loc[(bm.building_code == a["building_code"]) & (bm.month == a["month"]), "kwh"] += delta
        else:
            sel = (bm.building_code == a["building_code"]) & (bm.month == a["month"])
            before = bm.loc[sel, "kwh"].iloc[0]
            delta = round(before * (a["factor"] - 1), 1)
            bm.loc[sel, ["kwh", "kwh_extra"]] = [before + delta, delta]
        rec.append({**a, "kwh_before": round(float(before), 1), "kwh_added": round(float(delta), 1)})
    return rec


def validate(b, bm, rooms, rm):
    assert (bm.kwh >= 0).all() and (rm.kwh >= 0).all(), "음수 사용량"
    assert len(bm) == len(b) * 10 and len(rm) == len(rooms) * 10
    it = bm[bm.building_code == IT_CODE].set_index("month").kwh
    diff = (rm.groupby("month").kwh.sum() - it).abs().max()
    assert diff < 1.0, f"IT관 방 합계 ≠ IT관 월 값 (최대 차이 {diff:.2f} kWh)"
    camp = bm.groupby("month").kwh.sum()
    shape_ok = min(camp["2026-01"], camp["2026-08"]) > max(camp["2026-04"], camp["2026-10"])
    return {"it_room_sum_max_diff_kwh": round(float(diff), 3), "monthly_shape_winter_summer_gt_spring_fall": bool(shape_ok),
            "k_range": [float(b.k.min()), float(b.k.max())], "campus_kwh_by_month": camp.round(0).to_dict()}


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

    it_sqm = b.loc[b.building_code == IT_CODE, "sqm"].iloc[0]
    rooms = it_rooms(src, it_sqm)
    ch = room_class_hours(src)
    rm = room_monthly(rooms, bm[bm.building_code == IT_CODE].set_index("month").kwh, ch)
    planted = plant(bm, rm)
    checks = validate(b, bm, rooms, rm)
    tt, tmpl, tmpl_days = split_time(src, b, bm, rm, TERMS, THESIS_WEIGHT, IT_CODE)
    tmpl.to_csv(src / "csv/부산대_BDG2_짝표.csv", index=False, encoding="utf-8-sig")
    tmpl_days.to_csv(OUT / "time_template_days.csv", index=False, encoding="utf-8-sig")
    checks |= validate_time(bm, rm, tt, IT_CODE)

    cols = ["building_code", "name", "sqm", "cnu_group", "cnu_member", "match_basis", "assumed", "k"]
    b[cols].to_csv(src / "csv/부산대_전남대_짝표.csv", index=False, encoding="utf-8-sig")
    info = b[cols + ["층수_지하/지상", "준공연도"]].rename(columns={"층수_지하/지상": "floors", "준공연도": "built_year"})
    info["built_year"] = info.built_year.astype("Int64")
    tables = {"pnu_buildings": info, "pnu_monthly": bm[["building_code", "month", "kwh"]],
              "it_rooms": rooms, "it_room_monthly": rm[["room_id", "month", "kwh", "class_hours"]], **tt,
              "factors": pd.DataFrame({"month": MONTHS, "temp_factor": t.values,
                                       **{f"covid_{g}": a.loc[g].values for g in a.index}})}
    for name, df in tables.items():
        df.to_parquet(OUT / f"{name}.parquet", index=False)
        df.to_csv(OUT / f"{name}.csv", index=False, encoding="utf-8-sig")
    json.dump(planted, open(OUT / "anomalies.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    meta = {"label": LABEL, "campus": "부산대 장전캠퍼스", "period": [MONTHS[0], MONTHS[-1]], "today_month": MONTHS[-1],
            "today": "2026-10-31", "buildings": len(b), "it_rooms": len(rooms),
            "unit": "kWh (월·일·시간 합계)", "ts": "한국 시각, 시작 시각 기준 1시간", "checks": checks,
            "spec": ".kiro/specs/pnu-synthetic-data"}
    json.dump(meta, open(OUT / "meta_pnu.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(json.dumps(meta, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
