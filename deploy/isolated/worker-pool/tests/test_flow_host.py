import contextlib
import json
import io
import os
import pathlib
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, call, patch
from test_protocol import grant
from worker_test_paths import scratch_root

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from flow_host import (DockerGuest, Host, EdgePair,
                       PendingRecord, Rejected, main, validate_terminal, worker_bundle)


def record_labels(identity=None, owner='a' * 32, slot='slot-a'):
    if identity is None:
        identity = grant()
    labels = {key: str(value) for key, value in identity.items() if key != 'capability'}
    labels.update(pool='haitlify-independent-v1', slot=slot,
                  image='sha256:' + 'c' * 64, owner=owner)
    return labels


def canonical(payload):
    return json.dumps(payload, sort_keys=True, separators=(',', ':')).encode('ascii')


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
        failure = Rejected('rm unavailable')
        guest.docker = Mock(side_effect=[failure, OSError('readback unavailable')])

        with self.assertRaises(Rejected) as raised:
            guest.destroy()

        self.assertIs(raised.exception, failure)
        self.assertEqual(guest.docker.call_args_list, [call('rm', '-f', cid),
                         call('ps', '-aq', '--no-trunc', '--filter', 'id=' + cid)])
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

    def test_failed_revoke_preserves_first_error_and_only_retries_local_cleanup(self):
        self.request('prepare')
        failure = Rejected('revoke refused')
        self.edges.revoke.side_effect = failure
        self.worker.destroy.side_effect = [OSError(), None]
        self.edges.close.side_effect = [TimeoutError(), None]
        with self.assertRaises(Rejected) as raised:
            self.request('revoke', epoch='epoch')
        self.assertIs(raised.exception, failure)
        self.assertNotEqual(self.host.state, 'closed')
        self.worker.destroy.assert_called_once_with()
        self.edges.close.assert_called_once_with()
        for op in ('status', 'generate', 'revoke'):
            self.assertRaises(Rejected, self.request, op, **({'epoch': 'epoch'} if op == 'revoke' else {}))
        self.host.close()
        self.edges.revoke.assert_called_once_with(self.identity)
        self.assertEqual(self.worker.destroy.call_count, 2)
        self.assertEqual(self.edges.close.call_count, 2)
        self.assertRaises(Rejected, self.request, 'revoke', epoch='epoch')

    def test_final_retry_cannot_mask_revoke_failure_or_emit_ack(self):
        failure = Rejected('revoke refused')
        self.edges.revoke.side_effect = failure
        self.edges.close.side_effect = OSError('pipe fault')
        cfg = dict(model='', mcp_url='', provider_url='', provider_key_file='',
                   upstream_seconds=1, lifetime_seconds=1)
        frames = [dict(op='prepare', identity=self.identity),
                  dict(op='revoke', identity=self.identity, epoch='epoch')]
        stdin = Mock(buffer=io.BytesIO(b''.join(json.dumps(f).encode() + b'\n' for f in frames)))
        with patch('sys.argv', ['host', '--config', 'fixture']), patch('flow_host.signal'), \
                patch('flow_host.read_config', return_value=cfg), patch('sys.stdin', stdin), \
                patch('flow_host.EdgePair', return_value=self.edges), \
                patch('flow_host.DockerGuest', return_value=self.worker), \
                patch('sys.stdout', new_callable=io.StringIO) as output:
            with self.assertRaises(Rejected) as raised:
                main()
        self.assertIs(raised.exception, failure)
        self.assertEqual(self.edges.close.call_count, 2)
        self.edges.revoke.assert_called_once_with(self.identity)
        self.assertEqual([json.loads(line)['op'] for line in output.getvalue().splitlines()], ['prepare'])

    def test_edge_cleanup_keeps_unresolved_child_and_attempts_every_sibling(self):
        for phase in ('stdin', 'kill', 'reap', 'stdout'):
            with self.subTest(phase=phase):
                pair = EdgePair('.', 'model', '', '', None, 1)
                first, second = Mock(), Mock()
                pair.children = {'mcp': first, 'provider': second}
                second.wait.return_value = 0
                first.poll.return_value = None
                first.wait.return_value = 0
                failure = OSError(phase)
                if phase in ('stdin', 'stdout'):
                    getattr(first, phase).close.side_effect = [failure, None]
                else:
                    first.wait.side_effect = [failure, TimeoutError(), 0]
                    if phase == 'kill':
                        first.kill.side_effect = PermissionError()
                with self.assertRaises(OSError) as raised:
                    pair.close()
                self.assertIs(raised.exception, failure)
                first.stdout.close.assert_called_once_with()
                second.stdin.close.assert_called_once_with()
                second.wait.assert_called_once_with(timeout=pair.timeout)
                second.stdout.close.assert_called_once_with()
                self.assertEqual(pair.children, {'mcp': first})
                if phase in ('kill', 'reap'):
                    first.kill.assert_called_once_with()
                    self.assertEqual(first.wait.call_count, 2)
                    for call in first.wait.call_args_list:
                        self.assertEqual(call.kwargs, {'timeout': pair.timeout})
                pair.close()
                self.assertFalse(pair.children)

    def test_real_edge_close_failure_does_not_strand_peer_or_allow_ack(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as tmp, socket.socket() as upstream:
            key = pathlib.Path(tmp) / 'test.key'
            key.touch(mode=0o600)
            key.write_text(self.cap)
            upstream.bind(('localhost', 0))
            origin = 'http://%s:%s' % upstream.getsockname()
            pair = EdgePair(tmp, 'test-model', origin+'/mcp', origin+'/v1/chat/completions', key, 5)
            self.host = Host(pair, self.worker)
            children = []
            try:
                self.request('prepare')
                self.request('activate', capability=self.cap)
                children = list(pair.children.values())
                self.assertEqual(len(children), 2)
                self.assertTrue(all(proc.poll() is None for proc in children))
                with patch.object(children[0].stdout, 'close', side_effect=OSError('pipe fault')):
                    with self.assertRaisesRegex(OSError, 'pipe fault'):
                        self.request('revoke', epoch='epoch')
                self.assertEqual(children[1].poll(), 0)
                self.assertTrue(children[1].stdin.closed and children[1].stdout.closed)
                self.assertNotEqual(self.host.state, 'closed')
                self.assertRaises(Rejected, self.request, 'revoke', epoch='epoch')
                self.host.close()
                self.assertFalse(pair.children)
                self.assertTrue(all(proc.stdin.closed and proc.stdout.closed for proc in children))
                self.assertEqual(list(pathlib.Path(tmp).iterdir()), [key])
            finally:
                for proc in children or list(pair.children.values()):
                    proc.stdin.close()
                    try:
                        proc.wait(timeout=pair.timeout)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=pair.timeout)
                    finally:
                        proc.stdout.close()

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


