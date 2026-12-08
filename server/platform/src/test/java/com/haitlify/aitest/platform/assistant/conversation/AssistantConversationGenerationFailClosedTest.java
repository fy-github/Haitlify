package com.haitlify.aitest.platform.assistant.conversation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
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
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = {"app.assistant.conversation.enabled=true", "app.security.enabled=true",
    "APP_SECRET_KEY=",
    "spring.datasource.url=jdbc:h2:mem:conversation-generation-failclosed;MODE=MySQL;DB_CLOSE_DELAY=-1;DATABASE_TO_LOWER=TRUE"})
@AutoConfigureMockMvc(print = MockMvcPrint.NONE)
@ActiveProfiles("test")
class AssistantConversationGenerationFailClosedTest {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper json;
    String username;
    String conversation;
    String body;
    long actor;

    @BeforeEach
    void seed() throws Exception {
        username = "cg-fail-" + UUID.randomUUID(); Instant now = Instant.now();
        jdbc.update("insert into platform_users(username,password_hash,role,enabled,created_at,updated_at) values (?,'unused','ADMIN',true,?,?)", username, now, now);
        actor = jdbc.queryForObject("select id from platform_users where username=?", Long.class, username);
        jdbc.update("insert into tenants(code,name,active,created_at,updated_at) values (?,'Generation',true,?,?)", username, now, now);
        long tenant = jdbc.queryForObject("select id from tenants where code=?", Long.class, username);
        jdbc.update("insert into projects(code,name,description,active,tenant_id,created_at,updated_at) values (?,'Generation','',true,?,?,?)", username, tenant, now, now);
        long project = jdbc.queryForObject("select id from projects where code=?", Long.class, username);
        conversation = json.readTree(mvc.perform(post("/api/assistant/conversations").with(user(username).roles("ADMIN")).with(csrf())
            .contentType(MediaType.APPLICATION_JSON).content(json.writeValueAsString(Map.of("requestId", "create", "projectId", project))))
            .andExpect(status().isCreated()).andReturn().getResponse().getContentAsString()).path("conversationId").asText();
        body = json.writeValueAsString(Map.of("requestId", "one", "taskType", "web_case_generation", "requirementRef", "requirement:one",
            "requirementText", "sensitive text", "targetUrl", "https://example.com", "targetRevision", "rev-1"));
    }

    @Test
    void missingEncryptionKeyFailsClosedWithoutAnyPartialProvenance() throws Exception {
        var result = mvc.perform(post("/api/assistant/conversations/" + conversation + "/generation-requests")
            .with(user(username).roles("ADMIN")).with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isServiceUnavailable()).andReturn();
        assertThat(result.getResponse().getErrorMessage()).isEqualTo("Generation admission unavailable");
        assertThat(jdbc.queryForObject("select count(*) from assistant_generations where actor_id=?", Integer.class, actor)).isZero();
        assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_generation_requests where conversation_id=?", Integer.class, conversation)).isZero();
    }

    @Test
    void securityEnabledRequiresLoginCsrfAndPrivilegedRole() throws Exception {
        String uri = "/api/assistant/conversations/" + conversation + "/generation-requests";
        mvc.perform(post(uri).with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isUnauthorized());
        mvc.perform(post(uri).with(user(username).roles("ADMIN")).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isForbidden());
        mvc.perform(post(uri).with(user(username).roles("VIEWER")).with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isForbidden());
    }
}
