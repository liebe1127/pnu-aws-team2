"""LangGraph 에이전트: understand → (tools | sql) → layout → compose.

LLM이 하는 일: 질문 이해(어떤 도구를 어떤 인자로), 자유 SQL 작성(고정 도구로 안 될 때), 답변 문장.
코드가 하는 일: 모든 숫자 계산, 위젯 데이터, 배치 순서.
"""
from __future__ import annotations

import json
import re
import time
from typing import Any, TypedDict
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from functools import lru_cache
from threading import Lock

from . import config, db, profile
from .limits import QUESTION_CHARS, clean_history
from .llm import GuardrailBlocked, LLMError, complete_json
from .tools import analytics as A
from .tools import twin as T

INTENTS = {
    "ranking": "건물 순위(가장 많이/적게 쓴 건물, Top N). args: meter, period_name|start,end, metric(total|per_sqm), n, order(desc|asc), use, cluster",
    "trend": "추이(일별/시간별 변화). args: building_ids(없으면 캠퍼스 전체), meter, period_name|start,end, grain(day|hour)",
    "compare_period": "기간 비교(작년 같은 기간, 직전 기간 대비). args: building_ids, meter, period_name|start,end, vs(last_year|previous)",
    "anomalies": "이상 징후 목록(어느 건물이 이상한가). args: period_name|start,end, meter, building_ids, top",
    "explain": "특정 건물의 이상/증가 원인 설명(왜 많이 썼나)과 추천 조치(어떻게 해야 하나·대책). args: building_ids(필수), meter(선택), period_name|start,end",
    "similar": "유사 건물 비교(같은 패턴 묶음 안 순위). args: building_ids(필수), meter, period_name|start,end",
    "clusters": "소비 패턴 분류(묶음 종류와 특징). args 없음",
    "saving": "절감 여지 추정(얼마 아낄 수 있나). args: building_ids(없으면 캠퍼스 전체)",
    "campus": "캠퍼스 지도/전체 상태. args: period_name|start,end, meter",
    "overview": "데이터 통합 현황(건물 수, 기간, 결측·이상값 처리). args 없음",
    "briefing": "오늘(기준일) 무엇부터 봐야 하나·우선 조사 대상(첫 화면 브리핑과 같은 결과). args 없음",
    "room": "[IT관 디지털 트윈] IT관 호실 하나의 원인 설명(왜 많이 썼나·왜 켜져 있나)과 추천 조치(어떻게 해야 하나). args: room_id('310'), date(YYYY-MM-DD, 선택), month('2026-08', 선택)",
    "twin_overview": "[IT관 디지털 트윈] IT관 어느 방이 이상한가(호실 단위 이상 목록). args 없음",
    "room_ranking": "[IT관 디지털 트윈] IT관 호실 사용량 순위('가장 많이 쓰는 방', '9층에서 많이 쓰는 방'). args: floor(정수, 선택), month('2026-08', 선택, 없으면 마지막 달), top(기본 5)",
}
TOOL_FN = {**A.TOOLS, **T.TOOLS}
LLM_FAIL = "LLM 호출 실패"  # trace·답변에 쓰는 일반 문구. 오류 원문(모델 ID·계정 정보가 들어갈 수 있음)은 CloudWatch 로그에만 남긴다
BLOCK_SUGGESTIONS = ["지난주 이상한 건물 있어?", "지난주 전기 사용량 Top 5"]
PERIOD_TOOLS = {"ranking", "trend", "compare_period", "anomalies", "explain", "similar", "campus"}
PERIODS = "yesterday, today, this_week, last_week, this_month, last_month, last_7d, last_30d, this_year (또는 start/end를 YYYY-MM-DD로)"


class State(TypedDict, total=False):
    focus: dict
    question: str
    site: str
    meters: list
    history: list
    plan: dict
    results: list
    widgets: list
    answer: str
    suggestions: list
    trace: list
    intent: str
    compose_ok: bool
    blocked: str  # Bedrock Guardrail 차단 문구 (있으면 도구를 부르지 않고 이 문구로 답한다)
    target: dict  # 화면이 보고 있는 건물(요청 context)을 이 질문의 대상으로 쓸 때 {"building_id", "name"} (screen_target)


def _t(state: State, step: str, tool: str, inp: Any, out: str, t0: float) -> None:
    state.setdefault("trace", []).append(
        {"step": step, "tool": tool, "input": inp if isinstance(inp, str) else json.dumps(inp, ensure_ascii=False),
         "output_summary": out, "ms": int((time.time() - t0) * 1000)})


def _building_list(site: str, q: str = "", history: list | None = None) -> str:
    """질문 이해 프롬프트용 건물 목록. 토큰 절약: 지금 캠퍼스 건물은 이름만, 질문·최근 대화에 나온 건물만 용도·묶음까지.
    (591개 전체 상세를 넣으면 질문마다 약 17,600자 → 캠퍼스 이름만이면 Bull 63개 기준 약 400자)"""
    b = A.buildings()
    names = ", ".join(b[b.site == site].name.tolist())
    mentioned = A.resolve_buildings(" ".join([q] + [str(m.get("content", "")) for m in (history or [])[-4:]]))
    detail = "; ".join(f"{r['name']}({r.site}, {r.use}, {r.cluster})" for _, r in b[b.building_id.isin(mentioned)].iterrows())
    return names + (f"\n질문에 나온 건물 상세: {detail}" if detail else "")


BLOCK_TEXTS = ("요청을 처리할 수 없습니다", "표시할 수 없는 내용이 있어 막았습니다")  # infra/07_guardrail.sh 입력·출력 차단 문구


def _is_block(text) -> bool:
    return any(t in str(text or "") for t in BLOCK_TEXTS)


def _clean_history(history: list | None) -> list:
    """차단된 질문과 그 답은 이력에서 뺀다. 가드레일은 이력까지 검사하므로 남겨 두면 뒤의 정상 질문도 계속 막힌다."""
    h = [m for m in (history or []) if isinstance(m, dict)]
    out = []
    for i, m in enumerate(h):
        nxt = h[i + 1] if i + 1 < len(h) else None
        if m.get("role") == "user" and nxt and nxt.get("role") == "assistant" and _is_block(nxt.get("content")):
            continue
        if m.get("role") == "assistant" and _is_block(m.get("content")):
            continue
        out.append(m)
    return clean_history(out)  # 그다음 limits 제한(user/assistant만, 최근 6개, 각 300자)


# 캠퍼스 전체·여러 건물을 묻는 말: 화면에서 보고 있는 건물이 있어도 그 건물로 좁히지 않는다
_WIDE = re.compile(r"캠퍼스|전체|모든\s*건물|어느\s*건물|어떤\s*건물|건물들|이상한\s*건물|건물\s*(?:top|순위|상위)|top\s*\d*\s*건물", re.I)


def screen_target(context: dict | None, q: str) -> dict | None:
    """요청 context.building_code(화면에서 보고 있는 건물)를 이 질문의 대상으로 쓸지 정한다.
    질문이 건물을 직접 말하거나 캠퍼스 전체를 물으면 None(질문이 우선). 모르는 번호도 None.
    호실 번호('310호')는 같은 번호의 건물(310)로 보지 않는다."""
    code = str((context or {}).get("building_code") or "").strip()
    if not code:
        return None
    b = A.buildings()
    hit = b[b.building_id == code]
    if hit.empty:
        return None
    text = re.sub(r"\d{3,4}(?:-\d)?\s*호", " ", q)
    if A.resolve_buildings(text) or _WIDE.search(text):
        return None
    return {"building_id": code, "name": str(hit.iloc[0]["name"])}


def _log_llm_error(step: str, e: Exception) -> None:
    print(f"[agent] {step} {type(e).__name__}: {str(e)[:500]}")


def _history_text(history: list) -> str:
    # 제한(user/assistant만, 최근 6개, 각 300자)은 handler와 같은 limits.clean_history
    return "\n".join(f"{m['role']}: {m['content']}" for m in clean_history(history)) or "(없음)"


