"""온보딩 본체. 설계: docs/plans/2026-11-21-site-profile.md"""
from __future__ import annotations

import html
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "data_prep" / "build.py"
STANDARD_METERS = {"electricity", "steam", "chilledwater", "hotwater", "gas"}
_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")


class OnboardError(Exception):
    """사람이 읽을 한국어 오류(무엇이 틀렸고 어떻게 고치나)."""


# ---------- ① 프로필 ----------
def load_site(site_dir: Path) -> dict:
    f = site_dir / "site.yaml"
    if not f.is_file():
        raise OnboardError(f"{f} 가 없습니다. sites/_template/site.yaml 을 복사해 채우세요")
    try:
        import yaml
    except ModuleNotFoundError as e:  # pragma: no cover
        raise OnboardError("PyYAML이 필요합니다: pip install pyyaml") from e
    try:
        y = yaml.safe_load(f.read_text()) or {}
    except yaml.YAMLError as e:
        raise OnboardError(f"site.yaml 문법 오류: {e}") from e
    if not isinstance(y, dict):
        raise OnboardError("site.yaml 은 '키: 값' 형식이어야 합니다")
    y.setdefault("id", site_dir.name)
    y["id"] = str(y["id"]).strip().lower()
    if not _ID.match(y["id"]):
        raise OnboardError(f"id '{y['id']}' 는 영문 소문자·숫자·-·_ 로만 (예: farm-demo)")
    if y["id"] == "pnu":
        raise OnboardError("id 'pnu' 는 기본 현장 이름이라 쓸 수 없습니다")
    for k in ("name", "domain"):
        if not y.get(k):
            raise OnboardError(f"site.yaml 에 {k} 가 없습니다")
    for i, c in enumerate(y.get("calendar") or []):
        if not isinstance(c, dict) or not c.get("from") or not c.get("to"):
            raise OnboardError(f"calendar {i + 1}번째 항목에 from·to(MM-DD)가 필요합니다: {c}")
    return y


def _mmdd(v) -> str:
    s = str(v).strip()
    m = re.fullmatch(r"(?:\d{4}-)?(\d{1,2})-(\d{1,2})", s)
    if not m:
        raise OnboardError(f"날짜 '{s}' 는 MM-DD (또는 YYYY-MM-DD) 형식이어야 합니다")
    return f"{int(m.group(1)):02d}-{int(m.group(2)):02d}"


def dataset_config(site: dict, base: dict) -> dict:
    """site.yaml → build.py 가 읽는 dataset.json. 데이터 폴더에 이미 dataset.json 이 있으면 그 위에 덮는다."""
    cfg = dict(base)
    cfg["name"] = site["name"]
    cfg["domain"] = site["domain"]
    cal = site.get("calendar") or []
    if cal or "breaks" not in cfg:
        cfg["breaks"] = [[_mmdd(c["from"]), _mmdd(c["to"])] for c in cal]
    terms = site.get("terms") or {}
    cfg["break_label"] = (cal[0].get("label") if cal and cal[0].get("label") else terms.get("break")) or "쉬는 기간"
    an = site.get("anomaly") or {}
    cfg["weekend"] = bool(an.get("weekend", site.get("weekend", True)))
    cfg["holiday"] = bool(an.get("holiday", site.get("holiday", cfg["weekend"])))
    if site.get("cluster_names"):
        cfg["cluster_names"] = dict(site["cluster_names"])
    cfg["cluster_neutral"] = site["domain"] != "campus"  # 캠퍼스가 아니면 이름 없는 묶음은 '패턴 A(특징)'
    extra = sorted(set((site.get("meters") or {}).keys()) - STANDARD_METERS)
    if extra:
        cfg["extra_meters"] = sorted(set(cfg.get("extra_meters", [])) | set(extra))
    for k in ("today", "default_site", "country", "timezone", "min_days"):
        if site.get(k):
            cfg[k] = site[k]
    if site.get("data_label"):
        cfg["unit_note"] = site["data_label"]
    return cfg


