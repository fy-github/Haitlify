package com.haitlify.aitest.platform.assistant.execution;

import static com.haitlify.aitest.platform.assistant.execution.GenerationWorkerProtocol.*;

import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * Opt-in network adapter for a host-owned Worker Gateway.
 *
 * <p>The platform keeps its current no-Docker-socket boundary. The gateway is
 * disabled by default and receives only the same fenced worker protocol used by
 * {@link StdioGenerationWorkerGateway}. Raw generation capability is sent only
 * on activate, never logged or returned in an error.</p>
 */
@Component
@ConditionalOnProperty(name = "haitlify.assistant.worker.enabled", havingValue = "true")
@ConditionalOnProperty(name = "haitlify.assistant.worker.transport", havingValue = "remote")
public final class RemoteGenerationWorkerGateway implements GenerationWorkerGateway {
    private final HttpClient client;
    private final URI endpoint;
    private final String gatewayToken;
    private final Duration timeout;

    public RemoteGenerationWorkerGateway(
            @Value("${haitlify.assistant.worker.gateway-url:}") String gatewayUrl,
            @Value("${haitlify.assistant.worker.gateway-token:}") String gatewayToken,
            @Value("${haitlify.assistant.worker.timeout-ms:120000}") long timeoutMillis) {
        if (gatewayUrl == null || gatewayUrl.isBlank()) throw new IllegalArgumentException("Worker gateway URL is required");
        if (gatewayToken == null || gatewayToken.isBlank()) throw new IllegalArgumentException("Worker gateway token is required");
        if (timeoutMillis < 1 || timeoutMillis > 3_600_000) throw new IllegalArgumentException("Invalid worker timeout");
        try {
            this.endpoint = URI.create(gatewayUrl);
        } catch (IllegalArgumentException invalid) {
            throw new IllegalArgumentException("Invalid worker gateway URL");
        }
        boolean tunnel = "http".equals(endpoint.getScheme())
            && loopbackLiteral(endpoint.getHost());
        if ((!tunnel && !"https".equals(endpoint.getScheme())) || endpoint.getHost() == null
                || endpoint.getUserInfo() != null || endpoint.getFragment() != null || endpoint.getQuery() != null
                || endpoint.getPort() == 0 || endpoint.getPort() > 65535) {
            throw new IllegalArgumentException("Use HTTPS or an HTTP loopback tunnel for the worker gateway");
        }
        this.gatewayToken = gatewayToken;
        this.timeout = Duration.ofMillis(timeoutMillis);
        this.client = HttpClient.newBuilder().connectTimeout(timeout).proxy(HttpClient.Builder.NO_PROXY).build();
    }

    private static boolean loopbackLiteral(String host) {
        if (host == null || !(host.matches("[0-9.]+") || host.startsWith("["))) return false;
        try {
            return InetAddress.getByName(host).isLoopbackAddress();
        } catch (UnknownHostException invalid) {
            return false;
        }
    }

    @Override public PairReadback configure(Lease lease) {
        return pair(lease, "prepare");
    }

    @Override public PairReadback readback(Lease lease) {
        return pair(lease, "status");
    }

    private PairReadback pair(Lease lease, String op) {
        Outcome result = exchange(lease, op, null, null);
        return new PairReadback(lease, result, result);
    }

    @Override public Outcome acceptGrant(Lease lease, ExecutionBindingService.RawToken token) {
        return token == null ? Outcome.UNKNOWN : exchange(lease, "activate", token, null);
    }

    @Override public boolean generate(Lease lease) {
        return exchange(lease, "generate", null, null) == Outcome.SUCCESS;
    }

    @Override public CleanupReadback revoke(Lease lease, String epoch) {
        Outcome result = epoch == null || epoch.isBlank() ? Outcome.UNKNOWN : exchange(lease, "revoke", null, epoch);
        return new CleanupReadback(lease, epoch, result, result);
    }

    private Outcome exchange(Lease lease, String op, ExecutionBindingService.RawToken token, String epoch) {
        try {
            if (epoch == null && !valid(lease)) return Outcome.UNKNOWN;
            var expected = new LinkedHashMap<String, Object>();
            expected.put("op", op);
            expected.put("identity", identity(lease));
            if (epoch != null) expected.put("epoch", epoch);
            var body = new LinkedHashMap<>(expected);
            if (token != null) body.put("capability", token.reveal());
            // flow_host only acknowledges after verifying BOTH edges. Neither
            // a capability echo nor a response with additional fields is valid.
            expected.put("ok", true);
            var request = HttpRequest.newBuilder(endpoint).timeout(timeout)
                .header("Authorization", "Bearer " + gatewayToken)
                .header("X-Worker-Owner", lease.ownerId())
                .header("X-Worker-Unit", lease.binding().workerUnitId())
                .header("X-Worker-Image", lease.binding().imageDigest())
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(body))).build();
            var response = client.send(request, info -> {
                long size = info.headers().firstValueAsLong("Content-Length").orElse(-1);
                if (info.statusCode() != 200 || size <= 0 || size > MAX_RECEIPT_BYTES
                        || info.headers().firstValue("Transfer-Encoding").isPresent())
                    throw new IllegalStateException("Invalid worker response framing");
                return HttpResponse.BodySubscribers.ofByteArray();
            });
            if (expected.equals(JSON.readValue(response.body(), Map.class)) && (epoch != null || live(lease)))
                return Outcome.SUCCESS;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (java.io.IOException | RuntimeException unavailable) {
            // Do not log request, response or exception content.
        }
        return Outcome.UNKNOWN;
    }
}
