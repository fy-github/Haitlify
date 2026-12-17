import json
import pathlib
import socket
import sys
import tempfile
import unittest
from unittest.mock import Mock
from test_protocol import grant
from worker_test_paths import scratch_root

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from flow_host import DockerGuest, Host, EdgePair, Rejected, validate_terminal, worker_bundle


class FlowHostTest(unittest.TestCase):
    def setUp(self):
        self.identity = grant()
        self.cap = self.identity.pop('capability')
        self.edges = Mock()
        self.worker = Mock()
        self.host = Host(self.edges, self.worker)

    def request(self, op, **extra):
        return self.host.handle(dict(op=op, identity=self.identity, **extra))

    def test_bound_single_turn_and_cleanup(self):
        self.request('prepare')
        self.request('status')
        self.assertNotIn(self.cap, json.dumps(self.request('activate', capability=self.cap)))
        self.request('status')
        self.request('generate')
        self.worker.generate.assert_called_once_with(self.identity, self.edges)
        self.assertRaises(Rejected, self.request, 'generate')
        self.assertRaises(Rejected, self.request, 'revoke', epoch='a', capability=self.cap)
        self.assertEqual(self.request('revoke', epoch='a'), dict(identity=self.identity, op='revoke', epoch='a', ok=True))
        self.worker.destroy.assert_called_once()
        self.edges.close.assert_called_once()
        self.assertRaises(Rejected, self.request, 'prepare')

    def test_identity_and_order_fence(self):
        self.assertRaises(Rejected, self.request, 'generate')
        self.request('prepare')
        self.assertRaises(Rejected, self.request, 'generate')
        for field, value in [('lease', True), ('generation', 'other'), ('expiry', 1)]:
            with self.assertRaises(Rejected):
                self.host.handle(dict(op='activate', identity=dict(self.identity, **{field:value}), capability=self.cap))
        self.edges.activate.assert_not_called()
        self.worker.generate.assert_not_called()

    def test_lost_generation_ack_never_retries_and_failed_cleanup_never_acks(self):
        self.request('prepare')
        self.request('activate', capability=self.cap)
        self.worker.generate.side_effect = TimeoutError()
        self.assertRaises(TimeoutError, self.request, 'generate')
        self.assertRaises(Rejected, self.request, 'generate')
        self.worker.destroy.side_effect = OSError()
        self.assertRaises(OSError, self.request, 'revoke', epoch='epoch')
        self.edges.revoke.assert_called_once_with(self.identity)
        self.edges.close.assert_called_once()

    def test_terminal_must_belong_to_session_and_be_successful(self):
        payload = dict(status='complete', text='ok')
        params = dict(session_id='sid', type='message.complete', payload=payload, seq=1)
        event = dict(jsonrpc='2.0', method='event', params=params)
        validate_terminal(event, 'sid')
        for change in [dict(session_id='wrong'), dict(seq=True), dict(type='ack'),
                       dict(payload=dict(status='error', text='')), dict(payload=dict(status='complete', text=''))]:
            self.assertRaises(Rejected, validate_terminal, dict(event, params=dict(params, **change)), 'sid')

    def test_worker_bundle_is_closed(self):
        self.assertEqual(set(worker_bundle()), {'worker_lifecycle.py', 'worker.py', 'worker_bootstrap.py',
            'gate.py', 'protocol.py', 'edge.py', 'runtime-manifest.json', 'flow_guest.py'})

    def test_destroy_forces_container_removal_when_inspect_fails(self):
        guest = object.__new__(DockerGuest)
        cid = 'a' * 64
        guest.cid = cid
        guest.proc = None
        guest.timeout = 1
        guest.inspect = Mock(side_effect=Rejected('inspect unavailable'))
        guest.docker = Mock(side_effect=[cid, ''])

        with self.assertRaises(Rejected):
            guest.destroy()

        guest.docker.assert_any_call('rm', '-f', cid)
        guest.docker.assert_any_call('ps', '-aq', '--no-trunc', '--filter', 'id=' + cid)
        self.assertIsNone(guest.cid)

    def test_destroy_keeps_container_identity_when_force_removal_fails(self):
        guest = object.__new__(DockerGuest)
        cid = 'b' * 64
        guest.cid = cid
        guest.proc = None
        guest.timeout = 1
        guest.inspect = Mock(return_value={})
        guest.docker = Mock(side_effect=Rejected('rm unavailable'))

        with self.assertRaises(Rejected):
            guest.destroy()

        guest.docker.assert_called_once_with('rm', '-f', cid)
        self.assertEqual(guest.cid, cid)

    def test_destroy_closes_both_pipes_and_preserves_cleanup_error(self):
        guest = object.__new__(DockerGuest)
        cid = 'c' * 64
        guest.cid = cid
        guest.timeout = 1
        guest.inspect = Mock(side_effect=Rejected('inspect unavailable'))
        guest.docker = Mock(side_effect=[cid, ''])
        guest.proc = Mock()
        guest.proc.poll.return_value = 0
        guest.proc.wait.return_value = 0
        guest.proc.stdin = Mock()
        guest.proc.stdin.close.side_effect = OSError('stdin close failed')
        guest.proc.stdout = Mock()

        with self.assertRaisesRegex(Rejected, 'inspect unavailable'):
            guest.destroy()

        guest.proc.stdin.close.assert_called_once_with()
        guest.proc.stdout.close.assert_called_once_with()
        self.assertIsNone(guest.cid)

    def test_real_private_edge_prepare_activate_status_and_revoke(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as tmp, socket.socket() as upstream:
            key = pathlib.Path(tmp) / 'test.key'
            key.touch(mode=0o600)
            key.write_text(self.cap)
            upstream.bind(('localhost', 0))
            origin = 'http://%s:%s' % upstream.getsockname()
            pair = EdgePair(tmp, 'test-model', origin+'/mcp', origin+'/v1/chat/completions', key, 5)
            try:
                pair.prepare(self.identity)
                pair.status(self.identity, prepared=True)
                pair.activate(self.identity, self.cap)
                pair.status(self.identity, prepared=False)
                pair.revoke(self.identity)
                self.assertRaises(Rejected, pair.status, self.identity, prepared=False)
            finally:
                pair.close()
            self.assertEqual(list(pathlib.Path(tmp).iterdir()), [key])
