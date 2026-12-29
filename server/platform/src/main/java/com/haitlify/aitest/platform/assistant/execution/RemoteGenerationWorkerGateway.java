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
import java.util.Optional;
import java.util.UUID;

import com.haitlify.aitest.platform.assistant.execution.WorkerCleanupReceiptService.*;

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
    private final boolean verifiedReuse;

    public RemoteGenerationWorkerGateway(
            @Value("${haitlify.assistant.worker.gateway-url:}") String gatewayUrl,
            @Value("${haitlify.assistant.worker.gateway-token:}") String gatewayToken,
            @Value("${haitlify.assistant.worker.timeout-ms:120000}") long timeoutMillis,
            @Value("${haitlify.assistant.worker.verified-reuse:false}") boolean verifiedReuse) {
        this.verifiedReuse = verifiedReuse;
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

    private Map<?, ?> post(Lease lease, Map<String, Object> body) {
        return post(lease.ownerId(), lease.binding().workerUnitId(), lease.binding().imageDigest(), body);
    }

    @Override public boolean requiresCheckpoint() { return verifiedReuse; }

    @Override public boolean ready(Checkpoint previous, String owner) {
        if (!verifiedReuse || previous == null) return false;
        var nonce = UUID.randomUUID().toString();
        var request = Map.<String, Object>of("op", "ready", "nonce", nonce, "previous", previous);
        return Map.of("ok", true, "op", "ready", "nonce", nonce, "lease", previous.lease())
            .equals(post(owner, previous.unit(), previous.image(), request));
    }

    private Map<?, ?> post(String owner, String unit, String image, Map<String, Object> body) {
        try {
            var request = HttpRequest.newBuilder(endpoint).timeout(timeout)
                .header("Authorization", "Bearer " + gatewayToken)
                .header("X-Worker-Owner", owner)
                .header("X-Worker-Unit", unit)
                .header("X-Worker-Image", image)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(body))).build();
            var response = client.send(request, info -> {
                long size = info.headers().firstValueAsLong("Content-Length").orElse(-1);
                if (info.statusCode() != 200 || size <= 0 || size > MAX_RECEIPT_BYTES
                        || info.headers().firstValue("Transfer-Encoding").isPresent())
                    throw new IllegalStateException("Invalid worker response framing");
                return HttpResponse.BodySubscribers.ofByteArray();
            });
            return JSON.readValue(response.body(), Map.class);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (java.io.IOException | RuntimeException unavailable) {
            // Do not log request, response or exception content.
        }
        return Map.of();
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
            if (expected.equals(post(lease, body)) && (epoch != null || live(lease))) return Outcome.SUCCESS;
        } catch (RuntimeException unavailable) {
            // An invalid or consumed token must never be retried.
        }
        return Outcome.UNKNOWN;
    }

    @Override public Optional<CleanupReceipt> deletionEvidence(Lease lease, String epoch) {
        if (!verifiedReuse) return Optional.empty();
        return Optional.of(observe(lease, epoch, "evidence", UUID.randomUUID().toString()));
    }

    @Override public VerificationResult verifyDeletion(Lease lease, CleanupReceipt receipt) {
        if (!verifiedReuse) return VerificationResult.UNKNOWN;
        CleanupReceipt again = observe(lease, receipt.ticket().epoch(), "verify", receipt.receiptId());
        return again.equals(receipt) ? VerificationResult.VERIFIED : VerificationResult.FAILED;
    }

    private CleanupReceipt observe(Lease lease, String epoch, String op, String receiptId) {
        var binding = lease.binding();
        var body = Map.<String, Object>of("op", op, "identity", identity(lease), "epoch", epoch);
        var reply = post(lease, body);
        var expected = new LinkedHashMap<>(body);
        expected.put("owner", lease.ownerId());
        expected.put("unit", binding.workerUnitId());
        expected.put("image", binding.imageDigest());
        expected.put("ok", true);
        if (!(reply.get("evidence") instanceof Map<?,?> proof)) throw invalidEvidence();
        expected.put("evidence", proof);
        if (!expected.equals(reply) || proof.size() != 5 || !"none".equals(proof.get("networkMode"))
                || !(proof.get("container") instanceof String cid) || !cid.matches("[0-9a-f]{64}")
                || !(proof.get("resourceOwner") instanceof String resourceOwner) || !resourceOwner.matches("[0-9a-f]{32}")
                || !(proof.get("pool") instanceof String pool) || pool.isBlank()
                || !(proof.get("digest") instanceof String digest) || !digest.matches("sha256:[0-9a-f]{64}"))
            throw invalidEvidence();
        var labels = new LinkedHashMap<String, String>();
        identity(lease).forEach((key, value) -> labels.put(key, value.toString()));
        labels.put("pool", pool);
        labels.put("slot", binding.workerUnitId());
        labels.put("owner", resourceOwner);
        labels.put("image", binding.imageDigest());
        var ticket = new ExecutionBindingService.CleanupTicket(binding.workerUnitId(), binding.bindingId(),
            binding.leaseGeneration(), epoch);
        // No network resource is created for this transport. Persist its mode explicitly.
        return new CleanupReceipt(receiptId, ticket, lease.ownerId(), lease.incarnation(),
            new ResourceIdentities(cid, "mode:none", labels), new DeletionReadback(true, true),
            new Evidence("evidence://" + pool + "/" + resourceOwner, digest));
    }

    private static IllegalStateException invalidEvidence() {
        return new IllegalStateException("Unverified worker deletion evidence");
    }
}
