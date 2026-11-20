"""Langfuse Cloud 연결. LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY / LANGFUSE_HOST 환경변수가 있을 때만 켜진다."""
from __future__ import annotations

import os

_handler = None
_checked = False


def enabled() -> bool:
    return bool(os.environ.get("LANGFUSE_PUBLIC_KEY") and os.environ.get("LANGFUSE_SECRET_KEY"))


def langfuse_handler():
    global _handler, _checked
    if not _checked:
        _checked = True
        if enabled():
            try:
                from langfuse.langchain import CallbackHandler

                _handler = CallbackHandler()
            except Exception:  # noqa: BLE001 — 관측 실패가 서비스 실패가 되면 안 된다
                _handler = None
    return _handler


def flush() -> None:
    if _handler is not None:
        try:
            from langfuse import get_client

            get_client().flush()
        except Exception:  # noqa: BLE001
            pass
