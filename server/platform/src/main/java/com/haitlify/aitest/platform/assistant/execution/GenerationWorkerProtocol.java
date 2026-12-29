package com.haitlify.aitest.platform.assistant.execution;

import com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.Lease;
import java.time.Instant;
import java.util.Map;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** Both transports speak the exact same one-lease protocol. */
final class GenerationWorkerProtocol {
    private GenerationWorkerProtocol() {}

    static final String POLICY = "mcp-three-v1";
    static final int MAX_RECEIPT_BYTES = 8192;
    static final JsonMapper JSON = JsonMapper.builder()
        .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS, DeserializationFeature.USE_LONG_FOR_INTS)
        .build();

    static Map<String, Object> identity(Lease lease) {
        var b = lease.binding();
        return Map.of("protocol", "haitlify.worker.configure.v1", "binding", b.bindingId(),
            "generation", b.generationId(), "lease", b.leaseGeneration(), "incarnation", lease.incarnation(),
            "policy", b.policyVersion(), "expiry", b.expiresAt().getEpochSecond());
    }

    static boolean valid(Lease lease) {
        if (lease == null) return false;
        var b = lease.binding();
        return b != null && id(b.bindingId()) && id(b.generationId()) && id(lease.incarnation())
            && lease.ownerId() != null && !lease.ownerId().isBlank() && b.leaseGeneration() > 0
            && POLICY.equals(b.policyVersion()) && b.expiresAt() != null && live(lease);
    }

    private static boolean id(String value) {
        return value != null && value.matches("[a-zA-Z0-9-]{1,64}");
    }

    static boolean live(Lease lease) {
        long remaining = lease.binding().expiresAt().getEpochSecond() - Instant.now().getEpochSecond();
        return remaining > 0 && remaining <= 3600;
    }
}
