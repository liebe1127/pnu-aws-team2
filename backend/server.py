"""로컬 개발 서버: python -m backend.server (포트 8000)."""
from __future__ import annotations

import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import config
from .handler import SECURITY_HEADERS, handle

CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-api-key",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS"}


class H(BaseHTTPRequestHandler):
    def _do(self, method):
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n).decode() if n else ""
        status, text = handle(method, u.path, q, raw, dict(self.headers))
        data = text.encode()
        self.send_response(status)
        for k, v in CORS.items():
            self.send_header(k, v)
        for k, v in SECURITY_HEADERS.items():
            self.send_header(k, v)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._do("GET")

    def do_POST(self):
        self._do("POST")

    def do_DELETE(self):
        self._do("DELETE")

    def do_OPTIONS(self):
        self._do("OPTIONS")

    def log_message(self, fmt, *args):
        print("[api]", self.address_string(), fmt % args)


def main():
    port = int(os.environ.get("PORT", "8000"))
    # /health는 설정을 알리지 않는다 → 디버깅용 설정은 로컬 콘솔에만
    print(f"team2 API http://127.0.0.1:{port}  (llm={config.LLM_PROVIDER}, engine={config.QUERY_ENGINE})")
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()


if __name__ == "__main__":
    main()