class DockerCleanupTests(unittest.TestCase):
    cid, foreign = 'a' * 64, 'b' * 64

    def test_local_host_uses_local_docker_without_ssh_alias(self):
        cfg = {
            'image': 'sha256:' + 'c' * 64, 'ssh_host': 'local', 'slot': 'slot-a',
            'control_seconds': 1, 'startup_seconds': 1, 'lifetime_seconds': 10,
            'upstream_seconds': 1, 'model': 'private-model', 'mcp_url': 'private-mcp',
            'provider_url': 'private-url', 'provider_key_file': '/private-key-path'}
        guest = DockerGuest(cfg)
        self.assertEqual(guest.command('image', 'inspect', cfg['image']), ['docker', 'image', 'inspect', cfg['image']])

    def setUp(self):
        self.identity = grant()
        self.cap = self.identity.pop('capability')
        self.cfg = dict(image='sha256:' + 'c' * 64, ssh_host='fixture.invalid', slot='slot-a',
                        control_seconds=1, startup_seconds=1, lifetime_seconds=10, upstream_seconds=1,
                        model='private-model', mcp_url='private-mcp', provider_url='private-url',
                        provider_key_file='/private-key-path')
        self.lost = subprocess.TimeoutExpired('create', 1)
        self.create_result = self.lost
        self.matches = self.rm = self.cid
        self.after = ''
        self.labels = {}
        self.on_create = self.on_readback = lambda: None
        self.change_inspect = lambda rows: rows
        docker = patch.object(DockerGuest, 'docker', side_effect=self.docker)
        self.cli = docker.start()
        self.addCleanup(docker.stop)
        no_start = patch('flow_host.subprocess.Popen', side_effect=AssertionError('unexpected start'))
        self.start = no_start.start()
        self.addCleanup(no_start.stop)

    def docker(self, *args):
        if args[:2] == ('image', 'inspect'):
            return json.dumps([dict(Id=self.cfg['image'], Os='linux', Config={})])
        if args[0] == 'create':
            self.labels = dict(args[i+1].split('=', 1) for i, arg in enumerate(args) if arg == '--label')
            self.on_create()
            result = self.create_result
        elif args[:2] == ('container', 'inspect'):
            row = dict(Id=args[2], Image=self.cfg['image'], Config=dict(Labels=self.labels,
                       User='10001:10001'), Mounts=[], State=dict(Status='created'),
                       HostConfig=dict(NetworkMode='none', ReadonlyRootfs=True, Privileged=False,
                       CapDrop=['ALL'], Tmpfs=['/home/worker', '/workspace', '/tmp'], LogConfig=dict(Type='none')))
            result = self.change_inspect([row])
            if isinstance(result, list):
                return json.dumps(result)
        elif args[0] == 'rm':
            result = self.rm
        elif args[0] == 'ps' and args[-1].startswith('label='):
            result = self.matches
        elif args[0] == 'ps' and args[-1].startswith('id='):
            self.on_readback()
            result = self.after
        else:
            self.fail('unexpected docker operation')
        if isinstance(result, Exception):
            raise result
        return result

    def ambiguous(self):
        self.cli.reset_mock()
        guest = DockerGuest(self.cfg)
        with self.assertRaises((subprocess.TimeoutExpired, Rejected)) as raised:
            guest.create(self.identity, '127.0.0.1')
        if self.create_result is self.lost:
            self.assertIs(raised.exception, self.lost)
        self.assertIsNone(guest.cid)
        return guest

    def test_lost_or_malformed_create_discovers_exact_owner_once(self):
        owners = set()
        for result in (self.lost, '', self.foreign + '\nwarning', self.foreign[:12]):
            with self.subTest(result=type(result).__name__):
                self.create_result = result
                guest = self.ambiguous()
                guest.destroy()
                guest.destroy()
                calls = self.cli.call_args_list
                self.assertEqual([c.args[0] for c in calls], ['image', 'create', 'ps', 'container', 'rm', 'ps'])
                owner = self.labels['owner']
                self.assertRegex(owner, r'^[a-f0-9]{32}$')
                self.assertNotIn(owner, owners)
                owners.add(owner)
                expected = {k: str(v) for k, v in self.identity.items()}
                self.assertEqual(self.labels, dict(expected, owner=owner, pool='haitlify-independent-v1',
                                                   slot=self.cfg['slot'], image=self.cfg['image']))
                self.assertEqual(calls[2:], [call('ps', '-aq', '--no-trunc', '--filter', 'label=owner=' + owner),
                    call('container', 'inspect', self.cid), call('rm', '-f', self.cid),
                    call('ps', '-aq', '--no-trunc', '--filter', 'id=' + self.cid)])
                self.assertIsNone(guest.cid)

    def test_unverified_discovery_never_removes_or_claims_success(self):
        for matches in ('', self.cid[:12], self.cid + '\n' + self.foreign, OSError()):
            with self.subTest(matches=matches):
                self.matches = matches
                guest = self.ambiguous()
                self.assertRaises((Rejected, OSError), guest.destroy)
                self.assertEqual([c.args[0] for c in self.cli.call_args_list], ['image', 'create', 'ps'])
                self.assertIsNone(guest.cid)

    def test_inspect_must_identify_one_matching_container_before_removal(self):
        changes = [lambda rows: [], lambda rows: rows * 2, lambda rows: OSError(),
                   lambda rows: [dict(rows[0], Id=self.foreign)], lambda rows: [dict(rows[0], Image='other')]]
        for key in (*self.identity, 'owner', 'slot', 'pool', 'image'):
            changes.append(lambda rows, key=key: [dict(rows[0], Config=dict(
                Labels=dict(self.labels, **{key: 'other'})))])
        for index, change in enumerate(changes):
            with self.subTest(change=index):
                self.change_inspect = change
                guest = self.ambiguous()
                self.assertRaises((Rejected, OSError), guest.destroy)
                self.assertEqual([c.args[0] for c in self.cli.call_args_list], ['image', 'create', 'ps', 'container'])
                self.assertIsNone(guest.cid)

    def test_plausible_foreign_receipt_is_not_ownership(self):
        self.create_result = self.foreign
        self.change_inspect = lambda rows: [dict(rows[0], Config=dict(Labels={}))]
        guest = DockerGuest(self.cfg)
        self.assertRaises(Rejected, guest.create, self.identity, '127.0.0.1')
        self.assertIsNone(guest.cid)
        self.change_inspect = lambda rows: rows
        guest.destroy()
        self.assertEqual([c for c in self.cli.call_args_list if c.args[0] == 'rm'], [call('rm', '-f', self.cid)])

    def test_verified_create_still_removes_when_later_inspect_fails(self):
        self.create_result = self.cid
        guest = DockerGuest(self.cfg)
        guest.create(self.identity, '127.0.0.1')
        self.assertEqual(guest.cid, self.cid)
        self.change_inspect = lambda rows: OSError('inspect fault')
        with self.assertRaisesRegex(OSError, 'inspect fault') as first:
            guest.destroy()
        self.assertEqual(self.cli.call_args_list[-2:], [call('rm', '-f', self.cid),
                         call('ps', '-aq', '--no-trunc', '--filter', 'id=' + self.cid)])
        self.assertIsNone(guest.cid)
        self.assertEqual(guest.deleted, self.cid)
        self.assertEqual(guest.cleanup, 'removed')
        calls = list(self.cli.call_args_list)
        with self.assertRaisesRegex(OSError, 'inspect fault') as second:
            guest.destroy()
        self.assertIs(second.exception, first.exception)
        self.assertEqual(self.cli.call_args_list, calls)

    def test_bad_rm_or_readback_keeps_confirmed_identity(self):
        for self.rm, self.after in [(OSError(), ''), (self.foreign, ''), (self.cid + '\n', ''),
                                    (self.cid, self.cid), (self.cid, '\n'), (self.cid, OSError())]:
            with self.subTest(rm=self.rm, after=self.after):
                guest = self.ambiguous()
                self.assertRaises((Rejected, OSError), guest.destroy)
                self.assertEqual(self.cli.call_args_list[-2:], [call('rm', '-f', self.cid),
                                 call('ps', '-aq', '--no-trunc', '--filter', 'id=' + self.cid)])
                self.assertEqual(guest.cid, self.cid)
                self.assertIsNone(guest.deleted)
                self.assertNotEqual(guest.cleanup, 'removed')

    def test_conflicting_inspection_is_not_an_unavailable_probe(self):
        self.create_result = self.cid
        guest = DockerGuest(self.cfg)
        guest.create(self.identity, '127.0.0.1')
        self.change_inspect = lambda rows: [dict(rows[0], Config=dict(Labels={}))]
        with self.assertRaises(Rejected):
            guest.destroy()
        self.assertEqual(guest.cid, self.cid)
        self.assertIsNone(guest.deleted)
        self.assertNotIn('rm', [c.args[0] for c in self.cli.call_args_list])
        calls = list(self.cli.call_args_list)
        with self.assertRaises(Rejected):
            guest.destroy()
        self.assertEqual(self.cli.call_args_list, calls)

    def run_main(self, config, error=subprocess.TimeoutExpired):
        # 走真实配置与主循环，只替换外部边界；失败后不能重放生成或撤销。
        self.cli.reset_mock()
        self.create_result = self.lost = subprocess.TimeoutExpired('create', 1)
        edges = Mock(loopback='127.0.0.1')
        frames = [dict(identity=self.identity, op=op) for op in ('prepare', 'activate', 'generate')]
        frames[1]['capability'] = self.cap
        stdin = Mock(buffer=io.BytesIO(b''.join(json.dumps(f).encode() + b'\n' for f in frames)))
        with patch('sys.argv', ['host', '--config', str(config)]), patch('flow_host.signal'), \
                patch('sys.stdin', stdin), patch('flow_host.EdgePair', return_value=edges), \
                patch('sys.stdout', new_callable=io.StringIO) as output:
            with self.assertRaises(error) as raised:
                main()
        self.assertEqual([json.loads(line)['op'] for line in output.getvalue().splitlines()], ['prepare', 'activate'])
        edges.activate.assert_called_once_with(self.identity, self.cap)
        edges.status.assert_called_once_with(self.identity, prepared=False)
        edges.revoke.assert_called_once_with(self.identity)
        edges.close.assert_called_once_with()
        self.start.assert_not_called()
        if error is subprocess.TimeoutExpired:
            self.assertIs(raised.exception, self.lost)
            self.assertEqual(sum(c.args[0] == 'create' for c in self.cli.call_args_list), 1)
        return raised.exception

    def config_path(self, directory):
        config = pathlib.Path(directory) / 'operator.json'
        config.touch(mode=0o600)
        config.write_text(json.dumps(self.cfg))
        return config

    def test_main_private_record_precedes_create_and_survives_uncertainty(self):
        for phase in ('confirmed', 'empty', 'inspect', 'rm', 'readback', 'still-present'):
            with self.subTest(phase=phase), tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
                config = self.config_path(directory)
                self.matches = '' if phase == 'empty' else self.cid
                self.change_inspect = lambda rows: OSError() if phase == 'inspect' else rows
                self.rm = OSError() if phase == 'rm' else self.cid
                self.after = {'readback': OSError(), 'still-present': self.cid}.get(phase, '')
                observations = []

                def snapshot():
                    rows = []
                    for entry in sorted(pathlib.Path(directory).iterdir(), key=lambda p: p.name):
                        if entry == config:
                            continue
                        info = entry.lstat()
                        rows.append((entry.name, stat.S_IMODE(info.st_mode),
                                     (info.st_dev, info.st_ino), entry.read_bytes()))
                    return rows

                def observe():
                    observations.append(snapshot())

                self.on_create = self.on_readback = observe
                error = self.run_main(config)
                observe()
                pending_name = 'worker-pending-' + self.labels['owner'] + '.json'
                completed_name = 'worker-completed-' + self.labels['owner'] + '.json'
                expected_pending = canonical(self.labels)
                self.assertEqual([row[0] for row in observations[0]], [pending_name])
                final = observations[-1]
                self.assertEqual([row[0] for row in final],
                                 [completed_name, pending_name]
                                 if phase == 'confirmed' else [pending_name])
                pending_ino = observations[0][0][2]
                pending_row = (pending_name, 0o600, pending_ino, expected_pending)
                self.assertEqual(observations[0], [pending_row])
                self.assertEqual(observations[1:-1], [] if phase in ('empty', 'inspect')
                                 else [[pending_row]])
                self.assertEqual(final[-1], pending_row)
                if phase == 'confirmed':
                    completed_row = final[0]
                    self.assertEqual(completed_row[1], 0o600)
                    self.assertNotEqual(completed_row[2], pending_ino)
                    expected_completed = dict(version=1, type='container-deletion-confirmed',
                                              labels=self.labels,
                                              pending=dict(dev=pending_ino[0], ino=pending_ino[1]),
                                              container_id=self.cid)
                    self.assertEqual(completed_row[3], canonical(expected_completed))
                    self.assertEqual(json.loads(completed_row[3]), expected_completed)
                    self.assertEqual(PendingRecord.review(directory, self.labels['owner']),
                                     expected_completed)
                    self.assertNotIn(b'capability', completed_row[3])
                    self.assertNotIn(b'private-key-path', completed_row[3])
                    self.assertNotIn(b'127.0.0.1', completed_row[3])
                self.assertEqual(error.__cause__ is None, phase == 'confirmed')
                self.assertEqual(json.loads(config.read_bytes()), self.cfg)

    def test_main_rejects_collision_and_failed_persistence_before_create(self):
        for phase in ('collision', 'symlink', 'fsync'):
            with self.subTest(phase=phase), tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
                config = self.config_path(directory)
                owner = 'd' * 32
                record = config.parent / ('worker-pending-' + owner + '.json')
                if phase == 'collision':
                    record.write_text('unrelated')
                elif phase == 'symlink':
                    record.symlink_to(config)
                with patch('flow_host.secrets.token_hex', return_value=owner), \
                        patch('flow_host.os.fsync', side_effect=OSError('sync failed') if phase == 'fsync' else None):
                    error = self.run_main(config, (OSError, subprocess.TimeoutExpired))
                self.assertEqual([c.args[0] for c in self.cli.call_args_list], ['image'])
                self.assertIsInstance(error, OSError)
                self.assertIsNone(error.__cause__, 'no cleanup before create was attempted')
                self.assertEqual(json.loads(config.read_bytes()), self.cfg)
                self.assertEqual([p.name for p in config.parent.iterdir() if p != config],
                                 [record.name])
                if phase == 'collision':
                    self.assertEqual(record.read_text(), 'unrelated')
                elif phase == 'symlink':
                    self.assertTrue(record.is_symlink())
                else:
                    self.assertFalse(record.is_symlink())
                    self.assertEqual(stat.S_IMODE(record.lstat().st_mode), 0o600)
                    self.assertEqual(record.read_bytes(),
                                     canonical(record_labels(self.identity, owner=owner)))

    def test_main_never_unlinks_a_replaced_or_overwritten_record(self):
        for phase in ('same-bytes-new-inode', 'overwrite', 'symlink'):
            with self.subTest(phase=phase), tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
                config = self.config_path(directory)
                def replace():
                    record = config.parent / ('worker-pending-' + self.labels['owner'] + '.json')
                    if not record.exists():
                        return
                    if phase == 'overwrite':
                        record.write_text('foreign')
                    elif phase == 'symlink':
                        record.unlink()
                        record.symlink_to(config)
                    else:
                        content = record.read_bytes()
                        record.unlink()
                        record.touch(mode=0o600)
                        record.write_bytes(content)
                self.on_readback = replace
                error = self.run_main(config)
                self.assertIsNotNone(error.__cause__)
                record = config.parent / ('worker-pending-' + self.labels['owner'] + '.json')
                self.assertTrue(record.exists())
                self.assertEqual(record.is_symlink(), phase == 'symlink')
                if phase == 'overwrite':
                    self.assertEqual(record.read_text(), 'foreign')
                elif phase == 'same-bytes-new-inode':
                    self.assertEqual(record.read_bytes(), canonical(self.labels))
                    self.assertEqual(stat.S_IMODE(record.lstat().st_mode), 0o600)
                self.assertEqual([p.name for p in config.parent.iterdir() if p != config],
                                 [record.name])
                self.assertEqual(json.loads(config.read_bytes()), self.cfg)

    def test_repeated_destroy_and_host_close_never_replay_failed_docker_commands(self):
        for failure in ('discovery', 'rm', 'readback'):
            with self.subTest(failure=failure):
                self.cli.reset_mock()
                self.matches = self.rm = self.cid
                self.after = ''
                self.create_result = self.lost
                self.change_inspect = lambda rows: rows
                if failure == 'discovery':
                    self.matches = OSError('ps discovery failed')
                    guest = self.ambiguous()
                else:
                    self.create_result = self.cid
                    guest = DockerGuest(self.cfg)
                    guest.create(self.identity, '127.0.0.1')
                    if failure == 'rm':
                        self.rm = OSError('rm failed')
                    else:
                        self.after = OSError('readback failed')
                with self.assertRaises(Exception) as first:
                    guest.destroy()
                after_first = list(self.cli.call_args_list)
                self.assertEqual([c.args[0] for c in after_first],
                                 ['image', 'create', 'ps'] if failure == 'discovery'
                                 else ['image', 'create', 'container', 'container', 'rm', 'ps'])
                with self.assertRaises(Exception) as second:
                    guest.destroy()
                self.assertIs(second.exception, first.exception)
                self.assertEqual(self.cli.call_args_list, after_first)
                self.assertIsNone(guest.deleted)
                self.assertNotEqual(guest.cleanup, 'removed')
                if failure != 'discovery':
                    self.assertEqual(guest.cid, self.cid)
                edges = Mock()
                host = Host(edges, guest)
                with self.assertRaises(Exception) as third:
                    host.close()
                self.assertIs(third.exception, first.exception)
                edges.close.assert_called_once_with()
                self.assertNotEqual(host.state, 'closed')
                self.assertEqual(self.cli.call_args_list, after_first)
                with self.assertRaises(Exception) as fourth:
                    host.close()
                self.assertIs(fourth.exception, first.exception)
                self.assertEqual(self.cli.call_args_list, after_first)
                self.assertEqual(edges.close.call_count, 2)

    def test_deletion_confirmation_precedes_completed_write_error_and_releases_cid(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory, \
                contextlib.ExitStack() as stack:
            record = PendingRecord(directory, stack)
            self.create_result = self.cid
            guest = DockerGuest(self.cfg, record)
            guest.create(self.identity, '127.0.0.1')
            pending = pathlib.Path(directory) / record.name
            completed = pathlib.Path(directory) / record.completed_name
            pending_before = pending.read_bytes()
            pending_info = pending.lstat()
            completed.write_text('foreign')
            completed.chmod(0o600)
            self.cli.reset_mock()
            with self.assertRaises(OSError) as first:
                guest.destroy()
            self.assertIsNone(guest.cid)
            self.assertEqual(guest.deleted, self.cid)
            self.assertEqual(guest.cleanup, 'removed')
            self.assertEqual([c.args[0] for c in self.cli.call_args_list],
                             ['container', 'rm', 'ps'])
            self.assertEqual(pending.read_bytes(), pending_before)
            self.assertEqual(pending.lstat().st_ino, pending_info.st_ino)
            self.assertEqual(completed.read_text(), 'foreign')
            calls = list(self.cli.call_args_list)
            with self.assertRaises(OSError) as second:
                guest.destroy()
            self.assertIs(second.exception, first.exception)
            self.assertEqual(self.cli.call_args_list, calls)
            edges = Mock()
            host = Host(edges, guest)
            host.handle(dict(op='prepare', identity=self.identity))
            with self.assertRaises(OSError) as third:
                host.handle(dict(op='revoke', identity=self.identity, epoch='epoch'))
            self.assertIs(third.exception, first.exception)
            edges.revoke.assert_called_once_with(self.identity)
            edges.close.assert_called_once_with()
            self.assertNotEqual(host.state, 'closed')
            self.assertEqual(self.cli.call_args_list, calls)
            with self.assertRaises(OSError):
                host.close()
            edges.revoke.assert_called_once_with(self.identity)
            self.assertEqual(self.cli.call_args_list, calls)
            self.assertEqual(completed.read_text(), 'foreign')
            self.assertEqual(pending.read_bytes(), pending_before)

    def test_confirmed_deletion_no_ack_when_revoke_fails_and_no_replay(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory, \
                contextlib.ExitStack() as stack:
            record = PendingRecord(directory, stack)
            self.create_result = self.cid
            guest = DockerGuest(self.cfg, record)
            guest.create(self.identity, '127.0.0.1')
            self.cli.reset_mock()
            edges = Mock()
            failure = Rejected('revoke refused')
            edges.revoke.side_effect = failure
            edges.close.side_effect = [OSError('edge close failed'), None]
            host = Host(edges, guest)
            host.handle(dict(op='prepare', identity=self.identity))
            with self.assertRaises(Rejected) as raised:
                host.handle(dict(op='revoke', identity=self.identity, epoch='epoch'))
            self.assertIs(raised.exception, failure)
            edges.revoke.assert_called_once_with(self.identity)
            edges.close.assert_called_once_with()
            calls = list(self.cli.call_args_list)
            self.assertEqual([c.args[0] for c in calls], ['container', 'rm', 'ps'])
            self.assertIsNone(guest.cid)
            self.assertEqual(guest.deleted, self.cid)
            pending = pathlib.Path(directory) / record.name
            completed = pathlib.Path(directory) / record.completed_name
            pending_info = pending.lstat()
            expected = dict(version=1, type='container-deletion-confirmed',
                            labels=self.labels,
                            pending=dict(dev=pending_info.st_dev, ino=pending_info.st_ino),
                            container_id=self.cid)
            self.assertEqual(completed.read_bytes(), canonical(expected))
            self.assertEqual(PendingRecord.review(directory, self.labels['owner']), expected)
            host.close()
            self.assertEqual(host.state, 'closed')
            edges.revoke.assert_called_once_with(self.identity)
            self.assertEqual(edges.close.call_count, 2)
            self.assertEqual(self.cli.call_args_list, calls)
            with self.assertRaises(Rejected):
                host.handle(dict(op='revoke', identity=self.identity, epoch='epoch'))
            edges.revoke.assert_called_once_with(self.identity)
            self.assertEqual(self.cli.call_args_list, calls)

    def test_confirmed_deletion_no_ack_when_pipe_close_fails_and_no_replay(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory, \
                contextlib.ExitStack() as stack:
            record = PendingRecord(directory, stack)
            self.create_result = self.cid
            guest = DockerGuest(self.cfg, record)
            guest.create(self.identity, '127.0.0.1')
            self.cli.reset_mock()
            guest.proc = Mock()
            guest.proc.poll.return_value = 0
            guest.proc.wait.return_value = 0
            guest.proc.stdin = Mock()
            guest.proc.stdin.close.side_effect = [OSError('pipe close failed'), None]
            guest.proc.stdout = Mock()
            guest.proc.stdout.close.side_effect = [OSError('stdout close failed'), None]
            edges = Mock()
            host = Host(edges, guest)
            host.handle(dict(op='prepare', identity=self.identity))
            with self.assertRaisesRegex(OSError, 'pipe close failed'):
                host.handle(dict(op='revoke', identity=self.identity, epoch='epoch'))
            edges.revoke.assert_called_once_with(self.identity)
            calls = list(self.cli.call_args_list)
            self.assertEqual([c.args[0] for c in calls], ['container', 'rm', 'ps'])
            self.assertIsNone(guest.cid)
            self.assertEqual(guest.deleted, self.cid)
            self.assertEqual(guest.proc.stdin.close.call_count, 1)
            self.assertEqual(guest.proc.stdout.close.call_count, 1)
            pending = pathlib.Path(directory) / record.name
            completed = pathlib.Path(directory) / record.completed_name
            self.assertTrue(pending.exists() and completed.exists())
            self.assertEqual(PendingRecord.review(directory, self.labels['owner'])['container_id'],
                             self.cid)
            host.close()
            self.assertEqual(host.state, 'closed')
            edges.revoke.assert_called_once_with(self.identity)
            self.assertEqual(self.cli.call_args_list, calls)
            self.assertEqual(guest.proc.stdin.close.call_count, 2)
            self.assertEqual(guest.proc.stdout.close.call_count, 2)
            with self.assertRaises(Rejected):
                host.handle(dict(op='revoke', identity=self.identity, epoch='epoch'))
            edges.revoke.assert_called_once_with(self.identity)
            self.assertEqual(self.cli.call_args_list, calls)

    def test_first_probe_error_is_preserved_when_completed_write_also_fails(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory, \
                contextlib.ExitStack() as stack:
            record = PendingRecord(directory, stack)
            self.create_result = self.cid
            guest = DockerGuest(self.cfg, record)
            guest.create(self.identity, '127.0.0.1')
            completed = pathlib.Path(directory) / record.completed_name
            completed.write_text('foreign')
            self.change_inspect = lambda rows: OSError('probe failed')
            self.cli.reset_mock()
            with self.assertRaisesRegex(OSError, 'probe failed') as raised:
                guest.destroy()
            self.assertIsNone(guest.cid)
            self.assertEqual(guest.deleted, self.cid)
            self.assertEqual([c.args[0] for c in self.cli.call_args_list],
                             ['container', 'rm', 'ps'])
            self.assertEqual(completed.read_text(), 'foreign')
            self.assertEqual(raised.exception.args, ('probe failed',))

    def test_main_revoke_ack_once_and_no_late_ack(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
            config = self.config_path(directory)
            frames = [dict(op='prepare', identity=self.identity),
                      dict(op='activate', identity=self.identity, capability=self.cap),
                      dict(op='revoke', identity=self.identity, epoch='epoch')]
            stdin = Mock(buffer=io.BytesIO(b''.join(json.dumps(f).encode() + b'\n' for f in frames)))
            edges = Mock(loopback='127.0.0.1')
            self.cli.reset_mock()
            with patch('sys.argv', ['host', '--config', str(config)]), patch('flow_host.signal'), \
                    patch('sys.stdin', stdin), patch('flow_host.EdgePair', return_value=edges), \
                    patch('sys.stdout', new_callable=io.StringIO) as output:
                main()
            replies = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertEqual([reply['op'] for reply in replies], ['prepare', 'activate', 'revoke'])
            self.assertEqual(replies[-1], dict(op='revoke', identity=self.identity,
                                               epoch='epoch', ok=True))
            edges.revoke.assert_called_once_with(self.identity)
            edges.close.assert_called_once_with()
            self.assertEqual(self.cli.call_args_list, [])
            self.start.assert_not_called()
            self.assertEqual([p.name for p in pathlib.Path(directory).iterdir()],
                             [config.name])

    def test_main_restart_does_not_consume_completed_history_or_call_docker(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory, \
                contextlib.ExitStack() as stack:
            config = self.config_path(directory)
            record = PendingRecord(directory, stack)
            record.publish(record_labels(self.identity))
            record.complete(self.cid)
            before = {p.name: p.read_bytes() for p in pathlib.Path(directory).iterdir()}
            edges = Mock(loopback='127.0.0.1')
            stdin = Mock(buffer=io.BytesIO(b''))
            self.cli.reset_mock()
            with patch('sys.argv', ['host', '--config', str(config)]), patch('flow_host.signal'), \
                    patch('sys.stdin', stdin), patch('flow_host.EdgePair', return_value=edges), \
                    patch('sys.stdout', new_callable=io.StringIO) as output:
                with self.assertRaises(Rejected):
                    main()
            self.assertEqual(self.cli.call_args_list, [])
            self.assertEqual(self.start.call_count, 0)
            self.assertEqual(output.getvalue(), '')
            after = {p.name: p.read_bytes() for p in pathlib.Path(directory).iterdir()}
            self.assertEqual(after, before)


class PendingRecordTests(unittest.TestCase):
    cid = 'e' * 64

    def setUp(self):
        self.labels = record_labels()

    def pair(self):
        tmp = tempfile.TemporaryDirectory(dir=scratch_root())
        self.addCleanup(tmp.cleanup)
        directory = pathlib.Path(tmp.name)
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        record = PendingRecord(directory, stack)
        record.publish(dict(self.labels))
        return directory, stack, record

    def snapshot(self, directory):
        result = {}
        for entry in sorted(pathlib.Path(directory).iterdir(), key=lambda p: p.name):
            info = entry.lstat()
            if stat.S_ISLNK(info.st_mode):
                body = os.readlink(entry)
            elif stat.S_ISREG(info.st_mode):
                body = entry.read_bytes()
            else:
                body = None
            result[entry.name] = (stat.S_IFMT(info.st_mode), stat.S_IMODE(info.st_mode),
                                  info.st_nlink, (info.st_dev, info.st_ino), body)
        return result

    def expected_completed(self, directory, record):
        pending = pathlib.Path(directory) / record.name
        info = pending.lstat()
        return dict(version=1, type='container-deletion-confirmed', labels=dict(self.labels),
                    pending=dict(dev=info.st_dev, ino=info.st_ino), container_id=self.cid)

    def test_completed_pair_preserves_pending_and_excludes_private_fields(self):
        directory, stack, record = self.pair()
        pending = directory / record.name
        completed = directory / record.completed_name
        pending_info = pending.lstat()
        pending_raw = pending.read_bytes()
        expected = self.expected_completed(directory, record)
        fds = set(os.listdir('/dev/fd'))
        record.complete(self.cid)
        after_fds = set(os.listdir('/dev/fd'))
        self.assertEqual(len(after_fds - fds), 1)
        after_pending = pending.lstat()
        self.assertEqual((after_pending.st_dev, after_pending.st_ino),
                         (pending_info.st_dev, pending_info.st_ino))
        self.assertEqual(stat.S_IMODE(after_pending.st_mode), 0o600)
        self.assertEqual(after_pending.st_nlink, 1)
        self.assertEqual(pending.read_bytes(), pending_raw)
        completed_info = completed.lstat()
        self.assertTrue(stat.S_ISREG(completed_info.st_mode))
        self.assertEqual(stat.S_IMODE(completed_info.st_mode), 0o600)
        self.assertEqual(completed_info.st_uid, os.geteuid())
        self.assertEqual(completed_info.st_nlink, 1)
        self.assertNotEqual((completed_info.st_dev, completed_info.st_ino),
                            (pending_info.st_dev, pending_info.st_ino))
        self.assertEqual(completed.read_bytes(), canonical(expected))
        self.assertEqual(json.loads(completed.read_bytes()), expected)
        for forbidden in (b'capability', b'private-key-path', b'127.0.0.1'):
            self.assertNotIn(forbidden, completed.read_bytes())
        before_review = self.snapshot(directory)
        fds = after_fds
        self.assertEqual(PendingRecord.review(directory, self.labels['owner']), expected)
        self.assertEqual(PendingRecord.review(directory), expected)
        self.assertEqual(set(os.listdir('/dev/fd')), fds)
        self.assertEqual(self.snapshot(directory), before_review)
        record.complete(self.cid)
        self.assertEqual(self.snapshot(directory), before_review)
        with self.assertRaises(Rejected):
            record.complete('f' * 64)
        self.assertEqual(self.snapshot(directory), before_review)

    def test_replacement_after_verify_is_rejected_without_touching_foreign_file(self):
        directory, stack, record = self.pair()
        pending = directory / record.name
        completed = directory / record.completed_name
        real_unlink = os.unlink
        real_open = os.open
        unlink_calls = []
        triggered = []

        def hooked_open(path, flags, *args, **kwargs):
            fd = real_open(path, flags, *args, **kwargs)
            if path == record.completed_name and not triggered:
                triggered.append(True)
                real_unlink(pending)
                pending.write_text('foreign')
                pending.chmod(0o600)
            return fd

        def forbidden_unlink(path, *args, **kwargs):
            unlink_calls.append((path, args, kwargs))
            raise AssertionError('program unlinked a record path')

        with patch('flow_host.os.open', side_effect=hooked_open), \
                patch('flow_host.os.unlink', side_effect=forbidden_unlink):
            with self.assertRaises(Rejected):
                record.complete(self.cid)
        self.assertEqual(triggered, [True])
        self.assertEqual(unlink_calls, [])
        foreign_info = pending.lstat()
        self.assertEqual(pending.read_text(), 'foreign')
        self.assertEqual(stat.S_IMODE(foreign_info.st_mode), 0o600)
        completed_before = self.snapshot(directory)
        with self.assertRaises(Rejected):
            record.complete(self.cid)
        self.assertEqual(self.snapshot(directory), completed_before)
        with self.assertRaises(Rejected):
            record.verify()
        self.assertEqual(pending.read_text(), 'foreign')
        self.assertEqual(pending.lstat().st_ino, foreign_info.st_ino)
        self.assertFalse(completed.is_symlink())

        directory2, stack2, record2 = self.pair()
        pending2 = directory2 / record2.name
        record2.verify()
        content = pending2.read_bytes()
        os.unlink(pending2)
        pending2.touch(mode=0o600)
        pending2.write_bytes(content)
        replacement = pending2.lstat()
        with self.assertRaises(Rejected):
            record2.complete(self.cid)
        self.assertEqual(pending2.read_bytes(), content)
        self.assertEqual(pending2.lstat().st_ino, replacement.st_ino)
        self.assertFalse((directory2 / record2.completed_name).exists())

    def test_parent_directory_rebind_is_rejected_before_and_during_completion(self):
        with tempfile.TemporaryDirectory(dir=scratch_root()) as root, \
                contextlib.ExitStack() as stack:
            root = pathlib.Path(root)
            directory = root / 'config'
            directory.mkdir(mode=0o700)
            record = PendingRecord(directory, stack)
            record.publish(dict(self.labels))
            pending = directory / record.name
            pending_raw = pending.read_bytes()
            pending_ino = pending.lstat().st_ino
            moved = root / 'moved'
            os.rename(directory, moved)
            directory.mkdir(mode=0o700)
            copy = directory / record.name
            copy.write_bytes(pending_raw)
            copy.chmod(0o600)
            copy_ino = copy.lstat().st_ino
            with self.assertRaises(Rejected):
                record.complete(self.cid)
            self.assertEqual((moved / record.name).read_bytes(), pending_raw)
            self.assertEqual((moved / record.name).lstat().st_ino, pending_ino)
            self.assertEqual(copy.read_bytes(), pending_raw)
            self.assertEqual(copy.lstat().st_ino, copy_ino)
            self.assertFalse((moved / record.completed_name).exists())
            self.assertFalse((directory / record.completed_name).exists())

        with tempfile.TemporaryDirectory(dir=scratch_root()) as root, \
                contextlib.ExitStack() as stack:
            root = pathlib.Path(root)
            directory = root / 'config'
            directory.mkdir(mode=0o700)
            record = PendingRecord(directory, stack)
            record.publish(dict(self.labels))
            pending = directory / record.name
            pending_raw = pending.read_bytes()
            pending_ino = pending.lstat().st_ino
            moved = root / 'moved'
            real_open = os.open
            triggered = []

            def hooked_open(path, flags, *args, **kwargs):
                fd = real_open(path, flags, *args, **kwargs)
                if path == record.completed_name and not triggered:
                    triggered.append(True)
                    os.rename(directory, moved)
                    directory.mkdir(mode=0o700)
                    copy = directory / record.name
                    copy.write_bytes(pending_raw)
                    copy.chmod(0o600)
                return fd

            with patch('flow_host.os.open', side_effect=hooked_open):
                with self.assertRaises(Rejected):
                    record.complete(self.cid)
            self.assertEqual(triggered, [True])
            self.assertEqual((moved / record.name).read_bytes(), pending_raw)
            self.assertEqual((moved / record.name).lstat().st_ino, pending_ino)
            self.assertTrue((moved / record.completed_name).exists())
            self.assertEqual((directory / record.name).read_bytes(), pending_raw)
            self.assertFalse((directory / record.completed_name).exists())

        directory, stack, record = self.pair()
        os.chmod(directory, 0o777)
        try:
            with self.assertRaises(Rejected):
                record.complete(self.cid)
            self.assertFalse((directory / record.completed_name).exists())
            self.assertTrue((directory / record.name).exists())
        finally:
            os.chmod(directory, 0o700)

    def test_completed_collision_objects_are_refused_and_unchanged(self):
        for kind in ('regular', 'same-bytes', 'symlink', 'hardlink', 'fifo', 'directory'):
            with self.subTest(kind=kind):
                directory, stack, record = self.pair()
                completed = directory / record.completed_name
                expected = self.expected_completed(directory, record)
                if kind == 'regular':
                    completed.write_text('unrelated')
                    completed.chmod(0o640)
                elif kind == 'same-bytes':
                    completed.write_bytes(canonical(expected))
                    completed.chmod(0o600)
                elif kind == 'hardlink':
                    other = directory / 'other'
                    other.write_text('foreign')
                    os.link(other, completed)
                elif kind == 'symlink':
                    completed.symlink_to(directory / record.name)
                elif kind == 'fifo':
                    os.mkfifo(completed, 0o600)
                else:
                    completed.mkdir(mode=0o700)
                before = self.snapshot(directory)
                with self.assertRaises((OSError, Rejected)):
                    record.complete(self.cid)
                self.assertEqual(self.snapshot(directory), before)
                with self.assertRaises(Exception):
                    record.complete(self.cid)
                self.assertEqual(self.snapshot(directory), before)
                pending = (directory / record.name).read_bytes()
                self.assertEqual(pending, canonical(self.labels))

    def test_completed_creation_and_write_faults_are_sealed_before_completion(self):
        real_open = os.open
        for kind in ('create-error', 'create-timeout', 'zero-write',
                     'partial-error', 'partial-timeout'):
            with self.subTest(kind=kind):
                directory, stack, record = self.pair()
                completed = directory / record.completed_name
                pending = directory / record.name
                pending_before = pending.read_bytes()
                pending_ino = pending.lstat().st_ino
                real_write = os.write
                writes = []
                if kind.startswith('create-'):
                    error = OSError('create failed') if kind == 'create-error' else TimeoutError('create timeout')

                    def open_fail(path, flags, *args, **kwargs):
                        if path == record.completed_name:
                            raise error
                        return real_open(path, flags, *args, **kwargs)

                    with patch('flow_host.os.open', side_effect=open_fail):
                        with self.assertRaises(type(error)) as first:
                            record.complete(self.cid)
                    self.assertIs(first.exception, error)
                    self.assertFalse(completed.exists())
                    with self.assertRaises(type(error)) as second:
                        record.complete(self.cid)
                    self.assertIs(second.exception, first.exception)
                    self.assertFalse(completed.exists())
                else:
                    def write_fault(fd, data):
                        writes.append(len(data))
                        if kind == 'zero-write':
                            return 0
                        real_write(fd, data[:2])
                        if kind == 'partial-error':
                            raise OSError('disk full')
                        raise TimeoutError('write timeout')

                    with patch('flow_host.os.write', side_effect=write_fault):
                        with self.assertRaises((OSError, TimeoutError, Rejected)) as first:
                            record.complete(self.cid)
                    self.assertEqual(len(writes), 1)
                    self.assertTrue(completed.exists())
                    size_after = completed.stat().st_size
                    expected_size = 0 if kind == 'zero-write' else 2
                    self.assertEqual(size_after, expected_size)
                    writes_after = len(writes)
                    with self.assertRaises(Exception) as second:
                        record.complete(self.cid)
                    self.assertIs(second.exception, first.exception)
                    self.assertEqual(len(writes), writes_after)
                    self.assertEqual(completed.stat().st_size, expected_size)
                self.assertEqual(pending.read_bytes(), pending_before)
                self.assertEqual(pending.lstat().st_ino, pending_ino)

        directory, stack, record = self.pair()
        completed = directory / record.completed_name
        real_write = os.write
        calls = []

        def short_write(fd, data):
            calls.append(len(data))
            if len(calls) == 1:
                return real_write(fd, data[:1])
            return real_write(fd, data)

        with patch('flow_host.os.write', side_effect=short_write):
            with self.assertRaises(Rejected) as first:
                record.complete(self.cid)
            with self.assertRaises(Rejected) as again:
                record.complete(self.cid)
        self.assertIs(again.exception, first.exception)
        self.assertEqual(len(calls), 1)
        self.assertEqual(completed.read_bytes(), canonical(self.expected_completed(directory, record))[:1])

    def test_directory_still_trusted_after_historical_read(self):
        import flow_host
        directory, _, record = self.pair()
        record.complete(self.cid)
        read = flow_host.read_bounded

        def change_mode(fd, length):
            data = read(fd, length)
            directory.chmod(0o777)
            return data

        try:
            with patch('flow_host.read_bounded', change_mode), self.assertRaises(Rejected):
                PendingRecord.review(directory, self.labels['owner'])
        finally:
            directory.chmod(0o700)

    def test_completed_fsync_faults_retry_only_resync_and_verify(self):
        for kind, fail_at in (('file', 1), ('parent', 2), ('timeout-file', 1)):
            with self.subTest(kind=kind):
                directory, stack, record = self.pair()
                completed = directory / record.completed_name
                pending = directory / record.name
                expected = self.expected_completed(directory, record)
                pending_info = pending.lstat()
                real_fsync = os.fsync
                real_write = os.write
                real_open = os.open
                fsync_calls = []
                write_calls = []
                create_opens = []
                failure = TimeoutError('fsync timeout') if kind.startswith('timeout') else OSError('fsync failed')

                def failing_fsync(fd):
                    fsync_calls.append(fd)
                    if len(fsync_calls) == fail_at:
                        raise failure
                    return real_fsync(fd)

                def spy_write(fd, data):
                    write_calls.append(len(data))
                    return real_write(fd, data)

                def spy_open(path, flags, *args, **kwargs):
                    if path == record.completed_name and flags & os.O_CREAT:
                        create_opens.append(path)
                    return real_open(path, flags, *args, **kwargs)

                with patch('flow_host.os.fsync', side_effect=failing_fsync), \
                        patch('flow_host.os.write', side_effect=spy_write), \
                        patch('flow_host.os.open', side_effect=spy_open):
                    with self.assertRaises(type(failure)) as first:
                        record.complete(self.cid)
                self.assertIs(first.exception, failure)
                self.assertEqual(len(create_opens), 1)
                first_writes = len(write_calls)
                completed_info = completed.lstat()
                with patch('flow_host.os.write', side_effect=spy_write), \
                        patch('flow_host.os.open', side_effect=spy_open):
                    record.complete(self.cid)
                self.assertEqual(len(write_calls), first_writes)
                self.assertEqual(len(create_opens), 1)
                self.assertEqual(completed.read_bytes(), canonical(expected))
                self.assertEqual(completed.lstat().st_ino, completed_info.st_ino)
                self.assertEqual(pending.read_bytes(), canonical(self.labels))
                self.assertEqual(pending.lstat().st_ino, pending_info.st_ino)

    def test_completed_reopen_read_and_final_check_faults(self):
        directory, stack, record = self.pair()
        completed = directory / record.completed_name
        expected = self.expected_completed(directory, record)
        real_write = os.write
        writes = []
        with patch.object(PendingRecord, '_reopen', side_effect=OSError('reopen failed')):
            with self.assertRaisesRegex(OSError, 'reopen failed'):
                with patch('flow_host.os.write', side_effect=lambda fd, data: (writes.append(len(data)), real_write(fd, data))[1]):
                    record.complete(self.cid)
        first_writes = len(writes)
        with patch('flow_host.os.write', side_effect=lambda fd, data: (writes.append(len(data)), real_write(fd, data))[1]):
            record.complete(self.cid)
        self.assertEqual(len(writes), first_writes)
        self.assertEqual(completed.read_bytes(), canonical(expected))

        directory2, stack2, record2 = self.pair()
        completed2 = directory2 / record2.completed_name
        import flow_host
        real_read = flow_host.read_bounded
        read_calls = []

        def failing_read(fd, length):
            read_calls.append(length)
            if len(read_calls) == 2:
                raise OSError('read failed')
            return real_read(fd, length)

        with patch('flow_host.read_bounded', side_effect=failing_read):
            with self.assertRaisesRegex(OSError, 'read failed'):
                record2.complete(self.cid)
        record2.complete(self.cid)
        self.assertEqual(completed2.read_bytes(),
                         canonical(self.expected_completed(directory2, record2)))

        directory3, stack3, record3 = self.pair()
        completed3 = directory3 / record3.completed_name
        real_fsync = os.fsync
        fsync_calls = []

        def tamper_on_parent_fsync(fd):
            fsync_calls.append(fd)
            result = real_fsync(fd)
            if len(fsync_calls) == 2:
                with open(completed3, 'ab') as handle:
                    handle.write(b'x')
            return result

        with patch('flow_host.os.fsync', side_effect=tamper_on_parent_fsync):
            with self.assertRaises(Rejected):
                record3.complete(self.cid)
        self.assertTrue(completed3.read_bytes().endswith(b'x'))
        with self.assertRaises(Rejected):
            record3.complete(self.cid)
        self.assertTrue(completed3.read_bytes().endswith(b'x'))

        directory4, stack4, record4 = self.pair()
        completed4 = directory4 / record4.completed_name
        real_read = flow_host.read_bounded
        replacement = []

        def swap_during_read(fd, length):
            raw = real_read(fd, length)
            if completed4.exists() and not replacement:
                original = completed4.read_bytes()
                os.unlink(completed4)
                completed4.write_bytes(original)
                completed4.chmod(0o600)
                replacement.append(completed4.lstat().st_ino)
            return raw

        expected4 = self.expected_completed(directory4, record4)
        with patch('flow_host.read_bounded', side_effect=swap_during_read):
            with self.assertRaises(Rejected):
                record4.complete(self.cid)
        self.assertEqual(completed4.read_bytes(), canonical(expected4))
        self.assertEqual(completed4.lstat().st_ino, replacement[0])

    def test_final_pair_rejects_readback_mutations_without_repair(self):
        for kind in ('pending-new-inode', 'completed-new-inode', 'tamper',
                     'truncate', 'append', 'permission', 'nlink', 'missing',
                     'symlink', 'fifo', 'swap'):
            with self.subTest(kind=kind):
                directory, stack, record = self.pair()
                record.complete(self.cid)
                pending = directory / record.name
                completed = directory / record.completed_name
                target = pending if kind == 'pending-new-inode' else completed
                if kind in ('pending-new-inode', 'completed-new-inode'):
                    raw = target.read_bytes()
                    os.unlink(target)
                    target.write_bytes(raw)
                    target.chmod(0o600)
                elif kind == 'tamper':
                    raw = bytearray(completed.read_bytes())
                    raw[0] = ord('[')
                    completed.write_bytes(bytes(raw))
                elif kind == 'truncate':
                    completed.write_bytes(completed.read_bytes()[:-3])
                elif kind == 'append':
                    completed.write_bytes(completed.read_bytes() + b'tail')
                elif kind == 'permission':
                    completed.chmod(0o644)
                elif kind == 'nlink':
                    os.link(completed, directory / 'completed-link')
                elif kind == 'missing':
                    os.unlink(pending)
                elif kind == 'symlink':
                    os.unlink(completed)
                    completed.symlink_to(pending)
                elif kind == 'fifo':
                    os.unlink(completed)
                    os.mkfifo(completed, 0o600)
                else:
                    temporary = directory / 'swap'
                    os.replace(pending, temporary)
                    os.replace(completed, pending)
                    os.replace(temporary, completed)
                before = self.snapshot(directory)
                def deadline(*_):
                    self.fail('record verification blocked')

                previous = signal.signal(signal.SIGALRM, deadline)
                try:
                    signal.alarm(2)
                    with self.assertRaises((OSError, Rejected)):
                        record.complete(self.cid)
                finally:
                    signal.alarm(0)
                    signal.signal(signal.SIGALRM, previous)
                self.assertEqual(self.snapshot(directory), before)

    def test_review_is_strict_read_only_and_never_touches_docker(self):
        base_tmp = tempfile.TemporaryDirectory(dir=scratch_root())
        self.addCleanup(base_tmp.cleanup)
        base = pathlib.Path(base_tmp.name)
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        record = PendingRecord(base, stack)
        record.publish(dict(self.labels))
        record.complete(self.cid)
        pending_raw = (base / record.name).read_bytes()
        completed_raw = (base / record.completed_name).read_bytes()
        expected = self.expected_completed(base, record)

        def make_variant(mutate):
            tmp = tempfile.TemporaryDirectory(dir=scratch_root())
            self.addCleanup(tmp.cleanup)
            directory = pathlib.Path(tmp.name)
            pending = directory / record.name
            completed = directory / record.completed_name
            pending.write_bytes(pending_raw)
            pending.chmod(0o600)
            info = pending.lstat()
            payload = json.loads(completed_raw)
            payload['pending'] = dict(dev=info.st_dev, ino=info.st_ino)
            raw = canonical(payload)
            pending_bytes = pending_raw
            completed_bytes = raw
            if mutate is not None:
                pending_bytes, completed_bytes, payload = mutate(
                    payload, raw, pending_bytes, completed_bytes)
            pending.write_bytes(pending_bytes)
            pending.chmod(0o600)
            completed.write_bytes(completed_bytes)
            completed.chmod(0o600)
            return directory, pending, completed, payload

        with patch.object(DockerGuest, 'docker', side_effect=AssertionError('docker call')) as docker, \
                patch('flow_host.subprocess.run', side_effect=AssertionError('subprocess call')):
            self.assertEqual(PendingRecord.review(base), expected)
            self.assertEqual(PendingRecord.review(base, self.labels['owner']), expected)
            self.assertEqual(docker.call_count, 0)
            self.assertNotIn('ok', PendingRecord.review(base))

            invalid = []
            directory, pending, completed, _ = make_variant(None)
            os.unlink(pending)
            invalid.append(('orphan-completed', directory))
            directory, pending, completed, _ = make_variant(None)
            os.unlink(completed)
            invalid.append(('unpaired-pending', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, canonical(dict(p, pending=dict(
                    dev=p['pending']['dev'] + 1, ino=p['pending']['ino']))),
                    dict(p, pending=dict(dev=p['pending']['dev'] + 1, ino=p['pending']['ino']))))
            invalid.append(('wrong-devino', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, canonical(dict(p, type='other')),
                                        dict(p, type='other')))
            invalid.append(('wrong-type', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, canonical(dict(p, version=2)),
                                        dict(p, version=2)))
            invalid.append(('wrong-version', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, canonical(dict(p, extra='x')),
                                        dict(p, extra='x')))
            invalid.append(('extra-field', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, canonical({k: v for k, v in p.items() if k != 'type'}),
                                        {k: v for k, v in p.items() if k != 'type'}))
            invalid.append(('missing-field', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, canonical(dict(p, labels={
                    k: v for k, v in p['labels'].items() if k != 'binding'})),
                    dict(p, labels={k: v for k, v in p['labels'].items() if k != 'binding'})))
            invalid.append(('missing-label-field', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, cb[:len(cb) // 2], p))
            invalid.append(('half-written', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, cb + b'tail', p))
            invalid.append(('trailing', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (pb, json.dumps(p, indent=2, sort_keys=True).encode(), p))
            invalid.append(('non-canonical', directory))
            directory, pending, completed, _ = make_variant(
                lambda p, raw, pb, cb: (canonical(dict(json.loads(pb), owner='b' * 32)),
                                        cb, p))
            invalid.append(('wrong-owner', directory))
            directory, pending, completed, _ = make_variant(None)
            completed.chmod(0o644)
            invalid.append(('wrong-mode', directory))
            directory, pending, completed, _ = make_variant(None)
            os.link(completed, directory / 'extra-link')
            invalid.append(('wrong-nlink', directory))
            for name, directory in invalid:
                with self.subTest(name=name):
                    before = self.snapshot(directory)
                    with self.assertRaises((OSError, Rejected)):
                        PendingRecord.review(directory)
                    self.assertEqual(self.snapshot(directory), before)
            directory, pending, completed, _ = make_variant(None)
            with self.assertRaises((OSError, Rejected)):
                PendingRecord.review(directory, 'b' * 32)
            self.assertEqual(docker.call_count, 0)
