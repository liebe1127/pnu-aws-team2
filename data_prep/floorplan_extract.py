"""층별 도면 사진(비상대피도·평면도) → 방 목록 JSON (frontend/public/itgwan/floorplan.json 과 같은 형식).

    python data_prep/floorplan_extract.py 3F.jpg 4F.jpg --out build/plan        # 추출
    python data_prep/floorplan_extract.py bench --floors 3 5 9 --out build/bench  # 기존 floorplan.json 으로 그린 그림으로 정확도 측정

출력(out_dir): floorplan.json · overlay_<층>.png(원본 위에 추출 사각형·번호) · extract-report.json(층별 방 수·신뢰도·경고)

방법: 비전 LLM에게 이미지 한 장과 엄격한 JSON 형식을 주고, **이미지 기준 0~1 비율**로
  ① 건물(층) 외곽선 상자  ② 방 사각형·호실 번호·이름·종류·신뢰도  를 받는다.
  외곽선 기준 비율로 바꾸는 계산·범위 자르기·겹침·중복 번호 정리는 코드가 한다(LLM은 읽기만).
제공자: claude_cli(로컬, 이미지를 stream-json 메시지로 전달) | bedrock(배포, Converse 이미지 입력) | 함수 주입(시험).
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parent.parent
REF_PLAN = ROOT / "frontend" / "public" / "itgwan" / "floorplan.json"

# 기존 floorplan.json 의 use 값(화면·분석이 이 이름을 쓴다). 모르는 종류는 '기타'
USES = ["강의실", "실습실", "연구실", "세미나실", "교수실", "사무실", "공용", "설비", "화장실", "기타"]
SYNONYM = {"계단": "설비", "EV": "설비", "엘리베이터": "설비", "복도": "공용", "로비": "공용", "회의실": "세미나실",
           "실험실": "연구실", "서버실": "설비", "전기실": "설비", "기계실": "설비", "창고": "설비", "휴게실": "공용",
           "PBL": "세미나실", "랩": "연구실", "lab": "연구실", "강당": "강의실"}

PROMPT = """너는 건물 도면(비상대피도·평면도) 판독기다. 이미지 한 장은 한 층이다. 이미지를 보고 JSON 하나만 출력한다(설명·코드블록 금지).
좌표는 모두 **이미지 전체 기준 0~1 비율**(x 오른쪽, y 아래쪽), 사각형은 왼쪽 위 x,y와 너비 w, 높이 h.
{"floor": <층 번호 정수, 도면 글자나 호실 번호 앞자리로 추정, 모르면 null>,
 "outline": {"x":..,"y":..,"w":..,"h":..},   ← 이 층 건물 외벽 전체를 감싸는 상자
 "rooms": [{"room_id": "<문에 적힌 호실 번호, 예 '310', '301-1'. 없으면 ''>", "name": "<방 이름, 없으면 ''>",
            "use": "<강의실|실습실|연구실|세미나실|교수실|사무실|공용|설비|화장실|기타>",
            "x":..,"y":..,"w":..,"h":.., "confidence": <0~1, 경계·번호를 얼마나 확실히 읽었나>}],
 "warnings": ["<읽기 어려운 부분·추정한 부분을 짧게>"]}