# ---------- ② CSV 검사 ----------
def check_csv(data_dir: Path) -> list[str]:
    if not data_dir.is_dir():
        raise OnboardError(f"{data_dir} 폴더가 없습니다 (buildings.csv · meters.csv 를 넣으세요)")
    for f in ("buildings.csv", "meters.csv"):
        if not (data_dir / f).is_file():
            raise OnboardError(f"{data_dir / f} 가 없습니다 — 형식: data_prep/adapters.py 맨 위 설명")
    warns = []
    if not (data_dir / "weather.csv").is_file():
        warns.append("weather.csv 없음 → 기온 보정 없이 일정(주말·휴일·쉬는 기간)만으로 예상 사용량을 만듭니다")
    head = (data_dir / "meters.csv").read_text(encoding="utf-8-sig").splitlines()[:1]
    if head and not {"building_id", "timestamp", "meter", "value"} <= {h.strip() for h in head[0].split(",")}:
        warns.append(f"meters.csv 열 이름이 표준과 다릅니다({head[0]}) — 별칭 변환을 시도합니다")
    return warns


# ---------- ③ 표 만들기 ----------
def build(data_dir: Path, cfg: dict, out_dir: Path) -> str:
    with tempfile.TemporaryDirectory(prefix="onboard-") as td:
        tmp = Path(td)
        for f in data_dir.iterdir():
            if f.suffix.lower() == ".csv":
                (tmp / f.name).symlink_to(f.resolve())
        (tmp / "dataset.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=2))
        out_dir.mkdir(parents=True, exist_ok=True)
        p = subprocess.run([sys.executable, str(BUILD), "--input", str(tmp), "--out", str(out_dir)],
                           capture_output=True, text=True, cwd=ROOT)
    if p.returncode != 0:
        tail = (p.stderr or p.stdout).strip().splitlines()[-3:]
        raise OnboardError("표 만들기(build.py) 실패: " + " / ".join(tail))
    return p.stdout


# ---------- ④ 도면 ----------
def plans(site_dir: Path, out_dir: Path, provider: str | None) -> tuple[dict | None, list[str]]:
    imgs = sorted(p for p in (site_dir / "plans").glob("*") if p.suffix.lower() in (".png", ".jpg", ".jpeg"))
    if not imgs:
        return None, []
    if importlib.util.find_spec("PIL") is None:
        return None, ["Pillow 없음 → 도면 추출을 건너뜀 (pip install -r data_prep/requirements-dev.txt)"]
    try:
        sys.path.insert(0, str(ROOT / "data_prep"))
        from floorplan_extract import extract  # 작업자 C의 추출기 (data_prep/floorplan_extract.py)
    except ImportError:
        return None, ["도면 추출기(data_prep/floorplan_extract.py)가 없어 건너뜀"]
    try:
        res = extract(imgs, out_dir, provider=provider)
    except Exception as e:  # noqa: BLE001  비전 모델 실패는 온보딩 전체를 막지 않는다
        return None, [f"도면 추출 실패 → 건너뜀: {str(e)[:160]}"]
    return res, []


# ---------- ⑤ 프로필 ----------
def write_profile(site: dict, meta: dict, out_dir: Path) -> dict:
    sys.path.insert(0, str(ROOT))
    from backend import profile as P

    prof = P.normalize(site, site["id"], meta)
    (out_dir / "profile.json").write_text(json.dumps(prof, ensure_ascii=False, indent=2))
    return prof


# ---------- ⑥ 보고서 ----------
def summarize(ds: str, out_root: Path) -> dict:
    """앱과 같은 코드로 이 현장의 이상 탐지를 돌려 본다(보고서용)."""
    sys.path.insert(0, str(ROOT))
    from backend import profile as P

    prev = P._SITES_DIR
    P.set_sites_dir(out_root)
    try:
        with P.use(ds):
            from backend.tools import analytics as A

            b = A.briefing().facts
            meter = A._primary()
            return {"briefing_period": b.get("period"), "top": b.get("top3", []), "primary_meter": A._mk(meter),
                    "rule": b.get("rule"), "campus_counts": b.get("campus_counts")}
    except Exception as e:  # noqa: BLE001
        return {"error": str(e)[:200]}
    finally:
        P.set_sites_dir(prev)


def report(site: dict, meta: dict, prof: dict, plan: dict | None, summary: dict, warns: list[str], out: Path) -> Path:
    e = html.escape
    dq = meta.get("data_quality", {})
    terms = prof["terms"]
    rows = [
        ("현장", f"{prof['name']} ({prof['id']}, {prof['domain']})"),
        ("기간", " ~ ".join(meta.get("period", []))),
        (f"{terms['unit']} 수", dq.get("buildings")),
        ("시간 행", f"{dq.get('rows', 0):,}"),
        ("미터", ", ".join(f"{(prof['meters'].get(m) or {}).get('label', m)}({(prof['meters'].get(m) or {}).get('unit', 'kWh')})"
                          for m in meta.get("meters", []))),
        ("기온", "있음 → 기온 보정" if meta.get("has_weather") else "없음 → 일정 보정만"),
        ("결측 보간·이상값 표시", f"{dq.get('missing_filled', 0):,} / {dq.get('outliers_flagged', 0):,}"),
        ("패턴 묶음", ", ".join(f"{k} {v}" for k, v in (meta.get("clusters") or {}).items())),
        (f"도면({terms['subunit']})", (f"{sum(len(f.get('rooms', [])) for f in plan.get('floors', []))}개 · {len(plan.get('floors', []))}층"
                                       if plan else "없음")),
    ]
    top = summary.get("top") or []
    brief = (f"{summary.get('briefing_period')} · 기준 미터 {summary.get('primary_meter')} · {summary.get('rule')}<br>"
             + ("<br>".join(e(f"{t['building']} {t['meter']}: 예상 대비 {t['excess_pct']}%") for t in top) or "급증 후보 없음")
             if "error" not in summary else e("이상 탐지 요약 실패: " + summary["error"]))
    doc = f"""<!doctype html><meta charset="utf-8"><title>온보딩 보고서 · {e(prof['name'])}</title>
<style>body{{font:15px/1.6 system-ui,'Noto Sans KR',sans-serif;max-width:860px;margin:32px auto;color:#0f172a}}
td,th{{border-bottom:1px solid #e2e8f0;padding:6px 10px;text-align:left}}th{{color:#475569;width:30%}}
.w{{background:#fff7ed;border-left:3px solid #c2410c;padding:8px 12px}}</style>
<h1>온보딩 보고서 — {e(prof['name'])}</h1><p>{e(time.strftime('%Y-%m-%d %H:%M'))} · {e(prof.get('data_label') or '')}</p>
<table>{''.join(f'<tr><th>{e(str(k))}</th><td>{e(str(v))}</td></tr>' for k, v in rows)}</table>
<h2>이상 탐지 (앱과 같은 코드)</h2><p>{brief}</p>
<h2>주의</h2>{''.join(f'<p class="w">{e(w)}</p>' for w in warns) or '<p>없음</p>'}
<h2>화면·답변 용어</h2><p>{e(' · '.join(f'{k}={v}' for k, v in terms.items()))}</p>"""
    f = out / "onboard-report.html"
    f.write_text(doc)
    return f


# ---------- 전체 ----------
def onboard(site_dir: Path, out_root: Path | None = None, plans_on: bool = True, provider: str | None = None,
            *, plans: bool | None = None) -> dict:
    site_dir = Path(site_dir)
    if plans is not None:
        plans_on = plans
    site = load_site(site_dir)
    out_root = Path(out_root) if out_root else ROOT / "data" / "sites"
    out = out_root / site["id"]
    data_dir = site_dir / "data"
    warns = check_csv(data_dir)
    base = json.loads((data_dir / "dataset.json").read_text()) if (data_dir / "dataset.json").is_file() else {}
    cfg = dataset_config(site, base)
    if out.exists():
        shutil.rmtree(out)  # 같은 현장 다시 온보딩 = 새로 만든다(이전 산출물 섞임 방지)
    build(data_dir, cfg, out)
    meta = json.loads((out / "meta.json").read_text())
    plan, w = plans_fn(site_dir, out, provider) if plans_on else (None, [])
    warns += w
    prof = write_profile(site, meta, out)
    publish(site["id"], out)
    summary = summarize(site["id"], out_root)
    rep = report(site, meta, prof, plan, summary, warns, out)
    return {"id": site["id"], "out": out, "report": rep, "warnings": warns, "meta": meta, "summary": summary,
            "floorplan": plan}


plans_fn = plans  # onboard()의 인자 이름(plans)과 함수 이름이 겹쳐 별칭


def publish(site_id: str, out: Path) -> list[str]:
    """화면이 읽는 정적 파일(도면·캠퍼스 지도)을 frontend/public/sites/<id>/ 로 복사한다(배포 때 그대로 올라간다)."""
    dst = ROOT / "frontend" / "public" / "sites" / site_id
    files = [f for f in ("floorplan.json", "campus.json") if (out / f).is_file()]
    if files:
        dst.mkdir(parents=True, exist_ok=True)
        for f in files:
            shutil.copy(out / f, dst / f)
    return files
