package com.haitlify.aitest.platform.assistant.execution;

import java.time.Instant;
import java.util.Optional;
import java.util.regex.Pattern;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Claims durable generation dispatch intents only.
 *
 * <p>This is deliberately not a worker launcher or execution coordinator. A
 * claim changes only the intent ledger. External I/O, binding allocation,
 * capability grants and generation state transitions belong to a later,
 * owner-fenced dispatcher stage.</p>
 */
@Service
@ConditionalOnProperty(name = "app.assistant.execution.dispatch.enabled", havingValue = "true")
public final class GenerationDispatchService {
    private static final Pattern OWNER = Pattern.compile("[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}");

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;

    public GenerationDispatchService(JdbcTemplate jdbc, PlatformTransactionManager manager) {
        this.jdbc = jdbc;
        this.transaction = new TransactionTemplate(manager);
        this.transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
    }

    public record Claim(String generationId, long actorId, long projectId, long tenantId,
                        String taskType, String targetRevision, String ownerId, Instant claimedAt) {}

    /**
     * Atomically claims the oldest eligible pending intent. No caller may infer
     * that this means a worker exists or that execution has started.
     */
    public Optional<Claim> claimNext(String ownerId) {
        requireOwner(ownerId);
        return transaction.execute(status -> {
            var rows = jdbc.query("""
                select i.generation_id, i.actor_id, i.project_id, i.tenant_id,
                       i.task_type, i.target_revision
                  from assistant_generation_dispatch_intents i
                  join assistant_generations g on g.id = i.generation_id
             left join assistant_generation_executions e on e.generation_id = i.generation_id
                 where i.status = 'PENDING'
                   and g.state = 'WAITING_WORKER'
                   and e.generation_id is null
              order by i.created_at, i.generation_id
                 limit 1
                 for update
                """, (rs, rowNum) -> new Pending(
                    rs.getString("generation_id"), rs.getLong("actor_id"),
                    rs.getLong("project_id"), rs.getLong("tenant_id"),
                    rs.getString("task_type"), rs.getString("target_revision")));
            if (rows.isEmpty()) return Optional.empty();

            Instant claimedAt = Instant.now();
            Pending pending = rows.getFirst();
            int updated = jdbc.update("""
                update assistant_generation_dispatch_intents
                   set status='CLAIMED', claim_owner=?, claimed_at=?, updated_at=?
                 where generation_id=? and status='PENDING'
                """, ownerId, claimedAt, claimedAt, pending.generationId());
            if (updated != 1) return Optional.empty();
            return Optional.of(new Claim(pending.generationId(), pending.actorId(), pending.projectId(),
                pending.tenantId(), pending.taskType(), pending.targetRevision(), ownerId, claimedAt));
        });
    }

    /** Claims one specific pending intent, used by owner-aware reconciliation. */
    public Optional<Claim> claim(String generationId, String ownerId) {
        requireId(generationId);
        requireOwner(ownerId);
        return transaction.execute(status -> {
            var rows = jdbc.query("""
                select i.generation_id, i.actor_id, i.project_id, i.tenant_id,
                       i.task_type, i.target_revision
                  from assistant_generation_dispatch_intents i
                  join assistant_generations g on g.id = i.generation_id
             left join assistant_generation_executions e on e.generation_id = i.generation_id
                 where i.generation_id=? and i.status='PENDING'
                   and g.state='WAITING_WORKER' and e.generation_id is null
                 for update
                """, (rs, rowNum) -> new Pending(
                    rs.getString("generation_id"), rs.getLong("actor_id"),
                    rs.getLong("project_id"), rs.getLong("tenant_id"),
                    rs.getString("task_type"), rs.getString("target_revision")), generationId);
            if (rows.isEmpty()) return Optional.empty();
            Instant claimedAt = Instant.now();
            Pending pending = rows.getFirst();
            int updated = jdbc.update("""
                update assistant_generation_dispatch_intents
                   set status='CLAIMED', claim_owner=?, claimed_at=?, updated_at=?
                 where generation_id=? and status='PENDING'
                """, ownerId, claimedAt, claimedAt, pending.generationId());
            if (updated != 1) return Optional.empty();
            return Optional.of(new Claim(pending.generationId(), pending.actorId(), pending.projectId(),
                pending.tenantId(), pending.taskType(), pending.targetRevision(), ownerId, claimedAt));
        });
    }

    private record Pending(String generationId, long actorId, long projectId, long tenantId,
                           String taskType, String targetRevision) {}

    private static void requireOwner(String ownerId) {
        if (ownerId == null || !OWNER.matcher(ownerId).matches()) {
            throw new IllegalArgumentException("Invalid dispatcher owner");
        }
    }

    private static void requireId(String generationId) {
        if (generationId == null || !OWNER.matcher(generationId).matches()) {
            throw new IllegalArgumentException("Invalid generation id");
        }
    }

}