규칙: 복도·계단·엘리베이터는 방으로 넣지 않는다(화장실은 넣는다). 한 방을 두 번 넣지 않는다. 글자를 못 읽으면 room_id를 지어내지 말고 ''로 두고 confidence를 낮춘다."""


# ---------------- LLM 호출 ----------------
def _img_b64(path: Path) -> tuple[str, str]:
    data = path.read_bytes()
    mt = "image/png" if path.suffix.lower() == ".png" else "image/jpeg"
    return base64.b64encode(data).decode(), mt


def _claude_cli(image: Path, prompt: str, model: str | None = None, timeout: int = 240) -> str:
    """Claude Code CLI 헤드리스: 이미지 블록을 stream-json 사용자 메시지로 넣는다(도구·설정·세션 저장 없음)."""
    b64, mt = _img_b64(image)
    msg = {"type": "user", "message": {"role": "user", "content": [
        {"type": "image", "source": {"type": "base64", "media_type": mt, "data": b64}},
        {"type": "text", "text": prompt}]}}
    cmd = ["claude", "-p", "--model", model or os.environ.get("CLI_MODEL", "claude-sonnet-5-5"),
           "--setting-sources", "", "--tools", "", "--no-session-persistence", "--strict-mcp-config",
           "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
    p = subprocess.run(cmd, input=json.dumps(msg) + "\n", capture_output=True, text=True, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError(f"claude CLI 실패: {(p.stderr or p.stdout)[:300]}")
    for line in reversed(p.stdout.splitlines()):
        try:
            ev = json.loads(line)
        except json.JSONDecodeError:
            continue
        if ev.get("type") == "result":
            if ev.get("is_error"):
                raise RuntimeError(f"claude CLI 오류: {str(ev.get('result'))[:300]}")
            return str(ev.get("result", ""))
    raise RuntimeError("claude CLI 결과 없음")


def _bedrock(image: Path, prompt: str, model: str | None = None) -> str:
    """배포용: Bedrock Converse 이미지 입력(backend/config 의 모델·리전)."""
    import boto3

    model = model or os.environ.get("BEDROCK_MODEL_ID") or os.environ.get("MODEL_ID")
    if not model:
        raise RuntimeError("BEDROCK_MODEL_ID 환경변수가 필요합니다")
    fmt = "png" if image.suffix.lower() == ".png" else "jpeg"
    c = boto3.client("bedrock-runtime", region_name=os.environ.get("AWS_REGION", "ap-northeast-2"))
    r = c.converse(modelId=model, inferenceConfig={"maxTokens": 8000},
                   messages=[{"role": "user", "content": [{"image": {"format": fmt, "source": {"bytes": image.read_bytes()}}},
                                                          {"text": prompt}]}])
    return "".join(b.get("text", "") for b in r["output"]["message"]["content"])


def _provider_fn(provider: str | None) -> Callable[[Path, str], str]:
    p = provider or os.environ.get("FLOORPLAN_PROVIDER") or os.environ.get("LLM_PROVIDER") or "claude_cli"
    if p == "bedrock":
        return _bedrock
    if p == "claude_cli":
        return _claude_cli
    raise ValueError(f"모르는 제공자: {p} (claude_cli | bedrock)")


def _parse_json(text: str) -> dict:
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    m = re.search(r"\{.*\}", t, re.S)
    if not m:
        raise ValueError(f"JSON이 없음: {text[:200]}")
    return json.loads(m.group(0))


# ---------------- 정리(코드가 하는 일) ----------------
def _f(v, default=0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def _iou(a: dict, b: dict) -> float:
    ix = max(0.0, min(a["x"] + a["w"], b["x"] + b["w"]) - max(a["x"], b["x"]))
    iy = max(0.0, min(a["y"] + a["h"], b["y"] + b["h"]) - max(a["y"], b["y"]))
    inter = ix * iy
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union > 0 else 0.0


def _norm_use(u: str) -> str:
    u = str(u or "").strip()
    if u in USES:
        return u
    for k, v in SYNONYM.items():
        if k.lower() in u.lower():
            return v
    return "기타"


def normalize(raw: dict, image_size: tuple[int, int], fallback_floor: int | None = None) -> tuple[dict, list[str]]:
    """LLM 출력(이미지 비율) → floorplan 한 층(외곽선 비율). 범위 자르기·겹침·중복 번호 정리. (층 dict, 경고)"""
    warn = [str(w) for w in raw.get("warnings") or []][:10]
    W, H = image_size
    o = raw.get("outline") or {}
    ox, oy, ow, oh = (_f(o.get(k), d) for k, d in (("x", 0), ("y", 0), ("w", 1), ("h", 1)))
    ox, oy = min(max(ox, 0), 1), min(max(oy, 0), 1)
    ow, oh = min(max(ow, 0.01), 1 - ox), min(max(oh, 0.01), 1 - oy)
    if not o:
        warn.append("외곽선 상자가 없어 이미지 전체를 외곽선으로 봄")
    rooms = []
    for r in raw.get("rooms") or []:
        x, y, w, h = (_f(r.get(k)) for k in ("x", "y", "w", "h"))
        # 이미지 비율 → 외곽선 비율, 0~1로 자르기
        x0, y0 = (x - ox) / ow, (y - oy) / oh
        x1, y1 = (x + w - ox) / ow, (y + h - oy) / oh
        x0, y0, x1, y1 = max(0, x0), max(0, y0), min(1, x1), min(1, y1)
        if x1 - x0 < 0.004 or y1 - y0 < 0.004:
            warn.append(f"너무 작거나 외곽선 밖이라 뺀 방: {r.get('room_id') or r.get('name') or '?'}")
            continue
        rooms.append({"room_id": str(r.get("room_id") or "").strip(), "name": str(r.get("name") or "").strip(),
                      "use": _norm_use(r.get("use")), "x": round(x0, 3), "y": round(y0, 3),
                      "w": round(x1 - x0, 3), "h": round(y1 - y0, 3),
                      "confidence": round(min(max(_f(r.get("confidence"), 0.5), 0), 1), 2)})
    # 많이 겹치면(IoU>0.6) 신뢰도 높은 쪽만
    rooms.sort(key=lambda r: -r["confidence"])
    kept = []
    for r in rooms:
        dup = next((k for k in kept if _iou(k, r) > 0.6), None)
        if dup:
            warn.append(f"겹쳐서 뺀 방: {r['room_id'] or r['name'] or '?'} (≈ {dup['room_id'] or dup['name']})")
            continue
        kept.append(r)
    # 층 번호: LLM 값 → 호실 번호 앞자리 다수결 → 파일 이름
    floor = raw.get("floor")
    try:
        floor = int(floor) if floor is not None else None
    except (TypeError, ValueError):
        floor = None
    heads = [int(m.group(1)) for r in kept if (m := re.match(r"^B?(\d{1,2})\d{2}", r["room_id"]))]
    if floor is None and heads:
        floor = max(set(heads), key=heads.count)
    if floor is None:
        floor = fallback_floor
        warn.append(f"층 번호를 못 읽어 파일 이름으로 정함: {floor}")
    # 번호 없는 방·중복 번호 정리
    seen: dict[str, int] = {}
    for i, r in enumerate(sorted(kept, key=lambda r: (r["y"] > 0.5, r["x"]))):
        # 번호 없는 방: 이름이 있으면 이름을 번호로(기존 floorplan.json 관례: '남화장실'), 없으면 임시 번호
        rid = r["room_id"] or r["name"].replace(" ", "") or f"{floor}F-{i + 1:02d}?"
        if not r["room_id"] and not r["name"]:
            warn.append(f"번호 없는 방에 임시 번호: {rid} ({r['name'] or r['use']})")
        if rid in seen:
            seen[rid] += 1
            warn.append(f"중복 번호 {rid} → {rid}-{seen[rid]}")
            rid = f"{rid}-{seen[rid]}"
        else:
            seen[rid] = 1
        r["room_id"] = rid
    out_rooms = [{"room_id": r["room_id"], "floor": floor, "name": r["name"], "use": r["use"],
                  "x": r["x"], "y": r["y"], "w": r["w"], "h": r["h"], "in_timetable": False,
                  "confidence": r["confidence"]} for r in sorted(kept, key=lambda r: r["room_id"])]
    aspect = round((ow * W) / (oh * H), 2) if oh * H > 0 else None
    return {"floor": floor, "aspect": aspect, "rooms": out_rooms,
            "_outline_px": [ox * W, oy * H, ow * W, oh * H]}, warn


def overlay(image: Path, floor: dict, out: Path) -> None:
    """원본 위에 추출한 외곽선(주황)·방(신뢰도별 색)·번호를 겹쳐 그린 확인 그림."""
    from PIL import Image, ImageDraw, ImageFont

    im = Image.open(image).convert("RGB")
    d = ImageDraw.Draw(im, "RGBA")
    ox, oy, ow, oh = floor["_outline_px"]
    d.rectangle([ox, oy, ox + ow, oy + oh], outline=(255, 115, 0, 255), width=3)
    font = _font(max(12, int(min(im.size) / 45)))
    for r in floor["rooms"]:
        x0, y0 = ox + r["x"] * ow, oy + r["y"] * oh
        x1, y1 = x0 + r["w"] * ow, y0 + r["h"] * oh
        c = (0, 170, 90) if r["confidence"] >= 0.7 else (230, 160, 0) if r["confidence"] >= 0.4 else (220, 30, 60)
        d.rectangle([x0, y0, x1, y1], outline=c + (255,), fill=c + (40,), width=2)
        d.text((x0 + 3, y0 + 2), r["room_id"], fill=c + (255,), font=font)
    out.parent.mkdir(parents=True, exist_ok=True)
    im.save(out)


def _font(size: int):
    from PIL import ImageFont

    for p in ("/mnt/c/Windows/Fonts/malgun.ttf", str(Path.home() / ".local/share/fonts/malgun.ttf"),
              "/usr/share/fonts/truetype/nanum/NanumGothic.ttf"):
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def _floor_from_name(path: Path) -> int | None:
    m = re.search(r"(?:^|[^0-9])(B?)(\d{1,2})\s*(?:F|층|floor)", path.stem, re.I) or re.search(r"(\d{1,2})", path.stem)
    if not m:
        return None
    g = m.groups()
    return -int(g[1]) if len(g) == 2 and g[0] else int(g[-1])


# ---------------- 공개 함수 ----------------
def extract(images: list[Path], out_dir: Path, *, provider: str | None = None,
            llm: Callable[[Path, str], str] | None = None, building: str = "", source: str = "") -> dict:
    """도면 사진들 → floorplan dict (+ out_dir 에 floorplan.json, overlay_<층>.png, extract-report.json).
    llm: 시험용 주입(이미지 경로, 프롬프트 → 텍스트). 없으면 provider(claude_cli|bedrock)."""
    from PIL import Image

    call = llm or _provider_fn(provider)
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    floors, report = [], {"images": [], "provider": "injected" if llm else (provider or os.environ.get("FLOORPLAN_PROVIDER")
                                                                           or os.environ.get("LLM_PROVIDER") or "claude_cli")}
    for img in map(Path, images):
        entry = {"image": img.name}
        try:
            raw = _parse_json(call(img, PROMPT))
            fl, warn = normalize(raw, Image.open(img).size, _floor_from_name(img))
        except Exception as e:  # noqa: BLE001 — 한 장 실패해도 나머지는 계속
            entry.update({"ok": False, "error": str(e)[:300]})
            report["images"].append(entry)
            continue
        ov = out_dir / f"overlay_{fl['floor']}.png"
        overlay(img, fl, ov)
        confs = [r["confidence"] for r in fl["rooms"]]
        entry.update({"ok": True, "floor": fl["floor"], "rooms": len(fl["rooms"]),
                      "mean_confidence": round(sum(confs) / len(confs), 2) if confs else None,
                      "low_confidence": [r["room_id"] for r in fl["rooms"] if r["confidence"] < 0.4],
                      "warnings": warn, "overlay": ov.name})
        report["images"].append(entry)
        fl.pop("_outline_px", None)
        floors.append(fl)
    floors.sort(key=lambda f: (f["floor"] is None, f["floor"] or 0))
    plan = {"building": building, "source": source or "도면 사진 → 비전 LLM 추출 (data_prep/floorplan_extract.py)",
            "coords": "층 외곽선 상자 기준 비율 0~1 (x 오른쪽, y 아래쪽). 실제 m 축척은 없음",
            "notes": ["자동 추출 — overlay_<층>.png 로 사람이 확인한 뒤 쓴다", "복도·계단·EV는 방으로 넣지 않았다",
                      "confidence < 0.4 인 방은 번호·경계가 불확실"],
            "floors": floors}
    (out_dir / "floorplan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=1))
    report["floors"] = len(floors)
    report["rooms"] = sum(len(f["rooms"]) for f in floors)
    (out_dir / "extract-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    return plan


# ---------------- 정확도 측정(기존 floorplan.json 기준) ----------------
def render_floor(floor: dict, out: Path, *, degrade: bool = False, width: int = 1800) -> None:
    """정답 좌표로 도면 그림을 그린다(측정용). degrade=True면 사진처럼 기울기·원근·흐림·잡음·조명."""
    from PIL import Image, ImageDraw, ImageFilter
    import random

    aspect = floor.get("aspect") or 3.0
    m = 80
    bw, bh = width - 2 * m, int((width - 2 * m) / aspect)
    im = Image.new("RGB", (width, bh + 2 * m + 60), "white")
    d = ImageDraw.Draw(im)
    d.text((m, 20), f"{floor['floor']}F  비상대피도", fill="black", font=_font(28))
    d.rectangle([m, m, m + bw, m + bh], outline="black", width=4)
    f_small = _font(15)
    for r in floor["rooms"]:
        x0, y0 = m + r["x"] * bw, m + r["y"] * bh
        x1, y1 = x0 + r["w"] * bw, y0 + r["h"] * bh
        d.rectangle([x0, y0, x1, y1], outline="black", width=2, fill=(245, 245, 235))
        d.text((x0 + 4, y0 + 4), str(r["room_id"]), fill="black", font=f_small)
        if r["w"] * bw > 60:
            d.text((x0 + 4, y0 + 22), str(r.get("name", ""))[:8], fill=(60, 60, 60), font=f_small)
    if degrade:
        rnd = random.Random(floor["floor"])
        im = im.rotate(rnd.uniform(-2.5, 2.5), resample=Image.BICUBIC, expand=True, fillcolor=(210, 205, 195))
        w, h = im.size
        k = 0.03
        coeffs = _perspective_coeffs([(0, 0), (w, 0), (w, h), (0, h)],
                                     [(w * k, h * k * 0.5), (w * (1 - k * 0.3), 0), (w, h), (0, h * (1 - k))])
        im = im.transform((w, h), Image.PERSPECTIVE, coeffs, Image.BICUBIC, fillcolor=(210, 205, 195))
        im = im.filter(ImageFilter.GaussianBlur(1.3))
        px = im.load()
        for _ in range(w * h // 40):
            x, y = rnd.randrange(w), rnd.randrange(h)
            v = rnd.randint(-40, 40)
            p = px[x, y]
            px[x, y] = tuple(max(0, min(255, c + v)) for c in p)
        grad = Image.linear_gradient("L").resize((w, h)).point(lambda v: 255 - v // 4)
        im = Image.composite(im, Image.new("RGB", (w, h), (150, 145, 140)), grad)
        out = out.with_suffix(".jpg")
        im.save(out, quality=70)
        return
    im.save(out)


def _perspective_coeffs(src, dst):
    """8×8 연립방정식(가우스 소거) — numpy 없이."""
    A = []
    for (x, y), (u, v) in zip(dst, src):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y, u])
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y, v])
    n = 8
    for c in range(n):
        piv = max(range(c, n), key=lambda r: abs(A[r][c]))
        A[c], A[piv] = A[piv], A[c]
        for r in range(n):
            if r != c and A[c][c]:
                f = A[r][c] / A[c][c]
                A[r] = [a - f * b for a, b in zip(A[r], A[c])]
    return [A[i][n] / A[i][i] for i in range(n)]


def compare(gt: dict, pred: dict, iou_min: float = 0.3) -> dict:
    """정답 층 vs 추출 층: 방 매칭(IoU ≥ iou_min, 탐욕) → 재현율·정밀도·평균 IoU·번호 일치율."""
    pairs = sorted(((_iou(g, p), gi, pi) for gi, g in enumerate(gt["rooms"]) for pi, p in enumerate(pred["rooms"])), reverse=True)
    used_g, used_p, matches = set(), set(), []
    for iou, gi, pi in pairs:
        if iou < iou_min:
            break
        if gi in used_g or pi in used_p:
            continue
        used_g.add(gi); used_p.add(pi); matches.append((iou, gt["rooms"][gi], pred["rooms"][pi]))
    n_g, n_p = len(gt["rooms"]), len(pred["rooms"])
    idok = sum(1 for _, g, p in matches if str(g["room_id"]) == str(p["room_id"]))
    return {"floor": gt["floor"], "gt_rooms": n_g, "pred_rooms": n_p, "matched": len(matches),
            "recall": round(len(matches) / n_g, 3) if n_g else None,
            "precision": round(len(matches) / n_p, 3) if n_p else None,
            "mean_iou": round(sum(m[0] for m in matches) / len(matches), 3) if matches else None,
            "id_match": round(idok / len(matches), 3) if matches else None,
            "missed": [g["room_id"] for gi, g in enumerate(gt["rooms"]) if gi not in used_g][:20],
            "wrong_id": [(g["room_id"], p["room_id"]) for _, g, p in matches if str(g["room_id"]) != str(p["room_id"])][:20]}


def bench(floors: list[int], out_dir: Path, *, provider: str | None = None, degrade: bool = False) -> list[dict]:
    ref = json.loads(REF_PLAN.read_text())
    by = {f["floor"]: f for f in ref["floors"]}
    out_dir = Path(out_dir)
    img_dir = out_dir / ("img_degraded" if degrade else "img")
    img_dir.mkdir(parents=True, exist_ok=True)
    imgs = []
    for fl in floors:
        p = img_dir / f"{fl}F.png"
        render_floor(by[fl], p, degrade=degrade)
        imgs.append(p.with_suffix(".jpg") if degrade else p)
    plan = extract(imgs, out_dir / ("pred_degraded" if degrade else "pred"), provider=provider)
    pred = {f["floor"]: f for f in plan["floors"]}
    rows = [compare(by[fl], pred[fl]) if fl in pred else {"floor": fl, "error": "추출 실패"} for fl in floors]
    (out_dir / f"bench{'_degraded' if degrade else ''}.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1))
    return rows


def main(argv: list[str] | None = None) -> None:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] == "bench":
        ap = argparse.ArgumentParser(prog="floorplan_extract.py bench")
        ap.add_argument("--floors", type=int, nargs="+", default=[3, 5, 9])
        ap.add_argument("--out", type=Path, required=True)
        ap.add_argument("--provider")
        ap.add_argument("--degrade", action="store_true", help="사진처럼 기울기·원근·흐림·잡음")
        a = ap.parse_args(argv[1:])
        print(json.dumps(bench(a.floors, a.out, provider=a.provider, degrade=a.degrade), ensure_ascii=False, indent=1))
        return
    ap = argparse.ArgumentParser(description="도면 사진 → floorplan.json")
    ap.add_argument("images", type=Path, nargs="+")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--provider", help="claude_cli | bedrock (기본: FLOORPLAN_PROVIDER → LLM_PROVIDER → claude_cli)")
    ap.add_argument("--building", default="")
    a = ap.parse_args(argv)
    plan = extract(a.images, a.out, provider=a.provider, building=a.building)
    print(f"층 {len(plan['floors'])}개 · 방 {sum(len(f['rooms']) for f in plan['floors'])}개 → {a.out}")


if __name__ == "__main__":
    main()
