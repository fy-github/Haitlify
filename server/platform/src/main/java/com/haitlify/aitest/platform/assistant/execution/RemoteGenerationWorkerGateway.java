package com.haitlify.aitest.platform.assistant.execution;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.stereotype.Component;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Opt-in network adapter for a host-owned Worker Gateway.
 *
 * <p>The platform keeps its current no-Docker-socket boundary. The gateway is
 * disabled by default and receives only the same fenced worker protocol used by
 * {@link StdioGenerationWorkerGateway}. Raw generation capability is sent only
 * on activate, never logged or returned in an error.</p>
 */
@Component
@ConditionalOnExpression("${haitlify.assistant.worker.enabled:false} == true && '${haitlify.assistant.worker.transport:stdio}' == 'remote'")
public final class RemoteGenerationWorkerGateway implements GenerationWorkerGateway {
    private final HttpClient client;
    private final ObjectMapper json;
    private final URI endpoint;
    private final String gatewayToken;
    private final Duration timeout;

    public RemoteGenerationWorkerGateway(ObjectMapper json,
            @Value("${haitlify.assistant.worker.gateway-url:}") String gatewayUrl,
            @Value("${haitlify.assistant.worker.gateway-token:}") String gatewayToken,
            @Value("${haitlify.assistant.worker.timeout-ms:120000}") long timeoutMillis) {
        if (gatewayUrl == null || gatewayUrl.isBlank()) throw new IllegalArgumentException("Worker gateway URL is required");
        if (gatewayToken == null || gatewayToken.isBlank()) throw new IllegalArgumentException("Worker gateway token is required");
        if (timeoutMillis < 1 || timeoutMillis > 3_600_000) throw new IllegalArgumentException("Invalid worker timeout");
        try {
            this.endpoint = URI.create(gatewayUrl);
            if (!SetOfHttp.SCHEMES.contains(endpoint.getScheme()) || endpoint.getHost() == null
                    || endpoint.getUserInfo() != null || endpoint.getFragment() != null) {
                throw new IllegalArgumentException("Worker gateway URL must be an HTTP(S) origin");
            }
        } catch (RuntimeException invalid) {
            throw new IllegalArgumentException("Invalid worker gateway URL", invalid);
        }
        this.json = Objects.requireNonNull(json);
        this.gatewayToken = gatewayToken;
        this.timeout = Duration.ofMillis(timeoutMillis);
        this.client = HttpClient.newBuilder().connectTimeout(timeout).build();
    }

    @Override public PairReadback configure(Lease lease) {
        return pair(lease, call(lease, "prepare", null));
    }

    @Override public PairReadback readback(Lease lease) {
        return pair(lease, call(lease, "status", null));
    }

    @Override public Outcome acceptGrant(Lease lease, ExecutionBindingService.RawToken token) {
        if (token == null) return Outcome.UNKNOWN;
        String raw;
        try { raw = token.reveal(); }
        catch (RuntimeException unavailable) { return Outcome.UNKNOWN; }
        JsonNode result = call(lease, "activate", Map.of("capability", raw));
        return ok(result) ? Outcome.SUCCESS : Outcome.UNKNOWN;
    }

    @Override public boolean generate(Lease lease) {
        return ok(call(lease, "generate", null));
    }

    @Override public CleanupReadback revoke(Lease lease, String epoch) {
        JsonNode result = call(lease, "revoke", Map.of("epoch", epoch));
        String returnedEpoch = text(result, "epoch");
        return new CleanupReadback(lease, returnedEpoch,
            outcome(result, "modelProxyRevoked"), outcome(result, "toolProxyRevoked"));
    }

    private PairReadback pair(Lease lease, JsonNode result) {
        return new PairReadback(lease, outcome(result, "modelProxy"), outcome(result, "toolProxy"));
    }

    private JsonNode call(Lease lease, String op, Map<String, Object> extra) {
        if (lease == null || lease.binding() == null || !lease.binding().policyVersion().equals("mcp-three-v1")) {
            return json.createObjectNode();
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("op", op);
        body.put("identity", identity(lease));
        if (extra != null) body.putAll(extra);
        try {
            HttpRequest request = HttpRequest.newBuilder(endpoint)
                .timeout(timeout)
                .header("Authorization", "Bearer " + gatewayToken)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)))
                .build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200 || response.body() == null || response.body().length() > 65536) {
                return json.createObjectNode();
            }
            JsonNode parsed = json.readTree(response.body());
            if (!parsed.isObject() || !parsed.path("ok").isBoolean() || !parsed.path("op").asString().equals(op)
                    || !parsed.path("identity").isObject() || !sameIdentity(parsed.path("identity"), lease)) {
                return json.createObjectNode();
            }
            return parsed;
        } catch (Exception unavailable) {
            return json.createObjectNode();
        }
    }

    private static Map<String, Object> identity(Lease lease) {
        var b = lease.binding();
        return Map.of("protocol", "haitlify.worker.configure.v1", "binding", b.bindingId(),
            "generation", b.generationId(), "lease", b.leaseGeneration(), "incarnation", lease.incarnation(),
            "policy", b.policyVersion(), "expiry", b.expiresAt().getEpochSecond());
    }

    private static boolean sameIdentity(JsonNode actual, Lease lease) {
        Map<String, Object> expected = identity(lease);
        for (var entry : expected.entrySet()) {
            JsonNode value = actual.get(entry.getKey());
            if (value == null || !String.valueOf(entry.getValue()).equals(value.asString())) return false;
        }
        return actual.size() == expected.size();
    }

    private static boolean ok(JsonNode result) { return result.path("ok").asBoolean(false); }

    private static Outcome outcome(JsonNode result, String field) {
        return "SUCCESS".equals(result.path(field).asString()) ? Outcome.SUCCESS : Outcome.UNKNOWN;
    }

    private static String text(JsonNode result, String field) { return result.path(field).asString(""); }

    private static final class SetOfHttp {
        private static final java.util.Set<String> SCHEMES = java.util.Set.of("http", "https");
    }
}
