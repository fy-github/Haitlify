package com.haitlify.aitest.platform.assistant.execution;

import com.haitlify.aitest.platform.assistant.execution.GenerationDispatchService.Claim;
import com.haitlify.aitest.platform.assistant.execution.GenerationExecutionRepository.Attempt;
import com.haitlify.aitest.platform.assistant.execution.WorkerPoolGateway.Outcome;
import com.haitlify.aitest.platform.assistant.generation.tool.GenerationDraftTools;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionStatus;

/** One pre-provisioned unit. No automatic registration or attempt replay. */
@Component
@ConditionalOnProperty(name = {"app.assistant.execution.dispatch.enabled", "haitlify.assistant.worker.enabled"}, havingValue = "true")
public final class GenerationWorkerDispatcher {
    private static final Logger log = LoggerFactory.getLogger(GenerationWorkerDispatcher.class);
    private final String owner = "dispatch-" + UUID.randomUUID();
    private final GenerationDispatchService dispatch;
    private final ExecutionBindingService execution;
    private final GenerationExecutionRepository repository;
    private final GenerationExecutionCoordinator coordinator;
    private final GenerationWorkerGateway gateway;
    private final GenerationDraftTools tools;
    private final JdbcTemplate jdbc;
    private final String unit;
    private final Duration ttl;
    private final PlatformTransactionManager manager;

    public GenerationWorkerDispatcher(GenerationDispatchService dispatch, ExecutionBindingService execution,
            JdbcTemplate jdbc, PlatformTransactionManager manager, GenerationWorkerGateway gateway, GenerationDraftTools tools,
            @Value("${haitlify.assistant.worker.unit-id}") String unit,
            @Value("${haitlify.assistant.worker.ttl-seconds:300}") long ttlSeconds,
            @Value("${haitlify.assistant.worker.poll-ms:1000}") long pollMillis) {
        if (!unit.matches("[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}") || ttlSeconds < 1 || ttlSeconds > 300
                || pollMillis < 100 || pollMillis > 60000) throw new IllegalArgumentException("Invalid generation worker settings");
        this.dispatch = dispatch;
        this.manager = manager;
        this.execution = execution;
        this.jdbc = jdbc;
        this.repository = new GenerationExecutionRepository(jdbc, manager);
        this.coordinator = new GenerationExecutionCoordinator(execution, repository, gateway);
        this.gateway = gateway;
        this.tools = tools;
        this.unit = unit;
        this.ttl = Duration.ofSeconds(ttlSeconds);
    }

    private record Work(Claim claim, Attempt attempt) {
        ExecutionBindingService.Scope scope() {
            var b = attempt.binding();
            return new ExecutionBindingService.Scope(claim.actorId(), claim.tenantId(), claim.projectId(),
                claim.generationId(), b.bindingId(), b.leaseGeneration());
        }
    }

    @Scheduled(fixedDelayString = "${haitlify.assistant.worker.poll-ms:1000}")
    public void poll() {
        GenerationExecutionCoordinator.rejectAmbient();
        // Never take an intent while a restarted host cannot prove the last cleanup.
        // No network I/O under a DB lock. Reserve rechecks the same checkpoint.
        boolean checkHost = gateway.requiresCheckpoint();
        var checkpoint = checkHost ? repository.availableCheckpoint(unit) : null;
        if (checkHost && (checkpoint == null || !gateway.ready(checkpoint, owner))) return;
        Work work = repository.transaction.execute(tx -> reserve(tx, checkpoint));
        if (work == null) return;
        boolean generated = false;
        try {
            Attempt a = work.attempt();
            if ("AUTHORIZED".equals(coordinator.configure(a).status()) && live(work, false)) {
                generated = gateway.generate(new WorkerPoolGateway.Lease(a.binding(), a.ownerId(), a.incarnation()));
            }
        } catch (RuntimeException failure) {
            warn("generate", failure);
        } finally {
            finish(work, generated);
        }
    }

    // Unit first. claimNext joins this transaction: neither a stranded CLAIMED nor an
    // allocated binding can escape if the lease CAS or execution insert rolls back.
    private Work reserve(TransactionStatus tx, GenerationWorkerGateway.Checkpoint checkpoint) {
        if (jdbc.queryForList("""
            select unit_id from assistant_execution_worker_units where unit_id=? and active=true
                and cleanup_confirmed=true and current_binding_id is null and cleanup_epoch is null for update
            """, String.class, unit).isEmpty()) return null;
        if (checkpoint != null && !checkpoint.equals(repository.availableCheckpoint(unit))) return null;
        Claim c = dispatch.claimNext(owner).orElse(null);
        if (c == null) return null;
        // A revoked actor must not permanently block the queue. Undo the allocation
        // but retain the original claim locks and fence the denied request.
        Object beforeAllocation = tx.createSavepoint();
        Attempt a;
        try {
            var binding = execution.allocateLocked(new ExecutionBindingService.AllocationRequest(c.generationId(), unit, ttl));
            a = repository.insert(binding, owner);
        } catch (ExecutionBindingService.AuthorizationException denied) {
            tx.rollbackToSavepoint(beforeAllocation);
            require(jdbc.update("""
                update assistant_generation_dispatch_intents set status='UNKNOWN',updated_at=?
                 where generation_id=? and status='CLAIMED' and claim_owner=? and lease_id=? and lease_expires_at>?
                """, Instant.now(), c.generationId(), owner, c.leaseId(), Instant.now()) == 1);
            require(jdbc.update("update assistant_generations set state='UNKNOWN' where id=? and state='WAITING_WORKER'",
                c.generationId()) == 1);
            return null;
        }
        Instant now = Instant.now();
        require(jdbc.update("""
            update assistant_generation_dispatch_intents set status='RUNNING', updated_at=?
             where generation_id=? and status='CLAIMED' and claim_owner=? and lease_id=? and lease_expires_at>?
               and exists (select 1 from assistant_generations where id=? and actor_id=? and tenant_id=? and project_id=?)
            """, now, c.generationId(), owner, c.leaseId(), now, c.generationId(), c.actorId(), c.tenantId(), c.projectId()) == 1);
        return new Work(c, a);
    }