# ---------------- understand ----------------
UNDERSTAND_SYS = """너는 캠퍼스 에너지 데이터 에이전트의 '질문 이해' 단계다. 사용자의 질문을 실행 계획 JSON으로 바꾼다.
데이터: {dataset}(시간 단위, 기간 {period}, 기준일(오늘) = {today}). 캠퍼스(site)는 {sites}이고 지금 보고 있는 캠퍼스는 {site}다. 다른 캠퍼스를 말하면 args.site에 그 이름을 넣는다.
IT관 호실(예: 310호, 903호)이나 'IT관 어느 방'을 물으면 room / twin_overview / room_ranking(사용량 순위) 도구를 쓴다(호실 데이터도 가상).
캠퍼스 건물 에너지와 관계없는 질문은 chat으로 답한다. 이 데이터의 미터: {meters}. 목록에 없는 미터(냉방·난방 등)를 물으면 meter를 쓰지 말고 assumption에 '이 데이터는 {meters}만 있음'이라고 적는다.
지금 캠퍼스({site}) 건물 이름: {buildings}

사용 가능한 도구:
{tools}
- sql: 위 도구로 답할 수 없는 조회(특정 조건 필터, 특수 집계 등). args: 없음(다음 단계가 SQL을 쓴다)
- chat: 데이터 조회가 필요 없는 인사·사용법 질문

기간 이름: {periods}
규칙:
- 후속 질문("왜?", "그 건물", "비교해 줘")은 이전 대화에서 건물·기간·미터를 이어받는다.
- "어떻게 해야 해?", "대책은?", "조치" 같은 질문은 이전 대화의 원인 조사 대상(건물이면 explain, IT관 호실이면 room)과 기간을 그대로 다시 부른다(결과에 추천 조치가 붙는다). '얼마나 아낄 수 있어'처럼 절감량을 물으면 saving.
- 한 질문에 도구 최대 3개(예: "왜 많이 썼고 비슷한 건물이랑 비교" → explain + similar).
- '많이 쓴'이 총량인지 면적당인지 모호하면 총량으로 정하고 assumption에 적는다. 기간이 없으면 last_week로 정하고 assumption에 적는다.
- building_ids에는 위 건물 목록의 이름을 그대로 넣는다.
- '비슷한 건물이랑 비교'처럼 대상 건물이 없고 이전 대화에도 없으면 similar를 대상 없이 부른다(다음 단계가 우선 조사 건물로 정한다).
JSON만 출력:
{{"intent": "<주 도구 이름>", "calls": [{{"tool": "<이름>", "args": {{...}}}}], "assumption": "<정한 가정 한 줄 또는 null>"}}"""


def understand(state: State) -> State:
    t0 = time.time()
    tgt0 = state.get("target")
    # 화면 대상 건물이 있으면 '<건물 이름> <질문>'으로 해석한다(규칙·LLM 공통). 화면·trace·답변에는 원래 질문을 쓴다
    q = f"{tgt0['name']} {state['question']}" if tgt0 else state["question"]
    plan = None
    src = "rule"
    if config.LLM_PROVIDER in ("bedrock", "claude_cli"):
        # fast_plan에 걸린 질문은 여기서 Guardrail을 거치지 않는다. 대신 (1) 문법이 닫혀 있어(호실 번호·기간·Top N만, 정규식 fullmatch)
        # 지시문을 끼워 넣을 자리가 없고 (2) 질문 원문이 compose 단계 Bedrock 호출(Guardrail 적용)에 들어가므로, 거기서 막히면
        # compose가 차단 문구로 끝낸다. LLM 장애로 rule_understand로 넘어간 경우도 compose에서 같은 검사를 받는다.
        # 별도 ApplyGuardrail 호출은 데모 핵심 질문의 응답 속도(tech.md)를 늦추므로 넣지 않았다.
        plan = fast_plan(q, state.get("history"), state.get("site"))
    if plan is None and config.LLM_PROVIDER in ("bedrock", "claude_cli"):
        site = state.get("site") or A.default_site()
        sys = profile.localize(UNDERSTAND_SYS).format(meters=", ".join(config.META.get("meters", ["electricity"])), today=config.TODAY, dataset=config.DATASET_NAME, period="~".join(config.PERIOD), buildings=_building_list(site, q, state.get("history")), site=site,
                                    sites=", ".join(sorted(A.buildings().site.unique())),
                                    tools="\n".join(f"- {k}: {profile.localize(v)}" for k, v in INTENTS.items()), periods=PERIODS)
        try:
            screen = f"화면에서 보고 있는 건물: {tgt0['name']}({tgt0['building_id']}). 질문에 대상이 없으면 이 건물이다.\n" if tgt0 else ""
            plan = complete_json(sys, f"{screen}이전 대화:\n{_history_text(state.get('history'))}\n\n질문: {q}", name="understand")
            src = "llm"
        except GuardrailBlocked as e:  # 프롬프트 공격·유해 질문: 규칙 기반으로 우회하지 않고 차단 문구로 끝낸다
            state["blocked"] = str(e)
            state["plan"] = {"intent": "chat", "calls": [], "assumption": None}
            state["intent"] = "chat"
            _t(state, "understand", "guardrail", state["question"], "Bedrock Guardrail 차단", t0)
            return state
        except LLMError as e:
            _log_llm_error("understand", e)
            _t(state, "understand", "llm", state["question"], f"{LLM_FAIL} → 규칙 기반으로 대체", t0)
            t0 = time.time()
    if not plan:
        plan = rule_understand(q, state.get("history"), state.get("site"))
        src = "rule"
    plan = normalize_plan(plan, q, state.get("history"), state.get("site"))
    state["plan"] = plan
    state["intent"] = plan["intent"]
    bids = sorted({b for c in plan["calls"] for b in (c.get("args") or {}).get("building_ids") or []})
    tgt = "".join(f" building={b}" for b in bids)  # 근거 패널이 '대상'으로 읽는다
    if tgt0:
        tgt += f" 화면 대상={tgt0['building_id']}"
    _t(state, "understand", src, state["question"], f"intent={plan['intent']}{tgt} calls={json.dumps(plan['calls'], ensure_ascii=False)}"[:400], t0)
    return state


def fast_plan(q: str, history: list | None, site: str | None) -> dict | None:
    """Closed grammar only: additional conditions and conversation always go to the LLM."""
    if history:
        return None
    text = q.strip().lower()
    room = re.fullmatch(
        r"(?:it관\s*\d{3,4}(?:\s*호)?|\d{3,4}\s*호)(?:\s*(?:[1-9]|1[0-2])월)?\s*"
        r"(?:왜\s*(?:그래|많이\s*썼어|켜져\s*있어)|(?:사용량|상태)(?:\s*(?:알려줘|보여줘))?)\??", text)
    if room:
        # Check actual room identity; a building number alone is never a room.
        if _room_in(q, text, None):
            return rule_understand(q, None, site)
        return None
    if re.fullmatch(r"it관\s*(?:어느\s*방이?\s*이상해|이상한\s*방(?:\s*보여줘)?)\??", text):
        return {"intent": "twin_overview", "calls": [{"tool": "twin_overview", "args": {}}], "assumption": None}
    # 캠퍼스 지도·브리핑 클릭 질문: "<건물 이름 그대로>[ 5월|최근 30일|지난주…] [전기 ]왜 많이 썼어?"
    why = re.fullmatch(r"(?P<name>.+?)\s*(?:(?:[1-9]|1[0-2])월|최근\s*30\s*일|지난\s*주|이번\s*주|지난\s*달|이번\s*달)?"
                       r"\s*(?:전기\s*)?왜\s*많이\s*썼어\??", text)
    if why:
        b = A.buildings()
        nm = why.group("name").strip()
        hit = b[(b["name"].str.lower() == nm) | (b["building_id"].str.lower() == nm)]
        if len(hit) != 1:  # 이름이 정확히 하나와 같을 때만(별칭·여러 건물은 LLM)
            return None
        plan = rule_understand(q, None, site)
        if plan["intent"] != "explain" or len(plan["calls"]) != 1:
            return None
        plan["calls"][0]["args"]["building_ids"] = [str(hit.iloc[0]["building_id"])]  # '법학관'⊂'제2법학관' 같은 포함 이름 방지
        return plan
    ranking = re.fullmatch(
        r"(?P<period>지난\s*주|이번\s*주|지난\s*달|이번\s*달|오늘|어제)\s*"
        r"(?:전기\s*)?(?:사용량\s*)?(?:top\s*(?P<n>[1-9]|[12][0-9]|30)|상위\s*(?P<count>[1-9]|[12][0-9]|30)개)"
        r"(?:\s*건물)?(?:\s*보여줘)?\??", text)
    if ranking:
        plan = rule_understand(q, None, site)
        # Top N without '개' is also unambiguous in the LLM path.
        args = plan["calls"][0]["args"]
        args["n"] = int(ranking.group("n") or ranking.group("count"))
        period = re.sub(r"\s+", "", ranking.group("period"))
        args["period_name"] = {"지난주": "last_week", "이번주": "this_week", "지난달": "last_month",
                               "이번달": "this_month", "오늘": "today", "어제": "yesterday"}[period]
        plan["assumption"] = None
        return plan
    return None


