package com.haitlify.aitest.platform.assistant.execution;

import com.haitlify.aitest.platform.assistant.execution.ExecutionBindingService.Binding;
import com.haitlify.aitest.platform.assistant.execution.ExecutionBindingService.RawToken;
import com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.CleanupReadback;
import com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.Lease;
import com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.PairReadback;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.Outcome.*;
import static org.junit.jupiter.api.Assertions.*;

class StdioGenerationWorkerGatewayTest {
    @TempDir Path dir;
    private final long expiry = Instant.now().getEpochSecond() + 120;
    private final Lease lease = new Lease(new Binding("b-1", "g-2", "unit", 3, "sha256:" + "a".repeat(64),
        "mcp-three-v1", Instant.ofEpochSecond(expiry, 987654321)), "host", "inc-4");
    private final String secret = UUID.randomUUID().toString();

    private RawToken token() throws Exception {
        var constructor = RawToken.class.getDeclaredConstructor(String.class);
        constructor.setAccessible(true);
        return constructor.newInstance(secret);
    }

    // Only the digest of a random test token is put in the executable. Never record wire data.
    private String wrapper(String fault) throws Exception {
        var script = dir.resolve("worker stub");
        Files.writeString(script, """
            #!/usr/bin/python3
            import hashlib, json, os, pathlib, sys, time
            root = pathlib.Path(__file__).parent
            (root/'pid').write_text(str(os.getpid()))
            assert os.path.samestat(os.fstat(2), os.stat(os.devnull))
            assert len(sys.argv) == 1 and not {'HOME','PATH','JAVA_HOME','USER'} & os.environ.keys()
            identity = dict(protocol='haitlify.worker.configure.v1', policy='mcp-three-v1',
                            binding='b-1', generation='g-2', lease=3, incarnation='inc-4', expiry=%d)
            for line in sys.stdin:
                req = json.loads(line)
                op = req['op']
                expected = dict(op=op, identity=identity)
                assert type(req['identity']['lease']) is int and type(req['identity']['expiry']) is int
                if op == 'activate':
                    assert hashlib.sha256(req.pop('capability').encode()).hexdigest() == '%s'
                if op == 'revoke': expected['epoch'] = 'epoch-5'
                assert req == expected
                with (root/'ops').open('a') as out: print(op, file=out)
                reply = dict(expected, ok=True)
                %s
                print(json.dumps(reply), flush=True)
                if op == 'revoke': break
            """.formatted(expiry, HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(secret.getBytes(java.nio.charset.StandardCharsets.UTF_8))), fault));
        assertTrue(script.toFile().setExecutable(true, true));
        return script.toString();
    }

    @Test void exactPrivateExchangeOnceAndCleanRevoke() throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("pass"), 5000)) {
            var pair = new PairReadback(lease, SUCCESS, SUCCESS);
            assertEquals(pair, gateway.configure(lease));
            assertEquals(pair, gateway.readback(lease));
            var token = token();
            assertEquals(SUCCESS, gateway.acceptGrant(lease, token));
            assertThrows(IllegalStateException.class, token::reveal);
            assertTrue(gateway.generate(lease));
            assertFalse(gateway.generate(lease));
            assertEquals(new CleanupReadback(lease, "epoch-5", SUCCESS, SUCCESS), gateway.revoke(lease, "epoch-5"));
            assertEquals(UNKNOWN, gateway.configure(lease).modelProxy());
            assertEquals("prepare\nstatus\nactivate\ngenerate\nrevoke\n", Files.readString(dir.resolve("ops")));
        }
    }

    @Test void beanIsOptInAndRejectsUnsafeConfiguration() throws Exception {
        var runner = new org.springframework.boot.test.context.runner.ApplicationContextRunner()
            .withUserConfiguration(StdioGenerationWorkerGateway.class);
        runner.run(context -> assertTrue(context.getBeansOfType(GenerationWorkerGateway.class).isEmpty()));
        String command = wrapper("pass");
        runner.withPropertyValues("haitlify.assistant.worker.enabled=true",
                "haitlify.assistant.worker.command=" + command)
            .run(context -> assertNotNull(context.getBean(GenerationWorkerGateway.class)));
        for (String bad : new String[]{"", "worker", dir.toString(), command + " --arg", dir.resolve("none").toString()}) {
            assertThrows(IllegalArgumentException.class, () -> new StdioGenerationWorkerGateway(bad, 1000));
        }
        assertThrows(IllegalArgumentException.class, () -> new StdioGenerationWorkerGateway(command, 0));
        assertThrows(IllegalArgumentException.class, () -> new StdioGenerationWorkerGateway(command, Long.MAX_VALUE));
    }

    @Test void fullLeaseAndOrderingFenceEvenFieldsNotOnWire() throws Exception {
        var other = new Lease(lease.binding(), "different-owner", lease.incarnation());
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("pass"), 5000)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            assertEquals(UNKNOWN, gateway.configure(other).modelProxy());
            assertEquals(UNKNOWN, gateway.readback(other).toolProxy());
            var token = token();
            assertEquals(UNKNOWN, gateway.acceptGrant(lease, token));
            assertEquals(SUCCESS, gateway.readback(lease).toolProxy());
            assertEquals(UNKNOWN, gateway.acceptGrant(other, token));
            assertEquals(SUCCESS, gateway.acceptGrant(lease, token));
            assertFalse(gateway.generate(other));
            assertEquals(UNKNOWN, gateway.revoke(other, "epoch-5").modelProxyRevoked());
            assertEquals(SUCCESS, gateway.revoke(lease, "epoch-5").toolProxyRevoked());
            assertEquals("prepare\nstatus\nactivate\nrevoke\n", Files.readString(dir.resolve("ops")));
        }
    }

    @Test void invalidIdentityNeverStartsAProcess() throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("pass"), 5000)) {
            for (var bad : new Lease[]{new Lease(lease.binding(), "host", "bad_id"),
                    new Lease(new Binding("b-1", "g-2", "unit", 3, "digest", "other", Instant.ofEpochSecond(expiry)), "h", "inc-4"),
                    new Lease(new Binding("b-1", "g-2", "unit", 3, "digest", "mcp-three-v1", Instant.EPOCH), "h", "inc-4")}) {
                assertEquals(UNKNOWN, gateway.configure(bad).modelProxy());
            }
            assertFalse(Files.exists(dir.resolve("pid")));
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"reply.update(ok=False)", "reply.update(ok=1)", "reply.update(extra=True)",
        "reply.update(op='activate')", "identity.update(lease=3.0)", "identity.update(lease='3')",
        "identity.update(expiry=1)", "identity.update(incarnation='x')", "identity.update(extra=0)",
        "print('{\"ok\":true,'+json.dumps(reply)[1:], flush=True); continue",
        "print(json.dumps(reply)+' {}', flush=True); continue",
        "print(' '*8192+json.dumps(reply), flush=True); continue",
        "print(json.dumps(reply), end='', flush=True); break"})
    void rejectsInexactOrUnframedPrepare(String fault) throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper(fault), 5000)) {
            assertEquals(new PairReadback(lease, UNKNOWN, UNKNOWN), gateway.configure(lease));
            assertEquals(UNKNOWN, gateway.configure(lease).toolProxy());
            assertEquals("prepare\n", Files.readString(dir.resolve("ops")));
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"activate", "generate"})
    void rejectedOperationLeavesOnlyRevoke(String op) throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("if op == '" + op + "': reply['ok'] = False"), 5000)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            assertEquals(SUCCESS, gateway.readback(lease).toolProxy());
            boolean activating = op.equals("activate");
            assertEquals(activating ? UNKNOWN : SUCCESS, gateway.acceptGrant(lease, token()));
            assertEquals(UNKNOWN, gateway.acceptGrant(lease, token()));
            assertFalse(gateway.generate(lease));
            assertFalse(gateway.generate(lease));
            assertEquals(SUCCESS, gateway.revoke(lease, "epoch-5").modelProxyRevoked());
            assertEquals("prepare\nstatus\nactivate\n" + (activating ? "" : "generate\n") + "revoke\n",
                Files.readString(dir.resolve("ops")));
        }
    }

    @Test void malformedCompleteHandoffReplyDoesNotLeakOrPreventRevoke() throws Exception {
        var fault = "if op == 'activate': print('not-json', flush=True); continue";
        try (var gateway = new StdioGenerationWorkerGateway(wrapper(fault), 5000)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            assertEquals(SUCCESS, gateway.readback(lease).toolProxy());
            assertEquals(UNKNOWN, gateway.acceptGrant(lease, token()));
            assertFalse(gateway.generate(lease));
            assertEquals(SUCCESS, gateway.revoke(lease, "epoch-5").toolProxyRevoked());
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"reply.update(epoch='other')", "reply.pop('epoch')", "reply.update(ok=False)",
        "print(json.dumps(reply), flush=True); sys.exit(7)",
        "print(json.dumps(reply), flush=True); print(' ', end='', flush=True); break",
        "print(json.dumps(reply), flush=True); time.sleep(10)",
        "print(json.dumps(reply), flush=True); os.close(1); time.sleep(10)"})
    void revokeRequiresEpochCleanEofAndZeroExit(String fault) throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("if op == 'revoke': " + fault), 1500)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            assertEquals(new CleanupReadback(lease, "epoch-5", UNKNOWN, UNKNOWN), gateway.revoke(lease, "epoch-5"));
            assertEquals("prepare\nrevoke\n", Files.readString(dir.resolve("ops")));
        }
    }

    @Test void idleGapConsumesBudgetAndKillsWrapperWithoutAnotherCall() throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("pass"), 1500)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            var host = child();
            host.onExit().get(4, TimeUnit.SECONDS);
            assertFalse(host.isAlive());
            assertEquals(UNKNOWN, gateway.readback(lease).toolProxy());
            assertEquals(UNKNOWN, gateway.configure(lease).toolProxy());
        }
    }

    @Test void concurrentCallCannotQueueOrStealSlotAndCloseUnblocksReader() throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("if op == 'status': time.sleep(10)"), 8000)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            var host = child();
            var blocked = CompletableFuture.supplyAsync(() -> gateway.readback(lease));
            var ops = dir.resolve("ops");
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
            while (!Files.readString(ops).contains("status") && System.nanoTime() < until) Thread.sleep(10);
            assertEquals("prepare\nstatus\n", Files.readString(ops));
            assertEquals(UNKNOWN, gateway.configure(new Lease(lease.binding(), "other", "other")).modelProxy());
            assertEquals(UNKNOWN, gateway.acceptGrant(lease, token()));
            assertFalse(blocked.isDone());
            gateway.close();
            assertEquals(UNKNOWN, blocked.get(2, TimeUnit.SECONDS).modelProxy());
            host.onExit().get(2, TimeUnit.SECONDS);
            assertFalse(host.isAlive());
        }
    }

    @Test void consumedGrantIsNotResentAndDoesNotPreventRevoke() throws Exception {
        try (var gateway = new StdioGenerationWorkerGateway(wrapper("pass"), 5000)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            assertEquals(SUCCESS, gateway.readback(lease).toolProxy());
            var consumed = token();
            consumed.reveal();
            assertEquals(UNKNOWN, gateway.acceptGrant(lease, consumed));
            assertEquals(UNKNOWN, gateway.acceptGrant(lease, token()));
            assertEquals(SUCCESS, gateway.revoke(lease, "epoch-5").toolProxyRevoked());
            assertEquals("prepare\nstatus\nrevoke\n", Files.readString(dir.resolve("ops")));
        }
    }

    @Test void stalledGenerationIsKilledWithoutReplay() throws Exception {
        String fault = "if op == 'generate': time.sleep(10)";
        try (var gateway = new StdioGenerationWorkerGateway(wrapper(fault), 2000)) {
            assertEquals(SUCCESS, gateway.configure(lease).modelProxy());
            var host = child();
            assertEquals(SUCCESS, gateway.readback(lease).toolProxy());
            assertEquals(SUCCESS, gateway.acceptGrant(lease, token()));
            var blocked = CompletableFuture.supplyAsync(() -> gateway.generate(lease));
            assertFalse(blocked.get(4, TimeUnit.SECONDS));
            host.onExit().get(2, TimeUnit.SECONDS);
            assertFalse(host.isAlive());
            assertEquals(UNKNOWN, gateway.revoke(lease, "epoch-5").modelProxyRevoked());
            assertEquals(UNKNOWN, gateway.configure(lease).modelProxy());
            assertEquals("prepare\nstatus\nactivate\ngenerate\n", Files.readString(dir.resolve("ops")));
        }
    }

    private ProcessHandle child() throws Exception {
        long pid = Long.parseLong(Files.readString(dir.resolve("pid")));
        return ProcessHandle.current().children().filter(p -> p.pid() == pid).findFirst().orElseThrow();
    }
}
