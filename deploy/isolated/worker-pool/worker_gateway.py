#!/usr/bin/env python3
"""Private, single-slot HTTP bridge to a trusted flow_host process on Linux."""
from __future__ import annotations

import contextlib
import hashlib
import hmac
import ipaddress
import json
import os
import re
import select
import shlex
import subprocess
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from edge import strict_json
from flow_host import DockerGuest, PendingRecord, private_file, read_config
from provisioner import POOL
from protocol import Rejected, validate, validate_public

MAX_BODY = 65536
PATH = "/v1/worker"
CLEANUP_OPS = {"evidence", "verify"}
FIELDS = {"prepare": set(), "status": set(), "activate": {"capability"},
          "generate": set(), "revoke": {"epoch"}, **{op: {"epoch"} for op in CLEANUP_OPS}}


def validate_frame(body):
    if not isinstance(body, dict) or not isinstance(body.get("op"), str) or body["op"] not in FIELDS:
        raise Rejected("invalid operation")
    op = body["op"]
    if set(body) != {"op", "identity"} | FIELDS[op]:
        raise Rejected("invalid fields")
    identity = validate_public(body["identity"], active=op not in CLEANUP_OPS and op != "revoke")
    if op == "activate":
        validate(dict(identity, capability=body["capability"]))
    if "epoch" in body and not (isinstance(body["epoch"], str)
                               and re.fullmatch("[a-zA-Z0-9-]{1,64}", body["epoch"])):
        raise Rejected("invalid epoch")
    return op, identity


class DeletionVerifier:
    """Check the private record pair and perform a fresh daemon inventory on every call."""

    def __init__(self, directory, settings):
        self.directory = directory
        self.guest = DockerGuest(settings)
        self.settings = settings
        self.verified = set()
        self.require_inventory()

    def require_inventory(self, current=frozenset()):
        names = {p.name for p in self.directory.iterdir() if p.name.startswith(
            ("worker-pending-", "worker-completed-"))}
        if names != self.verified | current or current & self.verified:
            raise Rejected("unexpected worker records")
        filters = ("--filter", "label=pool=" + POOL, "--filter", "label=slot=" + self.settings["slot"])
        for args in (("ps", "-aq"), ("network", "ls", "-q"), ("volume", "ls", "-q")):
            if self.guest.docker(*args, *filters):
                raise Rejected("slot has residual resources")

    def observe(self, identity, owner, epoch):
        pending = [p for p in self.directory.glob("worker-pending-*.json") if p.name not in self.verified]
        if len(pending) != 1:
            raise Rejected("expected one new pending record")
        resource_owner = pending[0].stem.removeprefix("worker-pending-")
        record = PendingRecord.review(self.directory, resource_owner)
        labels = {k: str(v) for k, v in identity.items()}
        labels.update(pool=POOL, slot=self.settings["slot"], image=self.settings["image"], owner=resource_owner)
        cid = record["container_id"]
        if record["labels"] != labels or self.guest.docker("ps", "-aq", "--no-trunc", "--filter", "id=" + cid):
            raise Rejected("cleanup evidence mismatch")
        # The guest uses --network=none, so there is no per-lease Docker network ID.
        # A labelled network or volume still blocks reuse.
        names = {pending[0].name, "worker-completed-" + resource_owner + ".json"}
        self.require_inventory(names)
        data = dict(record=record, owner=owner, epoch=epoch)
        digest = hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        return dict(container=cid, resourceOwner=resource_owner, pool=POOL, networkMode="none",
                    digest="sha256:" + digest), names


