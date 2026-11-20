"""부산대 캠퍼스 지도 데이터: OpenStreetMap 건물 윤곽·도로(© OpenStreetMap contributors, ODbL)
+ 부산대 공식 캠퍼스맵의 건물 번호 위치(pusan.ac.kr, 번호·이름만 사용, 그림은 쓰지 않음) → frontend/public/itgwan/campus.json

좌표: IT관(102) 중심을 원점으로 하는 미터(x=동쪽, y=북쪽). 공식 지도 번호 위치는 기울어진 그림 픽셀이라
이름이 같은 건물 짝으로 아핀 변환을 맞춘 뒤, 남은 번호는 가장 가까운 OSM 건물에 붙인다.
입력: data_prep/raw/pnu/osm_pnu.json (Overpass), data_prep/raw/pnu/pnu_campus_markers.json
"""
from __future__ import annotations

import json
import math
import re
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / "data_prep" / "raw" / "pnu"
OUT = ROOT / "frontend" / "public" / "itgwan" / "campus.json"
LAT0 = 35.2335  # 투영 기준(대략 캠퍼스 중앙)
M_LAT = 110_950.0
M_LNG = 111_320.0 * math.cos(math.radians(LAT0))
ALIAS = {"102": ["제1부속공장"], "515": ["정보전산원"], "420": ["새벽벌도서관"], "510": ["중앙도서관"]}  # IT관은 옛 부속공장 터(2025 준공)


def norm(s: str) -> str:
    s = re.sub(r"\(.*?\)|\s|[·ㆍ.,/]", "", s or "")
    return s.replace("제 ", "제").replace("동", "").replace("관", "관")


def to_xy(lat, lng):
    return ((lng - 129.0) * M_LNG, (lat - LAT0) * M_LAT)


def main() -> None:
    osm = json.loads((RAW / "osm_pnu.json").read_text())["elements"]
    marks = json.loads((RAW / "pnu_campus_markers.json").read_text())
    blds = []
    for e in osm:
        t = e.get("tags", {})
        if "building" not in t or e.get("type") != "way" or "geometry" not in e:
            continue
        pts = [to_xy(p["lat"], p["lon"]) for p in e["geometry"]]
        xs, ys = zip(*pts)
        area = 0.5 * abs(sum(xs[i] * ys[i + 1] - xs[i + 1] * ys[i] for i in range(len(pts) - 1)))
        if area < 60:  # 창고·부속 소형 구조물 제외
            continue
        lv = t.get("building:levels")
        blds.append({"osm": e["id"], "name": t.get("name", ""), "pts": pts, "cx": float(np.mean(xs[:-1] or xs)),
                     "cy": float(np.mean(ys[:-1] or ys)), "area": area, "levels": int(float(lv)) if lv and lv.replace('.', '').isdigit() else None})
    # 1) 이름 짝
    pairs = []
    for m in marks:
        names = [m["name"]] + ALIAS.get(m["code"], [])
        for b in blds:
            if b["name"] and any(norm(n) and (norm(n) in norm(b["name"]) or norm(b["name"]) in norm(n)) for n in names):
                pairs.append((m, b))
                break
    P = np.array([[m["x"], m["y"], 1.0] for m, _ in pairs])
    Q = np.array([[b["cx"], b["cy"]] for _, b in pairs])
    A, *_ = np.linalg.lstsq(P, Q, rcond=None)  # 공식 지도 픽셀 → 미터
    res = np.linalg.norm(P @ A - Q, axis=1)
    keep = res < np.percentile(res, 80) * 2  # 잘못 짝지은 것 제거 후 다시 맞춤
    A, *_ = np.linalg.lstsq(P[keep], Q[keep], rcond=None)
    print(f"이름 짝 {len(pairs)} (사용 {int(keep.sum())}), 변환 오차 중앙값 {np.median(np.linalg.norm(P[keep] @ A - Q[keep], axis=1)):.0f} m")
    # 2) 번호 → 건물: 이름 짝 우선, 나머지는 변환 위치에서 가장 가까운 미배정 건물(80 m 이내)
    taken, assign = set(), {}
    for (m, b), ok in zip(pairs, keep):
        if ok and b["osm"] not in taken:
            assign[m["code"]] = b; taken.add(b["osm"])
    for m in marks:
        if m["code"] in assign:
            continue
        px, py = np.array([m["x"], m["y"], 1.0]) @ A
        cand = sorted((math.hypot(b["cx"] - px, b["cy"] - py), b["osm"]) for b in blds if b["osm"] not in taken)
        if cand and cand[0][0] < 80:
            b = next(x for x in blds if x["osm"] == cand[0][1]); assign[m["code"]] = b; taken.add(b["osm"])
    it = assign.get("102")
    ox, oy = (it["cx"], it["cy"]) if it else (0.0, 0.0)
    out_b = []
    for b in blds:
        code = next((c for c, x in assign.items() if x["osm"] == b["osm"]), None)
        mk = next((m for m in marks if m["code"] == code), None)
        out_b.append({"code": code, "name": (mk["name"] if mk else b["name"]) or "", "zone": mk["zone"] if mk else None,
                      "levels": b["levels"], "poly": [[round(x - ox, 1), round(y - oy, 1)] for x, y in b["pts"]]})
    # 캠퍼스 범위로 자르기: 번호 붙은 건물들의 범위 + 여유 100 m (시내·아파트 제외)
    nb = [b for b in out_b if b["code"]]
    bx = [p[0] for b in nb for p in b["poly"]]; by = [p[1] for b in nb for p in b["poly"]]
    X0, X1, Y0, Y1 = min(bx) - 100, max(bx) + 100, min(by) - 100, max(by) + 100
    inside = lambda q: X0 <= q[0] <= X1 and Y0 <= q[1] <= Y1
    out_b = [b for b in out_b if all(inside(q) for q in b["poly"])]
    roads = []
    for e in osm:
        t = e.get("tags", {})
        if "highway" in t and "geometry" in e and t["highway"] not in ("steps", "corridor"):
            w = {"primary": 14, "secondary": 12, "tertiary": 9, "residential": 7, "service": 5, "unclassified": 6}.get(t["highway"], 3)
            pts = [[round(to_xy(p["lat"], p["lon"])[0] - ox, 1), round(to_xy(p["lat"], p["lon"])[1] - oy, 1)] for p in e["geometry"]]
            pts = [q for q in pts if inside(q)]
            if len(pts) >= 2:
                roads.append({"w": w, "kind": t["highway"], "pts": pts})
    OUT.write_text(json.dumps({
        "source": "© OpenStreetMap contributors (ODbL) · 건물 번호: 부산대학교 캠퍼스맵",
        "bounds": [round(X0, 1), round(Y0, 1), round(X1, 1), round(Y1, 1)],
        "origin": "IT관(102) 중심, 단위 m (x=동, y=북)", "buildings": out_b, "roads": roads,
        "numbered": sorted(assign), "unmatched": sorted(m["code"] for m in marks if m["code"] not in assign),
    }, ensure_ascii=False, separators=(",", ":")))
    print(f"건물 {len(out_b)} (번호 붙음 {len(assign)}/{len(marks)}), 도로 {len(roads)} → {OUT} ({OUT.stat().st_size//1024} KB)")
    print("번호 못 붙인 것:", [m["code"] + " " + m["name"] for m in marks if m["code"] not in assign][:20])
    if it:
        print("IT관 윤곽 면적", round(it["area"]), "m², 원래 OSM 이름", it["name"])


if __name__ == "__main__":
    main()