def normalize_plan(plan: dict, q: str, history: list | None, site: str | None = None) -> dict:
    calls = [c for c in plan.get("calls") or [] if isinstance(c, dict) and c.get("tool") in (*INTENTS, "sql", "chat")][:3]
    intent = plan.get("intent") if plan.get("intent") in (*INTENTS, "sql", "chat") else (calls[0]["tool"] if calls else "chat")
    if not calls:
        calls = [{"tool": intent, "args": {}}]
    prev = _prev_buildings(history)
    for c in calls:
        a = c.setdefault("args", {}) or {}
        c["args"] = a
        named = [x for x in A.buildings().site.unique() if re.search(rf"(?<![A-Za-z]){x}(?![a-z])", q, re.I)]
        cur_site = A.site_of(a.get("site") or (named[0] if named else site))
        ids = A.resolve_buildings(a.get("building_ids"), cur_site) if a.get("building_ids") else []
        if not ids and c["tool"] in ("explain", "similar", "trend", "compare_period", "saving"):
            ids = A.resolve_buildings(q, cur_site) or (prev if c["tool"] in ("explain", "similar") else [])
        if ids:
            a["building_ids"] = ids
        else:
            a.pop("building_ids", None)
        a["site"] = cur_site  # 질문에 다른 캠퍼스 이름이 있으면 그것, 아니면 화면에서 고른 캠퍼스
    # 데이터에 없는 미터(냉수 등)로 조회하면 0 kWh·'이상 없음'이 된다 → 있는 미터로 바꾸고 그 사실을 밝힌다
    have = config.META.get("meters", ["electricity"])
    missing = sorted({c["args"]["meter"] for c in calls if c["args"].get("meter") and c["args"]["meter"] not in have})
    for c in calls:
        if c["args"].get("meter") in missing:
            c["args"].pop("meter")
    # 기간을 쓰지 않는 도구(호실·패턴 등)만 부르면 '지난주 기준' 같은 기간 가정은 틀린 말이 된다
    asm = plan.get("assumption") if any(c["tool"] in PERIOD_TOOLS for c in calls) else None
    if missing:
        asm = "; ".join(x for x in (asm, f"이 데이터에는 {', '.join(have)} 미터만 있어 그것으로 봤어요(냉방·난방을 따로 볼 수 없음)") if x)
    return {"intent": intent, "calls": calls, "assumption": asm}


def _more_less(pct) -> str:
    """'예상보다 -7.9% 많았어요' 같은 문장을 막는다."""
    if pct is None:
        return "얼마나 많은지 계산할 수 없어요"
    return f"{pct}% 많았어요" if pct > 0 else (f"{abs(pct)}% 적었어요(평소 수준)" if pct < 0 else "예상과 같았어요")


def _room_in(q: str, s: str, history: list | None) -> str | None:
    """IT관 호실 번호. 날짜·연도·'405호관'(건물 번호)은 빼고, 실제 있는 호실만.
    접미사 '호'가 없으면 질문이나 직전 대화에 IT관이 나올 때만 호실로 본다."""
    t = re.sub(r"\d{4}-\d{1,2}(-\d{1,2})?|\d{4}\s*년|\d+\s*호관|\d+\s*동|\d+\s*층", " ", q)  # 건물 번호(102동)·층은 호실 아님
    try:
        valid = set(T.rooms().room_id)
    except Exception:  # noqa: BLE001  (호실 표가 없는 데이터)
        return None
    ctx = "it관" in s or "호실" in s or any("it관" in str(h.get("content", "")).lower() for h in (history or [])[-2:])
    for m in re.finditer(r"(?<!\d)(\d{3,4})(?!\d)\s*(호)?", t):
        if m.group(1) in valid and (m.group(2) or ctx):
            return m.group(1)
    return None


def _prev_buildings(history: list | None) -> list[str]:
    for m in reversed(history or []):
        ids = A.resolve_buildings(str(m.get("content", "")))
        if ids:
            return ids[:1]
    return []


_ACTION_Q = re.compile(r"어떻게\s*(?:해야|하면|할까|하지)|조치|대책|뭘\s*해야|무엇을\s*해야")


def _prev_investigation(history: list | None, site: str | None) -> dict | None:
    """직전 사용자 질문이 원인 조사(건물 explain·호실 room)였으면 그 호출(대상·기간 그대로)."""
    for m in reversed(history or []):
        if m.get("role") != "user":
            continue
        p = rule_understand(str(m.get("content", "")), None, site)  # 이력 없이 해석 → 다시 이 함수로 들어오지 않는다
        c = p["calls"][0] if p["calls"] else None
        return deepcopy(c) if c and c["tool"] in ("explain", "room") else None
    return None


def rule_understand(q: str, history: list | None = None, site: str | None = None) -> dict:
    """LLM 없이 키워드로 계획을 만든다(장애 대비·오프라인 시험)."""
    s = q.lower()
    meter = ("hotwater" if re.search(r"온수|hot ?water", s) else "gas" if re.search(r"가스|gas", s)
             else "steam" if re.search(r"증기|난방|steam", s) else "chilledwater" if re.search(r"냉수|냉방|chilled", s)
             else "electricity" if re.search(r"전기|전력|electric", s) else None)
    pname = None
    for k, v in [("어제", "yesterday"), ("오늘", "today"), ("이번 ?주", "this_week"), ("지난 ?주", "last_week"),
                 ("이번 ?달", "this_month"), ("지난 ?달", "last_month"), ("최근 ?30|한 ?달", "last_30d"), ("최근 ?7|일주일", "last_7d"),
                 ("올해", "this_year")]:
        if re.search(k, s):
            pname = v
            break
    start = end = None
    m = re.search(r"(\d{1,2})월", s)
    if m and not pname:
        mo = int(m.group(1))
        ty = A.today()
        yr = ty.year if mo <= ty.month else ty.year - 1  # 기준일보다 뒤 달이면 작년
        start = f"{yr}-{mo:02d}-01"
        import calendar as _c
        end = f"{yr}-{mo:02d}-{_c.monthrange(yr, mo)[1]}"
    named = [x for x in A.buildings().site.unique() if re.search(rf"(?<![A-Za-z]){x}(?![a-z])", q, re.I)]
    ids = A.resolve_buildings(q, A.site_of(named[0] if named else site))
    base = {k: v for k, v in {"meter": meter, "period_name": pname, "start": start, "end": end}.items() if v}
    calls = []
    room = _room_in(q, s, history)
    if room:
        dm = re.search(r"\d{4}-\d{2}-\d{2}", q)
        calls.append({"tool": "room", "args": {"room_id": room, **({"date": dm.group(0)} if dm else {"month": start[:7]} if start else {})}})
    elif re.search(r"it관", s) and re.search(r"가장 많이|많이 쓰|순위|top|탑|방별|방마다|호실별|층별", s) and not re.search(r"이상", s):
        fl = re.search(r"(\d{1,2})\s*층", s)
        calls.append({"tool": "room_ranking", "args": {**({"floor": int(fl.group(1))} if fl else {}), **({"month": start[:7]} if start else {})}})
    elif re.search(r"it관", s) and re.search(r"이상|어느 방|어디", s):
        calls.append({"tool": "twin_overview", "args": {}})
    elif re.search(r"(오늘|지금|먼저).*(뭐|무엇|어디|어느).*(봐|확인|볼)|브리핑|우선 조사", s):
        calls.append({"tool": "briefing", "args": {}})
    elif re.search(r"데이터.*(통합|현황|품질|몇)|결측", s):
        calls.append({"tool": "overview", "args": {}})
    elif re.search(r"패턴|분류|묶음|유형|클러스터", s) and not ids:
        calls.append({"tool": "clusters", "args": {}})
    elif re.search(r"지도|맵|캠퍼스 (전체 )?상태", s):
        calls.append({"tool": "campus", "args": base})
    elif re.search(r"절감|아끼|아낄|줄이|줄일|절약", s):
        calls.append({"tool": "saving", "args": {"building_ids": ids} if ids else {}})
    elif re.search(r"작년|전년|지난해", s):
        calls.append({"tool": "compare_period", "args": {**base, "building_ids": ids, "vs": "last_year"}})
    elif _ACTION_Q.search(s):  # "어떻게 해야 해?" → 원인 조사를 다시 불러 추천 조치(advise)를 붙인다
        prev = None if ids else _prev_investigation(history, site)
        if prev:
            calls.append(prev)
        else:
            ids = ids or _prev_buildings(history)
            calls.append({"tool": "explain" if ids else "anomalies", "args": {**base, "building_ids": ids}})
    elif re.search(r"왜|원인|이유", s):
        ids = ids or _prev_buildings(history)
        calls.append({"tool": "explain" if ids else "anomalies", "args": {**base, "building_ids": ids}})
        if re.search(r"비슷|유사|비교", s) and ids:
            calls.append({"tool": "similar", "args": {**base, "building_ids": ids}})
    elif re.search(r"비슷|유사|같은 유형|비교해", s):  # 대상이 없으면 similar가 첫 화면 우선 조사 건물로 정한다
        prev = ids or _prev_buildings(history)
        calls.append({"tool": "similar", "args": {**base, **({"building_ids": prev} if prev else {})}})
    elif re.search(r"이상|특이|급증|튀", s):
        if ids:
            calls.append({"tool": "explain", "args": {**base, "building_ids": ids}})
        else:
            calls.append({"tool": "anomalies", "args": base})
    elif re.search(r"추이|변화|일별|시간별|흐름|그래프", s) or (ids and not re.search(r"top|상위|순위|가장", s)):
        calls.append({"tool": "trend", "args": {**base, "building_ids": ids, "grain": "hour" if "시간별" in s else "day"}})
    elif re.search(r"top|상위|하위|순위|가장|많이|적게|제일", s):
        n = re.search(r"(\d+)\s*(개|곳|위)", s)
        calls.append({"tool": "ranking", "args": {**base, "metric": "per_sqm" if "면적" in s else "total",
                                                  "n": int(n.group(1)) if n else 5,
                                                  "order": "asc" if re.search(r"적게|하위|덜", s) else "desc"}})
    else:
        calls.append({"tool": "chat", "args": {}})
    return {"intent": calls[0]["tool"], "calls": calls,
            "assumption": None if (pname or start or calls[0]["tool"] not in PERIOD_TOOLS
                                   or any(k in calls[0]["args"] for k in ("period_name", "start")))  # 이전 질문 기간을 이어받음
            else "기간을 말하지 않아 지난주 기준으로 봤어요"}


