package com.haitlify.aitest.platform.assistant.execution;

import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** One trusted, foreground wrapper per lease. An ACK attests both proxies, not physical cleanup. */
@Component
@ConditionalOnExpression("${haitlify.assistant.worker.enabled:false} == true && '${haitlify.assistant.worker.transport:stdio}' == 'stdio'")
public final class StdioGenerationWorkerGateway implements GenerationWorkerGateway, AutoCloseable {
    private static final JsonMapper JSON = JsonMapper.builder()
        .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS, DeserializationFeature.USE_LONG_FOR_INTS)
        .build();
    private enum Phase { NEW, PREPARED, VERIFIED, ACTIVE, REVOKE_ONLY }
    private final String command;
    private final long timeoutNanos;
    // No local replay even after a failed launch. Durable dispatch fencing belongs to the coordinator.
    private final Map<String, Long> spent = new HashMap<>();
    private Session current;
    private boolean closed;

    public StdioGenerationWorkerGateway(@Value("${haitlify.assistant.worker.command:}") String command,
            @Value("${haitlify.assistant.worker.timeout-ms:120000}") long timeoutMillis) {
        if (!executable(command) || timeoutMillis < 1 || timeoutMillis > 3_600_000) {
            throw new IllegalArgumentException("Invalid worker command or timeout");
        }
        this.command = command;
        timeoutNanos = TimeUnit.MILLISECONDS.toNanos(timeoutMillis);
    }

    private static boolean executable(String command) {
        try {
            var path = Path.of(command);
            return path.isAbsolute() && Files.isRegularFile(path) && Files.isExecutable(path);
        } catch (RuntimeException invalid) {
            return false;
        }
    }

    @Override public PairReadback configure(Lease lease) {
        var result = invoke(lease, "prepare", null, null);
        return new PairReadback(lease, result, result);
    }

    @Override public PairReadback readback(Lease lease) {
        var result = invoke(lease, "status", null, null);
        return new PairReadback(lease, result, result);
    }

    @Override public Outcome acceptGrant(Lease lease, ExecutionBindingService.RawToken token) {
        return invoke(lease, "activate", token, null);
    }

    @Override public boolean generate(Lease lease) {
        return invoke(lease, "generate", null, null) == Outcome.SUCCESS;
    }

    @Override public CleanupReadback revoke(Lease lease, String epoch) {
        var result = invoke(lease, "revoke", null, epoch);
        return new CleanupReadback(lease, epoch, result, result);
    }

    private synchronized Session begin(Lease lease, String op) {
        if (closed || lease == null || Thread.currentThread().isInterrupted()) return null;
        if (op.equals("prepare")) {
            if (current != null || !valid(lease)) return null;
            long now = Instant.now().getEpochSecond();
            spent.values().removeIf(expiry -> expiry <= now);
            var b = lease.binding();
            if (spent.putIfAbsent(b.bindingId(), b.expiresAt().getEpochSecond()) != null) return null;
            current = new Session(lease);
        }
        if (current == null || current.stopped || current.busy || !current.lease.equals(lease)) return null;
        boolean allowed = switch (op) {
            case "prepare" -> current.phase == Phase.NEW;
            case "status" -> current.phase == Phase.PREPARED;
            case "activate" -> current.phase == Phase.VERIFIED;
            case "generate" -> current.phase == Phase.ACTIVE;
            case "revoke" -> true;
            default -> false;
        };
        if (!allowed) return null;
        current.busy = true;
        return current;
    }

    private static boolean valid(Lease lease) {
        var b = lease.binding();
        return b != null && id(b.bindingId()) && id(b.generationId()) && id(lease.incarnation())
            && lease.ownerId() != null && !lease.ownerId().isBlank() && b.leaseGeneration() > 0
            && "mcp-three-v1".equals(b.policyVersion()) && b.expiresAt() != null && live(lease);
    }

    private static boolean id(String value) {
        return value != null && value.matches("[a-zA-Z0-9-]{1,64}");
    }

    private static boolean live(Lease lease) {
        long remaining = lease.binding().expiresAt().getEpochSecond() - Instant.now().getEpochSecond();
        return remaining > 0 && remaining <= 3600;
    }

    private Outcome invoke(Lease lease, String op, ExecutionBindingService.RawToken token, String epoch) {
        Session s = begin(lease, op);
        if (s == null) return Outcome.UNKNOWN;
        boolean keep = false;
        try {
            var task = new FutureTask<>(() -> s.exchange(op, token, epoch));
            Thread.startVirtualThread(task);
            boolean ok = task.get(s.remaining(), TimeUnit.NANOSECONDS);
            synchronized (this) {
                if (current != s || s.stopped || s.remaining() <= 0 || Thread.currentThread().isInterrupted()) {
                    return Outcome.UNKNOWN;
                }
                if (op.equals("revoke")) return ok ? Outcome.SUCCESS : Outcome.UNKNOWN;
                if (!live(lease)) ok = false;
                // A failed handoff or submission is ambiguous: only compensation may use this pipe.
                keep = ok || op.equals("activate") || op.equals("generate");
                s.phase = !ok ? Phase.REVOKE_ONLY : switch (op) {
                    case "prepare" -> Phase.PREPARED;
                    case "status" -> Phase.VERIFIED;
                    case "activate" -> Phase.ACTIVE;
                    default -> Phase.REVOKE_ONLY;
                };
                if (keep) s.busy = false;
                return ok ? Outcome.SUCCESS : Outcome.UNKNOWN;
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return Outcome.UNKNOWN;
        } catch (Exception failure) {
            // Process/codec errors may contain private payloads. No exception text or cause escapes.
            return Outcome.UNKNOWN;
        } finally {
            if (!keep) stop(s);
        }
    }

    @Override public synchronized void close() {
        closed = true;
        if (current != null) stop(current);
    }

    private synchronized void stop(Session s) {
        if (current != s) return;
        s.stopped = true;
        if (s.timer != null && s.timer != Thread.currentThread()) s.timer.interrupt();
        // Never release the slot while a late start or a forcibly terminated child is outstanding.
        if (s.starting) return;
        if (s.process != null) {
            s.process.destroyForcibly();
            if (s.process.isAlive()) {
                s.process.onExit().thenRun(() -> release(s));
                return;
            }
        }
        release(s);
    }

    private synchronized void release(Session s) {
        if (current == s) current = null;
    }

    private final class Session {
        final Lease lease;
        final long deadline = System.nanoTime() + timeoutNanos;
        final Map<String, Object> identity;
        Phase phase = Phase.NEW;
        boolean busy, starting, stopped;
        Process process;
        Thread timer;

        Session(Lease lease) {
            this.lease = lease;
            var b = lease.binding();
            identity = Map.of("protocol", "haitlify.worker.configure.v1", "binding", b.bindingId(),
                "generation", b.generationId(), "lease", b.leaseGeneration(), "incarnation", lease.incarnation(),
                "policy", b.policyVersion(), "expiry", b.expiresAt().getEpochSecond());
        }

        long remaining() { return deadline - System.nanoTime(); }

        private void launch() throws IOException {
            var builder = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.DISCARD);
            builder.environment().clear();
            synchronized (StdioGenerationWorkerGateway.this) {
                if (stopped || remaining() <= 0) throw new IOException();
                starting = true;
            }
            Process child = null;
            try {
                child = builder.start();
            } finally {
                synchronized (StdioGenerationWorkerGateway.this) {
                    process = child;
                    starting = false;
                    if (stopped) stop(this);
                }
            }
            synchronized (StdioGenerationWorkerGateway.this) {
                if (stopped || remaining() <= 0) throw new IOException();
                // Idle gaps between calls consume the very same budget as blocking pipe I/O.
                timer = Thread.startVirtualThread(() -> {
                    try {
                        TimeUnit.NANOSECONDS.sleep(remaining());
                        stop(this);
                    } catch (InterruptedException cancelled) {
                        Thread.currentThread().interrupt();
                    }
                });
            }
        }

        boolean exchange(String op, ExecutionBindingService.RawToken token, String epoch) throws Exception {
            if (op.equals("prepare")) launch();
            boolean revoke = op.equals("revoke");
            if (remaining() <= 0 || (!revoke && !live(lease))) return false;
            var request = new HashMap<String, Object>();
            request.put("op", op);
            request.put("identity", identity);
            if (revoke) {
                if (epoch == null || epoch.isBlank() || epoch.length() > 128) return false;
                request.put("epoch", epoch);
            }
            var expected = new HashMap<>(request);
            expected.put("ok", true);
            var in = process.getInputStream();
            var out = process.getOutputStream();
            if (in.available() != 0 || !process.isAlive()) throw new IOException();
            if (op.equals("activate")) {
                if (token == null) return false;
                String raw;
                try {
                    raw = token.reveal();
                } catch (IllegalStateException consumed) {
                    return false;
                }
                if (!raw.matches("[A-Za-z0-9._~-]{24,4096}")) return false;
                request.put("capability", raw);
            }
            byte[] frame = JSON.writeValueAsBytes(request);
            if (remaining() <= 0 || (!revoke && !live(lease))) return false;
            out.write(frame);
            out.write('\n');
            out.flush();
            if (revoke) out.close();
            boolean ok;
            try {
                ok = expected.equals(JSON.readValue(readLine(in), Map.class));
            } catch (JacksonException | java.nio.charset.CharacterCodingException malformed) {
                // LF was consumed: a negative result still permits one framed revoke.
                ok = false;
            }
            if (revoke) return ok && in.read() == -1 && process.waitFor() == 0;
            if (in.available() != 0 || !process.isAlive()) throw new IOException();
            return ok;
        }
    }

    private static String readLine(InputStream input) throws IOException {
        byte[] frame = new byte[8192];
        for (int i = 0; i < frame.length; i++) {
            int b = input.read();
            if (b < 0) break;
            if (b == '\n') return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(frame, 0, i)).toString();
            frame[i] = (byte) b;
        }
        throw new IOException(); // Missing LF or oversized frame.
    }
}
