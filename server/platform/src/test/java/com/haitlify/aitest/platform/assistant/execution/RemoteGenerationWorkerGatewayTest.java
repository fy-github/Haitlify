package com.haitlify.aitest.platform.assistant.execution;

import static com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.Outcome.*;
import static org.assertj.core.api.Assertions.*;

import com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.Lease;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.UnaryOperator;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

class RemoteGenerationWorkerGatewayTest {
    private final String token = id();
    private final Duration timeout = Duration.ofSeconds(5);
    private final Lease lease = new Lease(new ExecutionBindingService.Binding(id(), id(), id(), 1,
        "sha256:" + HexFormat.of().formatHex(new SecureRandom().generateSeed(32)), GenerationWorkerProtocol.POLICY,
        Instant.now().plusSeconds(60)), id(), id());
    private final AtomicInteger calls = new AtomicInteger();
    private volatile UnaryOperator<String> reply = UnaryOperator.identity();
    private String url;
    private RemoteGenerationWorkerGateway gateway;
    private HttpServer server;

    private static String id() { return UUID.randomUUID().toString(); }

    @BeforeEach void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", exchange -> {
            try (exchange) {
                var h = exchange.getRequestHeaders();
                if (!("Bearer " + token).equals(h.getFirst("Authorization"))
                        || !lease.ownerId().equals(h.getFirst("X-Worker-Owner"))
                        || !lease.binding().workerUnitId().equals(h.getFirst("X-Worker-Unit"))
                        || !lease.binding().imageDigest().equals(h.getFirst("X-Worker-Image"))) {
                    exchange.sendResponseHeaders(403, -1);
                    return;
                }
                calls.incrementAndGet();
                var request = GenerationWorkerProtocol.JSON.readTree(exchange.getRequestBody()).asObject();
                request.remove("capability");
                request.put("ok", true);
                byte[] body = reply.apply(request.toString()).getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
            }
        });
        server.start();
        url = new URI("http", null, server.getAddress().getAddress().getHostAddress(),
            server.getAddress().getPort(), "/", null, null).toString();
        gateway = new RemoteGenerationWorkerGateway(url, token, timeout.toMillis(), false);
    }

    @AfterEach void stop() { server.stop(0); }

    @Test void readinessRequiresExactLeaseAndFreshNonce() {
        var client = new RemoteGenerationWorkerGateway(url, token, timeout.toMillis(), true);
        var previous = new GenerationWorkerGateway.Checkpoint(lease.binding().workerUnitId(),
            lease.binding().imageDigest(), 0, null, null, null, null);
        UnaryOperator<String> ack = data -> {
            var request = GenerationWorkerProtocol.JSON.readTree(data).asObject();
            request.put("lease", request.remove("previous").required("lease").asLong());
            return request.toString();
        };
        reply = ack;
        assertThat(client.ready(previous, lease.ownerId())).isTrue();
        reply = data -> ack.apply(data).replace("\"lease\":0", "\"lease\":1");
        assertThat(client.ready(previous, lease.ownerId())).isFalse();
        reply = data -> ack.apply(data).replace("\"nonce\":", "\"stale\":");
        assertThat(client.ready(previous, lease.ownerId())).isFalse();
    }

    @Test void exactHostAcksAndEpochOnly() {
        assertThat(gateway.configure(lease)).isEqualTo(new WorkerPoolGateway.PairReadback(lease, SUCCESS, SUCCESS));
        assertThat(gateway.readback(lease).toolProxy()).isEqualTo(SUCCESS);
        assertThat(gateway.generate(lease)).isTrue();
        String epoch = id();
        assertThat(gateway.revoke(lease, epoch))
            .isEqualTo(new WorkerPoolGateway.CleanupReadback(lease, epoch, SUCCESS, SUCCESS));
        reply = data -> data.replace(epoch, id());
        assertThat(gateway.revoke(lease, epoch).modelProxyRevoked()).isEqualTo(UNKNOWN);
    }

    @Test void releaseRequiresTwoMatchingObservationsWithTheExpectedIdentity() {
        String epoch = id();
        assertThat(gateway.deletionEvidence(lease, epoch)).isEmpty();
        assertThat(calls.get()).isZero();
        var verified = new RemoteGenerationWorkerGateway(url, token, timeout.toMillis(), true);
        String cid = HexFormat.of().formatHex(new SecureRandom().generateSeed(32));
        String digest = "sha256:" + HexFormat.of().formatHex(new SecureRandom().generateSeed(32));
        String owner = id().replace("-", "");
        String pool = id();
        UnaryOperator<String> exact = data -> {
            var result = GenerationWorkerProtocol.JSON.readTree(data).asObject();
            result.put("owner", lease.ownerId()).put("unit", lease.binding().workerUnitId())
                .put("image", lease.binding().imageDigest());
            result.putObject("evidence").put("container", cid).put("resourceOwner", owner)
                .put("pool", pool).put("digest", digest).put("networkMode", "none");
            return result.toString();
        };
        reply = exact;
        var receipt = verified.deletionEvidence(lease, epoch).orElseThrow();
        assertThat(verified.verifyDeletion(lease, receipt)).isEqualTo(WorkerCleanupReceiptService.VerificationResult.VERIFIED);
        assertThat(calls.get()).isEqualTo(2);
        reply = data -> exact.apply(data).replace(owner, id().replace("-", ""));
        assertThat(verified.verifyDeletion(lease, receipt)).isEqualTo(WorkerCleanupReceiptService.VerificationResult.FAILED);
        for (String stale : java.util.List.of(lease.ownerId(), epoch, lease.incarnation(), lease.binding().imageDigest(),
                lease.binding().workerUnitId(), "none", cid, digest)) {
            reply = data -> exact.apply(data).replace(stale, id());
            assertThatThrownBy(() -> verified.verifyDeletion(lease, receipt))
                .isInstanceOf(IllegalStateException.class);
        }
    }

    @Test void refusesContradictoryMalformedAndStaleReplies() {
        for (var mutation : java.util.List.<UnaryOperator<String>>of(
            data -> data.replace("true", "false"), data -> data.replace("true", "1"),
            data -> data.replace("prepare", "generate"), data -> data.replace(lease.incarnation(), id()),
            data -> data.replace("\"lease\":1", "\"lease\":\"1\""),
            data -> "{\"ok\":true," + data.substring(1),
            data -> "{\"extra\":null," + data.substring(1),
            data -> data + " {}", data -> data + " ".repeat(GenerationWorkerProtocol.MAX_RECEIPT_BYTES))) {
            reply = mutation;
            int before = calls.get();
            assertThat(gateway.configure(lease)).isEqualTo(new WorkerPoolGateway.PairReadback(lease, UNKNOWN, UNKNOWN));
            assertThat(calls.get()).isEqualTo(before + 1);
        }
    }

    @Test void requiresExplicitRemoteSelectionAndSafeDestination() {
        var runner = new ApplicationContextRunner()
            .withUserConfiguration(StdioGenerationWorkerGateway.class, RemoteGenerationWorkerGateway.class)
            .withPropertyValues("haitlify.assistant.worker.transport=remote",
                "haitlify.assistant.worker.gateway-url=" + url, "haitlify.assistant.worker.gateway-token=" + token);
        runner.run(ctx -> assertThat(ctx).doesNotHaveBean(GenerationWorkerGateway.class));
        runner.withPropertyValues("haitlify.assistant.worker.enabled=true").run(ctx -> {
            assertThat(ctx).hasSingleBean(GenerationWorkerGateway.class);
            assertThat(ctx).hasSingleBean(RemoteGenerationWorkerGateway.class);
        });
        for (String invalid : java.util.List.of(url + "?x", url + "#x", "http://" + id() + ".invalid/")) {
            assertThatIllegalArgumentException().isThrownBy(() ->
                new RemoteGenerationWorkerGateway(invalid, token, timeout.toMillis(), false));
        }
    }
}