# ---------------- tools ----------------
def _run_tools_serial(state: State) -> State:
    results, widgets = [], []
    for c in state["plan"]["calls"]:
        if c["tool"] in ("sql", "chat"):
            continue
        t0 = time.time()
        fn = TOOL_FN[c["tool"]]
        args = _clean_args(fn, c["args"])
        try:
            r = fn(**args)
        except Exception as e:  # noqa: BLE001
            _t(state, "tool", c["tool"], args, f"오류: {e}"[:200], t0)
            results.append({"tool": c["tool"], "facts": {"error": str(e)[:200]}})
            continue
        n = len(r.sql)
        for k, sql in enumerate(r.sql, 1):  # 도구 하나가 SQL 여러 개를 쓰면 'SQL k/n'으로 구분(같은 요약 반복 방지)
            summ = f"결과 {len(json.dumps(r.facts, ensure_ascii=False, default=str))}자, 위젯 {len(r.widgets)}개" if k == n else "중간 조회"
            _t(state, "tool", c["tool"], sql, f"SQL {k}/{n} · {summ}" if n > 1 else summ, t0)
            t0 = time.time()
        # 현장 용어로(사실 문장·위젯 제목). 이름·ID·SQL은 그대로. pnu면 아무것도 바꾸지 않는다
        r.facts, r.widgets = profile.localize_obj(r.facts), profile.localize_obj(r.widgets)
        results.append({"tool": c["tool"], "facts": r.facts})
        widgets.extend(r.widgets)
        if getattr(r, "focus", None):
            state["focus"] = r.focus  # 3D 화면 카메라 이동용
    state["results"] = state.get("results", []) + results
    state["widgets"] = state.get("widgets", []) + widgets
    return state


METER_TOOLS = {"ranking", "trend", "compare_period", "anomalies", "explain", "similar", "campus"}


def _apply_meters(state: State) -> None:
    """화면 체크박스(선택 미터)를 질문 해석 결과에 반영. 질문에 미터를 직접 말했으면 그대로 둔다."""
    meters = state.get("meters") or []
    if not meters:
        return
    for c in state["plan"]["calls"]:
        a = c.setdefault("args", {})
        if c["tool"] not in METER_TOOLS or a.get("meter"):
            continue
        if c["tool"] == "campus" and len(meters) > 1:
            a["meters"] = meters
        elif len(meters) == 1 or c["tool"] != "explain":
            a["meter"] = meters[0]  # 여러 개여도 순위·이상 목록은 첫 미터(기준), 원인 조사는 아래에서 미터별 꺾은선을 덧붙인다


def _add_meter_series(state: State) -> None:
    meters = state.get("meters") or []
    if len(meters) < 2:
        return
    for r in state.get("results", []):
        f = r.get("facts") or {}
        if r.get("tool") == "explain" and f.get("building") and f.get("period"):
            hit = A.buildings()[A.buildings().name == f["building"]]
            if not hit.empty:
                w = A.meter_series(str(hit.building_id.iloc[0]), meters, f["period"])
                if w:
                    state.setdefault("widgets", []).append(w)


def run_tools(state: State) -> State:
    _apply_meters(state)
    state = _run_tools_inner(state)
    _add_meter_series(state)
    return state


def _run_tools_inner(state: State) -> State:
    calls = [c for c in state["plan"]["calls"] if c["tool"] not in ("sql", "chat")]
    if len(calls) < 2:
        return _run_tools_serial(state)

    def run(call):
        # Workers never mutate shared graph state. Merge in plan order, not completion order.
        return _run_tools_serial({"plan": {"calls": [call]}, "trace": []})

    with ThreadPoolExecutor(max_workers=min(3, len(calls))) as pool:  # 현재 현장(컨텍스트)을 작업 스레드로 넘긴다
        outputs = [f.result() for f in [profile.submit(pool, run, c) for c in calls]]
    for out in outputs:
        for key in ("results", "widgets", "trace"):
            state.setdefault(key, []).extend(out.get(key, []))
        if out.get("focus"):
            state["focus"] = out["focus"]
    return state


def _clean_args(fn, args: dict) -> dict:
    import inspect

    params = inspect.signature(fn).parameters
    out = {k: v for k, v in (args or {}).items() if k in params and v not in (None, "", [])}
    return out


# ---------------- free SQL ----------------
SQL_SYS = """너는 SQL 작성기다(Athena/Trino와 DuckDB 양쪽에서 도는 표준 SQL만: USING 대신 ON, ANY_VALUE 대신 MAX, 문자열 집계 함수 금지). 질문에 답하는 SELECT 문 하나와 차트 지정을 JSON으로만 출력한다.
기준일(오늘) = {today}. '지난주'는 오늘이 속한 주(월~일) 바로 앞 주.
{schema}
JSON: {{"sql": "...", "chart": {{"type": "bar|line|table", "x": "<열 이름>", "y": "<열 이름 또는 배열>", "title": "<한국어 제목>"}}}}
결과는 200행 이하가 되게 집계하라. 건물은 buildings.name으로 표시.
기간 규칙: 질문에 기간이 없으면 '지난주'(위 정의)로 정하고 WHERE에 날짜 조건을 반드시 넣는다. 날짜 조건 없이 전체 기간을 집계하지 않는다.
집계 규칙: '많이 쓴'·'사용량'은 SUM(kWh) 합계. 평균을 쓸 때는 열 이름에 avg_를 붙이고 제목에 '평균'을 쓴다. 결과 열 이름에 단위·기간이 드러나게(예: night_kwh_sum).
순위 질문은 ORDER BY 후 LIMIT 10 이하.
지금 보고 있는 캠퍼스 = {site}. 질문이 다른 캠퍼스나 '전체 캠퍼스'를 말하지 않으면 반드시 buildings.site_id = '{site}' 조건으로 범위를 한정하라."""


