"""캠퍼스 지도(frontend/public/itgwan/campus.json) 번호 보정: 빠진 건물 추가 + 잘못 붙은 번호 고치기.

build_campus_map.py 는 공식 지도 번호를 "가장 가까운 OSM 건물"에 붙여서, 윤곽이 없던 건물(703 미술관 등)은 빠지고
몇몇은 이웃 건물에 번호가 붙었다. 여기서는 OSM 건물 이름으로 확인한 것만 고친다.
입력: data_prep/raw/pnu/osm_buildings_fix.json (Overpass `way["building"]` + geom, 2026-11-21 받음)
실행: python data_prep/patch_campus_map.py   (여러 번 실행해도 결과 같음)
"""
from __future__ import annotations

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OSM = ROOT / "data_prep" / "raw" / "pnu" / "osm_buildings_fix.json"
OUT = ROOT / "frontend" / "public" / "itgwan" / "campus.json"
LAT0 = 35.2335  # build_campus_map.py 와 같은 투영
M_LAT = 110_950.0
M_LNG = 111_320.0 * math.cos(math.radians(LAT0))

# 번호 → (OSM 건물 id, 근거). guess = 이름 없는 윤곽이라 위치로 추정
ADD = {
    "703": (108067583, "OSM 이름 '미술관'"),
    "706": (108067640, "OSM 이름 '경암체육관'"),
    "701": (108072564, "OSM 이름 '제2사범관'"),
    "609": (108067573, "OSM 이름 '법학관' (전에는 608로 잘못 붙어 있었다)"),
    "608": (108067639, "OSM 이름 '제2법학관' (전에는 516으로 잘못 붙어 있었다)"),
    "705": (468725937, "추정: 경암체육관 바로 남쪽 이름 없는 윤곽"),
}
GUESS = {"705"}
# 공식 이름(pnu_buildings)
NAME = {"703": "미술관", "706": "경암체육관", "701": "제2사범관", "609": "법학관", "608": "제2법학관", "705": "경암체육관 교수연구동"}
# 건물이 아닌 곳에 붙은 번호(사용량 데이터도 없음): 번호를 뗀다
DROP = {"512": "테니스장 번호가 OSM '국제관'에 붙어 있었다", "204": "지하주차장 번호가 캠퍼스 밖 OSM 'NC백화점'에 붙어 있었다"}
# 516 경제통상관은 맞는 윤곽을 찾지 못해 번호를 뗀다(608 윤곽에 잘못 붙어 있었음)
UNSET = {"516"}
# 부속 건물(공식 번호 "본관-1"): OSM 윤곽이 없어 본관 바로 옆에 연면적만큼의 1층 정사각형으로 놓는다(위치 추정, annex_of·guess 표시)
ANNEX = {"703-1": ("703", "조형학과 실습실", 144.0), "410-1": ("410", "유체충격 시험연구동", 63.0)}


def xy(lat: float, lng: float) -> tuple[float, float]:
    return ((lng - 129.0) * M_LNG, (lat - LAT0) * M_LAT)


def centroid(poly):
    p = poly[:-1] if len(poly) > 1 and poly[0] == poly[-1] else poly
    return (sum(q[0] for q in p) / len(p), sum(q[1] for q in p) / len(p))


