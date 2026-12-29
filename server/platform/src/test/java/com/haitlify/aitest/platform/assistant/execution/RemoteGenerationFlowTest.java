package com.haitlify.aitest.platform.assistant.execution;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.net.InetAddress;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.webmvc.test.autoconfigure.MockMvcPrint;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** One operator-verified fresh slot. External gateway, model and MCP over real HTTP, isolated H2 or disposable MySQL. */
@EnabledIfEnvironmentVariable(named = "HAITLIFY_WORKER_LIVE", matches = "true")
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.DEFINED_PORT, properties = {
    "server.port=${HAITLIFY_WORKER_MCP_PORT}",
    "app.assistant.conversation.enabled=true", "app.assistant.execution.dispatch.enabled=true",
    "app.assistant.mcp.enabled=true", "app.assistant.network.allow-private-hosts=false",
    "haitlify.assistant.worker.enabled=true", "haitlify.assistant.worker.transport=remote",
    "app.security.enabled=true", "app.jira.enabled=false", "app.web-automation.runner.enabled=false"
})
@ActiveProfiles("test")
@AutoConfigureMockMvc(print = MockMvcPrint.NONE, printOnlyOnFailure = false)
@DirtiesContext
class RemoteGenerationFlowTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired ExecutionBindingService execution;
    @Autowired JdbcTemplate jdbc;
    @Value("${haitlify.assistant.worker.unit-id}") String unit;
    @Value("${HAITLIFY_WORKER_IMAGE_ID}") String image;
    @Value("${HAITLIFY_WORKER_TARGET_URL}") String target;
    @Value("${haitlify.assistant.worker.ttl-seconds}") long ttl;
    @Value("${haitlify.assistant.worker.poll-ms}") long pollMillis;
    @Value("${haitlify.assistant.worker.verified-reuse:false}") boolean reuse;
    String admin;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("server.address", () -> InetAddress.getLoopbackAddress().getHostAddress());
        String db = UUID.randomUUID().toString();
        String mysqlPort = System.getenv("HAITLIFY_WORKER_TEST_MYSQL_PORT");
        if (mysqlPort == null) {
            registry.add("spring.datasource.url", () -> "jdbc:h2:mem:" + db + ";MODE=MySQL;DATABASE_TO_LOWER=TRUE");
        } else {
            // Accept only a freshly provisioned test schema and a dedicated, schema-scoped user.
            // Never load a production JDBC URL or use the existing isolated stack database.
            int port = Integer.parseInt(mysqlPort);
            String schema = System.getenv("HAITLIFY_WORKER_TEST_MYSQL_SCHEMA");
            String auth = System.getenv("HAITLIFY_WORKER_TEST_MYSQL_PASSWORD");
            if (port < 1 || port > 65535 || schema == null || !schema.matches("test_[a-f0-9]{24}")
                    || auth == null || auth.isBlank()) throw new IllegalArgumentException("Temporary MySQL settings required");
            String host = InetAddress.getLoopbackAddress().getHostAddress();
            registry.add("spring.datasource.url", () -> "jdbc:mysql://" + host + ":" + port + "/" + schema
                + "?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true");
            registry.add("spring.datasource.driver-class-name", () -> com.mysql.cj.jdbc.Driver.class.getName());
            registry.add("spring.datasource.username", () -> schema);
            registry.add("spring.datasource.password", () -> auth);
        }
        byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        registry.add("APP_SECRET_KEY", () -> Base64.getEncoder().encodeToString(secret));
        String password = UUID.randomUUID().toString();
        registry.add("app.auth.bootstrap-password", () -> password);
    }

    private JsonNode call(String actor, MockHttpServletRequestBuilder request, int expected) throws Exception {
        var role = actor.equals(admin) ? "ADMIN" : "EDITOR";
        var result = mvc.perform(request.with(user(actor).roles(role)).with(csrf()))
            .andExpect(status().is(expected)).andReturn();
        return json.readTree(result.getResponse().getContentAsByteArray());
    }

    private JsonNode submit(String actor, String url, Map<String, Object> body, int expected) throws Exception {
        return call(actor, post(url).contentType(MediaType.APPLICATION_JSON)
            .content(json.writeValueAsBytes(body)), expected);
    }

    private record Task(String actor, long project, String members, String requests, Map<String, Object> body) {}
    private record Result(String id, String path, JsonNode draft, long lease) {}

    private Task editorTask(String requestKey) throws Exception {
        String ref = UUID.randomUUID().toString();
        String actor = UUID.randomUUID().toString();
        submit(admin, "/api/users", Map.of("username", actor, "displayName", actor,
            "role", "EDITOR", "password", UUID.randomUUID().toString()), 200);
        long tenantId = submit(admin, "/api/tenants", Map.of("name", ref, "code", ref.replace("-", "")), 201)
            .required("id").asLong();
        String tenant = "/api/tenants/" + tenantId;
        submit(admin, tenant + "/members", Map.of("username", actor), 201);
        long project = submit(admin, "/api/projects", Map.of("name", ref, "description", ref, "code", ref,
            "tenantId", tenantId), 201).required("id").asLong();
        String members = tenant + "/projects/" + project + "/members";
        submit(admin, members, Map.of("username", actor), 201);
        String base = "/api/assistant/conversations";
        var conversation = submit(actor, base, Map.of("projectId", project, "requestId", ref), 201);
        String requests = base + "/" + conversation.required("conversationId").asString() + "/generation-requests";
        return new Task(actor, project, members, requests, Map.of("requestId", requestKey, "taskType", "web_case_generation",
            "requirementRef", ref, "requirementText", "打开指定网址并使用 assertUrl 断言页面地址与目标地址一致。只做 URL 检查，不使用元素定位。",
            "targetUrl", target, "targetRevision", ref));
    }

    @Test void generatesOnlyForAuthorizedEditorsAndIsolatesConcurrentTenants() throws Exception {
        admin = jdbc.queryForObject("select username from platform_users where role='ADMIN'", String.class);
        execution.confirmUnitCleaned(execution.registerUnit(
            new ExecutionBindingService.WorkerUnit(unit, image, GenerationWorkerProtocol.POLICY)));
        String requestKey = UUID.randomUUID().toString();
        Task a = editorTask(requestKey);
        if (!reuse) {
            generate(a, new CyclicBarrier(1));
            return;
        }
        Task b = editorTask(requestKey);
        var barrier = new CyclicBarrier(2);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var first = pool.submit(() -> generate(a, barrier));
            var second = pool.submit(() -> generate(b, barrier));
            Result left = first.get(), right = second.get();
            assertThat(left.id()).isNotEqualTo(right.id());
            assertThat(java.util.List.of(left.lease(), right.lease())).containsExactlyInAnyOrder(1L, 2L);
            assertThat(call(a.actor(), get(left.path()), 200)).isEqualTo(left.draft());
            assertThat(call(b.actor(), get(right.path()), 200)).isEqualTo(right.draft());
            mvc.perform(get(right.path()).with(user(a.actor()).roles("EDITOR"))).andExpect(status().isNotFound());
            mvc.perform(get(left.path()).with(user(b.actor()).roles("EDITOR"))).andExpect(status().isNotFound());
            mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete(
                a.members() + "/" + a.actor()).with(user(admin).roles("ADMIN")).with(csrf())).andExpect(status().isOk());
            mvc.perform(get(left.path()).with(user(a.actor()).roles("EDITOR"))).andExpect(status().isForbidden());
            assertThat(call(b.actor(), get(right.path()), 200)).isEqualTo(right.draft());
            assertThat(jdbc.queryForObject("select count(distinct container_id) from assistant_worker_cleanup_receipts where worker_unit_id=? and status='CLEANED'", Integer.class, unit)).isEqualTo(2);
        }
    }

    private Result generate(Task task, CyclicBarrier barrier) throws Exception {
        String actor = task.actor();
        String requests = task.requests();
        var body = task.body();
        barrier.await(ttl, TimeUnit.SECONDS);
        var receipt = submit(actor, requests, body, 202);
        String id = receipt.required("generationId").asString();
        String url = requests + "/" + id;
        assertThat(receipt.required("state").asString()).isEqualTo("WAITING_WORKER");
        long deadline = System.nanoTime() + Duration.ofSeconds(ttl).multipliedBy(barrier.getParties()).toNanos();
        String state = "";
        do {
            var next = call(actor, get(url), 200).required("state").asString();
            if (!next.equals(state)) System.out.println("generation state " + next);
            state = next;
            if (java.util.Set.of("READY", "FAILED", "UNKNOWN").contains(state)) break;
            Thread.sleep(pollMillis);
        } while (System.nanoTime() < deadline);
        if (reuse && "READY".equals(state)) {
            while (System.nanoTime() < deadline && !Boolean.TRUE.equals(jdbc.queryForObject(
                    "select status='CLEANED' from assistant_generation_executions where generation_id=?", Boolean.class, id))) {
                Thread.sleep(pollMillis);
            }
        }
        System.out.println("generation evidence " + jdbc.queryForList("""
            select e.status, e.context_digest is not null as got_context,
                e.created_draft_id is not null as created, e.readback_revision as revision,
                i.status as dispatch, g.revoked
              from assistant_generation_executions e
              join assistant_generation_dispatch_intents i on i.generation_id=e.generation_id
              left join assistant_execution_grants g on g.binding_id=e.binding_id
             where e.generation_id=?""", id));
        assertThat(state).isEqualTo("READY");
        long lease = jdbc.queryForObject("""
            select e.lease_generation from assistant_generation_executions e
            join assistant_generations g on g.id=e.generation_id
            join platform_users u on u.id=g.actor_id join projects p on p.id=g.project_id and p.tenant_id=g.tenant_id
            where g.id=? and u.username=? and p.id=? and e.worker_unit_id=?
            """, Long.class, id, actor, task.project(), unit);
        assertThat(jdbc.queryForObject("""
            select count(*) from assistant_generation_executions e
            join assistant_execution_grants g on g.binding_id=e.binding_id
            join assistant_generation_dispatch_intents i on i.generation_id=e.generation_id
            where e.generation_id=? and e.status=? and i.status='COMPLETED' and e.lease_generation=?
              and g.revoked=true and e.readback_revision=1 and e.readback_digest is not null
            """, Integer.class, id, reuse ? "CLEANED" : "QUARANTINED", lease)).isOne();
        var draft = call(actor, get(url + "/draft"), 200);
        assertThat(draft.required("state").asString()).isEqualTo("DRAFT");
        assertThat(draft.required("revision").asInt()).isOne();
        assertThat(draft.required("spec").required("startUrl").asString()).isEqualTo(target);
        assertThat(submit(actor, requests, body, 202)).isEqualTo(receipt);
        assertThat(call(actor, get(url + "/draft"), 200)).isEqualTo(draft);
        return new Result(draft.required("draftId").asString(), url + "/draft", draft, lease);
    }
}
