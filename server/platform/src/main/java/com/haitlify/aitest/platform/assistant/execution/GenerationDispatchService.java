package com.haitlify.aitest.platform.assistant.execution;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;

import org.springframework.beans.factory.annotation.Value;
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
    private static final Pattern GENERATION_ID = Pattern.compile(
        "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final long leaseSeconds;

    public GenerationDispatchService(JdbcTemplate jdbc, PlatformTransactionManager manager,
                                     @Value("${app.assistant.execution.dispatch.lease-seconds:60}") long leaseSeconds) {
        if (leaseSeconds <= 0) throw new IllegalArgumentException("Dispatch lease must be positive");
        this.jdbc = jdbc;
        this.transaction = new TransactionTemplate(manager);
        this.transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        this.leaseSeconds = leaseSeconds;
    }

    public record Claim(String generationId, long actorId, long projectId, long tenantId,
                        String taskType, String targetRevision, String ownerId, Instant claimedAt,
                        String leaseId, Instant leaseExpiresAt) {}

    /**
     * Atomically claims the oldest eligible pending intent. Expired claims are
     * reclaimed in the same transaction before selecting work.
     */
    public Optional<Claim> claimNext(String ownerId) {
        requireOwner(ownerId);
        return transaction.execute(status -> {
            Instant now = databaseInstant(Instant.now());
            reclaimExpired(now);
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
            return claimPending(rows.getFirst(), ownerId, now);
        });
    }

    /** Claims one specific pending intent, used by owner-aware reconciliation. */
    public Optional<Claim> claim(String generationId, String ownerId) {
        requireId(generationId);
        requireOwner(ownerId);
        return transaction.execute(status -> {
            Instant now = databaseInstant(Instant.now());
            reclaimExpired(generationId, now);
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
            return claimPending(rows.getFirst(), ownerId, now);
        });
    }

    /** Returns expired claims to the durable queue without touching generation state. */
    public int reclaimExpired() {
        return transaction.execute(status -> reclaimExpired(databaseInstant(Instant.now())));
    }

    private Optional<Claim> claimPending(Pending pending, String ownerId, Instant claimedAt) {
        String leaseId = UUID.randomUUID().toString();
        Instant leaseExpiresAt = claimedAt.plusSeconds(leaseSeconds);
        int updated = jdbc.update("""
            update assistant_generation_dispatch_intents
               set status='CLAIMED', claim_owner=?, claimed_at=?, lease_id=?, lease_expires_at=?, updated_at=?
             where generation_id=? and status='PENDING'
            """, ownerId, claimedAt, leaseId, leaseExpiresAt, claimedAt, pending.generationId());
        if (updated != 1) return Optional.empty();
        return Optional.of(new Claim(pending.generationId(), pending.actorId(), pending.projectId(),
            pending.tenantId(), pending.taskType(), pending.targetRevision(), ownerId, claimedAt,
            leaseId, leaseExpiresAt));
    }

    private record Pending(String generationId, long actorId, long projectId, long tenantId,
                           String taskType, String targetRevision) {}

    private static void requireOwner(String ownerId) {
        if (ownerId == null || !OWNER.matcher(ownerId).matches()) {
            throw new IllegalArgumentException("Invalid dispatcher owner");
        }
    }

    private static Instant databaseInstant(Instant value) {
        return value.truncatedTo(ChronoUnit.MICROS);
    }

    private static void requireId(String generationId) {
        if (generationId == null || !GENERATION_ID.matcher(generationId).matches()) {
            throw new IllegalArgumentException("Invalid generation id");
        }
    }

    private int reclaimExpired(Instant now) {
        return jdbc.update("""
            update assistant_generation_dispatch_intents
               set status='PENDING', claim_owner=NULL, claimed_at=NULL,
                   lease_id=NULL, lease_expires_at=NULL, updated_at=?
             where status='CLAIMED' and lease_expires_at is not null and lease_expires_at <= ?
            """, now, now);
    }

    private int reclaimExpired(String generationId, Instant now) {
        return jdbc.update("""
            update assistant_generation_dispatch_intents
               set status='PENDING', claim_owner=NULL, claimed_at=NULL,
                   lease_id=NULL, lease_expires_at=NULL, updated_at=?
             where generation_id=? and status='CLAIMED'
               and lease_expires_at is not null and lease_expires_at <= ?
            """, now, generationId, now);
    }

}
