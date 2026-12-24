package com.haitlify.aitest.platform.assistant.mcp;

import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.locks.ReentrantLock;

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
        entries.put(value, new Entry(new Resolved(actorId, tenantId, projectId, conversationId, requestId,
            clock.instant().plus(ttl)), new ReentrantLock(true), new ReentrantLock(true)));
        return value;
    }

    public synchronized Optional<Resolved> resolve(String capability) {
        purge();
        if (capability == null || capability.length() != 43) return Optional.empty();
        Entry entry = entries.get(capability);
        if (entry == null || !entry.scope().expiresAt().isAfter(clock.instant())) return Optional.empty();
        return Optional.of(entry.scope());
    }

    public boolean revoke(String capability) {
        Entry entry;
        synchronized (this) { entry = entries.get(capability); }
        if (entry == null) return false;
        if (entry.commit().isHeldByCurrentThread()) throw new IllegalStateException("reentrant capability revocation");
        // Never wait for JDBC while holding the registry monitor. A successful revoke
        // either wins before the final authorization check or follows physical commit.
        entry.commit().lock();
        try {
            synchronized (this) { return entries.remove(capability, entry); }
        } finally {
            entry.commit().unlock();
        }
    }

    CommitFence fence(String capability) {
        Entry entry;
        synchronized (this) { entry = entries.get(capability); }
        // Serialize writers before taking any row lock. Revocation uses only the
        // commit lock, so it can still win while a writer waits for the database.
        if (entry != null) entry.writer().lock();
        return new CommitFence(capability, entry);
    }

    final class CommitFence implements AutoCloseable {
        private final String capability;
        private final Entry entry;
        private boolean held;

        private CommitFence(String capability, Entry entry) {
            this.capability = capability;
            this.entry = entry;
        }

        boolean acquire(Resolved scope) {
            if (entry == null || held || entry.commit().isHeldByCurrentThread()) return false;
            entry.commit().lock();
            held = true;
            synchronized (ReadOnlyCaseCapabilityRegistry.this) {
                return entries.get(capability) == entry && entry.scope().equals(scope)
                    && scope.expiresAt().isAfter(clock.instant());
            }
        }

        @Override public void close() {
            if (held) {
                held = false;
                entry.commit().unlock();
            }
            if (entry != null) entry.writer().unlock();
        }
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
        // Expiry denies new calls immediately, but must not detach an in-flight
        // commit from its revocation barrier.
        entries.values().removeIf(entry -> !entry.scope().expiresAt().isAfter(now) && !entry.commit().isLocked());
    }

    private static boolean blank(String value) { return value == null || value.isBlank(); }

    private record Entry(Resolved scope, ReentrantLock commit, ReentrantLock writer) {}

    public record Resolved(long actorId, long tenantId, long projectId, String conversationId,
                           String requestId, Instant expiresAt) {}

    public static final class CapabilityUnavailableException extends RuntimeException {
        public CapabilityUnavailableException() { super("read-only capability capacity exhausted", null, false, false); }
    }
}