    private boolean live(Work work, boolean beginRevoke) {
        return repository.transaction.execute(s -> {
            execution.requireLiveGrant(work.attempt().binding(), work.scope());
            return work.attempt().withStatus("AUTHORIZED", null).equals(repository.findForUpdate(work.claim().generationId()))
                && owned(work.claim())
                && (!beginRevoke || repository.transition(work.attempt(), "AUTHORIZED", "REVOKING"));
        });
    }

    private boolean owned(Claim c) {
        return !jdbc.queryForList("""
            select generation_id from assistant_generation_dispatch_intents
             where generation_id=? and status='RUNNING' and claim_owner=? and lease_id=?
               and actor_id=? and tenant_id=? and project_id=? and task_type=? and target_revision=? for update
            """, String.class, c.generationId(), owner, c.leaseId(), c.actorId(), c.tenantId(), c.projectId(),
            c.taskType(), c.targetRevision()).isEmpty();
    }

    private void finish(Work work, boolean generated) {
        boolean completed = false;
        boolean revoking = false;
        Attempt a = work.attempt();
        try {
            // Keep RUNNING until the result is known. Never promote UNKNOWN back to READY.
            if (generated && live(work, true)) {
                revoking = true;
                var ack = coordinator.revokeEdges(a);
                if (ack.modelProxyRevoked() == Outcome.SUCCESS && ack.toolProxyRevoked() == Outcome.SUCCESS) {
                    publish(work, ack.epoch());
                    completed = true;
                    reconcileDeletion(ack);
                }
            }
        } catch (RuntimeException failure) {
            warn("completion", failure);
        } finally {
            if (!completed) {
                try {
                    if (!revoking) coordinator.revoke(a);
                } catch (RuntimeException failure) {
                    warn("revoke", failure);
                } finally {
                    fail(work, revoking);
                }
            }
        }
    }

    // READY is already committed. If evidence is unavailable, retain the fence.
    // The second observation runs outside transactions; only the receipt service
    // may commit the binding, attempt and unit changes together.
    private void reconcileDeletion(WorkerPoolGateway.CleanupReadback ack) {
        try {
            gateway.deletionEvidence(ack.lease(), ack.epoch()).ifPresent(receipt -> {
                var lease = ack.lease();
                var binding = lease.binding();
                require(receipt.ticket().equals(new ExecutionBindingService.CleanupTicket(
                    binding.workerUnitId(), binding.bindingId(), binding.leaseGeneration(), ack.epoch()))
                    && receipt.ownerId().equals(lease.ownerId()) && receipt.incarnation().equals(lease.incarnation()));
                var service = new WorkerCleanupReceiptService(jdbc, manager, execution, repository,
                    candidate -> gateway.verifyDeletion(ack.lease(), candidate));
                var result = service.submit(receipt);
                if (result.status() != WorkerCleanupReceiptService.ReceiptStatus.CLEANED)
                    log.warn("Generation worker cleanup unverified [{}]", result.status());
            });
        } catch (RuntimeException failure) {
            warn("cleanup verification", failure);
        }
    }

    private void publish(Work work, String epoch) {
        Claim c = work.claim();
        Attempt a = work.attempt();
        repository.transaction.executeWithoutResult(s -> {
            execution.requireRevoked(a.binding(), epoch, work.scope());
            require(a.withStatus("REVOKING", epoch).equals(repository.findForUpdate(c.generationId())) && owned(c));
            tools.requireReadback(work.scope(), c.targetRevision());
            require(repository.transition(a, "REVOKING", "QUARANTINED"));
            require(jdbc.update("update assistant_generations set state='READY' where id=? and state='RUNNING'",
                c.generationId()) == 1);
            require(setIntent(c, "COMPLETED"));
        });
    }

    private void fail(Work work, boolean revoking) {
        Claim c = work.claim();
        repository.transaction.executeWithoutResult(s -> {
            jdbc.update("""
                update assistant_generations set state='UNKNOWN' where id=? and state in ('CONFIGURING','RUNNING')
                """, c.generationId());
            if (revoking) repository.transition(work.attempt(), "REVOKING", "UNKNOWN");
            setIntent(c, "UNKNOWN");
        });
    }

    private boolean setIntent(Claim c, String status) {
        return jdbc.update("""
            update assistant_generation_dispatch_intents set status=?, updated_at=?
             where generation_id=? and status='RUNNING' and claim_owner=? and lease_id=?
            """, status, Instant.now(), c.generationId(), owner, c.leaseId()) == 1;
    }

    private static void require(boolean valid) {
        if (!valid) throw new ExecutionBindingService.AuthorizationException("Generation dispatch fence changed");
    }
    private static void warn(String phase, RuntimeException failure) {
        log.warn("Generation worker {} failed [{}]", phase, failure.getClass().getSimpleName());
    }
}
