package com.haitlify.aitest.platform.assistant.execution;

import static org.assertj.core.api.Assertions.*;
import com.haitlify.aitest.platform.assistant.execution.WorkerCleanupReceiptService.*;
import com.haitlify.aitest.platform.assistant.generation.tool.GenerationDraftTools;
import com.haitlify.aitest.platform.security.SecretCipher;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = {
    "APP_SECRET_KEY=MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=",
    "app.assistant.execution.dispatch.enabled=true",
    "spring.datasource.url=jdbc:h2:mem:dispatch-worker;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
})
@ActiveProfiles("test")
class GenerationWorkerDispatcherTest {
    @Autowired JdbcTemplate jdbc;
    @Autowired ExecutionBindingService execution;
    @Autowired SecretCipher cipher;
    @Autowired ObjectMapper json;
    @Autowired GenerationDraftTools tools;
    long actor, tenant, project;
    String generation, unit, token, snapshot;
    @Autowired PlatformTransactionManager manager;
    @Autowired GenerationDispatchService dispatch;

    @BeforeEach void seed() throws Exception {
        var now = Instant.now();
        String suffix = UUID.randomUUID().toString();
        jdbc.update("insert into platform_users(username,password_hash,role,enabled,created_at,updated_at) values (?,'unused','EDITOR',true,?,?)", suffix, now, now);
        actor = jdbc.queryForObject("select id from platform_users where username=?", Long.class, suffix);
        jdbc.update("insert into tenants(code,name,active,created_at,updated_at) values (?,'Tools',true,?,?)", suffix, now, now);
        tenant = jdbc.queryForObject("select id from tenants where code=?", Long.class, suffix);
        jdbc.update("insert into projects(code,name,description,active,tenant_id,created_at,updated_at) values (?,'Tools','',true,?,?,?)", suffix, tenant, now, now);
        project = jdbc.queryForObject("select id from projects where code=?", Long.class, suffix);
        jdbc.update("insert into tenant_members(tenant_id,username,created_at) values (?,?,?)", tenant, suffix, now);
        jdbc.update("insert into project_members(project_id,username,created_at) values (?,?,?)", project, suffix, now);
        generation = UUID.randomUUID().toString();
        snapshot = json.writeValueAsString(new TreeMap<>(Map.of("requestId", suffix, "projectId", project,
            "requirementRef", "requirement:immutable", "requirementText", "Immutable requirement\n| A | B |\n| --- | --- |\n| x | y |",
            "targetUrl", "https://example.com/app", "targetRevision", "v1")));
        jdbc.update("insert into assistant_generations(id,actor_id,project_id,tenant_id,request_id,payload_digest,snapshot_ciphertext,state,created_at) values (?,?,?,?,?,?,?,'WAITING_WORKER',?)",
            generation, actor, project, tenant, suffix, hash(snapshot), cipher.encrypt(snapshot), now);
        unit = "unit-" + suffix;
        execution.confirmUnitCleaned(execution.registerUnit(new ExecutionBindingService.WorkerUnit(unit, "sha256:" + "a".repeat(64), "policy-v1")));
        jdbc.update("""
            insert into assistant_generation_dispatch_intents(generation_id,actor_id,project_id,tenant_id,
                task_type,target_revision,status,created_at,updated_at)
            values (?,?,?,?,'web_case_generation','v1','PENDING',?,?)
            """, generation, actor, project, tenant, now, now);
    }

    @AfterEach void retireUnconsumedFixture() {
        jdbc.update("update assistant_generation_dispatch_intents set status='FAILED' where generation_id=? and status in ('CLAIMED','PENDING')", generation);
    }

    @Test void cleanupNeverClobbersConcurrentGenerationDecision() {
        var coordinator = new GenerationExecutionCoordinator(execution, new GenerationExecutionRepository(jdbc, manager), WorkerPoolGateway.disabled());
        var attempt = coordinator.claim(generation, unit, unit, Duration.ofMinutes(1));
        assertThat(jdbc.update("update assistant_generations set state='CANCELLED' where id=?", generation)).isOne();
        coordinator.revoke(attempt);
        assertThat(state()).isEqualTo("CANCELLED");
    }

