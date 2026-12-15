package com.haitlify.aitest.platform.assistant.conversation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.haitlify.aitest.platform.security.SecretCipher;
import com.haitlify.aitest.platform.assistant.execution.GenerationDispatchService;

@SpringBootTest(properties = {
    "app.assistant.conversation.enabled=true", "app.assistant.hermes.transport=tcp",
    "app.assistant.execution.dispatch.enabled=true",
    "app.security.enabled=false",
    "APP_SECRET_KEY=MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=",
    "spring.datasource.url=jdbc:h2:mem:conversation-generation;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"
})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@ActiveProfiles("test")
class AssistantConversationGenerationHttpTest {
    static final ConversationHermesStub STUB = ConversationHermesStub.start();
    @DynamicPropertySource
    static void endpoint(DynamicPropertyRegistry registry) {
        registry.add("app.assistant.hermes.host", () -> "127.0.0.1");
        registry.add("app.assistant.hermes.port", STUB::port);
    }
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    @Autowired SecretCipher cipher;
    @Autowired GenerationDispatchService dispatch;
    @org.junit.jupiter.api.AfterAll
    static void closeStub() throws java.io.IOException { STUB.close(); }
    String owner;
    String other;
    String conversation;
    long actor;
    long tenant;
    long project;

    @BeforeEach
    void seed() throws Exception {
        STUB.reset();
        String suffix = UUID.randomUUID().toString();
        owner = "cg-" + suffix;
        other = "other-cg-" + suffix;
        Instant now = Instant.now();
        for (String name : new String[]{owner, other}) {
            jdbc.update("insert into platform_users(username,password_hash,role,enabled,created_at,updated_at) values (?, 'unused','EDITOR',true,?,?)", name, now, now);
        }
        actor = jdbc.queryForObject("select id from platform_users where username=?", Long.class, owner);
        jdbc.update("insert into tenants(code,name,active,created_at,updated_at) values (?,'CG tenant',true,?,?)", suffix, now, now);
        tenant = jdbc.queryForObject("select id from tenants where code=?", Long.class, suffix);
        jdbc.update("insert into projects(code,name,description,active,tenant_id,created_at,updated_at) values (?,'CG project','',true,?,?,?)", suffix, tenant, now, now);
        project = jdbc.queryForObject("select id from projects where code=?", Long.class, suffix);
        for (String name : new String[]{owner, other}) {
            jdbc.update("insert into tenant_members(tenant_id,username,created_at) values (?,?,?)", tenant, name, now);
            jdbc.update("insert into project_members(project_id,username,created_at) values (?,?,?)", project, name, now);
        }
        conversation = createConversation(project);
    }

