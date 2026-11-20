"""LLM 공급자 교체 지점. 배포 = Bedrock, 로컬 개발 = Claude CLI, 오프라인 시험 = rule(LLM 없음).

인터페이스: complete(system, user) -> str. JSON이 필요하면 complete_json 사용.
"""
from __future__ import annotations

import json
import re
import subprocess

from . import config


class LLMError(Exception):
    pass


class GuardrailBlocked(LLMError):
    """Bedrock Guardrail이 입력 또는 출력을 막음. str(e) = 가드레일에 설정한 차단 문구(사용자에게 그대로 보여 줌)."""


def _callbacks() -> list:
    from .observability import langfuse_handler

    h = langfuse_handler()
    return [h] if h else []


class BedrockLLM:
    def __init__(self) -> None:
        if not config.BEDROCK_MODEL_ID:
            raise LLMError("BEDROCK_MODEL_ID 환경변수가 필요합니다 (Bedrock 콘솔에서 확인한 모델/추론 프로필 ID)")
        from langchain_aws import ChatBedrockConverse

        # 가드레일은 messages(질문·대화 이력·도구 결과)와 모델 출력을 검사한다. system 프롬프트는 검사하지 않는다.
        guard = ({"guardrailIdentifier": config.GUARDRAIL_ID, "guardrailVersion": config.GUARDRAIL_VERSION}
                 if config.GUARDRAIL_ID and config.GUARDRAIL_VERSION else None)
        self.model = ChatBedrockConverse(model=config.BEDROCK_MODEL_ID, region_name=config.AWS_REGION,
                                         temperature=0, max_tokens=2000, guardrail_config=guard)

    def complete(self, system: str, user: str, name: str = "llm") -> str:
        from langchain_core.messages import HumanMessage, SystemMessage

        msg = self.model.invoke([SystemMessage(system), HumanMessage(user)],
                                config={"callbacks": _callbacks(), "run_name": name})
        text = msg.content if isinstance(msg.content, str) else "".join(
            p.get("text", "") for p in msg.content if isinstance(p, dict))
        if (msg.response_metadata or {}).get("stopReason") == "guardrail_intervened":
            raise GuardrailBlocked(text.strip() or "요청을 처리할 수 없습니다.")
        return text


class ClaudeCLILLM:
    """로컬 개발용: Claude Code CLI 헤드리스 호출(도구·설정·세션 저장 없음)."""

    def complete(self, system: str, user: str, name: str = "llm") -> str:
        cmd = ["claude", "-p", "--model", config.CLI_MODEL, "--setting-sources", "", "--tools", "",
               "--no-session-persistence", "--strict-mcp-config", "--output-format", "json", "--system-prompt", system]
        try:
            p = subprocess.run(cmd, input=user, capture_output=True, text=True, timeout=90)
        except subprocess.TimeoutExpired as e:
            raise LLMError("LLM 응답 시간 초과") from e
        if p.returncode != 0:
            raise LLMError((p.stderr or p.stdout)[:300])
        out = json.loads(p.stdout)
        if out.get("is_error"):
            raise LLMError(str(out.get("result"))[:300])
        return out.get("result", "")


class RuleLLM:
    """LLM 없이 동작하는 결정적 대체(오프라인 시험·장애 대비). agent가 rule 경로를 직접 쓴다."""

    def complete(self, system: str, user: str, name: str = "llm") -> str:
        raise LLMError("rule provider")


_llm = None


def get_llm():
    global _llm
    if _llm is None:
        _llm = {"bedrock": BedrockLLM, "claude_cli": ClaudeCLILLM}.get(config.LLM_PROVIDER, RuleLLM)()
    return _llm


def parse_json(text: str) -> dict:
    t = text.strip()
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", t, re.S)
    if m:
        t = m.group(1)
    else:
        i, j = t.find("{"), t.rfind("}")
        if i >= 0 and j > i:
            t = t[i:j + 1]
    try:
        return json.loads(t)
    except json.JSONDecodeError as e:
        raise LLMError(f"JSON 파싱 실패: {text[:200]}") from e


def complete_json(system: str, user: str, name: str = "llm") -> dict:
    return parse_json(get_llm().complete(system, user, name))
