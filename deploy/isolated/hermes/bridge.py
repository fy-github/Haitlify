#!/usr/bin/env python3
"""Hermes TCP JSON-RPC bridge plus an authenticated internal control plane.

The gateway child is persistent for the lifetime of the bridge.  TCP callers and
control requests share that one child, so reload.mcp is sent to the same process
that serves platform sessions; no Docker socket or config volume is exposed to
platform.  The control plane is deliberately narrow: it can only replace the
single top-level ``mcp_servers.haitlify`` URL and request ``reload.mcp``.
"""
from __future__ import annotations

import hashlib
import hmac
import http.server
import json
import os
import re
import shlex
import signal
import socket
import stat
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit

LISTEN_HOST = os.environ.get("HERMES_BRIDGE_HOST", "0.0.0.0")
LISTEN_PORT = int(os.environ.get("HERMES_BRIDGE_PORT", "9420"))
CONTROL_HOST = os.environ.get("HERMES_CONTROL_HOST", "0.0.0.0")
CONTROL_PORT = int(os.environ.get("HERMES_CONTROL_PORT", "9421"))
CONTROL_TOKEN = os.environ.get("HERMES_CONTROL_TOKEN", "")
GATEWAY_CMD = shlex.split(os.environ.get("HERMES_GATEWAY_CMD", "python3 -m tui_gateway.entry"))
HERMES_CONFIG = Path(os.environ.get("HERMES_HOME", "/state")) / "config.yaml"
CONTROL_PATHS = {"/control/health", "/control/mcp", "/control/reload"}
MAX_CONFIG_BYTES = 1024 * 1024
MAX_CONTROL_BODY = 4096
MAX_FRAME_BYTES = 1024 * 1024
TARGET_SERVER = "haitlify"
BUSY_ERROR_CODE = -32001


def validate_control_url(value: str | None) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not value or value != value.strip() or any(ord(c) < 0x20 or ord(c) == 0x7f for c in value):
        raise ValueError("url must be a non-blank URL without whitespace or controls")
    parsed = urlsplit(value)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname or parsed.username is not None or parsed.password is not None:
        raise ValueError("url must be an HTTP(S) URL without credentials")
    if parsed.fragment:
        raise ValueError("url must not contain a fragment")
    return value


def _safe_yaml_model(text: str) -> dict:
    """Parse only safe YAML data shapes; reject executable/opaque YAML features."""
    if not text or len(text.encode("utf-8")) > MAX_CONFIG_BYTES or "\x00" in text:
        raise ValueError("config is unavailable or too large")
    if any(token in text for token in ("!!", "<%", "{%")):
        raise ValueError("unsupported YAML construct")
    try:
        import yaml  # type: ignore
        model = yaml.safe_load(text)
    except ImportError:
        return _bounded_yaml_model(text)
    except Exception as exc:
        raise ValueError("config is invalid") from exc
    if not isinstance(model, dict) or not isinstance(model.get("mcp_servers"), dict):
        raise ValueError("top-level mcp_servers mapping required")
    servers = model["mcp_servers"]
    for name, entry in servers.items():
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", name):
            raise ValueError("invalid MCP server name")
        if not isinstance(entry, dict):
            raise ValueError("MCP server entry must be a mapping")
        # The bridge never interprets or writes any sibling entry.  It nevertheless
        # rejects YAML objects that could execute or carry an opaque tagged value.
        for key in entry:
            if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", key):
                raise ValueError("invalid MCP entry key")
    target = servers.get(TARGET_SERVER)
    if target is not None and (not isinstance(target, dict) or ("url" in target and not isinstance(target["url"], str))):
        raise ValueError("target MCP entry is invalid")
    return model


