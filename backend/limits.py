"""요청 크기·대화 이력 제한. handler(입구)와 agent(LLM 프롬프트)가 같은 값을 쓴다.

가벼운 모듈이다(pandas·boto3 import 없음). handler가 미리 계산된 응답을 고르기 전에도 쓸 수 있게 따로 둔다.
"""
from __future__ import annotations

MAX_BODY_BYTES = 32 * 1024  # 요청 본문 상한. 넘으면 413 (질문 500자 + 이력 6×300자 + 대시보드 12×500자도 이보다 훨씬 작다)
QUESTION_CHARS = 500        # 질문 길이 (agent.ask가 자른다)
HISTORY_MAX = 6             # 대화 이력 최근 개수
HISTORY_CHARS = 300         # 이력 한 개의 내용 길이
HISTORY_ROLES = ("user", "assistant")


def clean_history(history) -> list[dict]:
    """role이 user/assistant인 항목만, 최근 HISTORY_MAX개, 내용은 HISTORY_CHARS자로 자른다. 다른 키는 버린다."""
    if not isinstance(history, list):
        return []
    out = []
    for m in history:
        if not isinstance(m, dict) or m.get("role") not in HISTORY_ROLES:
            continue
        c = m.get("content")
        out.append({"role": m["role"], "content": ("" if c is None else str(c))[:HISTORY_CHARS]})
    return out[-HISTORY_MAX:]
