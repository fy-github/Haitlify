import copy
import pathlib
import sys
import time
import unittest
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))


def grant():
    return dict(protocol='haitlify.worker.configure.v1', binding='binding-a', generation='generation-a',
                lease=1, incarnation='abc123', policy='mcp-three-v1', expiry=int(time.time()) + 60,
                capability='TEST-CAPABILITY-NOT-A-REAL-TOKEN')


class ProtocolTests(unittest.TestCase):
    def test_prepare_cannot_forward_until_matching_one_time_activation(self):
        from protocol import Lease, Rejected
        config = grant()
        public = {key: value for key, value in config.items() if key != 'capability'}
        lease = Lease()
        self.assertEqual(lease.prepare(public), public)
        self.assertEqual(lease.status(), dict(public, ready=False, revoked=False, spent=False))
        with self.assertRaises(Rejected): lease.active()
        with self.assertRaises(Rejected): lease.prepare(public)
        with self.assertRaises(Rejected): lease.activate(dict(public, binding='other'), config['capability'])
        self.assertEqual(lease.status(), dict(public, ready=False, revoked=False, spent=False))
        self.assertEqual(lease.activate(public, config['capability']), public)
        self.assertEqual(lease.active()['capability'], config['capability'])
        with self.assertRaises(Rejected): lease.activate(public, config['capability'])
        lease.revoke(public)
        with self.assertRaises(Rejected): lease.activate(public, config['capability'])
        self.assertEqual(lease.status(), dict(public, ready=False, revoked=True, spent=True))

    def test_prepared_lease_can_be_revoked_without_activation_or_reuse(self):
        from protocol import Lease, Rejected
        config = grant()
        public = {key: value for key, value in config.items() if key != 'capability'}
        lease = Lease()
        lease.prepare(public)
        with self.assertRaises(Rejected): lease.configure(config)
        with self.assertRaises(Rejected): lease.revoke(dict(public, lease=2))
        self.assertEqual(lease.status(), dict(public, ready=False, revoked=False, spent=False))
        lease.revoke(public)
        self.assertEqual(lease.status(), dict(public, ready=False, revoked=True, spent=True))
        with self.assertRaises(Rejected): lease.activate(public, config['capability'])
        with self.assertRaises(Rejected): lease.prepare(public)

    def test_closed_config_and_fencing(self):
        root = pathlib.Path(__file__).resolve().parents[1]
        self.assertTrue((root / 'protocol.py').exists(), 'configure protocol missing')
        from protocol import Lease, Rejected
        lease = Lease()
        with self.assertRaises(Rejected): lease.active()
        original = grant()
        public = lease.configure(original)
        self.assertNotIn('capability', public)
        self.assertEqual(public['binding'], original['binding'])
        for key, value in [('lease', True), ('expiry', 0), ('policy', 'typo'), ('extra', 'x')]:
            bad = grant(); bad[key] = value
            with self.subTest(key=key), self.assertRaises(Rejected): Lease().configure(bad)
        with self.assertRaises(Rejected): lease.configure(grant())
        with self.assertRaises(Rejected): lease.revoke(dict(public, incarnation='stale'))
        lease.revoke(public)
        with self.assertRaises(Rejected): lease.active()
        with self.assertRaises(Rejected): lease.configure(grant())

if __name__ == '__main__': unittest.main()