    String state() {
        return jdbc.queryForObject("select state from assistant_generations where id=?", String.class, generation);
    }

    private final List<String> calls = new ArrayList<>();
    private String fault = "none";
    private final GenerationWorkerGateway gateway = new GenerationWorkerGateway() {
        public boolean requiresCheckpoint() { return fault.startsWith("checkpoint-"); }
        public boolean ready(Checkpoint previous, String owner) {
            record("ready");
            assertThat(previous.unit()).isEqualTo(unit);
            assertThat(previous.lease()).isZero();
            assertThat(previous.digest()).isNull();
            if (fault.equals("checkpoint-change")) {
                jdbc.update("update assistant_execution_worker_units set cleanup_confirmed=false where unit_id=?", unit);
            }
            return !fault.equals("checkpoint-offline");
        }
        private void record(String step) {
            assertThat(TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
            calls.add(step);
        }
        public PairReadback configure(Lease lease) {
            record("configure");
            assertThat(state()).isEqualTo("CONFIGURING");
            assertThat(intent()).isEqualTo("RUNNING");
            assertThat(dispatch.claim(generation, "other")).isEmpty();
            return new PairReadback(lease, Outcome.SUCCESS, Outcome.SUCCESS);
        }
        public PairReadback readback(Lease lease) {
            record("readback");
            return new PairReadback(lease, Outcome.SUCCESS, fault.equals("prepare") ? Outcome.UNKNOWN : Outcome.SUCCESS);
        }
        public Outcome acceptGrant(Lease lease, ExecutionBindingService.RawToken raw) {
            record("grant");
            token = raw.reveal();
            assertThat(execution.inspectAuthorizedGrant(token, "generation_context").scope().bindingId()).isEqualTo(lease.binding().bindingId());
            if (fault.equals("early")) {
                tools.context(token);
                tools.create(token, spec());
                tools.get(token);
            }
            if (fault.equals("stale")) execution.revoke(lease.binding().bindingId());
            return fault.equals("grant") ? Outcome.UNKNOWN : Outcome.SUCCESS;
        }
        public boolean generate(Lease lease) {
            record("generate");
            assertThat(state()).isEqualTo("RUNNING");
            assertThat(attempt().status()).isEqualTo("AUTHORIZED");
            if (fault.equals("text") || fault.equals("early")) return true;
            if (!fault.equals("order")) tools.context(token);
            var draft = tools.create(token, spec());
            if (fault.equals("order")) tools.context(token);
            if (!fault.equals("missingGet")) assertThat(tools.get(token)).isEqualTo(draft);
            switch (fault) {
                case "throw" -> throw new IllegalStateException(token);
                case "cancel" -> jdbc.update("update assistant_generations set state='CANCELLED' where id=?", generation);
                case "revision" -> jdbc.update("update assistant_draft set revision=2 where draft_id=?", draft.draftId());
                case "spec" -> jdbc.update("update assistant_draft set draft_json='{}' where draft_id=?", draft.draftId());
                case "binding" -> jdbc.update("update assistant_generation_drafts set binding_id='other' where generation_id=?", generation);
                case "lease" -> jdbc.update("update assistant_generation_dispatch_intents set lease_id=? where generation_id=?", UUID.randomUUID().toString(), generation);
                case "expiredClaim" -> {
                    jdbc.update("update assistant_generation_dispatch_intents set lease_expires_at=? where generation_id=?", Instant.EPOCH.plusSeconds(1), generation);
                    dispatch.reclaimExpired();
                    assertThat(intent()).isEqualTo("RUNNING");
                }
            }
            return !fault.equals("negative");
        }
        public CleanupReadback revoke(Lease lease, String epoch) {
            record("revoke");
            assertThat(state()).isNotEqualTo("READY");
            assertThat(intent()).isNotEqualTo("COMPLETED");
            assertThat(attempt().cleanupEpoch()).isEqualTo(epoch);
            if (token != null) assertThatThrownBy(() -> tools.context(token)).isInstanceOf(ExecutionBindingService.AuthorizationException.class);
            if (fault.equals("revokeThrow")) throw new IllegalStateException(token);
            if (fault.equals("authority")) jdbc.update("update platform_users set enabled=false where id=?", actor);
            if (fault.equals("race")) jdbc.update("update assistant_generations set state='UNKNOWN' where id=?", generation);
            if (fault.equals("intentRace")) jdbc.update("update assistant_generation_dispatch_intents set status='FAILED' where generation_id=?", generation);
            return new CleanupReadback(lease, fault.equals("epoch") ? "wrong" : epoch,
                fault.equals("model") ? Outcome.UNKNOWN : Outcome.SUCCESS, fault.equals("tool") ? Outcome.UNKNOWN : Outcome.SUCCESS);
        }

        public Optional<CleanupReceipt> deletionEvidence(Lease lease, String epoch) {
            if (!fault.startsWith("cleanup-")) return Optional.empty();
            record("evidence");
            assertThat(state()).isEqualTo("READY");
            assertThat(attempt().status()).isEqualTo("QUARANTINED");
            isolated();
            var binding = lease.binding();
            var ticket = new ExecutionBindingService.CleanupTicket(unit, binding.bindingId(),
                binding.leaseGeneration(), fault.equals("cleanup-stale") ? UUID.randomUUID().toString() : epoch);
            var cid = UUID.randomUUID().toString();
            return Optional.of(new CleanupReceipt(UUID.randomUUID().toString(), ticket, lease.ownerId(), lease.incarnation(),
                new ResourceIdentities(cid, "mode:none", Map.of("slot", unit)),
                new DeletionReadback(true, true), new Evidence("evidence://" + cid, binding.imageDigest())));
        }

        public VerificationResult verifyDeletion(Lease lease, CleanupReceipt receipt) {
            record("verify");
            isolated();
            if (fault.equals("cleanup-lost")) throw new IllegalStateException();
            return fault.equals("cleanup-refused") ? VerificationResult.FAILED : VerificationResult.VERIFIED;
        }
    };

    GenerationWorkerDispatcher worker() {
        return new GenerationWorkerDispatcher(dispatch, execution, jdbc, manager, gateway, tools, unit, 300, 1000);
    }
    String intent() {
        return jdbc.queryForObject("select status from assistant_generation_dispatch_intents where generation_id=?", String.class, generation);
    }
    GenerationExecutionRepository.Attempt attempt() {
        return new GenerationExecutionRepository(jdbc, manager).find(generation);
    }
    void isolated() {
        assertThat(jdbc.queryForObject("select cleanup_confirmed from assistant_execution_worker_units where unit_id=?", Boolean.class, unit)).isFalse();
        assertThat(jdbc.queryForObject("select count(*) from assistant_execution_grants where binding_id=? and revoked=false", Integer.class, attempt().binding().bindingId())).isZero();
    }

    @ParameterizedTest
    @ValueSource(strings={"cleanup-stale", "cleanup-lost", "cleanup-refused", "cleanup-commit", "cleanup-ok"})
    void onlyVerifiedAndCommittedCleanupReleasesTheSlot(String outcome) {
        fault = outcome;
        String constraint = "deny_" + generation.replace("-", "");
        if (outcome.equals("cleanup-commit")) jdbc.execute(
            "alter table assistant_worker_cleanup_receipts add constraint " + constraint
                + " check (generation_id <> '" + generation + "' or status <> 'CLEANED')");
        try {
            worker().poll();
            assertThat(state()).isEqualTo("READY");
            assertThat(intent()).isEqualTo("COMPLETED");
            assertThat(calls).endsWith(outcome.equals("cleanup-stale") ? "evidence" : "verify");
            if (outcome.equals("cleanup-ok")) {
                assertThat(attempt().status()).isEqualTo("CLEANED");
                assertThat(jdbc.queryForObject("select cleanup_confirmed from assistant_execution_worker_units where unit_id=?",
                    Boolean.class, unit)).isTrue();
            } else {
                isolated();
                assertThat(attempt().status()).isIn("UNKNOWN", "QUARANTINED");
                assertThat(jdbc.queryForObject("select count(*) from assistant_worker_cleanup_receipts where generation_id=? and status='CLEANED'",
                    Integer.class, generation)).isZero();
            }
        } finally {
            if (outcome.equals("cleanup-commit"))
                jdbc.execute("alter table assistant_worker_cleanup_receipts drop constraint " + constraint);
        }
    }

    @ParameterizedTest
    @ValueSource(strings={"checkpoint-offline", "checkpoint-change"})
    void unsuccessfulReadinessOrChangedUnitCannotConsumeTheRequest(String failure) {
        fault = failure;
        worker().poll();
        assertThat(calls).containsExactly("ready");
        assertThat(intent()).isEqualTo("PENDING");
        assertThat(state()).isEqualTo("WAITING_WORKER");
        assertThat(attempt()).isNull();
        assertThat(jdbc.queryForObject("select count(*) from assistant_execution_bindings where generation_id=?",
            Integer.class, generation)).isZero();
        if (failure.equals("checkpoint-offline")) {
            fault = "checkpoint-online";
            worker().poll();
            assertThat(state()).isEqualTo("READY");
            assertThat(calls).containsExactly("ready", "ready", "configure", "readback", "grant", "generate", "revoke");
        }
    }

    @Test void generatesOnceAfterGrantAndOnlyPublishesAfterRevocation() {
        worker().poll();
        worker().poll();
        assertThat(calls).containsExactly("configure", "readback", "grant", "generate", "revoke");
        assertThat(state()).isEqualTo("READY");
        assertThat(intent()).isEqualTo("COMPLETED");
        assertThat(attempt().status()).isEqualTo("QUARANTINED");
        assertThat(jdbc.queryForObject("""
            select count(*) from assistant_generation_executions e join assistant_generation_drafts p
              on p.generation_id=e.generation_id and p.binding_id=e.binding_id and p.lease_generation=e.lease_generation
             where e.generation_id=? and e.context_digest=p.snapshot_digest and e.created_draft_id=p.draft_id
               and e.readback_digest=p.provenance_digest and e.readback_revision=1
            """, Integer.class, generation)).isOne();
        assertThat(jdbc.queryForObject("select state from assistant_draft where project_id=?", String.class, project)).isEqualTo("DRAFT");
        isolated();
    }

    @ParameterizedTest @ValueSource(strings={"prepare", "grant", "text", "missingGet", "order", "throw", "negative",
        "revision", "spec", "binding", "early", "stale", "authority", "epoch", "model", "tool", "revokeThrow", "cancel", "race", "intentRace", "lease"})
    void uncertaintyCannotPublishOrOverwriteConcurrentDecisions(String failure) {
        fault = failure;
        worker().poll();
        worker().poll();
        assertThat(state()).isEqualTo(fault.equals("cancel") ? "CANCELLED" : "UNKNOWN");
        assertThat(intent()).isEqualTo(switch (fault) { case "intentRace" -> "FAILED"; case "lease" -> "RUNNING"; default -> "UNKNOWN"; });
        assertThat(Collections.frequency(calls, "generate")).isEqualTo(Set.of("prepare", "grant", "stale").contains(fault) ? 0 : 1);
        assertThat(Collections.frequency(calls, "revoke")).isOne();
        isolated();
    }

    @Test void bothPropertiesAreRequiredAndSpringInjectsTheGateway() {
        var runner = new org.springframework.boot.test.context.runner.ApplicationContextRunner()
            .withUserConfiguration(GenerationWorkerDispatcher.class)
            .withBean(GenerationDispatchService.class, () -> dispatch)
            .withBean(ExecutionBindingService.class, () -> execution)
            .withBean(JdbcTemplate.class, () -> jdbc)
            .withBean(PlatformTransactionManager.class, () -> manager)
            .withBean(GenerationDraftTools.class, () -> tools)
            .withBean(GenerationWorkerGateway.class, () -> gateway)
            .withPropertyValues("haitlify.assistant.worker.unit-id=" + unit);
        String enabled = "haitlify.assistant.worker.enabled=true";
        String ledger = "app.assistant.execution.dispatch.enabled=true";
        runner.run(ctx -> assertThat(ctx).doesNotHaveBean(GenerationWorkerDispatcher.class));
        runner.withPropertyValues(enabled).run(ctx -> assertThat(ctx).doesNotHaveBean(GenerationWorkerDispatcher.class));
        runner.withPropertyValues(ledger).run(ctx -> assertThat(ctx).doesNotHaveBean(GenerationWorkerDispatcher.class));
        runner.withPropertyValues(enabled, ledger).run(ctx -> ctx.getBean(GenerationWorkerDispatcher.class).poll());
        assertThat(intent()).isEqualTo("COMPLETED");
    }

    @Test void claimFailureRollsBackAllocationAndAttemptBeforeIo() {
        String constraint = "fail_" + generation.replace("-", "");
        jdbc.execute("alter table assistant_generation_dispatch_intents add constraint " + constraint
            + " check (generation_id <> '" + generation + "' or status <> 'RUNNING')");
        try {
            assertThatThrownBy(() -> worker().poll()).isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
            assertThat(state()).isEqualTo("WAITING_WORKER");
            assertThat(intent()).isEqualTo("PENDING");
            assertThat(attempt()).isNull();
            assertThat(jdbc.queryForObject("select count(*) from assistant_execution_bindings where generation_id=?", Integer.class, generation)).isZero();
            assertThat(calls).isEmpty();
        } finally { jdbc.execute("alter table assistant_generation_dispatch_intents drop constraint " + constraint); }
    }

    @Test void concurrentPollersOnlyAllocateAndGenerateOnce() throws Exception {
        var barrier = new java.util.concurrent.CyclicBarrier(2);
        java.util.concurrent.Callable<Void> poll = () -> {
            barrier.await(5, java.util.concurrent.TimeUnit.SECONDS);
            worker().poll();
            return null;
        };
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var a = pool.submit(poll);
            var b = pool.submit(poll);
            a.get(10, java.util.concurrent.TimeUnit.SECONDS);
            b.get(10, java.util.concurrent.TimeUnit.SECONDS);
        }
        assertThat(calls).containsExactly("configure", "readback", "grant", "generate", "revoke");
        assertThat(intent()).isEqualTo("COMPLETED");
    }

