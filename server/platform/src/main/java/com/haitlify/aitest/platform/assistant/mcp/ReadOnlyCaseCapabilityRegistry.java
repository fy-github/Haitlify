package com.haitlify.aitest.platform.assistant.mcp;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/** Short-lived opaque capability for one read-only case query turn. */
public final class ReadOnlyCaseCapabilityRegistry {
    public static final Duration MAX_TTL = Duration.ofMinutes(2);
    private static final int TOKEN_BYTES = 32;
    private final Clock clock;
    private final Duration ttl;
    private final int capacity;
    private final SecureRandom random = new SecureRandom();
    private final Map<String, Entry> entries = new HashMap<>();

    public ReadOnlyCaseCapabilityRegistry() {
        this(256, Clock.systemUTC(), MAX_TTL);
    }

    public ReadOnlyCaseCapabilityRegistry(int capacity, Clock clock, Duration ttl) {
        if (capacity < 1 || clock == null || ttl == null || ttl.isZero() || ttl.isNegative()
                || ttl.compareTo(MAX_TTL) > 0) throw new IllegalArgumentException("Invalid read-only capability configuration");
        this.capacity = capacity;
        this.clock = clock;
        this.ttl = ttl;
    }

    public synchronized String issue(long actorId, long tenantId, long projectId,
                                     String conversationId, String requestId) {
        if (actorId <= 0 || tenantId <= 0 || projectId <= 0 || blank(conversationId) || blank(requestId))
            throw new IllegalArgumentException("Capability scope required");
        purge();
        if (entries.size() >= capacity) throw new CapabilityUnavailableException();
        String value;
        do {
            value = Base64.getUrlEncoder().withoutPadding().encodeToString(random.generateSeed(TOKEN_BYTES));
        } while (entries.containsKey(value));
        entries.put(value, new Entry(actorId, tenantId, projectId, conversationId, requestId, clock.instant().plus(ttl)));
        return value;
    }

    public synchronized Optional<Resolved> resolve(String capability) {
        purge();
        if (capability == null || capability.length() != 43) return Optional.empty();
        Entry entry = entries.get(capability);
        if (entry == null || !entry.expiresAt().isAfter(clock.instant())) {
            entries.remove(capability);
            return Optional.empty();
        }
        return Optional.of(new Resolved(entry.actorId(), entry.tenantId(), entry.projectId(), entry.conversationId(), entry.requestId(), entry.expiresAt()));
    }

    public synchronized boolean revoke(String capability) {
        return capability != null && entries.remove(capability) != null;
    }

    public synchronized int size() {
        purge();
        return entries.size();
    }

    public Duration ttl() { return ttl; }
    public Clock clock() { return clock; }
    public int capacity() { return capacity; }

    private void purge() {
        Instant now = clock.instant();
        entries.entrySet().removeIf(item -> !item.getValue().expiresAt().isAfter(now));
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }

    private record Entry(long actorId, long tenantId, long projectId, String conversationId,
                         String requestId, Instant expiresAt) {}

    public record Resolved(long actorId, long tenantId, long projectId, String conversationId,
                           String requestId, Instant expiresAt) {}

    public static final class CapabilityUnavailableException extends RuntimeException {
        public CapabilityUnavailableException() { super("read-only capability capacity exhausted", null, false, false); }
    }
}
