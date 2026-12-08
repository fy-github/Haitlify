package com.haitlify.aitest.platform.assistant.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.web.server.ResponseStatusException;

import jakarta.annotation.PreDestroy;
import tools.jackson.databind.ObjectMapper;

class ReadOnlyCaseQueryServiceBehaviorTest {
    private final ObjectMapper json = new ObjectMapper();
    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-04T00:00:00Z"));
    private JdbcTemplate jdbc;
    private org.springframework.jdbc.datasource.embedded.EmbeddedDatabase database;
    private ReadOnlyCaseCapabilityRegistry registry;
    private ReadOnlyCaseQueryService service;

    @BeforeEach
    void setUp() {
        database = new EmbeddedDatabaseBuilder().generateUniqueName(true).setType(EmbeddedDatabaseType.H2).build();
        jdbc = new JdbcTemplate(database);
        jdbc.execute("create table platform_users(id bigint primary key, username varchar(100), role varchar(32), enabled boolean)");
        jdbc.execute("create table tenants(id bigint primary key, active boolean)");
        jdbc.execute("create table projects(id bigint primary key, tenant_id bigint, active boolean)");
        jdbc.execute("create table tenant_members(tenant_id bigint, username varchar(100))");
        jdbc.execute("create table project_members(project_id bigint, username varchar(100))");
        jdbc.execute("create table assistant_conversation_messages(id varchar(100), conversation_id varchar(100), actor_id bigint, request_id varchar(100), role varchar(16), task_mode varchar(64), tool_result_json varchar(20000), updated_at timestamp)");
        jdbc.execute("create table interface_cases(id bigint primary key, project_id bigint, library_id varchar(100), case_id varchar(100), module_name varchar(100), case_type varchar(100), title varchar(200), run_order int, saved_at varchar(100))");
        jdbc.update("insert into platform_users values(7,'alice','EDITOR',true)");
        jdbc.update("insert into tenants values(8,true)");
        jdbc.update("insert into projects values(9,8,true)");
        jdbc.update("insert into tenant_members values(8,'alice')");
        jdbc.update("insert into project_members values(9,'alice')");
        jdbc.update("insert into assistant_conversation_messages values('m','conversation','7','request','USER',null,null,current_timestamp)");
        jdbc.update("insert into interface_cases values(1,9,'library-1','case-1','login','API','Login',1,'1')");
        registry = new ReadOnlyCaseCapabilityRegistry(1, clock, Duration.ofSeconds(2));
        service = new ReadOnlyCaseQueryService(jdbc, json, registry);
    }

    @Test
    void rechecksActorRoleOnEveryCallAndRejectsViewerDowngrade() throws Exception {
        String token = registry.issue(7, 8, 9, "conversation", "request");
        assertThat(service.query(token, json.readTree("{\"keyword\":\"login\"}" )).total()).isEqualTo(1);
        jdbc.update("update platform_users set role='VIEWER' where id=7");
        assertThatThrownBy(() -> service.query(token, json.readTree("{}")))
            .isInstanceOf(ResponseStatusException.class)
            .extracting(value -> ((ResponseStatusException) value).getStatusCode().value()).isEqualTo(401);
    }

    @Test
    void lastResultTreatsNullOrMissingDurableFactAsAbsent() {
        // 账本行存在但工具从未写入结构化结果（NULL）：这是「本轮没有查询事实」，
        // 不是异常；调用方据此落 FAILED，而不是把 NPE 吞成 UNKNOWN。
        assertThat(service.lastResult("conversation", "request")).isNull();
        assertThat(service.lastResult("no-such-conversation", "no-such-request")).isNull();
    }

    @Test
    void durableV84FactSurvivesEphemeralTtlAndTerminalCacheCleanup() throws Exception {
        String token = registry.issue(7, 8, 9, "conversation", "request");
        var result = service.query(token, json.readTree("{}"));
        assertThat(service.cachedResultCount()).isEqualTo(1);
        assertThat(jdbc.queryForObject("select tool_result_json from assistant_conversation_messages where id='m'", String.class)).contains("case-1");
        clock.now = clock.now.plusSeconds(2);
        assertThat(service.cachedResultCount()).isZero();
        assertThat(service.lastResult("conversation", "request")).isEqualTo(result);
        service.clearResult("conversation", "request");
        assertThat(service.cachedResultCount()).isZero();
        assertThat(service.lastResult("conversation", "request")).isEqualTo(result);
    }

    private static final class MutableClock extends Clock {
        private Instant now;
        MutableClock(Instant now) { this.now = now; }
        @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }
}
