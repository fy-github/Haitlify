import importlib.util
import io
import json
import os
import stat
import socket
import sys
import tempfile
import threading
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("hermes_bridge", Path(__file__).with_name("bridge.py"))
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)


class BridgeControlContractTest(unittest.TestCase):
    def test_idle_tcp_probe_does_not_occupy_single_gateway_client_slot(self):
        class FakeProcess:
            def __init__(self):
                self.stdin = io.BytesIO()

            def poll(self):
                return None

        class FakeGateway:
            def __init__(self):
                self.lock = threading.RLock()
                self.tcp_client = None
                self.process = FakeProcess()

            def ensure(self):
                return None

        fake = FakeGateway()
        old_gateway = bridge.GATEWAY
        probe_server, probe_peer = socket.socketpair()
        client_server, client_peer = socket.socketpair()
        probe_thread = client_thread = None
        try:
            bridge.GATEWAY = fake
            probe_thread = threading.Thread(target=bridge.handle_tcp, args=(probe_server,), daemon=True)
            probe_thread.start()
            client_thread = threading.Thread(target=bridge.handle_tcp, args=(client_server,), daemon=True)
            client_thread.start()
            client_peer.sendall(b'{"jsonrpc":"2.0","id":7,"method":"session.create","params":{}}\n')
            client_peer.shutdown(socket.SHUT_WR)
            client_thread.join(2)
            self.assertFalse(client_thread.is_alive())
            self.assertIn(b'"id":7', fake.process.stdin.getvalue())
        finally:
            probe_peer.close()
            client_peer.close()
            if probe_thread:
                probe_thread.join(2)
            if client_thread:
                client_thread.join(2)
            bridge.GATEWAY = old_gateway

    def test_second_json_rpc_client_gets_correlated_busy_error(self):
        class FakeProcess:
            def __init__(self):
                self.stdin = io.BytesIO()

            def poll(self):
                return None

        class FakeGateway:
            def __init__(self):
                self.lock = threading.RLock()
                self.tcp_client = None
                self.process = FakeProcess()

            def ensure(self):
                return None

        fake = FakeGateway()
        old_gateway = bridge.GATEWAY
        first_server, first_peer = socket.socketpair()
        second_server, second_peer = socket.socketpair()
        first_thread = second_thread = None
        second_stream = second_peer.makefile("rb")
        try:
            bridge.GATEWAY = fake
            first_thread = threading.Thread(target=bridge.handle_tcp, args=(first_server,), daemon=True)
            first_thread.start()
            first_peer.sendall(b'{"jsonrpc":"2.0","id":1,"method":"session.create","params":{}}\n')
            second_thread = threading.Thread(target=bridge.handle_tcp, args=(second_server,), daemon=True)
            second_thread.start()
            second_peer.sendall(b'{"jsonrpc":"2.0","id":"busy-2","method":"session.create","params":{}}\n')
            response = json.loads(second_stream.readline())
            self.assertEqual(response["id"], "busy-2")
            self.assertEqual(response["error"]["code"], bridge.BUSY_ERROR_CODE)
        finally:
            first_peer.close()
            second_peer.close()
            second_stream.close()
            if first_thread:
                first_thread.join(2)
            if second_thread:
                second_thread.join(2)
            bridge.GATEWAY = old_gateway

    def test_gateway_ready_is_forwarded_before_java_capabilities_handshake(self):
        child = (
            "import json,sys\n"
            "print(json.dumps({'jsonrpc':'2.0','method':'event','params':{'type':'gateway.ready'}}), flush=True)\n"
            "for line in sys.stdin:\n"
            "    r=json.loads(line)\n"
            "    print(json.dumps({'jsonrpc':'2.0','id':r['id'],'result':{'server_requests':['approval','clarify']}}), flush=True)\n"
        )
        fake = bridge.GatewayProcess()
        old_gateway = bridge.GATEWAY
        old_command = bridge.GATEWAY_CMD
        server, peer = socket.socketpair()
        thread = None
        peer_stream = peer.makefile("rb")
        try:
            bridge.GATEWAY = fake
            bridge.GATEWAY_CMD = [sys.executable, "-u", "-c", child]
            thread = threading.Thread(target=bridge.handle_tcp, args=(server,), daemon=True)
            thread.start()
            peer.settimeout(2)
            peer.sendall(b'{"jsonrpc":"2.0","id":1,"method":"client.capabilities","params":{"server_requests":true}}\n')
            ready = json.loads(peer_stream.readline())
            self.assertEqual(ready["params"]["type"], "gateway.ready")
            response = json.loads(peer_stream.readline())
            self.assertEqual(response["id"], 1)
            self.assertIn("approval", response["result"]["server_requests"])
        finally:
            peer_stream.close()
            peer.close()
            if thread:
                thread.join(2)
            process = fake.process
            fake.close()
            if process is not None:
                process.wait(timeout=2)
                for stream in (process.stdin, process.stdout, process.stderr):
                    if stream is not None:
                        stream.close()
            bridge.GATEWAY = old_gateway
            bridge.GATEWAY_CMD = old_command

    def test_validate_control_url_rejects_non_http_and_credentials(self):
        for value in ["", " file:///tmp/x", "http://user:pass@platform/x", "ftp://platform/x", "http://platform/\nX"]:
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    bridge.validate_control_url(value)

    def test_update_config_changes_only_target_entry_and_keeps_other_content(self):
        original = """# keep\nmodel: test\nmcp_servers:\n  other:\n    command: safe\n  haitlify:\n    url: 'https://old.invalid/mcp'\n    headers:\n      Authorization: old\nlogging:\n  enabled: true\n"""
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "config.yaml"
            config.write_text(original)
            config.chmod(0o600)
            with patch.object(bridge, "HERMES_CONFIG", config):
                bridge.update_config_entry("https://new.invalid/mcp")
            text = config.read_text()
            self.assertIn("# keep\nmodel: test\n", text)
            self.assertIn("  other:\n    command: safe\n", text)
            self.assertIn("  haitlify:\n    url: \"https://new.invalid/mcp\"\n", text)
            self.assertNotIn("Authorization", text)
            self.assertIn("logging:\n  enabled: true\n", text)
            self.assertEqual(stat.S_IMODE(config.stat().st_mode), 0o600)

    def test_update_config_null_removes_target_and_readback_is_empty(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "config.yaml"
            config.write_text("mcp_servers:\n  haitlify:\n    url: 'https://old.invalid/mcp'\nother: true\n")
            config.chmod(0o600)
            with patch.object(bridge, "HERMES_CONFIG", config):
                bridge.update_config_entry(None)
                self.assertIsNone(bridge.read_config_entry())
            self.assertIn("mcp_servers: {}", config.read_text())

    def test_update_config_adds_target_to_empty_mcp_mapping_without_yaml_dependency(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "config.yaml"
            config.write_text("model:\n  default: test\nmcp_servers: {}\n")
            config.chmod(0o600)
            with patch.object(bridge, "HERMES_CONFIG", config):
                self.assertEqual(bridge.update_config_entry("http://platform:8080/mcp-query/cap"),
                                 "http://platform:8080/mcp-query/cap")
            self.assertIn("  haitlify:\n    url: \"http://platform:8080/mcp-query/cap\"\n", config.read_text())

    def test_control_handler_requires_token_and_exact_payload(self):
        self.assertEqual(bridge.CONTROL_TOKEN, os.environ.get("HERMES_CONTROL_TOKEN", ""))
        self.assertEqual(bridge.CONTROL_PATHS, {"/control/health", "/control/mcp", "/control/reload"})

    def test_control_http_is_authenticated_and_accepts_only_url_payload(self):
        old_token = bridge.CONTROL_TOKEN
        server = ThreadingHTTPServer(("127.0.0.1", 0), bridge.ControlHandler)
        bridge.CONTROL_TOKEN = "t" * 32
        try:
            url = f"http://127.0.0.1:{server.server_port}/control/mcp"
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            request = urllib.request.Request(url, data=b'{"url":"https://new.invalid/mcp"}', method="POST",
                                             headers={"Content-Type": "application/json"})
            with self.assertRaises(urllib.error.HTTPError) as unauthorized:
                urllib.request.urlopen(request)
            self.assertEqual(unauthorized.exception.code, 401)
            request.add_header("X-Hermes-Control-Token", bridge.CONTROL_TOKEN)
            with unittest.mock.patch.object(bridge, "update_config_entry", return_value="https://new.invalid/mcp"):
                response = urllib.request.urlopen(request)
            self.assertEqual(response.status, 200)
            self.assertEqual(json.loads(response.read())["configured"], True)
        finally:
            bridge.CONTROL_TOKEN = old_token
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
