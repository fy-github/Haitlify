"""Loopback-only gateway tests. No Docker daemon, provider or model is needed."""
import contextlib
import http.client
import json
from pathlib import Path
import secrets
import sys
import tempfile
import threading
import unittest
import uuid
from unittest.mock import patch

from test_protocol import grant

POOL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(POOL))
from worker_gateway import DeletionVerifier, Gateway, PATH, POOL as POOL_LABEL, PendingRecord, Rejected, Slot, validate_frame


class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.identity = grant()
        self.cap = self.identity.pop('capability')
        self.token = secrets.token_urlsafe()
        self.owner = secrets.token_hex()
        self.slot = secrets.token_hex()
        self.image = 'sha256:' + secrets.token_hex(32)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        key = root / 'provider-key'
        key.touch(mode=0o600)
        key.write_text(secrets.token_urlsafe())
        self.config = root / 'settings'
        self.config.touch(mode=0o600)
        self.settings = dict(ssh_host='local', slot=self.slot, image=self.image,
                             control_seconds=3, upstream_seconds=5, startup_seconds=5, lifetime_seconds=20,
                             model=secrets.token_hex(), provider_key_file=str(key))
        self.command = [sys.executable, '-B', str(POOL / 'flow_host.py'), '--config', str(self.config)]

    def start(self):
        server = Gateway(('127.0.0.1', 0), self.token, self.command, self.settings)
        self.addCleanup(server.server_close)
        self.server = server
        origin = 'http://%s:%s' % server.server_address
        self.config.write_text(json.dumps(dict(self.settings, provider_url=origin+'/v1/chat/completions',
                                               mcp_url=origin+'/mcp')))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)

    def call(self, op, code=200, headers=None, **extra):
        wire = dict(op=op, identity=self.identity, **extra)
        h = {'Content-Type': 'application/json', 'Authorization': 'Bearer '+self.token,
             'X-Worker-Owner': self.owner, 'X-Worker-Unit': self.slot, 'X-Worker-Image': self.image}
        h.update(headers or {})
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=self.settings['upstream_seconds'])
        try:
            conn.request('POST', PATH, json.dumps(wire), h)
            response = conn.getresponse()
            body = response.read()
            self.assertEqual(response.status, code)
            self.assertNotIn(self.cap.encode(), body)
            self.assertNotIn(self.token.encode(), body)
            if code == 200:
                wire.pop('capability', None)
                self.assertEqual(json.loads(body), dict(wire, ok=True))
        finally:
            conn.close()

    def test_real_host_two_edges_and_single_use_revoke(self):
        self.start()
        self.call('prepare')
        self.call('status', 403, {'X-Worker-Unit': secrets.token_hex()})
        self.call('status', 503, {'X-Worker-Owner': secrets.token_hex()})
        self.call('status')
        self.call('activate', capability=self.cap)
        self.call('activate', 503, capability=self.cap)
        self.call('revoke', epoch=secrets.token_hex())
        self.assertIsNone(self.server.slot.process)
        self.call('prepare', 503)

    def test_rejects_before_launch(self):
        self.start()
        with patch('worker_gateway.subprocess.Popen') as launch:
            self.call('prepare', 401, {'Authorization': 'Bearer '+secrets.token_urlsafe()})
            self.call('prepare', 403, {'X-Worker-Image': 'sha256:'+secrets.token_hex(32)})
            self.call('prepare', 400, capability=self.cap)
            self.call('generate', 503)
            for change in [dict(lease=True), dict(expiry=0), dict(policy=''), dict(extra=True)]:
                with self.assertRaises(Rejected):
                    validate_frame(dict(op='prepare', identity=dict(self.identity, **change)))
            launch.assert_not_called()

    def completed_slot(self):
        directory = Path(self.directory.name)
        image = json.dumps([dict(Id=self.image, Os='linux', Config={})])
        docker = patch('worker_gateway.DockerGuest.docker',
                       side_effect=lambda *args: image if args[:2] == ('image', 'inspect') else '')
        self.addCleanup(docker.stop)
        self.inventory = docker.start()
        verifier = DeletionVerifier(directory, self.settings)
        slot = Slot(self.command, self.settings['lifetime_seconds'], self.settings['control_seconds'], verifier)
        self.addCleanup(slot.close)
        self.epoch = secrets.token_hex()
        self.cid = secrets.token_hex(32)
        self.labels = dict({name: str(value) for name, value in self.identity.items()},
                           pool=POOL_LABEL, slot=self.slot, image=self.image, owner=secrets.token_hex(16))
        with contextlib.ExitStack() as resources:
            evidence = PendingRecord(directory, resources)
            evidence.publish(self.labels)
            evidence.complete(self.cid)
        slot.identity, slot.owner, slot.epoch = self.identity, self.owner, self.epoch
        slot.next_op = 'evidence'
        self.message = dict(op='evidence', identity=self.identity, epoch=self.epoch)
        return slot

    def test_only_an_exact_pair_and_two_fresh_inventories_rearm_the_slot(self):
        slot = self.completed_slot()
        with self.assertRaises(Rejected):
            slot.invoke(dict(self.message, op='verify'), self.owner)
        with self.assertRaises(Rejected):
            slot.invoke(dict(self.message, epoch=secrets.token_hex()), self.owner)
        with self.assertRaises(Rejected):
            slot.invoke(self.message, secrets.token_hex())
        first = slot.invoke(self.message, self.owner)
        self.assertEqual(first['evidence']['container'], self.cid)
        self.assertNotEqual(slot.next_op, 'prepare')
        before = self.inventory.call_count
        second = slot.invoke(dict(self.message, op='verify'), self.owner)
        self.assertGreater(self.inventory.call_count, before)
        self.assertEqual(first['evidence'], second['evidence'])
        self.assertEqual(slot.next_op, 'prepare')
        with self.assertRaises(Rejected):
            slot.invoke(dict(op='prepare', identity=self.identity), self.owner)
        with self.assertRaises(Rejected):
            slot.invoke(dict(self.message, op='verify'), self.owner)
        with self.assertRaises(Rejected):
            DeletionVerifier(Path(self.directory.name), self.settings)

    def restart(self):
        verifier = DeletionVerifier(Path(self.directory.name), self.settings, allow_history=True)
        slot = Slot(self.command, self.settings['lifetime_seconds'], self.settings['control_seconds'], verifier)
        self.addCleanup(slot.close)
        return slot

    def checkpoint(self):
        slot = self.completed_slot()
        slot.invoke(self.message, self.owner)
        proof = slot.invoke(dict(self.message, op='verify'), self.owner)['evidence']
        return dict(op='ready', nonce=str(uuid.uuid4()), previous=dict(
            unit=self.slot, image=self.image, lease=self.identity['lease'], owner=self.owner,
            epoch=self.epoch, digest=proof['digest'], container=self.cid))

    def test_restart_requires_durable_checkpoint_and_fresh_next_identity(self):
        self.start()
        message = self.checkpoint()
        slot = self.restart()
        candidate = dict(self.identity, generation=secrets.token_hex(), binding=secrets.token_hex(),
                         incarnation=secrets.token_hex(), lease=self.identity['lease'] + 1)
        prepare = dict(op='prepare', identity=candidate)
        new_owner = secrets.token_hex()
        with patch('worker_gateway.subprocess.Popen') as launch:
            with self.assertRaises(Rejected):
                slot.invoke(prepare, new_owner)
            ack = slot.ready(message, new_owner)
            self.assertEqual(ack, dict(op='ready', nonce=message['nonce'], ok=True, lease=self.identity['lease']))
            self.assertEqual(slot.identity, self.identity)
            for invalid in [self.identity, dict(candidate, lease=candidate['lease'] + 1),
                            dict(candidate, binding=self.identity['binding'])]:
                with self.assertRaises(Rejected):
                    slot.invoke(dict(prepare, identity=invalid), new_owner)
            with self.assertRaises(Rejected):
                slot.invoke(prepare, self.owner)
            launch.assert_not_called()
        slot.invoke(prepare, new_owner)
        slot.invoke(dict(op='revoke', identity=candidate, epoch=secrets.token_hex()), new_owner)
        with self.assertRaises(Rejected):
            slot.ready(message, new_owner)

    def test_restart_rejects_checkpoint_drift_incomplete_pairs_and_residue(self):
        message = self.checkpoint()
        with patch('worker_gateway.subprocess.Popen') as launch:
            for field in message['previous']:
                change = 0 if field == 'lease' else secrets.token_hex()
                with self.subTest(field=field), self.assertRaises(Rejected):
                    self.restart().ready(dict(message, previous=dict(message['previous'], **{field:change})), self.owner)
            original = self.inventory.side_effect
            self.inventory.side_effect = lambda *args: self.cid if args[0] == 'ps' else original(*args)
            with self.assertRaises(Rejected):
                self.restart().ready(message, self.owner)
            self.inventory.side_effect = original
            next(Path(self.directory.name).glob('worker-completed-*')).unlink()
            with self.assertRaises((OSError, Rejected)):
                self.restart().ready(message, self.owner)
            launch.assert_not_called()

    def test_wrong_or_missing_image_rejects_initial_readiness(self):
        initial = dict(unit=self.slot, image=self.image, lease=0, owner=None, epoch=None, digest=None, container=None)
        message = dict(op='ready', nonce=str(uuid.uuid4()), previous=initial)
        for image in [[], [dict(Id=secrets.token_hex(), Os='linux', Config={})],
                      [dict(Id=self.image, Os='linux', Config={'Volumes': {'/data': {}}})]]:
            with patch('worker_gateway.DockerGuest.docker', return_value=json.dumps(image)):
                with self.assertRaises(Rejected):
                    self.restart().ready(message, self.owner)

    def test_restart_cannot_ignore_uncommitted_local_history(self):
        message = self.checkpoint()
        initial = dict(message['previous'], lease=0, owner=None, epoch=None, digest=None, container=None)
        with self.assertRaises(Rejected):
            self.restart().ready(dict(message, previous=initial), self.owner)

    def test_late_docker_residue_prevents_reuse(self):
        for resource in ['network', 'volume', 'ps']:
            with self.subTest(resource=resource):
                slot = self.completed_slot()
                slot.invoke(self.message, self.owner)
                self.inventory.side_effect = lambda *args: self.cid if args[0] == resource else ''
                with self.assertRaises(Rejected):
                    slot.invoke(dict(self.message, op='verify'), self.owner)
                self.assertIsNone(slot.next_op)
                for name in slot.verifier.directory.glob('worker-*.json'):
                    name.unlink()

    def test_replaced_or_missing_evidence_cannot_rearm(self):
        slot = self.completed_slot()
        slot.invoke(self.message, self.owner)
        next(slot.verifier.directory.glob('worker-completed-*.json')).unlink()
        with self.assertRaises(OSError):
            slot.invoke(dict(self.message, op='verify'), self.owner)
        self.assertIsNone(slot.next_op)

    def test_only_configured_resource_identity_is_accepted(self):
        slot = self.completed_slot()
        slot.verifier.settings['image'] = 'sha256:' + secrets.token_hex(32)
        with self.assertRaises(Rejected):
            slot.invoke(self.message, self.owner)
        self.assertIsNone(slot.next_op)

    def test_malformed_child_never_acknowledged_or_reused(self):
        for mutation in ['reply.update(ok=1)', 'reply.update(extra=True)',
                         "reply['identity'].update(lease=True)", 'reply.update(ok=False)',
                         "reply.update(op='generate')", 'reply.update(capability="unexpected")']:
            with self.subTest(mutation=mutation):
                code = ('import json,sys\nreply=dict(json.loads(input()),ok=True)\n'
                        + mutation + '\nprint(json.dumps(reply),flush=True)\n')
                slot = Slot([sys.executable, '-c', code], self.settings['lifetime_seconds'],
                            self.settings['control_seconds'])
                with self.assertRaises(Rejected):
                    slot.invoke(dict(op='prepare', identity=self.identity), self.owner)
                self.assertIsNone(slot.process)
                with self.assertRaises(Rejected):
                    slot.invoke(dict(op='prepare', identity=self.identity), self.owner)

    def test_unclean_process_cannot_ack_revoke(self):
        for finish in ['sys.exit(1)', 'print("extra")']:
            code = """import json, sys
for line in sys.stdin:
    req=json.loads(line)
    print(json.dumps(dict(req,ok=True)),flush=True)
    if req['op']=='revoke': break
""" + finish
            slot = Slot([sys.executable, '-c', code], self.settings['lifetime_seconds'],
                        self.settings['control_seconds'])
            self.addCleanup(slot.close)
            slot.invoke(dict(op='prepare', identity=self.identity), self.owner)
            with self.assertRaises(Rejected):
                slot.invoke(dict(op='revoke', identity=self.identity, epoch=secrets.token_hex()), self.owner)