    String createConversation(long projectId) throws Exception {
        return json.readTree(mvc.perform(post("/api/assistant/conversations").with(user(owner))
            .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of(
                "projectId", projectId, "requestId", UUID.randomUUID().toString(), "title", "Generation"))))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString()).path("conversationId").asText();
    }

    Map<String, Object> payload() {
        return new java.util.LinkedHashMap<>(Map.of("requestId", "generation-1", "taskType", "web_case_generation",
            "requirementRef", "requirement:checkout", "requirementText", "Sensitive checkout 中文 requirement",
            "targetUrl", "https://example.com/checkout", "targetRevision", "revision-1"));
    }
    String uri(String id) { return "/api/assistant/conversations/" + id + "/generation-requests"; }
    ResultActions submit(String id, Map<String, Object> body) throws Exception {
        return mvc.perform(post(uri(id)).with(user(owner)).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(body)));
    }

    @Test
    void rejectsTopLevelJsonNullAsBadRequest() throws Exception {
        mvc.perform(post(uri(conversation)).with(user(owner)).contentType(MediaType.APPLICATION_JSON).content("null"))
            .andExpect(status().isBadRequest());
    }
    JsonNode accepted(String id) throws Exception {
        return accepted(id, payload());
    }
    JsonNode accepted(String id, Map<String, Object> body) throws Exception {
        return json.readTree(submit(id, body).andExpect(status().isAccepted()).andReturn().getResponse().getContentAsString());
    }

    @Test
    void replayIsExactOriginalWhileGetReadsLiveUnknownState() throws Exception {
        JsonNode original = accepted(conversation);
        String id = original.path("generationId").asText();
        jdbc.update("update assistant_generations set state='UNKNOWN' where id=?", id);
        assertThat(accepted(conversation)).isEqualTo(original);
        JsonNode live = json.readTree(mvc.perform(get(uri(conversation) + "/" + id).with(user(owner)))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(live.path("state").asText()).isEqualTo("UNKNOWN");
        assertThat(live.path("reconcileRequired").asBoolean()).isTrue();
        assertThat(STUB.submits()).isZero();
    }

    @Test
    void requestKeyReadbackReturnsLiveReceiptWithoutCreatingAnything() throws Exception {
        JsonNode original = accepted(conversation);
        String requestId = original.path("requestId").asText();
        String generationId = original.path("generationId").asText();
        jdbc.update("update assistant_generations set state='UNKNOWN' where id=?", generationId);

        JsonNode live = json.readTree(mvc.perform(get(uri(conversation)).param("requestId", requestId).with(user(owner)))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        assertThat(live.path("generationId").asText()).isEqualTo(generationId);
        assertThat(live.path("conversationId").asText()).isEqualTo(conversation);
        assertThat(live.path("requestId").asText()).isEqualTo(requestId);
        assertThat(live.path("state").asText()).isEqualTo("UNKNOWN");
        assertThat(live.path("reconcileRequired").asBoolean()).isTrue();
        assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_messages where conversation_id=?", Integer.class, conversation)).isZero();
        assertThat(STUB.creates()).isZero();
        assertThat(STUB.submits()).isZero();
    }

    @Test
    void admissionCreatesOneDispatchIntentWithoutClaimingOrCallingHermes() throws Exception {
        JsonNode original = accepted(conversation);
        String generationId = original.path("generationId").asText();

        Map<String, Object> intent = jdbc.queryForMap(
            "select generation_id,actor_id,project_id,tenant_id,status,claim_owner,lease_id,lease_expires_at from assistant_generation_dispatch_intents where generation_id=?",
            generationId);
        assertThat(intent.get("generation_id")).isEqualTo(generationId);
        assertThat(((Number) intent.get("actor_id")).longValue()).isEqualTo(actor);
        assertThat(((Number) intent.get("project_id")).longValue()).isEqualTo(project);
        assertThat(((Number) intent.get("tenant_id")).longValue()).isEqualTo(tenant);
        assertThat(intent.get("status")).isEqualTo("PENDING");
        assertThat(intent.get("claim_owner")).isNull();
        assertThat(intent.get("lease_id")).isNull();
        assertThat(intent.get("lease_expires_at")).isNull();
        assertThat(jdbc.queryForObject("select count(*) from assistant_generation_executions where generation_id=?",
            Integer.class, generationId)).isZero();
        assertThat(STUB.creates()).isZero();
        assertThat(STUB.submits()).isZero();
    }

    @Test
    void dispatcherClaimsSpecificPendingIntentWithoutExecutionOrExternalIo() throws Exception {
        String generationId = accepted(conversation).path("generationId").asText();
        var claim = dispatch.claim(generationId, "dispatcher-a");
        assertThat(claim).isPresent();
        assertThat(claim.get().generationId()).isEqualTo(generationId);
        assertThat(claim.get().ownerId()).isEqualTo("dispatcher-a");
        assertThat(claim.get().leaseId()).isNotBlank();
        assertThat(claim.get().leaseExpiresAt()).isAfter(Instant.now());
        Map<String, Object> persistedClaim = jdbc.queryForMap(
            "select claimed_at,lease_id,lease_expires_at from assistant_generation_dispatch_intents where generation_id=?",
            generationId);
        assertThat(((java.sql.Timestamp) persistedClaim.get("claimed_at")).toInstant())
            .isEqualTo(claim.get().claimedAt());
        assertThat(persistedClaim.get("lease_id")).isEqualTo(claim.get().leaseId());
        assertThat(((java.sql.Timestamp) persistedClaim.get("lease_expires_at")).toInstant())
            .isEqualTo(claim.get().leaseExpiresAt());
        assertThat(dispatch.claim(generationId, "dispatcher-b")).isEmpty();
        assertThat(jdbc.queryForObject("select status from assistant_generation_dispatch_intents where generation_id=?",
            String.class, generationId)).isEqualTo("CLAIMED");
        assertThat(jdbc.queryForObject("select claim_owner from assistant_generation_dispatch_intents where generation_id=?",
            String.class, generationId)).isEqualTo("dispatcher-a");
        assertThat(jdbc.queryForObject("select state from assistant_generations where id=?", String.class, generationId))
            .isEqualTo("WAITING_WORKER");
        assertThat(jdbc.queryForObject("select count(*) from assistant_generation_executions where generation_id=?",
            Integer.class, generationId)).isZero();
        assertThat(STUB.creates()).isZero();
        assertThat(STUB.submits()).isZero();
    }

    @Test
    void expiredSpecificClaimCanBeReclaimedWithFreshLease() throws Exception {
        String generationId = accepted(conversation).path("generationId").asText();
        var first = dispatch.claim(generationId, "dispatcher-a").orElseThrow();
        jdbc.update("update assistant_generation_dispatch_intents set lease_expires_at=? where generation_id=?",
            Instant.parse("1900-01-01T00:00:00Z"), generationId);

        var reclaimed = dispatch.claim(generationId, "dispatcher-b").orElseThrow();
        assertThat(reclaimed.ownerId()).isEqualTo("dispatcher-b");
        assertThat(reclaimed.leaseId()).isNotEqualTo(first.leaseId());
        assertThat(reclaimed.leaseExpiresAt()).isAfter(Instant.now());
        assertThat(jdbc.queryForObject("select status from assistant_generation_dispatch_intents where generation_id=?",
            String.class, generationId)).isEqualTo("CLAIMED");
        assertThat(jdbc.queryForObject("select state from assistant_generations where id=?", String.class, generationId))
            .isEqualTo("WAITING_WORKER");
    }

    @Test
    void claimNextReclaimsExpiredClaimBeforeSelectingWork() throws Exception {
        String generationId = accepted(conversation).path("generationId").asText();
        dispatch.claim(generationId, "dispatcher-a").orElseThrow();
        jdbc.update("update assistant_generation_dispatch_intents set created_at=?, lease_expires_at=? where generation_id=?",
            Instant.parse("1900-01-01T00:00:00Z"), Instant.parse("1900-01-01T00:00:00Z"), generationId);

        var reclaimed = dispatch.claimNext("dispatcher-c").orElseThrow();
        assertThat(reclaimed.generationId()).isEqualTo(generationId);
        assertThat(reclaimed.ownerId()).isEqualTo("dispatcher-c");
        assertThat(reclaimed.leaseId()).isNotBlank();
        assertThat(jdbc.queryForObject("select claim_owner from assistant_generation_dispatch_intents where generation_id=?",
            String.class, generationId)).isEqualTo("dispatcher-c");
    }

    @Test
    void reclaimExpiredClearsOnlyExpiredLeaseAndLeavesGenerationWaiting() throws Exception {
        String expiredGeneration = accepted(conversation).path("generationId").asText();
        var expired = dispatch.claim(expiredGeneration, "dispatcher-expired").orElseThrow();
        var secondBody = payload();
        secondBody.put("requestId", "generation-2");
        secondBody.put("targetRevision", "revision-2");
        String liveGeneration = accepted(conversation, secondBody).path("generationId").asText();
        dispatch.claim(liveGeneration, "dispatcher-live").orElseThrow();
        jdbc.update("update assistant_generation_dispatch_intents set lease_expires_at=? where generation_id=?",
            Instant.parse("1900-01-01T00:00:00Z"), expiredGeneration);

        int expiredBefore = jdbc.queryForObject("select count(*) from assistant_generation_dispatch_intents "
            + "where status='CLAIMED' and lease_expires_at <= ?", Integer.class, Instant.now());
        assertThat(dispatch.reclaimExpired()).isEqualTo(expiredBefore);
        var reclaimed = jdbc.queryForMap("select status,claim_owner,claimed_at,lease_id,lease_expires_at from assistant_generation_dispatch_intents where generation_id=?", expiredGeneration);
        assertThat(reclaimed.get("status")).isEqualTo("PENDING");
        assertThat(reclaimed.get("claim_owner")).isNull();
        assertThat(reclaimed.get("claimed_at")).isNull();
        assertThat(reclaimed.get("lease_id")).isNull();
        assertThat(reclaimed.get("lease_expires_at")).isNull();
        assertThat(jdbc.queryForObject("select state from assistant_generations where id=?", String.class, expiredGeneration))
            .isEqualTo("WAITING_WORKER");
        assertThat(jdbc.queryForObject("select status from assistant_generation_dispatch_intents where generation_id=?",
            String.class, liveGeneration)).isEqualTo("CLAIMED");
        assertThat(jdbc.queryForObject("select claim_owner from assistant_generation_dispatch_intents where generation_id=?",
            String.class, liveGeneration)).isEqualTo("dispatcher-live");
        assertThat(expired.leaseId()).isNotEqualTo(jdbc.queryForObject(
            "select lease_id from assistant_generation_dispatch_intents where generation_id=?", String.class, liveGeneration));
    }

    @Test
    void concurrentClaimsForOneGenerationHaveExactlyOneWinner() throws Exception {
        String generationId = accepted(conversation).path("generationId").asText();
        var start = new java.util.concurrent.CountDownLatch(1);
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = executor.submit(() -> { start.await(); return dispatch.claim(generationId, "dispatcher-concurrent-a"); });
            var second = executor.submit(() -> { start.await(); return dispatch.claim(generationId, "dispatcher-concurrent-b"); });
            start.countDown();
            var results = java.util.List.of(first.get(15, java.util.concurrent.TimeUnit.SECONDS),
                second.get(15, java.util.concurrent.TimeUnit.SECONDS));
            assertThat(results.stream().filter(java.util.Optional::isPresent)).hasSize(1);
            assertThat(results.stream().filter(java.util.Optional::isEmpty)).hasSize(1);
        }
        assertThat(jdbc.queryForObject("select status from assistant_generation_dispatch_intents where generation_id=?",
            String.class, generationId)).isEqualTo("CLAIMED");
    }

    @Test
    void claimFailureRollsBackEarlierExpiredReclaimInSameTransaction() throws Exception {
        String generationId = accepted(conversation).path("generationId").asText();
        dispatch.claim(generationId, "dispatcher-before-failure").orElseThrow();
        jdbc.update("update assistant_generation_dispatch_intents set created_at=?, lease_expires_at=? where generation_id=?",
            Instant.parse("1900-01-01T00:00:00Z"), Instant.parse("1900-01-01T00:00:00Z"), generationId);
        Map<String, Object> beforeFailure = jdbc.queryForMap(
            "select status,claim_owner,claimed_at,lease_id,lease_expires_at,updated_at "
                + "from assistant_generation_dispatch_intents where generation_id=?", generationId);
        String constraint = "reject_claim_" + generationId.replace("-", "");
        jdbc.execute("alter table assistant_generation_dispatch_intents add constraint " + constraint
            + " check (generation_id <> '" + generationId + "' or status <> 'CLAIMED' or claim_owner = 'dispatcher-before-failure')");
        try {
            assertThatThrownBy(() -> dispatch.claimNext("dispatcher-after-failure"))
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        } finally {
            jdbc.execute("alter table assistant_generation_dispatch_intents drop constraint " + constraint);
        }
        Map<String, Object> persisted = jdbc.queryForMap(
            "select status,claim_owner,claimed_at,lease_id,lease_expires_at,updated_at from assistant_generation_dispatch_intents where generation_id=?",
            generationId);
        assertThat(persisted).containsExactlyInAnyOrderEntriesOf(beforeFailure);
    }

    @Test
    void requestKeyReadbackDoesNotCrossConversationOrReturnUnknownKeys() throws Exception {
        JsonNode original = accepted(conversation);
        String second = createConversation(project);
        mvc.perform(get(uri(second)).param("requestId", original.path("requestId").asText()).with(user(owner)))
            .andExpect(status().isNotFound());
        mvc.perform(get(uri(conversation)).param("requestId", "missing-request").with(user(owner)))
            .andExpect(status().isNotFound());
    }

    @Test
    void changedPayloadConflictsAndSameKeyInAnotherConversationIsIndependent() throws Exception {
        JsonNode original = accepted(conversation);
        for (String field : new String[]{"requirementRef", "requirementText", "targetUrl", "targetRevision"}) {
            var changed = payload(); changed.put(field, field.equals("targetUrl") ? "https://example.com/other" : "changed");
            submit(conversation, changed).andExpect(status().isConflict());
        }
        assertThat(accepted(conversation)).isEqualTo(original);
        String second = createConversation(project);
        assertThat(accepted(second).path("generationId").asText()).isNotEqualTo(original.path("generationId").asText());
        mvc.perform(get(uri(second) + "/" + original.path("generationId").asText()).with(user(owner))).andExpect(status().isNotFound());
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isEqualTo(2);
    }

    @Test
    void concurrentRetriesCreateOneAtomicRequestAndGeneration() throws Exception {
        var start = new java.util.concurrent.CountDownLatch(1);
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(6)) {
            var tasks = new java.util.ArrayList<java.util.concurrent.Future<JsonNode>>();
            for (int i = 0; i < 6; i++) tasks.add(executor.submit(() -> { start.await(); return accepted(conversation); }));
            start.countDown();
            var receipts = new java.util.HashSet<JsonNode>();
            for (var task : tasks) receipts.add(task.get(15, java.util.concurrent.TimeUnit.SECONDS));
            assertThat(receipts).hasSize(1);
        }
        assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_generation_requests where conversation_id=?", Integer.class, conversation)).isEqualTo(1);
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isEqualTo(1);
    }

    @Test
    void concurrentDifferentPayloadsHaveOneWinnerAndOneConflict() throws Exception {
        var start = new java.util.concurrent.CountDownLatch(1);
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var tasks = new java.util.ArrayList<java.util.concurrent.Future<Integer>>();
            for (String text : new String[]{"first", "second"}) tasks.add(executor.submit(() -> {
                start.await(); var body = payload(); body.put("requirementText", text);
                return submit(conversation, body).andReturn().getResponse().getStatus();
            }));
            start.countDown();
            var codes = new java.util.ArrayList<Integer>();
            for (var task : tasks) codes.add(task.get(15, java.util.concurrent.TimeUnit.SECONDS));
            assertThat(codes).containsExactlyInAnyOrder(202, 409);
        }
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isEqualTo(1);
    }

    @Test
    void validatesTypesBlanksBoundsAndRejectsAllInternalFields() throws Exception {
        for (String field : payload().keySet()) {
            var body = payload(); body.remove(field); submit(conversation, body).andExpect(status().isBadRequest());
            for (Object invalid : new Object[]{" ", "a".repeat(65537), 7, java.util.List.of("bad")}) {
                body = payload(); body.put(field, invalid); submit(conversation, body).andExpect(status().isBadRequest());
            }
            body = payload(); body.put(field, null); submit(conversation, body).andExpect(status().isBadRequest());
        }
        for (String field : new String[]{"actorId", "projectId", "tenantId", "spec", "actionCode", "storedSessionId", "mcpUrl", "token"}) {
            var body = payload(); body.put(field, "forged-secret"); submit(conversation, body).andExpect(status().isBadRequest());
        }
        for (String value : new String[]{"execute", "report", "web_case_generation ", "WEB_CASE_GENERATION"}) {
            var body = payload(); body.put("taskType", value); submit(conversation, body).andExpect(status().isBadRequest());
        }
        for (String value : new String[]{"a b", "../x", "中文"}) {
            var body = payload(); body.put("requestId", value); submit(conversation, body).andExpect(status().isBadRequest());
        }
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isZero();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"file:///etc/passwd", "https://user:secret@example.com/", "http://localhost", "http://127.0.0.1", "http://10.0.0.1", "http://169.254.169.254", "http://2130706433", "http://127.1", "http://0177.0.0.1", "http://0x7f.0.0.1", "http://[::1]", "http://[::ffff:127.0.0.1]", "https://a.internal", "https://example.com:65536", "https://example.com:0", "https://example.com/%G0", "not-a-url"})
    void rejectsUnsafeAndMalformedTargets(String target) throws Exception {
        var body = payload(); body.put("targetUrl", target);
        var result = submit(conversation, body).andExpect(status().isBadRequest()).andReturn();
        assertThat(result.getResponse().getContentAsString()).doesNotContain(target, "secret");
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isZero();
        assertThat(STUB.submits()).isZero();
    }

    @Test
    void unknownAndOtherActorConversationsAreNotFoundEvenForSameProjectMember() throws Exception {
        JsonNode original = accepted(conversation);
        String id = original.path("generationId").asText();
        String requestId = original.path("requestId").asText();
        for (String name : new String[]{other, "admin"}) {
            mvc.perform(post(uri(conversation)).with(user(name).roles("ADMIN")).contentType(MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(payload()))).andExpect(status().isNotFound());
            mvc.perform(get(uri(conversation) + "/" + id).with(user(name).roles("ADMIN"))).andExpect(status().isNotFound());
            mvc.perform(get(uri(conversation)).param("requestId", requestId).with(user(name).roles("ADMIN"))).andExpect(status().isNotFound());
        }
        submit(UUID.randomUUID().toString(), payload()).andExpect(status().isNotFound());
        mvc.perform(get(uri(conversation) + "/" + UUID.randomUUID()).with(user(owner))).andExpect(status().isNotFound());
        mvc.perform(get(uri(conversation)).param("requestId", "bad key").with(user(owner))).andExpect(status().isNotFound());
        mvc.perform(post(uri(conversation)).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(payload()))).andExpect(status().isUnauthorized());
        mvc.perform(get(uri(conversation) + "/" + id)).andExpect(status().isUnauthorized());
        mvc.perform(get(uri(conversation)).param("requestId", requestId)).andExpect(status().isUnauthorized());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"disabled-user", "viewer", "project-member", "tenant-member", "project-disabled", "tenant-disabled", "tenant-null", "tenant-moved"})
    void rechecksLiveAuthorizationOnCreateReplayAndRead(String change) throws Exception {
        String id = accepted(conversation).path("generationId").asText();
        switch (change) {
            case "disabled-user" -> jdbc.update("update platform_users set enabled=false where id=?", actor);
            case "viewer" -> jdbc.update("update platform_users set role='VIEWER' where id=?", actor);
            case "project-member" -> jdbc.update("delete from project_members where project_id=? and username=?", project, owner);
            case "tenant-member" -> jdbc.update("delete from tenant_members where tenant_id=? and username=?", tenant, owner);
            case "project-disabled" -> jdbc.update("update projects set active=false where id=?", project);
            case "tenant-disabled" -> jdbc.update("update tenants set active=false where id=?", tenant);
            case "tenant-null" -> jdbc.update("update projects set tenant_id=null where id=?", project);
            case "tenant-moved" -> {
                String code = UUID.randomUUID().toString(); Instant now = Instant.now();
                jdbc.update("insert into tenants(code,name,active,created_at,updated_at) values (?,'Moved',true,?,?)", code, now, now);
                long moved = jdbc.queryForObject("select id from tenants where code=?", Long.class, code);
                jdbc.update("insert into tenant_members(tenant_id,username,created_at) values (?,?,?)", moved, owner, now);
                jdbc.update("update projects set tenant_id=? where id=?", moved, project);
            }
            default -> throw new AssertionError(change);
        }
        int code = change.equals("disabled-user") ? 401 : 403;
        submit(conversation, payload()).andExpect(status().is(code));
        var fresh = payload(); fresh.put("requestId", "new-request"); submit(conversation, fresh).andExpect(status().is(code));
        mvc.perform(get(uri(conversation) + "/" + id).with(user(owner).roles("ADMIN"))).andExpect(status().is(code));
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isEqualTo(1);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"disabled-user", "viewer", "project-member", "tenant-member", "project-disabled", "tenant-disabled"})
    void revocationCommittedWhileAdmissionWaitsForConversationLockIsObserved(String change) throws Exception {
        try (var blocker = jdbc.getDataSource().getConnection(); var executor = java.util.concurrent.Executors.newSingleThreadExecutor()) {
            blocker.setAutoCommit(false);
            try (var lock = blocker.prepareStatement("select id from assistant_conversations where id=? for update")) {
                lock.setString(1, conversation); lock.executeQuery().close();
            }
            var response = executor.submit(() -> submit(conversation, payload()).andReturn().getResponse().getStatus());
            try {
                long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(5);
                boolean waiting = false;
                while (System.nanoTime() < deadline) {
                    waiting = jdbc.queryForObject("select count(*) from information_schema.sessions where blocker_id is not null", Integer.class) > 0;
                    if (waiting) break;
                    Thread.sleep(10);
                }
                assertThat(waiting).as("HTTP request reached database row lock").isTrue();
                switch (change) {
                    case "disabled-user" -> jdbc.update("update platform_users set enabled=false where id=?", actor);
                    case "viewer" -> jdbc.update("update platform_users set role='VIEWER' where id=?", actor);
                    case "project-member" -> jdbc.update("delete from project_members where project_id=? and username=?", project, owner);
                    case "tenant-member" -> jdbc.update("delete from tenant_members where tenant_id=? and username=?", tenant, owner);
                    case "project-disabled" -> jdbc.update("update projects set active=false where id=?", project);
                    case "tenant-disabled" -> jdbc.update("update tenants set active=false where id=?", tenant);
                    default -> throw new AssertionError(change);
                }
            } finally { blocker.commit(); }
            assertThat(response.get(10, java.util.concurrent.TimeUnit.SECONDS)).isEqualTo(change.equals("disabled-user") ? 401 : 403);
        }
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isZero();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"requestId,64", "requirementRef,512", "requirementText,65536", "targetRevision,128", "targetUrl,2048"})
    void acceptsExactLengthLimitButRejectsNextCharacter(String field, int max) throws Exception {
        String value = field.equals("targetUrl") ? "https://example.com/" : "";
        value += "a".repeat(max - value.length());
        var body = payload(); body.put(field, value);
        submit(conversation, body).andExpect(status().isAccepted());
        body.put(field, value + "a"); submit(conversation, body).andExpect(status().isBadRequest());
    }

    @Test
    void generationCannotBeReadThroughAnotherProjectOrTenantConversation() throws Exception {
        String id = accepted(conversation).path("generationId").asText();
        for (boolean differentTenant : new boolean[]{false, true}) {
            Instant now = Instant.now(); String code = UUID.randomUUID().toString(); long targetTenant = tenant;
            if (differentTenant) {
                jdbc.update("insert into tenants(code,name,active,created_at,updated_at) values (?,'Other',true,?,?)", code, now, now);
                targetTenant = jdbc.queryForObject("select id from tenants where code=?", Long.class, code);
                jdbc.update("insert into tenant_members(tenant_id,username,created_at) values (?,?,?)", targetTenant, owner, now);
            }
            jdbc.update("insert into projects(code,name,description,active,tenant_id,created_at,updated_at) values (?,'Other','',true,?,?,?)", code, targetTenant, now, now);
            long targetProject = jdbc.queryForObject("select id from projects where code=?", Long.class, code);
            jdbc.update("insert into project_members(project_id,username,created_at) values (?,?,?)", targetProject, owner, now);
            String second = createConversation(targetProject);
            mvc.perform(get(uri(second) + "/" + id).with(user(owner))).andExpect(status().isNotFound());
            assertThat(accepted(second).path("generationId").asText()).isNotEqualTo(id);
        }
    }

    @Test
    void linkWriteFailureRollsBackGenerationAndReturnsOnlySanitizedError() throws Exception {
        jdbc.execute("alter table assistant_conversation_generation_requests add constraint test_admission_failure check (conversation_id <> '" + conversation + "')");
        try {
            var result = submit(conversation, payload()).andExpect(status().isServiceUnavailable()).andReturn();
            assertThat(result.getResponse().getErrorMessage()).isEqualTo("Generation admission unavailable");
            assertThat(result.getResponse().getContentAsString()).doesNotContain("insert", "constraint", "Sensitive", "snapshot", "SQL");
            assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isZero();
            assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_generation_requests where conversation_id=?", Integer.class, conversation)).isZero();
            assertThat(STUB.submits()).isZero();
        } finally { jdbc.execute("alter table assistant_conversation_generation_requests drop constraint test_admission_failure"); }
        accepted(conversation);
    }

    @Test
    void dispatchIntentWriteFailureRollsBackAllAdmissionRows() throws Exception {
        jdbc.execute("alter table assistant_generation_dispatch_intents add constraint test_dispatch_intent_failure check (target_revision <> 'blocked-revision')");
        try {
            var body = payload();
            body.put("targetRevision", "blocked-revision");
            var result = submit(conversation, body).andExpect(status().isServiceUnavailable()).andReturn();
            assertThat(result.getResponse().getErrorMessage()).isEqualTo("Generation admission unavailable");
            assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isZero();
            assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_generation_requests where conversation_id=?", Integer.class, conversation)).isZero();
            assertThat(jdbc.queryForObject("select count(*) from assistant_generation_dispatch_intents where actor_id=?", Integer.class, actor)).isZero();
            assertThat(STUB.submits()).isZero();
        } finally { jdbc.execute("alter table assistant_generation_dispatch_intents drop constraint test_dispatch_intent_failure"); }
        accepted(conversation);
    }

    @Test
    void persistsDerivedIdentityAndRequestProvenanceWithoutCallingHermes() throws Exception {
        JsonNode receipt = accepted(conversation);
        assertThat(receipt.propertyNames()).containsExactlyInAnyOrder("generationId", "conversationId", "requestId", "state", "createdAt", "reconcileRequired", "targetRevision");
        assertThat(receipt.path("state").asText()).isEqualTo("WAITING_WORKER");
        assertThat(receipt.path("reconcileRequired").asBoolean()).isFalse();
        assertThat(receipt.path("conversationId").asText()).isEqualTo(conversation);
        assertThat(receipt.path("requestId").asText()).isEqualTo("generation-1");
        assertThat(receipt.path("targetRevision").asText()).isEqualTo("revision-1");
        String id = receipt.path("generationId").asText();
        var row = jdbc.queryForMap("select g.* from assistant_generations g join assistant_conversation_generation_requests r on r.generation_id=g.id where r.conversation_id=? and r.request_id=?", conversation, "generation-1");
        assertThat(row.get("id")).isEqualTo(id);
        assertThat(((Number) row.get("actor_id")).longValue()).isEqualTo(actor);
        assertThat(((Number) row.get("project_id")).longValue()).isEqualTo(project);
        assertThat(((Number) row.get("tenant_id")).longValue()).isEqualTo(tenant);
        String ciphertext = row.get("snapshot_ciphertext").toString();
        assertThat(ciphertext).startsWith("enc:v1:").doesNotContain("Sensitive checkout");
        JsonNode snapshot = json.readTree(cipher.decrypt(ciphertext));
        for (String field : new String[]{"requirementRef", "requirementText", "targetUrl", "targetRevision"})
            assertThat(snapshot.path(field).asText()).isEqualTo(payload().get(field).toString());
        assertThat(snapshot.path("projectId").asLong()).isEqualTo(project);
        assertThat(snapshot.path("requestId").asText()).isEqualTo(row.get("request_id"));
        assertThat(json.readTree(mvc.perform(get(uri(conversation) + "/" + id).with(user(owner)))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString())).isEqualTo(receipt);
        mvc.perform(get("/api/assistant/conversations").param("projectId", Long.toString(project)).with(user(owner))).andExpect(status().isOk());
        assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_messages where conversation_id=?", Integer.class, conversation)).isZero();
        assertThat(STUB.creates()).isZero();
        assertThat(STUB.submits()).isZero();
        assertThat(STUB.accepts()).isZero();
    }

    @Test
    void waitingWorkerCannotBeSmuggledThroughOrdinaryChatOrMintExecutionAuthority() throws Exception {
        JsonNode admission = accepted(conversation);
        assertThat(admission.path("state").asText()).isEqualTo("WAITING_WORKER");
        String generationId = admission.path("generationId").asText();
        assertThat(generationId).isNotBlank();
        assertThat(jdbc.queryForObject("select state from assistant_generations where id=?", String.class, generationId))
            .isEqualTo("WAITING_WORKER");

        mvc.perform(post("/api/assistant/conversations/{id}/messages", conversation).with(user(owner))
            .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of(
                "requestId", "task-turn", "text", "Generate a web case", "task", "web_case_generation"))))
            .andExpect(status().isBadRequest());

        assertThat(jdbc.queryForObject("select state from assistant_generations where id=?", String.class, generationId))
            .isEqualTo("WAITING_WORKER");
        assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_messages where conversation_id=?", Integer.class, conversation)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from assistant_execution_bindings where generation_id=?", Integer.class, generationId)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from assistant_execution_grants g join assistant_execution_bindings b on b.id=g.binding_id where b.generation_id=?", Integer.class, generationId)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from assistant_generation_drafts where generation_id=?", Integer.class, generationId)).isZero();
        assertThat(STUB.creates()).isZero();
        assertThat(STUB.submits()).isZero();
    }
}