def _bounded_yaml_model(text: str) -> dict:
    """Small fallback parser for the ordinary block mapping shape used by Hermes."""
    lines = text.replace("\r\n", "\n").splitlines()
    root: dict = {}
    in_servers = False
    server_indent = None
    current = None
    for raw in lines:
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if any(x in stripped for x in ("[", "]", "{", "}", "|", ">", ": ")):
            # scalar values are allowed only after a recognized key below
            pass
        indent = len(raw) - len(raw.lstrip(" "))
        if indent == 0:
            if stripped == "mcp_servers:":
                in_servers, server_indent, current = True, None, None
                root["mcp_servers"] = {}
                continue
            if stripped == "mcp_servers: {}":
                in_servers, server_indent, current = True, None, None
                root["mcp_servers"] = {}
                continue
            if ":" not in stripped:
                raise ValueError("unsupported YAML")
            key = stripped.split(":", 1)[0]
            if not re.fullmatch(r"[A-Za-z0-9_.-]+", key):
                raise ValueError("unsupported YAML key")
            root[key] = True
            in_servers = False
            continue
        if not in_servers:
            continue
        if server_indent is None:
            server_indent = indent
        if indent == server_indent and stripped.endswith(":"):
            name = stripped[:-1]
            if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", name):
                raise ValueError("invalid MCP server name")
            root["mcp_servers"][name] = {}
            current = name
            continue
        if current is None or indent <= server_indent or ":" not in stripped:
            raise ValueError("unsupported MCP mapping")
        key, value = stripped.split(":", 1)
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", key.strip()):
            raise ValueError("invalid MCP entry key")
        root["mcp_servers"][current][key.strip()] = value.strip().strip("'\"")
    if not isinstance(root.get("mcp_servers"), dict):
        raise ValueError("top-level mcp_servers mapping required")
    return root


def _line_bounds(text: str) -> tuple[list[str], str, bool, int, int]:
    normalized = text.replace("\r\n", "\n")
    newline = "\r\n" if "\r\n" in text else "\n"
    trailing = normalized.endswith("\n")
    lines = normalized.split("\n")
    if trailing:
        lines.pop()
    header = next((i for i, line in enumerate(lines) if line in ("mcp_servers:", "mcp_servers: {}")), -1)
    if header < 0:
        raise ValueError("top-level mcp_servers block required")
    end = len(lines)
    for i in range(header + 1, len(lines)):
        if lines[i] and not lines[i].startswith((" ", "\t")) and not lines[i].lstrip().startswith("#"):
            end = i
            break
    return lines, newline, trailing, header, end


def _replace_target(text: str, endpoint: str | None) -> str:
    if "mcp_servers: {}" in text:
        if endpoint is None:
            return text
        replacement = "mcp_servers:\n  haitlify:\n    url: " + json.dumps(endpoint)
        return text.replace("mcp_servers: {}", replacement, 1)
    lines, newline, trailing, header, end = _line_bounds(text)
    target = -1
    target_indent = None
    for i in range(header + 1, end):
        line = lines[i]
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if target_indent is None:
            target_indent = indent
        if indent == target_indent and line.strip() in ("haitlify:", "haitlify: {}"):
            if target >= 0:
                raise ValueError("duplicate target MCP entry")
            target = i
    if target >= 0:
        entry_indent = len(lines[target]) - len(lines[target].lstrip(" "))
        target_end = end
        for i in range(target + 1, end):
            line = lines[i]
            if line.strip() and not line.lstrip().startswith("#") and len(line) - len(line.lstrip(" ")) <= entry_indent:
                target_end = i
                break
        replacement = [] if endpoint is None else [" " * entry_indent + "haitlify:", " " * (entry_indent + 2) + "url: " + json.dumps(endpoint)]
        lines[target:target_end] = replacement
        if endpoint is None and not any(line.strip() and not line.lstrip().startswith("#")
                                       for line in lines[header + 1:header + 1 + (target_end - target - len(replacement))]):
            lines[header:header + 1] = ["mcp_servers: {}"]
    elif endpoint is not None:
        indent = target_indent if target_indent is not None else 2
        lines[end:end] = [" " * indent + "haitlify:", " " * (indent + 2) + "url: " + json.dumps(endpoint)]
    else:
        # Keep the parent mapping explicit when the target was its only child.
        remaining = [line for line in lines[header + 1:end] if line.strip() and not line.lstrip().startswith("#")]
        if not remaining:
            lines[header:end] = ["mcp_servers: {}"]
    # An empty block must remain an explicit mapping; the next top-level key is not a child.
    child_lines = []
    for line in lines[header + 1:]:
        if line and not line.startswith((" ", "\t")) and not line.lstrip().startswith("#"):
            break
        if line.strip() and not line.lstrip().startswith("#"):
            child_lines.append(line)
    if not child_lines:
        lines[header:header + 1] = ["mcp_servers: {}"]
    candidate = "\n".join(lines) + ("\n" if trailing else "")
    return candidate.replace("\n", newline) if newline == "\r\n" else candidate


