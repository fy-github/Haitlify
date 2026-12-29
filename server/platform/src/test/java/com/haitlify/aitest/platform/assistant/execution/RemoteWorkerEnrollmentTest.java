package com.haitlify.aitest.platform.assistant.execution;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@SpringBootTest
@ActiveProfiles("test")
class RemoteWorkerEnrollmentTest {
    @Autowired JdbcTemplate jdbc;
    @Autowired ExecutionBindingService execution;
    final String unit = UUID.randomUUID().toString();
    final String image = "sha256:" + HexFormat.of().formatHex(new SecureRandom().generateSeed(32));
    final GenerationWorkerGateway gateway = mock(GenerationWorkerGateway.class);

    private RemoteWorkerEnrollment runner(String pin) {
        return new RemoteWorkerEnrollment(jdbc, execution, gateway, unit, pin);
    }

    private Boolean cleaned() {
        return jdbc.queryForList("select cleanup_confirmed from assistant_execution_worker_units where unit_id=?",
            Boolean.class, unit).stream().findFirst().orElse(null);
    }

    @Test void missingConfigurationOrUnreachableHostNeverRegisters() {
        runner("").run(null);
        verifyNoInteractions(gateway);
        when(gateway.requiresCheckpoint()).thenReturn(true);
        assertThatThrownBy(() -> runner(image).run(null)).isInstanceOf(IllegalStateException.class);
        assertThat(cleaned()).isNull();
    }

    @Test void emptyInventoryCheckedTwiceAndExistingRegistrationNeverReplaced() {
        when(gateway.requiresCheckpoint()).thenReturn(true);
        var initial = new GenerationWorkerGateway.Checkpoint(unit, image, 0, null, null, null, null);
        when(gateway.ready(eq(initial), anyString())).thenAnswer(invocation -> {
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
            return true;
        });
        runner(image).run(null);
        assertThat(cleaned()).isTrue();
        runner(image).run(null);
        String different = "sha256:" + HexFormat.of().formatHex(new SecureRandom().generateSeed(32));
        assertThatThrownBy(() -> runner(different).run(null)).isInstanceOf(IllegalStateException.class);
        verify(gateway, times(2)).ready(eq(initial), anyString());
    }

    @Test void lostSecondAckStaysFencedAcrossStartup() {
        when(gateway.requiresCheckpoint()).thenReturn(true);
        when(gateway.ready(any(), anyString())).thenReturn(true, false, true);
        assertThatThrownBy(() -> runner(image).run(null)).isInstanceOf(IllegalStateException.class);
        runner(image).run(null);
        assertThat(cleaned()).isFalse();
        verify(gateway, times(2)).ready(any(), anyString());
    }
}