def run_sql(state: State) -> State:
    if not any(c["tool"] == "sql" for c in state["plan"]["calls"]):
        return state
    q = state["question"]
    if config.LLM_PROVIDER not in ("bedrock", "claude_cli"):
        state.setdefault("results", []).append({"tool": "sql", "facts": {"error": "자유 SQL은 LLM이 필요합니다"}})
        return state
    err = None
    public_err = None  # 화면·trace에 보일 오류. LLM 오류는 일반 문구, SQL 검사·실행 오류는 그대로
    for attempt in range(2):
        t0 = time.time()
        try:
            user = f"이전 대화:\n{_history_text(state.get('history'))}\n질문: {q}"
            if err:
                user += f"\n\n이전 SQL 오류: {err}\n고쳐서 다시 작성."
            out = complete_json(profile.localize(SQL_SYS).format(today=config.TODAY, schema=db.schema_doc(), site=state.get("site") or A.default_site()),
                                user, name="write_sql")
            df, safe = db.run_user_sql(out["sql"])
            _t(state, "sql", "run_query", safe, f"{len(df)}행", t0)
            ch = out.get("chart") or {}
            df = df.head(200)
            rows = json.loads(df.to_json(orient="records", date_format="iso", force_ascii=False))
            cols = list(df.columns)
            x = ch.get("x") if ch.get("x") in cols else (cols[0] if cols else None)
            y = ch.get("y")
            ys = [v for v in (y if isinstance(y, list) else [y]) if v in cols] or [c for c in cols if c != x][:1]
            ctype = ch.get("type") if ch.get("type") in ("bar", "line", "table") else "table"
            w = [{"type": ctype, "title": ch.get("title") or q, "size": "lg" if ctype == "line" else "md", "x": x,
                  "y": ys if len(ys) > 1 else (ys[0] if ys else None), "data": rows}]
            if ctype != "table":
                w.append({"type": "table", "title": "조회 결과", "size": "md", "x": x, "y": cols, "data": rows})
            state.setdefault("widgets", []).extend(w)
            state.setdefault("results", []).append({"tool": "sql", "facts": {"sql": safe, "rows": rows[:20], "row_count": len(rows)}})
            return state
        except GuardrailBlocked as e:  # 같은 입력으로 다시 불러도 또 막힌다 → 재시도 없이 차단 문구로 끝낸다
            state["blocked"] = str(e)
            _t(state, "sql", "guardrail", "(생성 차단)", "Bedrock Guardrail 차단", t0)
            return state
        except (LLMError, db.QueryError, KeyError) as e:
            err = str(e)[:300]  # 재시도 프롬프트에는 원문을 준다(SQL 고치기용)
            if isinstance(e, LLMError):
                _log_llm_error("write_sql", e)
                public_err = LLM_FAIL
            else:
                public_err = err
            _t(state, "sql", "run_query", "(생성 실패)" if attempt == 0 else "(재시도 실패)", f"오류: {public_err}", t0)
            if isinstance(e, db.QueryTimeout):  # 시간 초과는 재시도하면 화면 제한(45초)을 넘긴다
                break
    state.setdefault("results", []).append({"tool": "sql", "facts": {"error": public_err}})
    return state


# ---------------- advise (추천 조치, LLM 없음) ----------------
# 원인 분석(explain·room) 결과의 facts만 읽어 관리자가 할 조치 후보를 규칙으로 만든다. 숫자는 모두 여기서 계산하고
# compose(LLM)는 actions를 문장으로 옮기기만 한다. 실제 제어는 하지 않는다(product.md 범위 8).
ADVICE_TITLE = "추천 조치 (가정 시나리오)"
_OBSERVE = "조치 없이 다음 달 관찰"


def _signed(v) -> str:
    return "—" if v is None else f"{v:+}%"


def _won(kwh, meter: str) -> int | None:
    """가정 단가로 원 환산. 전기만(analytics 초과분 비용 KPI와 같은 기준)."""
    return int(round(kwh * config.PRICE_KRW_PER_KWH, -3)) if kwh and meter == "전기" else None


def _md(d: str) -> str:
    return f"{int(d[5:7])}/{int(d[8:10])}"


def building_actions(f: dict) -> list[dict]:
    """explain facts → 조치 목록(우선순위 순, 최대 3개). 효과는 1순위에만 붙인다(같은 초과분을 두 번 세지 않게)."""
    night, day, hot = f.get("night_change_pct"), f.get("day_change_pct"), f.get("hot_hours")
    ranges = f.get("anomaly_ranges") or []
    when = (f"{_md(ranges[0]['from'])}~{_md(ranges[0]['to'])}" + (" 등" if len(ranges) > 1 else "")) if ranges else f.get("period", "")
    acts: list[dict] = []
    for c in f.get("cause_candidates") or []:
        t = str(c.get("type", ""))
        if t == "기본 부하 상승":
            a = ("새벽(0~5시)에 켜진 설비 확인 후 끄기 예약", f"새벽 사용이 직전 4주보다 {_signed(night)}")
        elif t == "특정 시간대 집중":
            a = (f"{hot or '증가한 시간대'} 운영 일정·사용 예약 확인", f"그 시간대 사용 증가 (주간 {_signed(day)})")
        elif t == "하루 종일 증가":
            a = (f"{when} 추가 가동·상시 가동 설비 일정 확인", f"하루 종일 증가 (새벽 {_signed(night)}, 주간 {_signed(day)})")
        elif t == "전반적 증가":
            a = ("사용 인원·시간 변화 확인 후 설비 효율 점검", f"하루 전체가 예상보다 {_signed(f.get('excess_pct'))}")
        elif t.startswith("기온과 반대로"):
            a = ("냉난방 운전 일정·설정 온도 확인", t)
        elif t.endswith("영향(정상 범위)") or t == "뚜렷한 이상 없음":
            continue
        else:
            a = ("담당자 현장 확인", t)
        if a[0] not in {x["action"] for x in acts}:
            acts.append({"action": a[0], "reason": a[1]})
    if not acts:
        acts.append({"action": _OBSERVE, "reason": f"예상({f.get('expected_basis', '보정')}) 범위 안 변화"})
    elif f.get("caveat"):  # 급증 아님: 예상 기준선 치우침일 수 있다 → 효과를 추정하지 않고 다시 확인을 함께 제안
        acts.append({"action": "다음 달 다시 확인(예상 기준선 점검)", "reason": "직전 4주 대비로는 급증 아님"})
    acts = acts[:3]
    actual, expected, days = f.get("actual_kwh"), f.get("expected_kwh"), f.get("measured_days") or 0
    first = acts[0]
    if first["action"] != _OBSERVE and not f.get("caveat") and actual and expected and days and actual > expected:
        kwh = round((actual - expected) / days * 30)
        first.update(saving_kwh_month=kwh, saving_krw_month=_won(kwh, f.get("meter", "")),
                     effect_basis=f"예상 초과분 전부를 줄일 때(상한) = (실제 {actual:,.0f} − 예상 {expected:,.0f}) ÷ {days}일 × 30일")
    return acts


def room_actions(f: dict) -> list[dict]:
    """IT관 호실(room) facts → 조치 목록. 이상 판정은 twin(월 단위, 방학·수업 0시간)을 그대로 따른다."""
    mo, an = f.get("month") or {}, f.get("anomaly")
    kwh, ch = mo.get("kwh"), mo.get("class_hours") or 0
    if an and ch == 0:
        acts = [{"action": "수업 없는 달 전원 차단·끄기 예약", "reason": f"{mo.get('month')} 수업 0시간인데 학기 최고 달보다 {_signed(an.get('pct'))}"},
                {"action": "방학 중 사용 신청·예약 기록 확인", "reason": "수업 외 사용인지 구분"}]
        base, basis = mo.get("term_max_kwh"), f"학기 최고 달({mo.get('term_max_month')}) 수준까지만 낮출 때(하한)"
    elif an:
        acts = [{"action": "수업 외 시간 사용 확인·끄기 예약", "reason": f"{mo.get('month')} 같은 용도 방보다 많이 씀"}]
        base, basis = mo.get("peers_median_kwh"), f"같은 용도({mo.get('peers_use')}) 방 중앙값까지 낮출 때"
    else:
        day = f.get("day") or {}
        return [{"action": _OBSERVE, "reason": f"{f.get('date')} 하루가 평소 대비 {_signed(day.get('vs_usual_pct'))}, 이상 판정 없음"}]
    if kwh and base and kwh > base:
        s = round(kwh - base)
        acts[0].update(saving_kwh_month=s, saving_krw_month=_won(s, "전기"),
                       effect_basis=f"{basis} = {kwh:,.1f} − {base:,.1f} kWh")
    return acts


