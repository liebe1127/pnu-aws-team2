"""현장(데이터셋) 선택과 현장 프로필.

한 백엔드가 여러 현장을 맡는다. 요청마다 `dataset=<id>`(없으면 'pnu')를 컨텍스트 변수로 정하고,
config의 데이터 값(DATA_DIR·META·TODAY …)·캐시·조회 엔진이 그 현장을 따른다.

- 'pnu' = 기존 data/ (Lambda: backend/meta) 그대로 — 옮기지 않아도 호환
- 그 밖의 현장 = <DATA_ROOT>/sites/<id>/  (onboard 명령이 만든다: parquet·meta.json·profile.json·floorplan.json)

프로필(profile.json, 원본은 sites/<id>/site.yaml)은 화면·답변 용어(캠퍼스/건물/호실 → 농장/동/칸)와
미터 표시 이름·단위, '확인할 것' 기본 문구, 데이터 라벨을 담는다. pnu 프로필은 지금 문장과 똑같은 용어다.
"""
from __future__ import annotations

import contextvars
import functools
import json
import re
from contextlib import contextmanager
from pathlib import Path

DEFAULT = "pnu"
_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
_current: contextvars.ContextVar[str] = contextvars.ContextVar("dataset", default=DEFAULT)

# 기본(pnu) 용어 = 지금 코드·프롬프트에 쓰인 말. 다른 현장은 이 키를 바꿔 끼운다
PNU_TERMS = {
    "site": "캠퍼스",       # 현장 전체
    "unit": "건물",         # 비교·순위 단위
    "subunit": "호실",      # 3D 트윈의 방 단위
    "schedule": "학사일정",  # 예상 사용량을 보정하는 일정
    "occupied": "수업",      # 방을 쓰는 활동
    "break": "방학",         # 일정상 쉬는 기간(is_break)
}
DEFAULT_METERS = {
    "electricity": {"label": "전기", "unit": "kWh"}, "gas": {"label": "가스", "unit": "kWh"},
    "steam": {"label": "증기(난방)", "unit": "kWh"}, "chilledwater": {"label": "냉수(냉방)", "unit": "kWh"},
    "hotwater": {"label": "온수(난방)", "unit": "kWh"}, "water": {"label": "물", "unit": "m³"},
}
PNU_PROFILE = {
    "id": DEFAULT, "name": "부산대 장전캠퍼스 (가상)", "domain": "campus", "terms": dict(PNU_TERMS),
    "meters": {k: DEFAULT_METERS[k] for k in ("electricity", "gas")},
    "checks": ["설비·운영 기록", "방학 중 사용 승인", "장비 가동 기록"],
    # sites/pnu/site.yaml demo_questions 와 같게 유지(Lambda에는 site.yaml을 넣지 않는다)
    "demo_questions": ["IT관 어느 방이 이상해?", "IT관 310호 왜 그래?", "IT관에서 가장 많이 쓰는 방은?",
                       "IT관 9층에서 가장 많이 쓰는 방은?", "IT관 3층 방별 사용량 보여줘"],
    "data_label": "",
}


def _base_dir() -> Path:
    from . import config  # 순환 import 방지: config가 이 모듈을 늦게 부른다

    return config.BASE_DATA_DIR


def sites_dir() -> Path:
    """현장 패키지 산출물 폴더. 시험에서 바꿔 끼울 수 있게 함수로."""
    return _SITES_DIR or (_base_dir() / "sites")


_SITES_DIR: Path | None = None


def set_sites_dir(p: Path | None) -> None:
    global _SITES_DIR
    _SITES_DIR = Path(p) if p else None
    get.cache_clear()


def valid_id(ds: str | None) -> str:
    ds = (ds or DEFAULT).strip().lower()
    if not _ID.match(ds):
        raise KeyError(f"현장 이름이 올바르지 않습니다: {ds!r}")
    return ds