def read_config_entry() -> str | None:
    try:
        text = HERMES_CONFIG.read_text(encoding="utf-8")
        model = _safe_yaml_model(text)
        value = model["mcp_servers"].get(TARGET_SERVER)
        return value.get("url") if isinstance(value, dict) and isinstance(value.get("url"), str) else None
    except (OSError, UnicodeError, ValueError):
        raise ValueError("config readback failed")


def update_config_entry(endpoint: str | None) -> str | None:
    endpoint = validate_control_url(endpoint)
    try:
        info = HERMES_CONFIG.lstat()
        if not stat_is_regular_owner_only(info):
            raise ValueError("config permissions invalid")
        original = HERMES_CONFIG.read_text(encoding="utf-8")
        _safe_yaml_model(original)
        updated = _replace_target(original, endpoint)
        _safe_yaml_model(updated)
        if updated != original:
            directory = HERMES_CONFIG.parent
            fd, temporary = tempfile.mkstemp(prefix=".haitlify-mcp-", suffix=".tmp", dir=directory)
            try:
                os.fchmod(fd, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8", newline="") as stream:
                    stream.write(updated)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temporary, HERMES_CONFIG)
                temporary = None
            finally:
                if temporary:
                    try: os.unlink(temporary)
                    except OSError: pass
        actual = read_config_entry()
        if actual != endpoint:
            raise ValueError("config readback mismatch")
        return actual
    except (OSError, UnicodeError) as exc:
        raise ValueError("config write failed") from exc


def stat_is_regular_owner_only(info) -> bool:
    return stat_is_regular(info) and stat_mode(info) == 0o600


def stat_is_regular(info) -> bool:
    return stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()


def stat_mode(info) -> int:
    return stat.S_IMODE(info.st_mode)