def advise(state: State) -> State:
    """원인 분석 결과가 있으면 추천 조치(facts.actions)와 표 위젯을 붙인다. 첫 대상 하나만(건물 또는 호실)."""
    if state.get("blocked"):
        return state
    src = next((r for r in state.get("results", []) if r["tool"] in ("explain", "room") and isinstance(r.get("facts"), dict)
                and "error" not in r["facts"] and ("building" in r["facts"] or "room" in r["facts"])), None)
    if not src:
        return state
    t0 = time.time()
    f = src["facts"]
    room = src["tool"] == "room"
    acts = room_actions(f) if room else building_actions(f)
    target = f"IT관 {f['room']}" if room else f["building"]
    # 단위가 kWh가 아닌 현장(온실 Wh/m² 등)은 절감량 단위를 현장 단위로, 전기 요금(원) 환산은 하지 않는다
    unit = ((profile.prof().get("meters") or {}).get(A._primary()) or {}).get("unit") or "kWh"
    won = unit == "kWh"
    col = f"월 절감 {unit}"
    rows = [{"순위": i, "조치": a["action"], "근거": a["reason"], col: a.get("saving_kwh_month"),
             **({"월 절감 원": a.get("saving_krw_month")} if won else {})} for i, a in enumerate(acts, 1)]
    basis = next((a["effect_basis"] for a in acts if a.get("effect_basis")), "효과는 추정하지 않음")
    note = (f"가정 시나리오(실제 제어 없음). 효과: {basis}. "
            + (f"단가 {config.PRICE_KRW_PER_KWH:.0f}원/kWh(가정). " if won else f"값은 {unit} 기준이라 요금 환산 안 함. ")
            + "설비별 데이터가 없어 조치는 확인할 후보" + (". 호실 데이터는 가상" if room else ""))
    state.setdefault("widgets", []).append(profile.localize_obj({"type": "table", "title": f"{target} {ADVICE_TITLE}", "size": "lg", "x": "순위",
                                            "y": ["순위", "조치", "근거", col] + (["월 절감 원"] if won else []), "data": rows,
                                            "note": note, "_keep": True}))
    state.setdefault("results", []).append({"tool": "advise", "facts": {
        "target": target, "actions": acts, "price_krw_per_kwh": config.PRICE_KRW_PER_KWH,
        "note": "가정 시나리오. 조치·효과는 규칙으로 계산한 후보(실제 제어 없음)"}})
    _t(state, "advise", "rule", src["tool"], f"조치 {len(acts)}개 · 1순위: {acts[0]['action']}"[:200], t0)
    return state


def _with_advice(answer: str, results: list) -> str:
    """추천 조치가 있으면 근거 줄 마지막을 '- 권장: <1순위 조치>'로 보장한다(LLM·템플릿 공통, 근거는 MAX_POINTS 안)."""
    adv = next((r["facts"] for r in results if r.get("tool") == "advise"), None)
    if not adv or not adv.get("actions") or "권장:" in answer:
        return answer
    a = adv["actions"][0]
    unit = ((profile.prof().get("meters") or {}).get(A._primary()) or {}).get("unit") or "kWh"
    line = f"권장: {a['action']}" + (f" (월 {a['saving_kwh_month']:,} {unit} 절감 가정)" if a.get("saving_kwh_month") else "")
    lines = answer.split("\n")
    basis = [ln for ln in lines if ln.startswith("(기준:")]
    body = [ln for ln in lines if not ln.startswith("(기준:")]
    head, points = (body[0] if body else ""), [ln for ln in body[1:]][: MAX_POINTS - 1]
    return "\n".join([head] + points + [f"- {line}"] + basis)


# ---------------- layout ----------------
TYPE_RANK = {"kpi": 0, "campus_map": 1, "floorplan": 1, "line": 2, "bar": 3, "table": 4}


def layout(state: State) -> State:
    """위젯 배치: KPI → 지도 → 추이 → 비교 → 표. 같은 제목 중복 제거, 최대 7개."""
    seen, out = set(), []
    ws = state.get("widgets", [])
    for i, w in enumerate(ws):
        key = (w["type"], w.get("title"))
        if key in seen:
            continue
        seen.add(key)
        w.setdefault("size", "md")
        w["_i"] = i
        out.append(w)
    kpis = [w for w in out if w["type"] == "kpi"]
    if len(kpis) > 1:  # KPI 카드 합치기
        merged = {"type": "kpi", "title": "핵심 숫자", "size": "lg", "data": [d for k in kpis for d in k["data"]][:6]}
        out = [merged] + [w for w in out if w["type"] != "kpi"]
    out.sort(key=lambda w: (TYPE_RANK.get(w["type"], 9), w.get("_i", 0)))
    keep = [w for w in out if w.get("_keep")]  # 추천 조치 표: 표가 맨 뒤라 7개 제한에 잘리지 않게 남긴다
    if len(out) > 7 and keep:
        out = [w for w in out if not w.get("_keep")][: 7 - len(keep)] + keep
    out = out[:7]
    for n, w in enumerate(out, 1):
        w.pop("_i", None)
        w.pop("_keep", None)
        w["id"] = f"w{n}"
        w["order"] = n
        w.setdefault("highlight", None)
        w.setdefault("note", None)
    # 그리드 빈칸 줄이기: 한 줄(4칸)에 sm(1)+md(2)만 남으면 md를 lg로 키우지 않고 sm을 md로
    state["widgets"] = out
    return state


# ---------------- compose ----------------
COMPOSE_SYS = """너는 캠퍼스 시설 관리자에게 답하는 에너지 분석가다. 도구 결과(JSON)만 근거로 한국어로 아주 짧게 답한다.
관리자는 화면을 훑어본다. 문단으로 쓰지 말고 아래 모양으로만 쓴다.

모양 (줄바꿈 \\n으로 구분):
  1줄: 결론 한 줄 (40자 안팎). 예: "제2공학관 5월 전기 사용이 예상보다 77% 많았어요"
  2~4줄: "- "로 시작하는 근거·원인 후보, 최대 3줄, 줄마다 45자 안팎. 예: "- 기온은 내려갔는데 냉방이 늘어남 (15.9℃→10.7℃)"
  가정(assumption)이 있으면 마지막 줄에 "(기준: ...)"

규칙:
- 숫자는 도구 결과에 있는 값만 쓴다. 계산·추정해서 새 숫자를 만들지 않는다. 큰 수는 천 단위 쉼표.
- 원인은 도구 결과의 cause_candidates 등에 있는 것만 '후보'로 쓴다. 결과에 없는 원인(설비 고장, 운전 스케줄, 밸브 등)을 추측해 쓰지 않는다.
- 원인 조사(intent=explain)는 화면에 실제·예상·증감 %·이상 구간·미터별 %가 이미 크게 나온다. 그 숫자를 다시 나열하지 말고 "- " 줄에는 원인 후보와 그 근거만 쓴다.
- 결과에 tool=advise(추천 조치)가 있으면 원인 후보는 최대 2줄, 마지막 "- " 줄은 "- 권장: <actions[0].action>"으로 쓴다. 조치는 actions에 있는 것만 쓰고 새 조치를 만들지 않는다. 절감 kWh·원은 actions 값 그대로 '가정'이라고 붙인다. 조치 표가 화면에 따로 나오므로 조치를 모두 나열하지 않는다.
- 화면에 차트가 함께 나오므로 표를 글로 다시 나열하지 않는다. 같은 말을 반복하지 않는다. "확정은 어렵다" 같은 면책 문장은 쓰지 않는다(화면에 따로 표시됨).
- 결론 줄에 기간(예: 10월, 10/19~25)을 넣는다. 도구 결과의 month·period를 그대로 쓴다.
- 비율·%는 무엇 대비인지 붙인다(예: weekend_ratio = 주말 시간당 평균 ÷ 평일 시간당 평균, '주말 사용 비율 93%'가 아니라 '주말 시간당 사용이 평일의 93%').
- 여러 건물을 한 범주로 묶어 말하지 않는다(예: '모두 공대'). 결과 행의 use 값이 모두 같을 때만.
- 절감·비용은 '가정 시나리오'라고 쓰고 가정(시간·일수·단가)을 기준 줄에 쓴다.
- 이상 구간(anomaly_ranges)이 있으면 결론 또는 근거에 그 날짜를 쓴다. 대표 확인 주(start~end)는 '이상이 몰린 기간'이라고 쓰지 않는다.
- 목록 결과에 count(전체)와 shown(표시)이 다르면 "전체 N곳 중 상위 M곳"으로 쓴다. 표시 개수를 전체처럼 쓰지 않는다.
- precomputed=true인 결과는 배포 때 미리 계산한 값이다. 지금 새로 분석한 것처럼 쓰지 않는다.
- 결과에 caveat_meter(가스 등 참고용 미터 안내)가 있으면 근거 줄 하나로 짧게 쓴다.
- 결과에 error가 있으면 그 내용(데이터 없음·비교 불가)을 결론으로 쓰고 0이나 추정값을 만들지 않는다.
- 브리핑(intent=briefing)은 "<facts.period> 먼저 볼 이상은 N건" 식으로 쓴다. N = facts.count(= top3 길이) 그대로. 캠퍼스 경고·주의 건물 수를 N에 더하지 않는다. 요청 개수·부족한 개수는 언급하지 않는다.
JSON만 출력: {"answer": "...", "suggestions": ["후속 질문1", "후속 질문2", "후속 질문3"]}
suggestions는 이 결과를 본 관리자가 다음에 물을 만한 짧은 질문(건물 이름·기간 포함). 이 데이터로 답할 수 없는 것(설비별·층별 계량, 기온, 다른 미터, 추천 조치의 현장 확인 항목(사용 신청·예약 기록 등))은 제안하지 않는다."""


