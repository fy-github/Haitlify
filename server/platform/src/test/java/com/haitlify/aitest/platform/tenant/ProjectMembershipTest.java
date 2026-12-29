package com.haitlify.aitest.platform.tenant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = "app.security.enabled=true")
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Transactional
class ProjectMembershipTest {
    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate db;
    private String admin, editor, payload;
    private long tenant, otherTenant, project, otherProject;

    @BeforeEach void setup() {
        admin = db.queryForObject("select username from platform_users where role='ADMIN' order by id limit 1", String.class);
        editor = UUID.randomUUID().toString();
        db.update("insert into platform_users(username,password_hash,role,enabled,created_at,updated_at) values (?,?,?,true,?,?)",
            editor, UUID.randomUUID().toString(), "EDITOR", Instant.now(), Instant.now());
        tenant = createTenant();
        project = createProject(tenant);
        otherTenant = createTenant();
        otherProject = createProject(otherTenant);
        payload = json.writeValueAsString(Map.of("username", editor));
    }

    private long createTenant() {
        String code = UUID.randomUUID().toString().replace("-", "");
        db.update("insert into tenants(code,name,active,created_at,updated_at) values (?,?,true,?,?)",
            code, code, Instant.now(), Instant.now());
        return db.queryForObject("select id from tenants where code=?", Long.class, code);
    }

    private long createProject(long tenantId) {
        String ref = UUID.randomUUID().toString();
        db.update("insert into projects(code,name,description,tenant_id,active,created_at,updated_at) values (?,?,?,?,true,?,?)",
            ref, ref, ref, tenantId, Instant.now(), Instant.now());
        return db.queryForObject("select id from projects where code=?", Long.class, ref);
    }

    private String members(long tenantId, long projectId) {
        return "/api/tenants/" + tenantId + "/projects/" + projectId + "/members";
    }

    private void add(String url, int code) throws Exception {
        mvc.perform(post(url).with(user(admin).roles("ADMIN")).with(csrf()).contentType(MediaType.APPLICATION_JSON)
            .content(payload)).andExpect(status().is(code));
    }

    private void remove(String url, int code) throws Exception {
        mvc.perform(delete(url + "/" + editor).with(user(admin).roles("ADMIN")).with(csrf()))
            .andExpect(status().is(code));
    }

    @Test void explicitProjectGrantsAreTenantScopedAndDoNotReturnAfterRejoin() throws Exception {
        String first = members(tenant, project);
        String second = members(otherTenant, otherProject);
        String tenantMembers = "/api/tenants/" + tenant + "/members";
        add(first, 400);
        add(tenantMembers, 201);
        add("/api/tenants/" + otherTenant + "/members", 201);
        add(members(otherTenant, project), 400);
        add(first, 201);
        add(first, 409);
        add(second, 201);
        remove(members(tenant, otherProject), 404);
        remove(tenantMembers, 200);
        add(tenantMembers, 201);
        mvc.perform(get(first).with(user(admin).roles("ADMIN"))).andExpect(status().isOk())
            .andExpect(jsonPath("$").isEmpty());
        mvc.perform(get(second).with(user(admin).roles("ADMIN"))).andExpect(status().isOk())
            .andExpect(jsonPath("$[0].username").value(editor));
        remove(second, 200);
        assertThat(db.queryForObject("select count(*) from project_members where username=?", Integer.class, editor)).isZero();
    }

    @Test void projectGrantRequiresActiveMembershipAndLiveAdmin() throws Exception {
        String url = members(tenant, project);
        add("/api/tenants/" + tenant + "/members", 201);
        mvc.perform(post(url).with(user(admin).roles("ADMIN")).contentType(MediaType.APPLICATION_JSON).content(payload))
            .andExpect(status().isForbidden());
        mvc.perform(post(url).with(user(editor).roles("EDITOR")).with(csrf()).contentType(MediaType.APPLICATION_JSON)
            .content(payload)).andExpect(status().isForbidden());
        mvc.perform(get(url).with(user(editor).roles("EDITOR"))).andExpect(status().isForbidden());
        mvc.perform(delete(url + "/" + editor).with(user(editor).roles("EDITOR")).with(csrf()))
            .andExpect(status().isForbidden());
        db.update("update platform_users set enabled=false where username=?", editor);
        add(url, 400);
        db.update("update platform_users set enabled=true where username=?", editor);
        db.update("update projects set active=false where id=?", project);
        add(url, 400);
        db.update("update projects set active=true where id=?", project);
        db.update("update tenants set active=false where id=?", tenant);
        add(url, 400);
        db.update("update tenants set active=true where id=?", tenant);
        db.update("update platform_users set role='VIEWER' where username=?", admin);
        add(url, 403);
    }
}