def main() -> None:
    osm = {e["id"]: e for e in json.loads(OSM.read_text())["elements"] if e.get("type") == "way" and "geometry" in e}
    campus = json.loads(OUT.read_text())
    bs = campus["buildings"]
    # 원점(IT관 중심) 위치: 지도에 이미 있는 윤곽과 OSM 윤곽의 꼭짓점 차이(중앙값)로 구한다
    raw = {i: [xy(p["lat"], p["lon"]) for p in e["geometry"]] for i, e in osm.items()}
    diffs = []
    for b in bs:
        if not b.get("code") or len(b["poly"]) < 3:
            continue
        cx, cy = centroid(b["poly"])
        for pts in raw.values():
            if len(pts) == len(b["poly"]):
                ox, oy = pts[0][0] - b["poly"][0][0], pts[0][1] - b["poly"][0][1]
                if all(math.hypot(p[0] - ox - q[0], p[1] - oy - q[1]) < 0.3 for p, q in zip(pts, b["poly"])):
                    diffs.append((ox, oy))
                    break
    diffs.sort()
    ox, oy = diffs[len(diffs) // 2]
    print(f"원점 맞춘 윤곽 {len(diffs)}개")
    to_poly = lambda i: [[round(x - ox, 1), round(y - oy, 1)] for x, y in raw[i]]

    log = []
    for b in bs:
        if b.get("code") in DROP or b.get("code") in UNSET:
            log.append(f"- {b['code']} {b['name']}: 번호 뗌 ({DROP.get(b['code'], '맞는 윤곽 없음')})")
            b["code"], b["zone"] = None, None
    for code, (oid, why) in ADD.items():
        poly = to_poly(oid)
        c = centroid(poly)
        # 같은 윤곽이 이미 있으면(번호 없이 또는 다른 번호로) 그 항목을 고치고, 없으면 새로 넣는다
        same = next((b for b in bs if len(b["poly"]) == len(poly) and math.hypot(*(a - d for a, d in zip(centroid(b["poly"]), c))) < 1.0), None)
        name = NAME[code]
        for b in bs:  # 다른 윤곽에 붙어 있던 같은 번호는 뗀다
            if b.get("code") == code and b is not same:
                b["code"] = None
        if same:
            same.update(code=code, name=name, zone=int(code[0]))
        else:
            bs.append({"code": code, "name": name, "zone": int(code[0]), "levels": None, "poly": poly})
        if code in GUESS:
            (same or bs[-1])["guess"] = True
        log.append(f"- {code} {name}: {'고침' if same else '추가'} ({why})")
    bs[:] = [b for b in bs if b.get("code") not in ANNEX]  # 다시 실행해도 같은 결과
    box = lambda P: (min(p[0] for p in P), min(p[1] for p in P), max(p[0] for p in P), max(p[1] for p in P))
    for code, (parent, name, sqm) in ANNEX.items():
        pb = next(b for b in bs if b.get("code") == parent)
        x0, y0, x1, y1 = box(pb["poly"])
        h = max(4.0, math.sqrt(sqm)) / 2  # 반 변(m)
        gap = 3.0
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        # 남·동·서·북 순(기본 카메라가 남동쪽에서 보므로 본관에 가리지 않게)으로 본관 옆 자리 중 다른 건물과 안 겹치는 첫 곳
        for px, py in [(cx, y0 - gap - h), (x1 + gap + h, cy), (x0 - gap - h, cy), (cx, y1 + gap + h)]:
            q = (px - h, py - h, px + h, py + h)
            if not any(b is not pb and (lambda r: r[0] < q[2] and q[0] < r[2] and r[1] < q[3] and q[1] < r[3])(box(b["poly"])) for b in bs):
                break
        sq = [[round(px - h, 1), round(py - h, 1)], [round(px + h, 1), round(py - h, 1)], [round(px + h, 1), round(py + h, 1)], [round(px - h, 1), round(py + h, 1)], [round(px - h, 1), round(py - h, 1)]]
        bs.append({"code": code, "name": name, "zone": int(code[0]), "levels": 1, "poly": sq, "annex_of": parent, "guess": True})
        log.append(f"- {code} {name}: 추가 ({parent} 옆 {round(2 * h)}×{round(2 * h)} m, 위치 추정)")
    campus["numbered"] = sorted(c for c in {b.get("code") for b in bs} if c)
    campus["unmatched"] = sorted(set(campus.get("unmatched", [])) - set(campus["numbered"]) | (DROP.keys() | UNSET))
    campus["patched"] = "data_prep/patch_campus_map.py: 703·706·701·609·608 OSM 이름으로 추가·고침, 705 위치 추정, 703-1·410-1 부속(본관 옆 위치 추정), 512·204·516 번호 뗌"
    OUT.write_text(json.dumps(campus, ensure_ascii=False, separators=(",", ":")))
    print("\n".join(log))
    print("지도에 윤곽 없는 공식 번호:", campus["unmatched"])


if __name__ == "__main__":
    main()