def _llm_cache_key() -> tuple:
    return (config.LLM_PROVIDER, config.BEDROCK_MODEL_ID, config.CLI_MODEL, config.AWS_REGION)


@lru_cache(maxsize=128)
def _compose_cached(system: str, payload: str, model: tuple, site: str | None, dataset: str = "pnu") -> dict:
    # The key uses the FULL input, even though the existing prompt budget is 12k chars.
    out = complete_json(system, payload[:12000], name="compose")
    if not tidy_answer(str(out.get("answer") or "")):
        raise LLMError("빈 compose 응답")
    return out


def compose(state: State) -> State:
    t0 = time.time()
    plan = state["plan"]
    state["compose_ok"] = True
    results = state.get("results", [])
    if state.get("blocked"):
        return _blocked(state, state["blocked"], t0)
    if plan["intent"] == "chat" and not results:
        state["answer"] = ("캠퍼스 건물 에너지 데이터를 물어보세요. 예: \"지난주 전기 가장 많이 쓴 건물 5개\", "
                           f"\"지난주 이상한 건물 있어?\", \"{A.buildings().name.iloc[0]} 왜 많이 썼어?\", \"비슷한 건물이랑 비교해 줘\", \"어디서 아낄 수 있어?\"")
        state["suggestions"] = ["지난주 이상한 건물 있어?", "지난주 전기 사용량 Top 5", "소비 패턴 묶음 보여줘"]
        state["answer"] = profile.localize(state["answer"])
        state["suggestions"] = [profile.localize(x) for x in state["suggestions"]]
        _t(state, "compose", "template", "chat", "안내 문구", t0)
        return state
    payload = json.dumps({"question": state["question"], "assumption": plan.get("assumption"), "results": results},
                         ensure_ascii=False, default=str)
    if config.LLM_PROVIDER in ("bedrock", "claude_cli"):
        try:
            out = deepcopy(_compose_cached(profile.localize(COMPOSE_SYS), payload, _llm_cache_key(), state.get("site"), profile.cur_id()))
            state["answer"] = tidy_answer(str(out.get("answer", "")))
            if state["answer"]:
                state["answer"] = _with_advice(state["answer"], results)
            state["suggestions"] = [str(s) for s in (out.get("suggestions") or [])][:3]
            _t(state, "compose", "llm", f"도구 결과 {len(payload)}자", f"답변 {len(state['answer'])}자", t0)
            if state["answer"]:
                return state
        except GuardrailBlocked as e:  # 입력(질문·도구 결과) 또는 출력이 막힘 → 템플릿 답으로 우회하지 않는다
            return _blocked(state, str(e), t0)
        except LLMError as e:
            state["compose_ok"] = False
            _log_llm_error("compose", e)
            _t(state, "compose", "llm", "", f"{LLM_FAIL} → 템플릿", t0)
            t0 = time.time()
    state["answer"], state["suggestions"] = template_answer(plan, results)
    state["answer"] = profile.localize(_with_advice(state["answer"], results))  # 템플릿 문장도 현장 용어로(pnu면 그대로)
    state["suggestions"] = [profile.localize(x) for x in state["suggestions"]]
    _t(state, "compose", "template", "", f"답변 {len(state['answer'])}자", t0)
    return state


def _blocked(state: State, msg: str, t0: float) -> State:
    """Guardrail 차단: 차단 문구만 답하고 위젯·카메라 이동은 보내지 않는다. 브리핑 캐시에도 넣지 않는다(compose_ok False)."""
    state["blocked"] = msg
    state["answer"] = msg
    state["suggestions"] = list(BLOCK_SUGGESTIONS)
    state["widgets"] = []
    state["focus"] = None  # LangGraph는 반환한 키만 갱신한다 → pop 대신 None
    state["compose_ok"] = False
    _t(state, "compose", "guardrail", "", "차단 문구", t0)
    return state


MAX_POINTS = 3
_DISCLAIMER = re.compile(r"확정(은|하기|하긴)?\s*(어렵|할 수 없)|데이터가 없어(서)? 확정")


def tidy_answer(text: str) -> str:
    """답변을 '결론 1줄 + "- " 근거 최대 3줄 + (기준) 1줄' 모양으로 맞춘다. LLM이 문단으로 써도 화면이 길어지지 않게."""
    lines = [ln.strip() for ln in text.strip().splitlines() if ln.strip()]
    basis = [ln for ln in lines if ln.startswith("(기준:")][:1]
    lines = [ln for ln in lines if not ln.startswith("(기준:")]
    if not lines:
        return "\n".join(basis)
    head, rest = lines[0], lines[1:]
    if head.startswith(("- ", "· ", "• ")):  # 결론 없이 목록부터 시작하면 첫 항목을 결론으로
        head = head[2:].strip()
    if not rest and len(head) > 60:  # 문단 하나로 왔으면 문장 단위로 쪼갬
        sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", head) if s.strip()]
        head, rest = sents[0], sents[1:]
    points = []
    for ln in rest:
        ln = re.sub(r"^[-·•]\s*", "", ln).strip()
        if _DISCLAIMER.search(ln):  # "확정은 어렵다" 류는 화면에 따로 표시하므로 뺀다
            continue
        if ln and ln not in points:
            points.append(ln)
    return "\n".join([head] + [f"- {p}" for p in points[:MAX_POINTS]] + basis)


