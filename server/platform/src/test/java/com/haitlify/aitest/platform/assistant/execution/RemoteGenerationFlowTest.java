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
    String actor;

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

    private JsonNode call(MockHttpServletRequestBuilder request, int expected) throws Exception {
        var result = mvc.perform(request.with(user(actor).roles("ADMIN")).with(csrf()))
            .andExpect(status().is(expected)).andReturn();
        return json.readTree(result.getResponse().getContentAsByteArray());
    }

    private JsonNode submit(String url, Map<String, Object> body, int expected) throws Exception {
        return call(post(url).contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsBytes(body)), expected);
    }

    @Test void producesAnUnconfirmedDraftWithRevokedGrant() throws Exception {
        actor = jdbc.queryForObject("select username from platform_users where role='ADMIN'", String.class);
        execution.confirmUnitCleaned(execution.registerUnit(
            new ExecutionBindingService.WorkerUnit(unit, image, GenerationWorkerProtocol.POLICY)));
        var first = generate(1);
        if (reuse) {
            var second = generate(2);
            assertThat(first.id()).isNotEqualTo(second.id());
            assertThat(call(get(first.path()), 200)).isEqualTo(first.draft());
            assertThat(jdbc.queryForObject("select count(distinct container_id) from assistant_worker_cleanup_receipts where worker_unit_id=? and status='CLEANED'", Integer.class, unit)).isEqualTo(2);
        }
    }

    private record Result(String id, String path, JsonNode draft) {}

    private Result generate(int lease) throws Exception {
        String ref = UUID.randomUUID().toString();
        var project = submit("/api/projects", Map.of("name", ref, "description", ref, "code", ref), 201);
        String base = "/api/assistant/conversations";
        var conversation = submit(base, Map.of("projectId", project.required("id").asLong(), "requestId", ref), 201);
        String requests = base + "/" + conversation.required("conversationId").asString() + "/generation-requests";
        Map<String,Object> body = Map.of("requestId", ref, "taskType", "web_case_generation",
            "requirementRef", ref, "requirementText", "打开指定网址并使用 assertUrl 断言页面地址与目标地址一致。只做 URL 检查，不使用元素定位。",
            "targetUrl", target, "targetRevision", ref);
        var receipt = submit(requests, body, 202);
        String id = receipt.required("generationId").asString();
        String url = requests + "/" + id;
        assertThat(receipt.required("state").asString()).isEqualTo("WAITING_WORKER");
        long deadline = System.nanoTime() + Duration.ofSeconds(ttl).toNanos();
        String state = "";
        do {
            var next = call(get(url), 200).required("state").asString();
            if (!next.equals(state)) System.out.println("generation state " + next);
            state = next;
            if (java.util.Set.of("READY", "FAILED", "UNKNOWN").contains(state)) break;
            Thread.sleep(pollMillis);
        } while (System.nanoTime() < deadline);
        if (reuse && "READY".equals(state)) {
            while (System.nanoTime() < deadline && !Boolean.TRUE.equals(jdbc.queryForObject(
                    "select cleanup_confirmed from assistant_execution_worker_units where unit_id=?", Boolean.class, unit))) {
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
        assertThat(jdbc.queryForObject("""
            select count(*) from assistant_generation_executions e
            join assistant_execution_grants g on g.binding_id=e.binding_id
            join assistant_generation_dispatch_intents i on i.generation_id=e.generation_id
            where e.generation_id=? and e.status=? and i.status='COMPLETED' and e.lease_generation=?
              and g.revoked=true and e.readback_revision=1 and e.readback_digest is not null
            """, Integer.class, id, reuse ? "CLEANED" : "QUARANTINED", lease)).isOne();
        var draft = call(get(url + "/draft"), 200);
        assertThat(draft.required("state").asString()).isEqualTo("DRAFT");
        assertThat(draft.required("revision").asInt()).isOne();
        assertThat(draft.required("spec").required("startUrl").asString()).isEqualTo(target);
        assertThat(submit(requests, body, 202)).isEqualTo(receipt);
        assertThat(call(get(url + "/draft"), 200)).isEqualTo(draft);
        return new Result(draft.required("draftId").asString(), url + "/draft", draft);
    }
}