class Slot:
    """A lost acknowledgement quarantines this host until operator reconciliation."""

    def __init__(self, command, lifetime, control, verifier=None):
        self.command, self.lifetime, self.control = command, lifetime, control
        self.process = self.identity = None
        self.next_op = "prepare"
        self.owner = None
        self.verifier, self.proof, self.epoch = verifier, None, None

    def invoke(self, message, owner):
        op, identity = validate_frame(message)
        if op in CLEANUP_OPS:
            return self.cleanup(message, owner)
        if op == "prepare" and self.next_op == op:
            if self.identity is not None and (identity["lease"] != self.identity["lease"] + 1
                    or any(identity[key] == self.identity[key] for key in ("binding", "incarnation", "generation"))):
                raise Rejected("stale worker lease")
            if self.verifier:
                self.verifier.require_inventory()
            self.identity = identity
            self.owner = owner
            self.deadline = time.monotonic() + min(self.lifetime, identity["expiry"] - time.time())
        elif (self.process is None or owner != self.owner or identity != self.identity
              or op not in (self.next_op, "revoke")):
            raise Rejected("unavailable or unexpected phase")
        try:
            if op == "prepare":
                self.process = subprocess.Popen(self.command, env={}, bufsize=0, stdin=subprocess.PIPE,
                                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            receipt = self.exchange(op, message)
            if op == "revoke":
                generated = self.next_op == "revoke"
                self.close()
                if generated and self.verifier is not None:
                    self.epoch = message["epoch"]
                    self.next_op = "evidence"
                return receipt
            self.next_op = {"prepare": "status", "status": "activate", "activate": "generate",
                            "generate": "revoke"}[op]
            return receipt
        except Exception:
            self.close()
            raise

    def cleanup(self, message, owner):
        if (self.verifier is None or self.process is not None or self.next_op != message["op"]
                or message["identity"] != self.identity or owner != self.owner or message["epoch"] != self.epoch):
            raise Rejected("stale cleanup")
        self.next_op = None
        proof, names = self.verifier.observe(self.identity, owner, self.epoch)
        if message["op"] == "evidence":
            self.proof = proof
            self.next_op = "verify"
        else:
            if self.proof != proof:
                raise Rejected("changed evidence")
            self.verifier.verified.update(names)
            self.next_op = "prepare"
        return dict(message, ok=True, evidence=proof, owner=owner,
                    unit=self.verifier.settings["slot"], image=self.verifier.settings["image"])

    def exchange(self, op, message):
        proc = self.process
        deadline = self.deadline if op != "revoke" else time.monotonic() + self.control
        frame = json.dumps(message, separators=(",", ":")).encode() + b"\n"
        if time.monotonic() >= deadline or proc.stdin.write(frame) != len(frame):
            raise Rejected("worker unavailable")
        if op == "revoke":
            proc.stdin.close()
        data = bytearray()
        while not data.endswith(b"\n"):
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([proc.stdout], [], [], remaining)[0]:
                raise Rejected("worker timeout")
            chunk = proc.stdout.read(MAX_BODY - len(data))
            if not chunk:
                raise Rejected("incomplete worker reply")
            data.extend(chunk)
        if data.count(b"\n") != 1:
            raise Rejected("multiple worker frames")
        try:
            result = strict_json(data)
        except (ValueError, RecursionError):
            raise Rejected("malformed worker reply") from None
        expected = dict(op=op, identity=self.identity, ok=True)
        if op == "revoke":
            expected["epoch"] = message["epoch"]
        if result != expected or result["ok"] is not True:
            raise Rejected("invalid worker reply")
        validate_public(result["identity"], active=op != "revoke")
        if op == "revoke":
            if proc.wait(timeout=deadline - time.monotonic()) != 0 or proc.stdout.read(1):
                raise Rejected("unclean exit")
        elif proc.poll() is not None:
            raise Rejected("worker stopped")
        return expected

    def close(self):
        self.next_op = None
        proc, self.process = self.process, None
        if proc is None:
            return
        with contextlib.closing(proc.stdout), contextlib.closing(proc.stdin):
            proc.stdin.close()
            try:
                proc.wait(timeout=self.control)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=self.control)


class Gateway(HTTPServer):
    """The loopback listener and one child share one serialized lifecycle."""

    def __init__(self, address, token, command, settings, verifier=None):
        self.bearer = ("Bearer " + token).encode()
        self.slot = Slot(command, settings["lifetime_seconds"], settings["control_seconds"], verifier)
        self.unit, self.image = settings["slot"], settings["image"]
        super().__init__(address, Handler)

    def get_request(self):
        conn, source = super().get_request()
        conn.settimeout(self.slot.control)
        return conn, source

    def service_actions(self):
        if self.slot.process is not None and time.monotonic() >= self.slot.deadline:
            self.slot.close()

    def server_close(self):
        self.slot.close()
        super().server_close()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path != PATH:
            return self.send_error(404)
        auth = self.headers.get_all("Authorization", [])
        if len(auth) != 1 or not hmac.compare_digest(auth[0].encode(), self.server.bearer):
            return self.send_error(401)
        owners = self.headers.get_all("X-Worker-Owner", [])
        if (len(owners) != 1 or not owners[0].strip()
                or self.headers.get_all("X-Worker-Unit") != [self.server.unit]
                or self.headers.get_all("X-Worker-Image") != [self.server.image]):
            return self.send_error(403)
        try:
            lengths = self.headers.get_all("Content-Length", [])
            if (len(lengths) != 1 or "Transfer-Encoding" in self.headers
                    or self.headers.get_content_type() != "application/json"
                    or not lengths[0].isascii() or not lengths[0].isdigit()
                    or not 0 < int(lengths[0]) <= MAX_BODY):
                raise Rejected("invalid framing")
            payload = self.rfile.read(int(lengths[0]))
            if len(payload) != int(lengths[0]):
                raise Rejected("truncated request")
            body = strict_json(payload)
            validate_frame(body)
        except (ValueError, OSError, RecursionError):
            return self.send_error(400)
        try:
            data = json.dumps(self.server.slot.invoke(body, owners[0]), separators=(",", ":")).encode()
        except Exception:
            return self.send_error(503)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def main():
    host = os.environ["HAITLIFY_WORKER_GATEWAY_HOST"]
    port = int(os.environ["HAITLIFY_WORKER_GATEWAY_PORT"])
    command = shlex.split(os.environ["HAITLIFY_WORKER_COMMAND"])
    config = os.environ["HAITLIFY_WORKER_CONFIG"]
    token = os.environ.pop("HAITLIFY_WORKER_GATEWAY_TOKEN")
    if (not ipaddress.IPv4Address(host).is_loopback or not token.strip()
            or not command or not Path(command[0]).is_absolute()):
        raise SystemExit("use loopback, a private token and an absolute command")
    settings = read_config(config)
    private_file(settings["provider_key_file"])
    directory = Path(config).parent
    if directory.is_symlink() or directory.stat().st_uid != os.geteuid() or directory.stat().st_mode & 0o077:
        raise SystemExit("use a private gateway configuration directory")
    reuse = settings.get("verified_reuse", False)
    if type(reuse) is not bool:
        raise SystemExit("invalid verified_reuse")
    verifier = DeletionVerifier(directory, settings) if reuse else None
    with Gateway((host, port), token, [*command, "--config", config], settings, verifier) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
