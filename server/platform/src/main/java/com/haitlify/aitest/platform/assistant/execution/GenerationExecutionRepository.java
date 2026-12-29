package com.haitlify.aitest.platform.assistant.execution;

import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Durable one-attempt-per-generation state; no retry or takeover API. */
public final class GenerationExecutionRepository {
    final JdbcTemplate jdbc;
    final TransactionTemplate transaction;
    public GenerationExecutionRepository(JdbcTemplate jdbc, PlatformTransactionManager manager) {
        this.jdbc = jdbc; this.transaction = new TransactionTemplate(manager);
        this.transaction.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_READ_COMMITTED);
    }
    public record Attempt(ExecutionBindingService.Binding binding, String ownerId, String incarnation, String status, String cleanupEpoch) {
        Attempt withStatus(String next, String epoch) { return new Attempt(binding, ownerId, incarnation, next, epoch); }
    }
    /** Reconstruct only from committed release records. A missing/ambiguous record fences the slot. */
    GenerationWorkerGateway.Checkpoint availableCheckpoint(String unit) {
        var rows = jdbc.query("""
            select u.unit_id, u.image_digest, u.current_lease_generation,
                   r.owner_id, r.cleanup_epoch, r.evidence_digest, r.container_id
              from assistant_execution_worker_units u
              left join assistant_worker_cleanup_receipts r on r.worker_unit_id=u.unit_id
                and r.lease_generation=u.current_lease_generation
              left join assistant_generation_executions e on e.generation_id=r.generation_id
                and e.binding_id=r.binding_id and e.worker_unit_id=r.worker_unit_id
                and e.lease_generation=r.lease_generation and e.owner_id=r.owner_id
                and e.incarnation=r.incarnation and e.cleanup_epoch=r.cleanup_epoch
                and e.image_digest=u.image_digest and e.policy_version=u.policy_version
              left join assistant_execution_bindings b on b.id=e.binding_id
                and b.generation_id=e.generation_id and b.worker_unit_id=u.unit_id
                and b.lease_generation=e.lease_generation
             where u.unit_id=? and u.active=true and u.cleanup_confirmed=true
               and u.current_binding_id is null and u.cleanup_epoch is null
               and ((u.current_lease_generation=0 and r.receipt_id is null)
                 or (u.current_lease_generation>0 and e.status='CLEANED' and b.state='CLEANED'
                  and r.status='CLEANED' and r.verifier_result='VERIFIED'
                  and r.container_absent=true and r.network_absent=true))
               and exists (select 1 from assistant_generation_dispatch_intents i
                    where i.status='PENDING' or (i.status='CLAIMED' and i.lease_expires_at<=?))
            """, (rs, n) -> new GenerationWorkerGateway.Checkpoint(rs.getString(1), rs.getString(2),
                rs.getLong(3), rs.getString(4), rs.getString(5), rs.getString(6), rs.getString(7)),
            unit, Instant.now());
        return rows.size() == 1 ? rows.getFirst() : null;
    }
    public Attempt find(String generation) {
        return jdbc.query("select * from assistant_generation_executions where generation_id=?", (r,n) -> attempt(r), generation).stream().findFirst().orElse(null);
    }
    Attempt findForUpdate(String generation) {
        return jdbc.query("select * from assistant_generation_executions where generation_id=? for update", (r,n) -> attempt(r), generation).stream().findFirst().orElse(null);
    }
    private Attempt attempt(java.sql.ResultSet r) throws java.sql.SQLException {
        return new Attempt(new ExecutionBindingService.Binding(r.getString("binding_id"), r.getString("generation_id"), r.getString("worker_unit_id"),
                r.getLong("lease_generation"), r.getString("image_digest"), r.getString("policy_version"), r.getTimestamp("expires_at").toInstant()),
            r.getString("owner_id"), r.getString("incarnation"), r.getString("status"), r.getString("cleanup_epoch"));
    }
    boolean transition(Attempt a, String from, String to) {
        return jdbc.update("update assistant_generation_executions set status=? where generation_id=? and binding_id=? and lease_generation=? and incarnation=? and owner_id=? and status=?",
            to, a.binding().generationId(), a.binding().bindingId(), a.binding().leaseGeneration(), a.incarnation(), a.ownerId(), from) == 1;
    }
    boolean beginCleanup(Attempt a) {
        return transaction.execute(s -> {
            jdbc.queryForList("select id from assistant_generations where id=? for update", a.binding().generationId());
            int changed = jdbc.update("update assistant_generation_executions set status='REVOKING' where generation_id=? and binding_id=? and worker_unit_id=? and lease_generation=? and incarnation=? and owner_id=? and status in ('CONFIGURING','CONFIGURE_SENT','GRANT_ISSUED','AUTHORIZED','UNKNOWN','QUARANTINED')",
                a.binding().generationId(), a.binding().bindingId(), a.binding().workerUnitId(), a.binding().leaseGeneration(), a.incarnation(), a.ownerId());
            if (changed == 1) failInProgress(a.binding().generationId());
            return changed == 1;
        });
    }
    void cleanupEpoch(Attempt a, String epoch) {
        if (jdbc.update("update assistant_generation_executions set cleanup_epoch=? where generation_id=? and incarnation=? and status='REVOKING'", epoch, a.binding().generationId(), a.incarnation()) != 1)
            throw new ExecutionBindingService.AuthorizationException("Cleanup changed");
    }
    long actor(Attempt a) {
        return jdbc.queryForObject("select actor_id from assistant_generations where id=?", Long.class, a.binding().generationId());
    }
    void authorize(Attempt a) {
        if (!transition(a, "CONFIGURE_SENT", "GRANT_ISSUED")) throw new ExecutionBindingService.AuthorizationException("Stale configure result");
        if (jdbc.update("update assistant_generations set state='RUNNING' where id=? and state='CONFIGURING'", a.binding().generationId()) != 1)
            throw new ExecutionBindingService.AuthorizationException("Generation no longer configuring");
    }
    void quarantine(Attempt a) { fence(a, "QUARANTINED"); }
    /** A fresh transaction can persist uncertainty even when the quarantine write rolled back. */
    void unknown(Attempt a) { fence(a, "UNKNOWN"); }
    void markCleaned(WorkerCleanupReceiptService.CleanupIdentity identity) {
        int changed = jdbc.update("update assistant_generation_executions set status='CLEANED' where generation_id=? and binding_id=? and worker_unit_id=? and lease_generation=? and incarnation=? and owner_id=? and cleanup_epoch=? and status in ('QUARANTINED','UNKNOWN','VERIFIED')",
            identity.generationId(), identity.bindingId(), identity.workerUnitId(), identity.leaseGeneration(), identity.incarnation(), identity.ownerId(), identity.cleanupEpoch());
        if (changed != 1) throw new ExecutionBindingService.AuthorizationException("Execution cleanup identity changed");
    }
    void markUnknown(WorkerCleanupReceiptService.CleanupIdentity identity) {
        transaction.executeWithoutResult(s -> fence(identity, "UNKNOWN"));
    }
    void markQuarantined(WorkerCleanupReceiptService.CleanupIdentity identity) {
        transaction.executeWithoutResult(s -> fence(identity, "QUARANTINED"));
    }
    private void failInProgress(String generation) {
        jdbc.update("update assistant_generations set state='UNKNOWN' where id=? and state in ('CONFIGURING','RUNNING')", generation);
    }
    private void fence(Attempt a, String status) {
        transaction.executeWithoutResult(s -> {
            failInProgress(a.binding().generationId());
            if (jdbc.update("update assistant_generation_executions set status=? where generation_id=? and binding_id=? and lease_generation=? and incarnation=? and owner_id=? and status<>'CLEANED'",
                status, a.binding().generationId(), a.binding().bindingId(), a.binding().leaseGeneration(), a.incarnation(), a.ownerId()) != 1)
                throw new ExecutionBindingService.AuthorizationException("Execution fence changed");
        });
    }
    private void fence(WorkerCleanupReceiptService.CleanupIdentity i, String status) {
        failInProgress(i.generationId());
        if (jdbc.update("update assistant_generation_executions set status=? where generation_id=? and binding_id=? and worker_unit_id=? and lease_generation=? and incarnation=? and owner_id=? and (cleanup_epoch=? or (cleanup_epoch is null and ? is null)) and status<>'CLEANED'",
            status, i.generationId(), i.bindingId(), i.workerUnitId(), i.leaseGeneration(), i.incarnation(), i.ownerId(), i.cleanupEpoch(), i.cleanupEpoch()) != 1)
            throw new ExecutionBindingService.AuthorizationException("Execution fence changed");
    }
    Attempt insert(ExecutionBindingService.Binding b, String owner) {
        String incarnation = UUID.randomUUID().toString();
        jdbc.update("insert into assistant_generation_executions(generation_id,binding_id,worker_unit_id,lease_generation,image_digest,policy_version,expires_at,owner_id,incarnation,status) values (?,?,?,?,?,?,?,?,?,'CONFIGURING')",
            b.generationId(), b.bindingId(), b.workerUnitId(), b.leaseGeneration(), b.imageDigest(), b.policyVersion(), b.expiresAt(), owner, incarnation);
        if (jdbc.update("update assistant_generations set state='CONFIGURING' where id=? and state='WAITING_WORKER'", b.generationId()) != 1)
            throw new ExecutionBindingService.AuthorizationException("Generation claim changed");
        return find(b.generationId());
    }
}
