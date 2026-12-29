package com.haitlify.aitest.platform.assistant.execution;

import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** First registration only. Never reset, rotate or recover a previously registered unit. */
@Component
@ConditionalOnProperty(name = {"app.assistant.execution.dispatch.enabled", "haitlify.assistant.worker.enabled",
    "haitlify.assistant.worker.verified-reuse"}, havingValue = "true")
@ConditionalOnProperty(name = "haitlify.assistant.worker.transport", havingValue = "remote")
final class RemoteWorkerEnrollment implements ApplicationRunner {
    private final JdbcTemplate jdbc;
    private final ExecutionBindingService execution;
    private final GenerationWorkerGateway gateway;
    private final String unit;
    private final String image;

    RemoteWorkerEnrollment(JdbcTemplate jdbc, ExecutionBindingService execution, GenerationWorkerGateway gateway,
            @Value("${haitlify.assistant.worker.unit-id}") String unit,
            @Value("${haitlify.assistant.worker.enroll-image:}") String image) {
        this.jdbc = jdbc;
        this.execution = execution;
        this.gateway = gateway;
        this.unit = unit;
        this.image = image;
    }

    @Override public void run(ApplicationArguments arguments) {
        if (image.isBlank()) return;
        var candidate = new ExecutionBindingService.WorkerUnit(unit, image, GenerationWorkerProtocol.POLICY);
        var existing = jdbc.query("""
            select unit_id, image_digest, policy_version from assistant_execution_worker_units where unit_id=?
            """, (rs, n) -> new ExecutionBindingService.WorkerUnit(rs.getString(1), rs.getString(2), rs.getString(3)), unit);
        if (!existing.isEmpty()) {
            if (!candidate.equals(existing.getFirst())) throw new IllegalStateException("Worker identity differs from registration");
            return;
        }
        var initial = new GenerationWorkerGateway.Checkpoint(unit, image, 0, null, null, null, null);
        String owner = UUID.randomUUID().toString();
        if (!gateway.requiresCheckpoint() || !gateway.ready(initial, owner))
            throw new IllegalStateException("Worker image and empty inventory must be verified before enrollment");
        var ticket = execution.registerUnit(candidate);
        // Recheck outside the DB transaction. A lost acknowledgement leaves the new slot fenced.
        if (!gateway.ready(initial, owner)) throw new IllegalStateException("Worker enrollment unconfirmed");
        execution.confirmUnitCleaned(ticket);
    }
}
