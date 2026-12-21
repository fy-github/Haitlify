"""One-shot network=none development guest. No identity, credentials or upstream routes."""
import base64
import json
import os
import select
import site
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from edge import MAX, read_http_body, strict_json

ROUTES = {'provider': '/v1/chat/completions', 'mcp': '/mcp'}
HEADERS = ('Mcp-Session-Id', 'MCP-Protocol-Version')
FRAME_LIMIT = MAX * 2


def exchange(message):
    print(json.dumps(message, separators=(',', ':')), flush=True)
    raw = sys.stdin.buffer.readline(FRAME_LIMIT)
    if not raw.endswith(b'\n'):
        raise ValueError('pipe closed')
    return strict_json(raw)


class RelayServer(HTTPServer):
    role: str


class Relay(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_POST(self):
        if not isinstance(self.server, RelayServer):
            raise ValueError('server')
        role = self.server.role
        if self.path != ROUTES[role]:
            self.send_error(403)
            return
        headers = {k: self.headers[k] for k in HEADERS if k in self.headers}
        body = base64.b64encode(read_http_body(self)).decode('ascii')
        response = exchange(dict(role=role, headers=headers, body=body))
        result = base64.b64decode(response['body'], validate=True)
        self.send_response(response['status'])
        for name, value in response['headers'].items():
            self.send_header(name, value)
        self.send_header('Content-Length', str(len(result)))
        self.end_headers()
        self.wfile.write(result)


def main():
    env = dict(os.environ, POOL_RUNTIME_ROOTS=json.dumps(['/opt/hermes', *site.getsitepackages()]))
    servers = []
    Relay.timeout = int(env['POOL_STARTUP_SECONDS'])
    for role in ROUTES:
        server = RelayServer((env['FLOW_LOOPBACK'], 0), Relay)
        server.role = role
        servers.append(server)
        suffix = '/v1' if role == 'provider' else ROUTES[role]
        env['POOL_' + role.upper() + '_URL'] = f'http://{server.server_address[0]}:{server.server_port}{suffix}'
    command = [sys.executable, '-B', str(Path(__file__).with_name('worker_lifecycle.py'))]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=env, bufsize=0) as worker:
        channel, output = worker.stdin, worker.stdout
        if channel is None or output is None:
            raise ValueError('missing pipes')
        def send(message):
            pending = memoryview(json.dumps(message).encode() + b'\n')
            while pending:
                pending = pending[os.write(channel.fileno(), pending):]
        send(exchange({'ready': True}))
        pending = b''
        while True:
            readable, _, _ = select.select([*servers, output], [], [])
            for source in readable:
                if isinstance(source, RelayServer):
                    source.handle_request()
                    continue
                data = os.read(output.fileno(), 65536)
                if not data:
                    return worker.wait() if not pending else 1
                pending += data
                if len(pending) > MAX:
                    return 1
                while b'\n' in pending:
                    line, pending = pending.split(b'\n', 1)
                    reply = exchange({'rpc': strict_json(line)})
                    if reply is not None:
                        send(reply)


if __name__ == '__main__':
    raise SystemExit(main())
