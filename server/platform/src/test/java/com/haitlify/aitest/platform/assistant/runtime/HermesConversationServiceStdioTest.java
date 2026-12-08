package com.haitlify.aitest.platform.assistant.runtime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.haitlify.aitest.platform.assistant.hermes.HermesTuiGateway;
import tools.jackson.databind.ObjectMapper;

/**
 * Production conversation consumer over a real HermesTuiGateway subprocess.
 * Fixture comments map each response to the pinned upstream handler paths.
 */
class HermesConversationServiceStdioTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final String STORED = "20261201_120000_abc123";

    @Test
    void coldResumeUsesResumedIdentityAndAllowsTheNextSubmission() throws Exception {
        HermesTuiGateway gateway = gateway("cold");
        try {
            var service = new HermesConversationService(gateway, MAPPER, 16, Duration.ofMillis(300));
            var submission = service.adopt("conv-cold", STORED, "继续");
            assertThat(submission.sessionId()).isEqualTo("f3c9a1d2");
            assertThat(submission.acceptance()).isEqualTo(HermesAssistantRuntime.Acceptance.ACCEPTED_NOW);
        } finally {
            gateway.close();
        }
    }

    @Test
    void reuseLiveResumeUsesSessionKeyAndAllowsTheNextSubmission() throws Exception {
        HermesTuiGateway gateway = gateway("reuse-live");
        try {
            var service = new HermesConversationService(gateway, MAPPER, 16, Duration.ofMillis(300));
            var submission = service.adopt("conv-live", STORED, "继续");
            assertThat(submission.sessionId()).isEqualTo("f3c9a1d2");
        } finally {
            gateway.close();
        }
    }

    @Test
    void unpersistedResumeWithMissingLivenessFailsImmediatelyWithoutSubmitting() throws Exception {
        HermesTuiGateway gateway = gateway("unpersisted");
        try {
            var service = new HermesConversationService(gateway, MAPPER, 16, Duration.ofMillis(300));
            assertThatThrownBy(() -> service.adopt("conv-unpersisted", STORED, "继续"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("对账");
        } finally {
            gateway.close();
        }
    }

    @Test
    void unknownResumeStatusFailsClosedWithoutTreatingItAsIdle() throws Exception {
        HermesTuiGateway gateway = gateway("unknown-status");
        try {
            var service = new HermesConversationService(gateway, MAPPER, 16, Duration.ofMillis(300));
            assertThatThrownBy(() -> service.adopt("conv-unknown", STORED, "继续"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("对账");
        } finally {
            gateway.close();
        }
    }


    @Test
    void deferredResumeSnapshotIsTreatedAsBusyAndDoesNotLoopOnItsMessageCount() throws Exception {
        HermesTuiGateway gateway = gateway("deferred");
        try {
            var service = new HermesConversationService(gateway, MAPPER, 16, Duration.ofMillis(300));
            assertThatThrownBy(() -> service.adopt("conv-deferred", STORED, "继续"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("resuming")
                .hasMessageContaining("对账");
        } finally {
            gateway.close();
        }
    }

    private static HermesTuiGateway gateway(String mode) throws Exception {
        Path script = Path.of(HermesConversationServiceStdioTest.class
            .getResource("/assistant/upstream-exact-tui-gateway.mjs").toURI());
        return new HermesTuiGateway(List.of("node", script.toString(), "--mode=" + mode),
            null, 5, MAPPER, java.util.Map.of(), false);
    }
}