def dataset_dir(ds: str) -> Path:
    return _base_dir() if ds == DEFAULT else sites_dir() / ds


class Dataset:
    def __init__(self, ds: str):
        self.id = ds
        self.dir = dataset_dir(ds)
        mf = self.dir / "meta.json"
        if not mf.is_file():
            raise KeyError(f"현장 '{ds}' 데이터가 없습니다 (onboard 명령으로 먼저 만드세요)")
        self.meta = json.loads(mf.read_text())
        pf = self.dir / "profile.json"
        prof = json.loads(pf.read_text()) if pf.is_file() else {}
        self.profile = normalize(prof, ds, self.meta)

    @property
    def terms(self) -> dict:
        return self.profile["terms"]


def normalize(prof: dict, ds: str, meta: dict | None = None) -> dict:
    """빠진 키는 pnu 기본값으로 채운다(계약: id·name·domain·terms·meters·checks·data_label)."""
    base = PNU_PROFILE if ds == DEFAULT else {**PNU_PROFILE, "checks": ["설비·운영 기록 확인"]}
    meta = meta or {}
    meters = dict(prof.get("meters") or {})
    for m in meta.get("meters") or []:  # 데이터에 있는 미터는 표시 이름이 없어도 보이게
        meters.setdefault(m, DEFAULT_METERS.get(m, {"label": m, "unit": "kWh"}))
    if not meters:
        meters = dict(base["meters"])
    return {
        "id": ds,
        "name": prof.get("name") or meta.get("name") or base["name"],
        "domain": prof.get("domain") or base["domain"],
        "terms": {**PNU_TERMS, **({} if ds == DEFAULT else {"break": meta.get("break_label") or "쉬는 기간"}),
                  **(prof.get("terms") or {})},
        "meters": meters,
        "checks": list(prof.get("checks") or base["checks"]),
        "data_label": prof.get("data_label") or meta.get("unit_note") or base["data_label"],
        # 백엔드만 쓰는 키(화면 계약 밖): 이상 기준·묶음 이름·일정
        "anomaly": {"z": 3.0, "sudden_pct": 20, "primary_meter": None,
                    "weekend": bool(prof.get("weekend", True)), "holiday": bool(prof.get("holiday", prof.get("weekend", True))),
                    **(prof.get("anomaly") or {})},
        "cluster_names": dict(prof.get("cluster_names") or {}),
        "calendar": list(prof.get("calendar") or []),
        # 발표 질문: 배포 때 미리 계산하고, 들어오면 화면 맥락·이력과 무관하게 검증된 미리 답을 쓴다
        "demo_questions": [" ".join(str(q).split()) for q in (prof.get("demo_questions") or (base.get("demo_questions") if ds == DEFAULT else None) or []) if str(q).strip()],
    }


PUBLIC_KEYS = ("id", "name", "domain", "terms", "meters", "checks", "data_label", "primary_meter", "demo_questions")


def public(p: dict) -> dict:
    """화면(/meta.profile)에 내보내는 부분 — api 계약 키만. primary_meter = 브리핑·3D 색의 기준 미터(단위 표시용)."""
    pm = (p.get("anomaly") or {}).get("primary_meter") or next(iter(p.get("meters") or {}), "electricity")
    return {**{k: p[k] for k in PUBLIC_KEYS if k in p}, "primary_meter": pm}


@functools.lru_cache(maxsize=16)
def get(ds: str) -> Dataset:
    return Dataset(valid_id(ds))


def cur_id() -> str:
    return _current.get()


def current() -> Dataset:
    return get(_current.get())


def terms() -> dict:
    return current().terms


def prof() -> dict:
    return current().profile


@contextmanager
def use(ds: str | None):
    """with profile.use('farm-demo'): ... — 이 안에서 config·도구가 그 현장을 쓴다. 없는 현장이면 KeyError."""
    ds = valid_id(ds)
    get(ds)  # 존재 확인(없으면 KeyError)
    tok = _current.set(ds)
    try:
        yield get(ds)
    finally:
        _current.reset(tok)