class GatewayProcess:
    def __init__(self):
        self.lock = threading.RLock()
        self.process = None
        self.reader = None
        self.tcp_client = None
        self.pending = {}
        self.sequence = 0

    def ensure(self):
        with self.lock:
            if self.process is not None and self.process.poll() is None:
                return
            try:
                self.process = subprocess.Popen(GATEWAY_CMD, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None,
                                                cwd=os.environ.get("HERMES_CWD") or None, start_new_session=True)
            except Exception as exc:
                raise RuntimeError("gateway spawn failed") from exc
            self.reader = threading.Thread(target=self._read, daemon=True)
            self.reader.start()

    def _read(self):
        try:
            for raw in self.process.stdout:
                if len(raw) > MAX_FRAME_BYTES:
                    break
                try:
                    frame = json.loads(raw.decode("utf-8"))
                except (UnicodeError, json.JSONDecodeError):
                    continue
                key = frame.get("id") if isinstance(frame, dict) else None
                with self.lock:
                    waiter = self.pending.pop(json.dumps(key, sort_keys=True), None) if key is not None else None
                    client = self.tcp_client
                if waiter:
                    waiter["value"] = frame
                    waiter["event"].set()
                elif client:
                    try: client.sendall(raw)
                    except OSError: pass
        finally:
            with self.lock:
                for waiter in self.pending.values():
                    waiter["event"].set()
                self.pending.clear()

    def send(self, frame, timeout=60):
        self.ensure()
        key = json.dumps(frame["id"], sort_keys=True)
        waiter = {"event": threading.Event(), "value": None}
        with self.lock:
            self.pending[key] = waiter
            try:
                payload = (json.dumps(frame, separators=(",", ":")) + "\n").encode()
                self.process.stdin.write(payload)
                self.process.stdin.flush()
            except (OSError, BrokenPipeError) as exc:
                self.pending.pop(key, None)
                raise RuntimeError("gateway transport failed") from exc
        if not waiter["event"].wait(timeout):
            with self.lock: self.pending.pop(key, None)
            raise RuntimeError("gateway control timed out")
        if waiter["value"] is None:
            raise RuntimeError("gateway transport failed")
        return waiter["value"]

    def next_id(self):
        with self.lock:
            self.sequence += 1
            return "hermes-control-" + str(self.sequence)

    def close(self):
        with self.lock:
            process = self.process
            self.process = None
        if process and process.poll() is None:
            try:
                if os.name == "nt":
                    process.terminate()
                else:
                    os.killpg(process.pid, signal.SIGTERM)
            except OSError:
                process.terminate()


GATEWAY = GatewayProcess()
CONTROL_LOCK = threading.RLock()


def reload_gateway() -> dict:
    frame = {"jsonrpc": "2.0", "id": GATEWAY.next_id(), "method": "reload.mcp", "params": {"confirm": True}}
    response = GATEWAY.send(frame, timeout=60)
    result = response.get("result") if isinstance(response, dict) else None
    if not isinstance(result, dict) or result.get("status") != "reloaded" or not isinstance(result.get("loaded_rev"), str) or not result["loaded_rev"]:
        raise ValueError("gateway reload not confirmed")
    return {"status": "reloaded", "loaded_rev": result["loaded_rev"], "coalesced": result.get("coalesced") is True}


class ControlHandler(http.server.BaseHTTPRequestHandler):
    server_version = "hermes-control"
    def log_message(self, *_args):
        return

    def _authorized(self) -> bool:
        presented = self.headers.get("X-Hermes-Control-Token") or ""
        return bool(CONTROL_TOKEN) and hmac.compare_digest(presented, CONTROL_TOKEN)

    def _reply(self, status, payload):
        data = json.dumps(payload, separators=(",", ":")).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/control/health" or not self._authorized():
            self._reply(404 if self.path not in CONTROL_PATHS else 401, {"error": "unauthorized"})
            return
        try:
            GATEWAY.ensure()
            self._reply(200, {"status": "ok"})
        except RuntimeError:
            self._reply(503, {"error": "gateway unavailable"})

    def do_POST(self):
        if self.path not in CONTROL_PATHS or not self._authorized():
            self._reply(404 if self.path not in CONTROL_PATHS else 401, {"error": "unauthorized"})
            return
        try:
            length = int(self.headers.get("Content-Length", "-1"))
            if length < 0 or length > MAX_CONTROL_BODY:
                raise ValueError("invalid body")
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            if not isinstance(body, dict):
                raise ValueError("body must be an object")
            if self.path == "/control/mcp":
                if set(body) != {"url"} or (body["url"] is not None and not isinstance(body["url"], str)):
                    raise ValueError("exactly url is required")
                with CONTROL_LOCK:
                    actual = update_config_entry(body["url"])
                self._reply(200, {"status": "updated", "configured": actual is not None})
            elif self.path == "/control/reload":
                if body:
                    raise ValueError("reload body must be empty")
                with CONTROL_LOCK:
                    result = reload_gateway()
                self._reply(200, result)
            else:
                self._reply(405, {"error": "method not allowed"})
        except (ValueError, RuntimeError):
            self._reply(502, {"error": "control operation failed"})


