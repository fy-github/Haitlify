package com.haitlify.aitest.platform.assistant.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class ReadOnlyCaseCapabilityRegistryTest {
    @Test
    void issuesOpaqueScopedCapabilitiesAndRechecksExpiry() {
        var clock = Clock.fixed(Instant.parse("2026-12-04T00:00:00Z"), ZoneOffset.UTC);
        var registry = new ReadOnlyCaseCapabilityRegistry(2, clock, Duration.ofSeconds(30));
        String token = registry.issue(7, 8, 9, "conversation", "request");

        assertThat(token).hasSize(43).matches("[A-Za-z0-9_-]{43}");
        assertThat(registry.resolve(token)).get().satisfies(scope -> {
            assertThat(scope.actorId()).isEqualTo(7);
            assertThat(scope.tenantId()).isEqualTo(8);
            assertThat(scope.projectId()).isEqualTo(9);
            assertThat(scope.conversationId()).isEqualTo("conversation");
            assertThat(scope.requestId()).isEqualTo("request");
        });
        assertThat(registry.resolve("A".repeat(43))).isEmpty();
    }

    @Test
    void expiresAndRevokesWithoutRetainingTheCapability() {
        var clock = new MutableClock(Instant.parse("2026-12-04T00:00:00Z"));
        var registry = new ReadOnlyCaseCapabilityRegistry(1, clock, Duration.ofSeconds(1));
        String token = registry.issue(7, 8, 9, "conversation", "request");
        clock.now = clock.now.plusSeconds(1);
        assertThat(registry.resolve(token)).isEmpty();
        assertThat(registry.size()).isZero();
        String next = registry.issue(7, 8, 9, "conversation", "request-2");
        assertThat(registry.revoke(next)).isTrue();
        assertThat(registry.resolve(next)).isEmpty();
    }

    @Test
    void rejectsCapacityInsteadOfFallingBack() {
        var registry = new ReadOnlyCaseCapabilityRegistry(1, Clock.systemUTC(), Duration.ofSeconds(1));
        registry.issue(7, 8, 9, "conversation", "request");
        assertThatThrownBy(() -> registry.issue(7, 8, 9, "conversation", "request-2"))
            .isInstanceOf(ReadOnlyCaseCapabilityRegistry.CapabilityUnavailableException.class);
    }

    private static final class MutableClock extends Clock {
        private Instant now;
        MutableClock(Instant now) { this.now = now; }
        @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }
}
