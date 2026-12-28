#!/usr/bin/env python3
"""Host-owned HTTP bridge for the fenced generation worker protocol.

This process belongs on the Linux Worker Host, never inside ``platform``. It
keeps Docker access and provider credentials on the host, while the platform
sees only the exact prepare/status/activate/generate/revoke protocol. The
default command is empty and the listener is not started until an operator
explicitly configures a gateway token and worker command.
"""
from __future__ import annotations

import hmac
import json
import os
import shlex
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MAX_BODY = 65536
PATH = "/v1/worker"
IDENTITY_FIELDS = ("protocol", "binding", "generation", "lease", "incarnation", "policy", "expiry")


def required_env(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        raise SystemExit(f"missing {name}")
    return value


TOKEN = required_env("HAITLIFY_WORKER_GATEWAY_TOKEN")
COMMAND = required_env("HAITLIFY_WORKER_COMMAND")
CONFIG = os.environ.get("HAITLIFY_WORKER_CONFIG", "")


def identity_valid(value: object) -> bool:
    return isinstance(value, dict) and set(value) == set(IDENTITY_FIELDS) and all(
        isinstance(value[field], (str, int)) and not isinstance(value[field], bool)
        for field in IDENTITY_FIELDS
    )


class Session:
    def __init__(self, identity: dict):
        self.identity = identity
        self.process: subprocess.Popen[str] | None = None
        self.lock = threading.Lock()

    def invoke(self, message: dict) -> dict:
        with self.lock:
            if message.get("identity") != self.identity:
                raise ValueError("identity mismatch")
            op = message.get("op")
            if op == "prepare":
                if self.process is not None:
                    raise ValueError("already prepared")
                argv = shlex.split(COMMAND)
                if CONFIG:
                    argv.extend(("--config", CONFIG))
                self.process = subprocess.Popen(
                    argv,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    text=True,
                    env={},
                )
            if self.process is None or self.process.stdin is None or self.process.stdout is None:
                raise ValueError("worker is not prepared")
            self.process.stdin.write(json.dumps(message, separators=(",", ":")) + "\n")
            self.process.stdin.flush()
            line = self.process.stdout.readline(MAX_BODY + 1)
            if not line or len(line.encode()) > MAX_BODY:
                raise ValueError("worker did not return a bounded receipt")
            result = json.loads(line)
            if not isinstance(result, dict) or result.get("op") != op or result.get("identity") != self.identity:
                raise ValueError("worker receipt mismatch")
            if op == "revoke":
                self.close()
            return result

    def close(self) -> None:
        process, self.process = self.process, None
        if process is None:
            return
        try:
            if process.stdin is not None:
                process.stdin.close()
        finally:
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)


sessions: dict[str, Session] = {}
sessions_lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    server_version = "HaitlifyWorkerGateway/1"

    def log_message(self, _format: str, *_args: object) -> None:
        return

    def do_POST(self) -> None:
        if self.path != PATH:
            self.send_error(404)
            return
        auth = self.headers.get("Authorization", "")
        if not hmac.compare_digest(auth, "Bearer " + TOKEN):
            self.send_error(401)
            return
        try:
            length = int(self.headers.get("Content-Length", "-1"))
            if length <= 0 or length > MAX_BODY:
                raise ValueError("invalid body length")
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict) or set(body) - {"op", "identity", "capability", "epoch"}:
                raise ValueError("invalid request fields")
            if body.get("op") not in {"prepare", "status", "activate", "generate", "revoke"}:
                raise ValueError("invalid operation")
            if not identity_valid(body.get("identity")):
                raise ValueError("invalid identity")
            if body["op"] == "activate" and not isinstance(body.get("capability"), str):
                raise ValueError("missing capability")
            if body["op"] == "revoke" and not isinstance(body.get("epoch"), str):
                raise ValueError("missing epoch")
            key = str(body["identity"]["generation"])
            with sessions_lock:
                session = sessions.get(key)
                if body["op"] == "prepare":
                    if session is not None:
                        raise ValueError("generation already exists")
                    session = Session(body["identity"])
                    sessions[key] = session
            result = session.invoke(body)
            if body["op"] == "revoke":
                with sessions_lock:
                    sessions.pop(key, None)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(result, separators=(",", ":")).encode())
        except Exception:
            self.send_error(503)


def main() -> None:
    host = os.environ.get("HAITLIFY_WORKER_GATEWAY_HOST", "0.0.0.0")
    port = int(os.environ.get("HAITLIFY_WORKER_GATEWAY_PORT", "39423"))
    if not (1 <= port <= 65535):
        raise SystemExit("invalid gateway port")
    server = ThreadingHTTPServer((host, port), Handler)
    try:
        server.serve_forever()
    finally:
        server.shutdown()
        with sessions_lock:
            for session in sessions.values():
                session.close()
            sessions.clear()


if __name__ == "__main__":
    main()