def list_datasets() -> list[dict]:
    out = []
    ids = [DEFAULT] + (sorted(p.name for p in sites_dir().iterdir() if p.is_dir() and (p / "meta.json").is_file())
                       if sites_dir().is_dir() else [])
    for ds in ids:
        try:
            p = get(ds).profile
        except KeyError:
            continue
        out.append({"id": ds, "name": p["name"], "domain": p["domain"]})
    return out


def ds_cache(maxsize: int = 128):
    """lru_cache와 같지만 현장별로 따로 기억한다(키에 현재 데이터셋 포함)."""
    def deco(fn):
        @functools.lru_cache(maxsize=maxsize)
        def inner(_ds, *a, **k):
            return fn(*a, **k)

        @functools.wraps(fn)
        def wrapper(*a, **k):
            return inner(cur_id(), *a, **k)

        wrapper.cache_clear = inner.cache_clear  # type: ignore[attr-defined]
        return wrapper
    return deco


def submit(executor, fn, *a, **k):
    """ThreadPoolExecutor.submit + 현재 데이터셋(컨텍스트) 전달. 그냥 submit 하면 새 스레드는 기본 현장으로 돈다."""
    return executor.submit(contextvars.copy_context().run, fn, *a, **k)


# ---------- 용어 치환 ----------
_ORDER = ("schedule", "subunit", "occupied", "break", "site", "unit")  # 긴 말부터(학사일정 ⊃ 일정 같은 겹침 방지)


def localize(text):
    """pnu 용어로 쓴 문장을 현재 현장 용어로. pnu면 그대로(문장 동일 보장)."""
    if not isinstance(text, str) or cur_id() == DEFAULT:
        return text
    t = terms()
    for k in _ORDER:
        src, dst = PNU_TERMS[k], t.get(k) or PNU_TERMS[k]
        if src != dst:
            text = text.replace(src, dst)
    if not prof()["anomaly"].get("weekend", True):  # 주말 구분을 끈 현장(온실·축사): '평일' 비교라는 말은 틀린 말
        for a, b in _NO_WEEKEND:
            text = text.replace(a, b)
    u = _one_unit()
    if u:  # 모든 미터가 같은 단위(예: 온실 Wh/m²)면 'kWh'·'kW' 표기를 그 단위로. 'kWh/m²'(면적당)는 값이 실제로 kWh/m²라 그대로
        text = re.sub(r"(?<![A-Za-z])kWh(?!/m)", u, text)
        text = re.sub(r"(?<![A-Za-z])kW(?![A-Za-z/])", f"{u}/h", text)
    return text


def _one_unit() -> str | None:
    units = {str(m.get("unit") or "kWh") for m in (prof().get("meters") or {}).values()}
    return next(iter(units)) if len(units) == 1 and "kWh" not in units else None


_NO_WEEKEND = (("직전 4주 평일보다", "직전 4주보다"), ("직전 4주 평일 대비", "직전 4주 대비"), ("직전 4주 평일", "직전 4주"),
               ("평일 시간대별 평균", "시간대별 평균"), ("평일 24시간", "24시간"), ("(평일 새벽·주간)", "(새벽·주간)"),
               (" + 주말/평일 비", ""))


_KEEP = {"building", "name", "room", "room_id", "building_id", "code", "label_raw", "sql", "q", "question"}


def localize_obj(obj, _key: str = ""):
    """사실·위젯(dict/list) 안의 문장 값을 현장 용어로. 이름·ID·SQL 같은 데이터 값은 건드리지 않는다."""
    if cur_id() == DEFAULT:
        return obj
    if isinstance(obj, str):
        return obj if _key in _KEEP else localize(obj)
    if isinstance(obj, list):
        return [localize_obj(x, _key) for x in obj]
    if isinstance(obj, dict):
        return {k: localize_obj(v, k) for k, v in obj.items()}
    return obj
