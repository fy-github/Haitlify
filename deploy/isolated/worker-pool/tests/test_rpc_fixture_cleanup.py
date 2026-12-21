"""Regression tests for RPC fixture publication cleanup."""
import importlib.util
import os
import pathlib
import select
import socket
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from worker_test_paths import scratch_root
import unittest
from unittest.mock import Mock, patch


POOL = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(POOL))
FIXTURE = POOL / 'tests' / 'rpc_agent_fixture.py'


def load_fixture():
    spec = importlib.util.spec_from_file_location('rpc_agent_fixture_cleanup_target', FIXTURE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class RpcFixtureCleanupTests(unittest.TestCase):
    def test_rescue_waits_for_real_interrupt_outcome(self):
        import worker
        fixture = load_fixture()
        for denied in (True, False):
            with self.subTest(denied=denied), tempfile.TemporaryDirectory(
                    prefix='sig-', dir=scratch_root()) as directory:
                path = pathlib.Path(directory) / 'supervisor-rescue.sock'
                entered, queued, release = (threading.Event() for _ in range(3))
                failure = PermissionError('signal refused')

                class ObservedLock:
                    def __enter__(self):
                        if not lock.acquire(blocking=False):
                            queued.set()  # 救援已尝试获取同一把锁，而非只发出了请求。
                            if not lock.acquire(timeout=5):
                                raise AssertionError('stop lock stalled')

                    def __exit__(self, *_):
                        lock.release()

                def signal_boundary(*_):
                    entered.set()
                    if not release.wait(5):
                        raise AssertionError('signal barrier stalled')
                    if denied:
                        raise failure
                    proc.stdin.close()  # 正控也只使用本轮持有的管道，不发送真实信号。

                with patch.dict(os.environ, RPC_RESCUE_SOCKET=str(path), RPC_TEST_DIR=directory,
                                RPC_FACTORY_MODE='normal', PYTHONDONTWRITEBYTECODE='1'), \
                        patch.object(fixture, '_REAL_CHILD', worker.Child), \
                        patch.object(worker.os, 'killpg', side_effect=signal_boundary) as killpg, \
                        socket.socket(socket.AF_UNIX) as client, ThreadPoolExecutor(1) as executor:
                    child = fixture.RescueChild('rpc_agent_fixture:factory')
                    proc = child.proc
                    try:
                        self.assertTrue(select.select([proc.stdout], [], [], 5)[0])
                        self.assertEqual(proc.stdout.readline(), b'{"ready": true}\n')
                        lock = child._stop_lock
                        child._stop_lock = ObservedLock()
                        client.settimeout(5)
                        client.connect(str(path))
                        with patch.object(child._child, 'interrupt', wraps=child._child.interrupt) as stop:
                            normal = executor.submit(child.interrupt)
                            self.assertTrue(entered.wait(5))
                            self.assertTrue(child._child.stopped)
                            client.sendall(b'kill-owned')
                            self.assertTrue(queued.wait(5))
                            self.assertFalse(normal.done())
                            release.set()
                            self.assertIs(normal.exception(timeout=5), failure if denied else None)
                            reply = client.recv(32)
                            self.assertEqual((reply, proc.poll(), proc.stdin.closed, proc.stdout.closed),
                                             (b'failed', None, False, False) if denied else
                                             (b'cleaned', 0, True, True))
                            if denied:
                                self.assertRaises(RuntimeError, child.interrupt)
                            else:
                                child.interrupt()
                            stop.assert_called_once_with()
                            killpg.assert_called_once()
                    finally:
                        release.set()
                        proc.stdin.close()
                        try:
                            proc.wait(timeout=5)
                        finally:
                            proc.stdout.close()

    def test_rescue_refuses_false_success_without_exit_and_both_closed_pipes(self):
        fixture = load_fixture()
        for missing in ('exit', 'stdin', 'stdout'):
            with self.subTest(missing=missing), tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
                path = pathlib.Path(directory) / 'rescue.sock'
                inner = Mock(stopped=False)
                inner.proc.poll.return_value = None if missing == 'exit' else 0
                inner.proc.stdin.closed = missing != 'stdin'
                inner.proc.stdout.closed = missing != 'stdout'
                with patch.dict(os.environ, RPC_RESCUE_SOCKET=str(path)), \
                        patch.object(fixture, '_REAL_CHILD', return_value=inner):
                    child = fixture.RescueChild('fixture')
                    self.assertEqual(fixture._private_command(directory, path.name, 'kill-owned'), 'failed')
                    self.assertRaises(RuntimeError, child.interrupt)
                    inner.interrupt.assert_called_once_with()

    def test_rescue_bind_failure_never_spawns_or_removes_foreign_path(self):
        fixture = load_fixture()
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
            path = pathlib.Path(directory) / 'rescue.sock'
            path.touch()
            with patch.dict(os.environ, RPC_RESCUE_SOCKET=str(path)), \
                    patch.object(fixture, '_REAL_CHILD') as child:
                with self.assertRaises(OSError):
                    fixture.RescueChild('fixture')
                child.assert_not_called()
            self.assertTrue(path.is_file())

    def test_rescue_constructor_rolls_back_listener_and_only_owned_child(self):
        fixture = load_fixture()
        for phase in ('spawn', 'thread'):
            with self.subTest(phase=phase), tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
                path = pathlib.Path(directory) / 'rescue.sock'
                failure = RuntimeError(phase)
                with patch.dict(os.environ, RPC_RESCUE_SOCKET=str(path)), \
                        patch.object(fixture, '_REAL_CHILD') as child, \
                        patch.object(fixture.threading.Thread, 'start', side_effect=failure):
                    child.return_value.stopped = False
                    if phase == 'spawn':
                        child.side_effect = failure
                    with self.assertRaises(RuntimeError) as raised:
                        fixture.RescueChild('fixture')
                    self.assertIs(raised.exception, failure)
                    self.assertFalse(path.exists())
                    self.assertEqual(child.return_value.interrupt.call_count, int(phase == 'thread'))

    def test_fdopen_failure_closes_raw_fd_and_removes_private_temp(self):
        fixture = load_fixture()
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
            target = pathlib.Path(directory) / 'pids'
            real_mkstemp = fixture.tempfile.mkstemp
            opened_fds = []

            def mkstemp(*args, **kwargs):
                fd, name = real_mkstemp(*args, **kwargs)
                opened_fds.append((fd, pathlib.Path(name)))
                return fd, name

            with patch.object(fixture.tempfile, 'mkstemp', side_effect=mkstemp), \
                    patch.object(fixture.os, 'fdopen', side_effect=OSError('fdopen failed')):
                with self.assertRaisesRegex(OSError, 'fdopen failed'):
                    fixture.publish_pid_file(target, '[333,444]')

            self.assertEqual(list(pathlib.Path(directory).iterdir()), [])
            self.assertEqual(len(opened_fds), 1)
            with self.assertRaises(OSError):
                os.fstat(opened_fds[0][0])

    def test_fdopen_failure_preserves_existing_target(self):
        fixture = load_fixture()
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
            target = pathlib.Path(directory) / 'pids'
            target.write_text('[111,222]')
            with patch.object(fixture.os, 'fdopen', side_effect=OSError('fdopen failed')):
                with self.assertRaisesRegex(OSError, 'fdopen failed'):
                    fixture.publish_pid_file(target, '[333,444]')
            self.assertEqual(target.read_text(), '[111,222]')
            self.assertEqual(list(pathlib.Path(directory).iterdir()), [target])

    def test_cleanup_failure_is_chained_without_masking_publish_failure(self):
        fixture = load_fixture()
        with tempfile.TemporaryDirectory(dir=scratch_root()) as directory:
            target = pathlib.Path(directory) / 'pids'
            real_unlink = pathlib.Path.unlink
            temporary = []

            def unlink(path, *args, **kwargs):
                if path != target:
                    temporary.append(path)
                    real_unlink(path, *args, **kwargs)
                    raise RuntimeError('cleanup failed')
                return real_unlink(path, *args, **kwargs)

            with patch.object(fixture.os, 'fsync', side_effect=OSError('publish failed')), \
                    patch.object(fixture.pathlib.Path, 'unlink', unlink):
                with self.assertRaisesRegex(OSError, 'publish failed') as raised:
                    fixture.publish_pid_file(target, '[333,444]')

            self.assertIsInstance(raised.exception.__cause__, RuntimeError)
            self.assertEqual(str(raised.exception.__cause__), 'cleanup failed')
            self.assertFalse(target.exists())
            self.assertEqual(len(temporary), 1)
            self.assertFalse(temporary[0].exists())


if __name__ == '__main__':
    unittest.main()