def serve_control():
    if not CONTROL_TOKEN or len(CONTROL_TOKEN) < 32:
        raise SystemExit("BLOCKED: HERMES_CONTROL_TOKEN must be at least 32 characters")
    server = http.server.ThreadingHTTPServer((CONTROL_HOST, CONTROL_PORT), ControlHandler)
    print(f"hermes-control listening on {CONTROL_HOST}:{CONTROL_PORT}", flush=True)
    server.serve_forever()


def handle_tcp(conn: socket.socket) -> None:
    stream = None
    try:
        # Do not claim the single slot until the peer has sent a frame. Docker's
        # TCP healthcheck only connects and closes; claiming that idle probe made
        # the real platform client receive an uncorrelated busy error.
        stream = conn.makefile("rb")
        first_line = stream.readline()
        if not first_line:
            return
        if len(first_line) > MAX_FRAME_BYTES:
            return
        try:
            first_request = json.loads(first_line.decode("utf-8"))
            request_id = first_request.get("id") if isinstance(first_request, dict) else None
        except (UnicodeError, json.JSONDecodeError):
            request_id = None
        with GATEWAY.lock:
            if GATEWAY.tcp_client is not None:
                # The bridge deliberately supports one TCP client: the child has
                # one stdio transport and cannot safely multiplex independent
                # platform sessions. Return a correlated JSON-RPC error instead
                # of an id-less ad-hoc error that Java would ignore and time out.
                response = {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": {"code": BUSY_ERROR_CODE, "message": "gateway bridge busy"},
                }
                try:
                    conn.sendall((json.dumps(response, separators=(",", ":")) + "\n").encode())
                except OSError:
                    pass
                return
            # Claim before starting the child reader. The pinned gateway can emit
            # gateway.ready immediately on startup; claiming afterwards races with
            # GatewayProcess._read and drops that readiness frame.
            GATEWAY.tcp_client = conn
            GATEWAY.ensure()
            process = GATEWAY.process
            if process is None or process.stdin is None:
                raise RuntimeError("gateway process unavailable")
            process.stdin.write(first_line)
            process.stdin.flush()
        with conn:
            for line in stream:
                if len(line) > MAX_FRAME_BYTES:
                    break
                with GATEWAY.lock:
                    process = GATEWAY.process
                    if process is None or process.poll() is not None or process.stdin is None:
                        break
                    process.stdin.write(line)
                    process.stdin.flush()
    except (OSError, BrokenPipeError, RuntimeError):
        pass
    finally:
        with GATEWAY.lock:
            if GATEWAY.tcp_client is conn:
                GATEWAY.tcp_client = None
        if stream is not None:
            try:
                stream.close()
            except OSError:
                pass
        try:
            conn.close()
        except OSError:
            pass


def main():
    if CONTROL_PORT != 0 and (not CONTROL_TOKEN or len(CONTROL_TOKEN) < 32):
        raise SystemExit("BLOCKED: HERMES_CONTROL_TOKEN must be at least 32 characters")
    if CONTROL_PORT != 0:
        # Bind the control socket before the TCP bridge. A bind failure must abort
        # the process, never leave a seemingly healthy unauthenticated bridge.
        control_server = http.server.ThreadingHTTPServer((CONTROL_HOST, CONTROL_PORT), ControlHandler)
        print(f"hermes-control listening on {CONTROL_HOST}:{CONTROL_PORT}", flush=True)
        threading.Thread(target=control_server.serve_forever, daemon=True).start()
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind((LISTEN_HOST, LISTEN_PORT))
    server.listen(16)
    print(f"hermes-bridge listening on {LISTEN_HOST}:{LISTEN_PORT}", flush=True)
    while True:
        conn, _ = server.accept()
        threading.Thread(target=handle_tcp, args=(conn,), daemon=True).start()


if __name__ == "__main__":
    main()