def template_answer(plan: dict, results: list) -> tuple[str, list]:
    parts, sug = [], []
    for r in results:
        f, tool = r["facts"], r["tool"]
        if "error" in f:
            parts.append(f"조회하지 못했어요: {f['error']}")
            continue
        if tool == "ranking" and f["rows"]:
            top = f["rows"][0]
            parts.append(f"{f['period']} {f['metric']} 1위는 {top['building']}({top['value']:,} {f['unit']})이에요.")
            sug += [f"{top['building']} 왜 많이 썼어?", f"{top['building']} 비슷한 건물이랑 비교해 줘"]
        elif tool == "anomalies":
            if f["rows"]:
                a = f["rows"][0]
                parts.append(f"{f['period']} 이상 징후 {f['count']}건. 가장 큰 건 {a['building']}의 {a['meter']}로 예상보다 {_more_less(a['excess_pct'])}.")
                sug += [f"{a['building']} 왜 많이 썼어?"]
            else:
                parts.append(f"{f['period']}에는 뚜렷한 이상 징후가 없어요.")
        elif tool == "explain":
            parts.append(f"{f['building']} {f['meter']} 사용이 예상보다 {_more_less(f['excess_pct'])}")
            parts += [f"{c['type']}: {c['evidence']}" for c in f["cause_candidates"][:MAX_POINTS]]
            sug += [f"{f['building']} 비슷한 건물이랑 비교해 줘", f"{f['building']} 얼마나 아낄 수 있어?"]
        elif tool == "similar":
            parts.append(f"{f['building']}은 같은 묶음({f['cluster']}) {f['cluster_size']}개 중 면적당 사용량 {f['rank']}위로, 중앙값 대비 {f['vs_median_pct']}%예요.")
        elif tool == "saving":
            if "top" in f:
                parts.append(f"야간 기본 부하를 같은 묶음 수준으로 낮추면 캠퍼스 전체 월 {f['total_saving_kwh_month']:,} kWh(약 {f['total_saving_krw_month']:,}원)를 아낄 여지가 있어요.")
            else:
                parts.append(f"{f['building']}은 야간 기본 부하 {f['base_load_kw']} kW(묶음 기준 {f['target_kw']} kW)로, 월 {f['saving_kwh_month']:,} kWh 절감 여지가 있어요.")
        elif tool == "trend":
            if "total_kwh" in f:
                parts.append(f"{f['scope']} {f['period']} {f['meter']} 사용량은 {f['total_kwh']:,} kWh로 예상 대비 {f['vs_expected_pct']}%예요.")
            else:
                for n, v in f["buildings"].items():
                    tot = v.get("total_kwh") or v.get("total")
                    parts.append(f"{n} {f['period']} {f['meter']} 합계 {tot:,} kWh.")
        elif tool == "compare_period":
            parts.append(f"{f['scope']} {f['meter']}: {f['period']} {f['now_kwh']:,} kWh, {f['compare_to']} 대비 {f['change_pct']}%.")
        elif tool == "campus":
            parts.append(f"{f['period']} 캠퍼스 {f['meter']}: 이상 {f['counts']['alert']}개, 주의 {f['counts']['warn']}개 건물.")
        elif tool == "clusters":
            parts.append("건물을 사용 패턴으로 4묶음으로 나눴어요: " + ", ".join(f"{c['cluster']} {c['n']}개" for c in f["clusters"]) + ".")
        elif tool == "overview":
            parts.append(f"{config.DATASET_NAME} {f['buildings']}개 건물({f['sites']}개 캠퍼스), {f['period'][0]}~{f['period'][1]} 시간 단위 데이터를 통합했어요.")
        elif tool == "briefing":
            items = [f"{t['building']}({t['meter']}, 예상 대비 {t['excess_pct']}%)" for t in f["top3"]]
            parts.append(f"{f['period']} 살펴볼 이상 {len(items)}건: " + ", ".join(items) + ".")
            ph = f" {f['period_hint']}" if f.get("period_hint") else ""
            sug += [f"{t['building']}{ph} 왜 많이 썼어?" for t in f["top3"][:2]]
        elif tool == "room" and "room" in f:
            mo, an = f.get("month") or {}, f.get("anomaly")
            if an:
                parts.append(f"IT관 {f['room']}은 {an['story']}이에요 ({mo.get('month')} {mo.get('kwh'):,} kWh, 학기 최고 {mo.get('term_max_month')} {mo.get('term_max_kwh'):,} kWh).")
            else:
                parts.append(f"IT관 {f['room']}의 {f['date']} 사용량은 {f['day']['day_kwh']} kWh로 평소 대비 {f['day']['vs_usual_pct']}%예요.")
            sug += [f"IT관 어느 방이 이상해?"]
        elif tool == "room_ranking" and f.get("rows"):
            r0 = f["rows"][0]
            parts.append(f"{f['scope']}에서 {f['month']}에 가장 많이 쓴 방은 {r0['room']}({r0['kwh']:,} kWh)예요.")
            parts.append("많이 쓴 것과 이상은 달라요(큰 실습실은 원래 많이 씀)")
            sug += [f"IT관 {r0['room_id']}호 왜 그래?", "IT관 어느 방이 이상해?"]
        elif tool == "twin_overview" and f.get("anomalies"):
            a0 = f["anomalies"][0]
            parts.append(f"IT관에서 가장 이상한 방은 {a0['title']}이에요. {a0['story']}.")
            sug += [f"{a0['room_id']}호 왜 그래?"]
        elif tool == "sql":
            parts.append(f"조회 결과 {f.get('row_count', 0)}행이에요.")
    if not parts:
        return "결과가 없어요.", sug[:3]
    lines = [parts[0]] + [f"- {p}" for p in parts[1:]]
    tool_asm = next((r["facts"].get("assumption") for r in results if isinstance(r.get("facts"), dict) and r["facts"].get("assumption")), None)
    if tool_asm or plan.get("assumption"):  # 도구가 직접 정한 가정(예: 우선 조사 건물·기간)이 계획의 기본 가정보다 정확하다
        lines.append(f"(기준: {tool_asm or plan['assumption']})")
    return tidy_answer("\n".join(lines)), sug[:3]


# ---------------- graph ----------------
def _route(state: State) -> str:
    tools = {c["tool"] for c in state["plan"]["calls"]}
    if tools <= {"chat"}:
        return "compose"
    return "tools"


def build_graph():
    from langgraph.graph import END, StateGraph

    g = StateGraph(State)
    g.add_node("understand", understand)
    g.add_node("tools", run_tools)
    g.add_node("sql", run_sql)
    g.add_node("advise", advise)
    g.add_node("layout", layout)
    g.add_node("compose", compose)
    g.set_entry_point("understand")
    g.add_conditional_edges("understand", _route, {"tools": "tools", "compose": "compose"})
    g.add_edge("tools", "sql")
    g.add_edge("sql", "advise")
    g.add_edge("advise", "layout")
    g.add_edge("layout", "compose")
    g.add_edge("compose", END)
    return g.compile()


_graph = None


def ask(question: str, history: list | None = None, site: str | None = None, meters=None,
        context: dict | None = None) -> dict:
    """context = 화면이 보고 있는 것 (api-contract: {"building_code": "102"}). 질문에 대상이 없을 때만 대상 건물로 쓴다."""
    global _graph
    if _graph is None:
        _graph = build_graph()
    from .observability import flush, langfuse_handler

    h = langfuse_handler()
    cfg = {"callbacks": [h], "run_name": "team2-ask"} if h else {}
    q = question.strip()[:QUESTION_CHARS]
    tgt = screen_target(context, q)
    out = _graph.invoke({"question": q, "history": _clean_history(history), "trace": [],
                         "site": A.site_of(site), "meters": A.parse_meters(meters) if meters else [],
                         **({"target": tgt} if tgt else {})}, config=cfg)
    flush()
    return {"answer": out.get("answer", ""), "widgets": out.get("widgets", []), "trace": out.get("trace", []),
            "intent": out.get("intent"), "suggestions": out.get("suggestions", []), "focus": out.get("focus"),
            **({"blocked": True} if out.get("blocked") else {})}


_briefing_cache = OrderedDict()
_briefing_lock = Lock()


def briefing(site: str | None = None, meters=None) -> dict:
    site = A.site_of(site)
    meters = A.parse_meters(meters)
    key = (site, tuple(meters), config.TODAY, str(config.DATA_DIR), config.QUERY_ENGINE, _llm_cache_key())
    # Lambda normally handles one invocation at a time; local concurrent callers also share one fill.
    with _briefing_lock:
        if key in _briefing_cache:
            _briefing_cache.move_to_end(key)
            return deepcopy(_briefing_cache[key])
        t0 = time.time()
        r = A.briefing(site, meters) if meters != [A._primary()] else A.briefing(site)  # 기본(기준 미터)은 예전 호출 그대로
        r.facts, r.widgets = profile.localize_obj(r.facts), profile.localize_obj(r.widgets)
        state: State = {"question": "오늘 볼 이상 3건 브리핑", "site": site,
                        "plan": {"intent": "briefing", "calls": [], "assumption": None},
                        "results": [{"tool": "briefing", "facts": r.facts}], "widgets": r.widgets, "trace": []}
        for sql in r.sql:
            _t(state, "tool", "briefing", sql, "지난주 이상 상위 3건 + 캠퍼스 상태", t0)
        layout(state)
        compose(state)
        result = {"answer": state["answer"], "widgets": state["widgets"], "trace": state["trace"], "intent": "briefing",
                  "suggestions": state.get("suggestions", [])}
        if state.get("compose_ok") and "error" not in r.facts:
            _briefing_cache[key] = deepcopy(result)
            if len(_briefing_cache) > 32:
                _briefing_cache.popitem(last=False)
        return result