    @Test void lostAuthorityBeforeAllocationDoesNotPoisonTheHeadOfTheQueue() {
        jdbc.update("update platform_users set enabled=false where id=?", actor);
        worker().poll();
        assertThat(state()).isEqualTo("UNKNOWN");
        assertThat(intent()).isEqualTo("UNKNOWN");
        assertThat(attempt()).isNull();
        assertThat(calls).isEmpty();
        assertThat(jdbc.queryForObject("select count(*) from assistant_execution_bindings where generation_id=?", Integer.class, generation)).isZero();
    }

    @Test void unavailableUnitDoesNotConsumePendingWork() {
        jdbc.update("update assistant_execution_worker_units set cleanup_confirmed=false where unit_id=?", unit);
        worker().poll();
        assertThat(intent()).isEqualTo("PENDING");
        assertThat(attempt()).isNull();
        assertThat(calls).isEmpty();
    }

    @Test void consumedDispatchLeaseIsNotReclaimable() {
        fault = "expiredClaim";
        worker().poll();
        assertThat(calls).containsOnlyOnce("generate");
        assertThat(dispatch.claim(generation, "replacement")).isEmpty();
        assertThat(intent()).isEqualTo("COMPLETED");
    }

    String spec() {
        return """
            {"id":"case-1","name":"Visible content","startUrl":"https://example.com/app","steps":[
              {"id":"check","action":"assertVisible","target":"#content","value":null}]}
            """;
    }

    static String hash(String text) throws Exception {
        return HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(text.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    }
}
