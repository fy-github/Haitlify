package com.haitlify.aitest.platform.assistant.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.concurrent.atomic.AtomicBoolean;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DelegatingDataSource;
import org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy;
import org.springframework.jdbc.datasource.TransactionAwareDataSourceProxy;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.transaction.support.DefaultTransactionStatus;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import com.zaxxer.hikari.HikariDataSource;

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
        jdbc.execute("create table assistant_conversations(id varchar(100) primary key, actor_id bigint, tenant_id bigint, project_id bigint)");
        jdbc.execute("create table assistant_conversation_messages(id varchar(100), conversation_id varchar(100), actor_id bigint, request_id varchar(100), role varchar(16), task_mode varchar(64), tool_result_json varchar(20000), query_attempt_id varchar(36), updated_at timestamp, state varchar(24))");
        jdbc.execute("create table interface_cases(id bigint primary key, project_id bigint, library_id varchar(100), case_id varchar(100), module_name varchar(100), case_type varchar(100), title varchar(200), run_order int, saved_at varchar(100))");
        jdbc.update("insert into platform_users values(7,'alice','EDITOR',true)");
        jdbc.update("insert into tenants values(8,true)");
        jdbc.update("insert into projects values(9,8,true)");
        jdbc.update("insert into tenant_members values(8,'alice')");
        jdbc.update("insert into project_members values(9,'alice')");
        jdbc.update("insert into assistant_conversations values('conversation',7,8,9)");
        jdbc.update("insert into assistant_conversation_messages values('m','conversation','7','request','USER','QUERY_CASES',null,null,current_timestamp,'SUBMITTED')");
        jdbc.update("insert into interface_cases values(1,9,'library-1','case-1','login','API','Login',1,'1')");
        registry = new ReadOnlyCaseCapabilityRegistry(1, clock, Duration.ofSeconds(2));
        service = new ReadOnlyCaseQueryService(jdbc, json, registry, new JdbcTransactionManager(database));
    }

    @Test
    void lateIdenticalToolCallCannotEraseCompletedResult() {
        String token = registry.issue(7, 8, 9, "conversation", "request");
        var first = service.query(token, json.createObjectNode());
        service.clearResult("conversation", "request");
        assertThat(jdbc.update("update assistant_conversation_messages set state='COMPLETED' where id='m'")).isOne();
        assertThatThrownBy(() -> service.query(token, json.createObjectNode()))
            .isInstanceOf(ResponseStatusException.class);
        assertThat(service.lastResult("conversation", "request")).isEqualTo(first);
    }

    @Test
    void doubleFailureCannotReplaceOrErasePriorFactEvenIfConnectionCleanupCommits() {
        String token = registry.issue(7, 8, 9, "conversation", "request");
        var prior = service.query(token, json.createObjectNode());
        service.clearResult("conversation", "request");
        var faulty = new JdbcTransactionManager(database) {
            @Override protected void doCommit(DefaultTransactionStatus status) {
                throw new TransactionSystemException("commit rejected");
            }
            @Override protected void doRollback(DefaultTransactionStatus status) {
                throw new TransactionSystemException("rollback rejected");
            }
        };
        var query = new ReadOnlyCaseQueryService(jdbc, json, registry, faulty);
        assertThatThrownBy(() -> query.query(token, json.createObjectNode().put("keyword", "missing")))
            .isInstanceOf(TransactionSystemException.class).hasMessage("rollback rejected");
        assertThat(query.cachedResultCount()).isZero();
        assertThat(query.lastResult("conversation", "request")).isEqualTo(prior);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "update assistant_conversation_messages set state='FAILED' where id='m'",
        "update assistant_conversation_messages set query_attempt_id='other' where id='m'",
        "update assistant_conversations set project_id=10 where id='conversation'",
        "update assistant_conversations set actor_id=8 where id='conversation'",
        "update projects set tenant_id=10 where id=9",
        "update projects set active=false where id=9",
        "update tenants set active=false where id=8",
        "update platform_users set enabled=false where id=7",
        "update platform_users set role='VIEWER' where id=7",
        "delete from tenant_members where tenant_id=8",
        "delete from project_members where project_id=9"
    })
    void changeAfterAuthorizationBeforePublicationDeniesTheWrite(String change) {
        var changing = new JdbcTransactionManager(database) {
            @Override protected void doCommit(DefaultTransactionStatus status) {
                super.doCommit(status);
                assertThat(new JdbcTemplate(new DelegatingDataSource(database)).update(change)).isOne();
            }
        };
        var query = new ReadOnlyCaseQueryService(jdbc, json, registry, changing);
        String token = registry.issue(7, 8, 9, "conversation", "request");
        assertThatThrownBy(() -> query.query(token, json.createObjectNode())).isInstanceOf(ResponseStatusException.class)
            .extracting(value -> ((ResponseStatusException) value).getStatusCode().value()).isEqualTo(401);
        assertThat(query.cachedResultCount()).isZero();
        assertThat(query.lastResult("conversation", "request")).isNull();
        assertThat(jdbc.queryForObject("select tool_result_json from assistant_conversation_messages where id='m'", String.class)).isNull();
    }

    @Test
    void lateToolCallCannotOverwriteTerminalFactOrRepopulateClearedCache() {
        String token = registry.issue(7, 8, 9, "conversation", "request");
        var first = service.query(token, json.readTree("{}"));
        assertThat(first.total()).isOne();
        assertThat(jdbc.update("update assistant_conversation_messages set state='COMPLETED' where id='m'")).isOne();
        service.clearResult("conversation", "request");
        assertThat(service.cachedResultCount()).isZero();
        assertThatThrownBy(() -> service.query(token, json.readTree("{\"keyword\":\"no-match\"}")))
            .isInstanceOf(ResponseStatusException.class)
            .extracting(value -> ((ResponseStatusException) value).getStatusCode().value()).isEqualTo(401);
        assertThat(service.cachedResultCount()).isZero();
        assertThat(service.lastResult("conversation", "request")).isEqualTo(first);
    }

    @Test
    void refusesCapabilityForDifferentProjectEvenWhenActorCanAccessBoth() {
        jdbc.update("insert into projects values(10,8,true)");
        jdbc.update("insert into project_members values(10,'alice')");
        jdbc.update("insert into interface_cases values(2,10,'library-2','case-2','other','API','Other',1,'1')");
        String token = registry.issue(7, 8, 10, "conversation", "request");
        assertThatThrownBy(() -> service.query(token, json.readTree("{}")))
            .isInstanceOf(ResponseStatusException.class)
            .extracting(value -> ((ResponseStatusException) value).getStatusCode().value()).isEqualTo(401);
        assertThat(service.cachedResultCount()).isZero();
        assertThat(service.lastResult("conversation", "request")).isNull();
    }

    @Test
    void ordinaryChatCannotBeConvertedToQueryByToolCall() {
        jdbc.update("update assistant_conversation_messages set task_mode=null");
        String token = registry.issue(7, 8, 9, "conversation", "request");
        assertThatThrownBy(() -> service.query(token, json.createObjectNode()))
            .isInstanceOf(ResponseStatusException.class)
            .extracting(value -> ((ResponseStatusException) value).getStatusCode().value()).isEqualTo(401);
        assertThat(jdbc.queryForObject("select count(*) from assistant_conversation_messages where task_mode is null and tool_result_json is null", Integer.class)).isOne();
        assertThat(service.cachedResultCount()).isZero();
    }

    @ParameterizedTest
    @ValueSource(strings = {"revoke", "expire", "role", "membership"})
    void revocationWhileWaitingForMessageLockRollsBackQueryFact(String change) throws Exception {
        String token = registry.issue(7, 8, 9, "conversation", "request");
        try (var connection = database.getConnection(); var statement = connection.createStatement();
             var executor = java.util.concurrent.Executors.newSingleThreadExecutor()) {
            connection.setAutoCommit(false);
            statement.execute("select id from assistant_conversation_messages where id='m' for update");
            var pending = executor.submit(() -> service.query(token, json.createObjectNode()));
            try {
                long deadline = System.nanoTime() + Duration.ofSeconds(1).toNanos();
                while (!hasWaiter() && System.nanoTime() < deadline) Thread.sleep(5);
                assertThat(hasWaiter()).as("query must actually be waiting on the message row").isTrue();
                switch (change) {
                    case "revoke" -> assertThat(registry.revoke(token)).isTrue();
                    case "expire" -> clock.now = clock.now.plus(registry.ttl());
                    case "role" -> assertThat(jdbc.update("update platform_users set role='VIEWER' where id=7")).isOne();
                    case "membership" -> assertThat(jdbc.update("delete from project_members where project_id=9")).isOne();
                    default -> throw new AssertionError(change);
                }
            } finally {
                connection.commit();
            }
            assertThatThrownBy(() -> pending.get(3, java.util.concurrent.TimeUnit.SECONDS))
                .hasCauseInstanceOf(ResponseStatusException.class)
                .satisfies(error -> assertThat(((ResponseStatusException) error.getCause()).getStatusCode().value()).isEqualTo(401));
        }
        assertThat(service.cachedResultCount()).isZero();
        assertThat(service.lastResult("conversation", "request")).isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"commit", "rollback", "expire", "role", "membership", "tenant", "project", "tenantMember", "conversation"})
    void revokeCannotFinishBeforeInFlightCommitHasSettled(String outcome) throws Exception {
        var committing = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var revoking = new CountDownLatch(1);
        var authorizationChanged = new CountDownLatch(1);
        var controlled = new JdbcTransactionManager(database) {
            @Override protected void doCommit(DefaultTransactionStatus status) {
                committing.countDown();
                try {
                    if (!release.await(5, TimeUnit.SECONDS)) throw new AssertionError("commit not released");
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new AssertionError(interrupted);
                }
                if (outcome.equals("rollback")) throw new TransactionSystemException("forced commit failure");
                super.doCommit(status);
                if (!java.util.Set.of("commit", "rollback", "expire").contains(outcome)) {
                    try {
                        if (!authorizationChanged.await(5, TimeUnit.SECONDS)) throw new AssertionError("change not committed");
                    } catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new AssertionError(interrupted);
                    }
                }
            }
        };
        registry = new ReadOnlyCaseCapabilityRegistry(2, clock, Duration.ofSeconds(2));
        service = new ReadOnlyCaseQueryService(jdbc, json, registry, controlled);
        String token = registry.issue(7, 8, 9, "conversation", "request");
        try (var pool = Executors.newFixedThreadPool(3)) {
            var query = pool.submit(() -> service.query(token, json.createObjectNode()));
            try {
                assertThat(committing.await(3, TimeUnit.SECONDS)).isTrue();
                assertThat(service.lastResult("conversation", "request")).isNull();
                if (outcome.equals("expire")) {
                    clock.now = clock.now.plus(registry.ttl());
                    assertThat(registry.resolve(token)).isEmpty();
                }
                String change = switch (outcome) {
                    case "role" -> "update platform_users set role='VIEWER' where id=7";
                    case "membership" -> "delete from project_members where project_id=9";
                    case "tenant" -> "update tenants set active=false where id=8";
                    case "project" -> "update projects set active=false where id=9";
                    case "tenantMember" -> "delete from tenant_members where tenant_id=8";
                    case "conversation" -> "update assistant_conversations set project_id=10 where id='conversation'";
                    default -> null;
                };
                if (change != null) {
                    var changed = pool.submit(() -> jdbc.update(change));
                    long deadline = System.nanoTime() + Duration.ofSeconds(1).toNanos();
                    while (!changed.isDone() && !hasWaiter() && System.nanoTime() < deadline) Thread.sleep(5);
                    assertThat(hasWaiter()).as("%s must serialize with commit", outcome).isTrue();
                    release.countDown();
                    assertThat(changed.get(2, TimeUnit.SECONDS)).isOne();
                    // The first commit now reserves only an attempt. Let the waiting
                    // change win before publication and require a fresh denial.
                    authorizationChanged.countDown();
                    assertThatThrownBy(() -> query.get(2, TimeUnit.SECONDS))
                        .hasCauseInstanceOf(ResponseStatusException.class)
                        .satisfies(error -> assertThat(((ResponseStatusException) error.getCause()).getStatusCode().value()).isEqualTo(401));
                    assertThat(service.cachedResultCount()).isZero();
                    assertThat(service.lastResult("conversation", "request")).isNull();
                    assertThatThrownBy(() -> service.query(token, json.createObjectNode()))
                        .isInstanceOf(ResponseStatusException.class)
                        .extracting(value -> ((ResponseStatusException) value).getStatusCode().value()).isEqualTo(401);
                    return;
                }
                var revoked = pool.submit(() -> {
                    revoking.countDown();
                    return registry.revoke(token);
                });
                assertThat(revoking.await(1, TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> revoked.get(150, TimeUnit.MILLISECONDS))
                    .as("revocation must not acknowledge ahead of the physical commit")
                    .isInstanceOf(TimeoutException.class);
                var other = pool.submit(() -> registry.revoke(registry.issue(7, 8, 9, "another", "request")));
                assertThat(other.get(1, TimeUnit.SECONDS)).as("unrelated turns remain independent").isTrue();
                release.countDown();
                assertThat(revoked.get(2, TimeUnit.SECONDS)).isTrue();
                assertThat(registry.resolve(token)).isEmpty();
                if (outcome.equals("rollback")) {
                    assertThatThrownBy(() -> query.get(2, TimeUnit.SECONDS)).hasCauseInstanceOf(TransactionSystemException.class);
                    assertThat(service.cachedResultCount()).isZero();
                    assertThat(service.lastResult("conversation", "request")).isNull();
                } else {
                    if (outcome.equals("expire")) {
                        assertThatThrownBy(() -> query.get(2, TimeUnit.SECONDS)).hasCauseInstanceOf(ResponseStatusException.class);
                        assertThat(service.cachedResultCount()).isZero();
                        assertThat(service.lastResult("conversation", "request")).isNull();
                    } else {
                        assertThat(query.get(2, TimeUnit.SECONDS).total()).isOne();
                        service.clearResult("conversation", "request");
                        assertThat(service.lastResult("conversation", "request").total()).isOne();
                    }
                }
            } finally {
                release.countDown();
                authorizationChanged.countDown();
            }
        }
    }

    private boolean hasWaiter() {
        return jdbc.queryForObject("select count(*) from information_schema.sessions where blocker_id is not null", Integer.class) > 0;
    }

    @AfterEach
    void shutdownDatabase() { database.shutdown(); }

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

    @Test
    void commitFailureRollsBackDurableQueryFactBeforeConnectionCleanup() throws Exception {
        var trace = new java.util.ArrayList<String>();
        var failCommit = new AtomicBoolean(true);
        var faulty = new DelegatingDataSource(database) {
            @Override public Connection getConnection() throws SQLException {
                Connection delegate = super.getConnection();
                return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {Connection.class},
                    (proxy, method, args) -> {
                        if (method.getName().equals("commit") && failCommit.compareAndSet(true, false)) {
                            trace.add("commit");
                            throw new SQLException("test-only commit rejection", "45000");
                        }
                        if (method.getName().equals("commit")) trace.add("cleanup-commit");
                        if (method.getName().equals("rollback")) trace.add("rollback");
                        try { return method.invoke(delegate, args); }
                        catch (InvocationTargetException ex) { throw ex.getCause(); }
                    });
            }
        };
        var manager = new JdbcTransactionManager(faulty);
        var query = new ReadOnlyCaseQueryService(new JdbcTemplate(faulty), json, registry, manager);
        String token = registry.issue(7, 8, 9, "conversation", "request");

        assertThat(manager.isRollbackOnCommitFailure()).isTrue();
        assertThatThrownBy(() -> query.query(token, json.createObjectNode())).isInstanceOf(RuntimeException.class);

        assertThat(trace).contains("commit", "rollback");
        assertThat(query.cachedResultCount()).isZero();
        assertThat(jdbc.queryForObject("select tool_result_json from assistant_conversation_messages where id='m'", String.class))
            .isNull();
    }

    @Test
    void implicitCommitAfterRollbackFailurePersistsOnlyAnInertAttempt() throws Exception {
        var faulty = new DelegatingDataSource(database) {
            @Override public Connection getConnection() throws SQLException {
                Connection delegate = super.getConnection();
                return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {Connection.class},
                    (proxy, method, args) -> {
                        if (method.getName().equals("commit"))
                            throw new SQLException("test-only commit rejection", "45000");
                        if (method.getName().equals("rollback"))
                            throw new SQLException("test-only rollback rejection", "45000");
                        try { return method.invoke(delegate, args); }
                        catch (InvocationTargetException ex) { throw ex.getCause(); }
                    });
            }
        };
        var query = new ReadOnlyCaseQueryService(new JdbcTemplate(faulty), json, registry,
            new JdbcTransactionManager(faulty));
        String token = registry.issue(7, 8, 9, "conversation", "request");

        assertThatThrownBy(() -> query.query(token, json.createObjectNode())).isInstanceOf(RuntimeException.class);

        assertThat(jdbc.queryForObject("select tool_result_json from assistant_conversation_messages where id='m'", String.class))
            .isNull();
        assertThat(jdbc.queryForObject("select query_attempt_id from assistant_conversation_messages where id='m'", String.class))
            .as("connection reset actually committed the failed attempt").isNotBlank();
        assertThat(query.cachedResultCount()).isZero();
        assertThat(query.lastResult("conversation", "request")).isNull();
        var retry = service.query(token, json.createObjectNode());
        service.clearResult("conversation", "request");
        assertThat(query.lastResult("conversation", "request")).isEqualTo(retry);
        assertThat(jdbc.queryForObject("select query_attempt_id from assistant_conversation_messages where id='m'", String.class)).isNull();
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void publicationTransportFailureWithFailedRollbackCannotPublishThroughConnectionReset(boolean loseUpdateAck)
        throws Exception {
        var trace = new java.util.ArrayList<String>();
        var faultyConnectionSource = publicationFaults(trace, loseUpdateAck, false, false);
        var query = new ReadOnlyCaseQueryService(new JdbcTemplate(faultyConnectionSource), json, registry,
            new JdbcTransactionManager(faultyConnectionSource));
        String token = registry.issue(7, 8, 9, "conversation", "request");

        assertThatThrownBy(() -> query.query(token, json.createObjectNode())).isInstanceOf(RuntimeException.class);
        assertThat(trace).contains("rollback-rejected");
        assertThat(jdbc.queryForObject("select tool_result_json from assistant_conversation_messages where id='m'",
            String.class)).isNull();
        assertThat(jdbc.update("update assistant_conversation_messages set state='FAILED' where id='m'")).isOne();
        assertThat(query.cachedResultCount()).isZero();
        assertThat(query.lastResult("conversation", "request")).isNull();
    }

    @Test
    void publicationMustNotCommitAnUnrelatedCallerTransaction() {
        jdbc.execute("create table caller_work(id int primary key)");
        try (var pool = new HikariDataSource()) {
            pool.setDataSource(database);
            pool.setMaximumPoolSize(2);
            pool.setConnectionTimeout(Duration.ofSeconds(3).toMillis());
            var lazy = new LazyConnectionDataSourceProxy(pool);
            var source = new TransactionAwareDataSourceProxy(lazy);
            var manager = new JdbcTransactionManager(lazy);
            var query = new ReadOnlyCaseQueryService(new JdbcTemplate(source), json, registry, manager);
            String token = registry.issue(7, 8, 9, "conversation", "request");
            new TransactionTemplate(manager).executeWithoutResult(status -> {
                assertThat(new JdbcTemplate(lazy).update("insert into caller_work values(1)")).isOne();
                assertThat(query.query(token, json.createObjectNode()).total()).isOne();
                status.setRollbackOnly();
            });
            assertThat(jdbc.queryForObject("select count(*) from caller_work", Integer.class)).isZero();
            assertThat(jdbc.queryForObject("select tool_result_json from assistant_conversation_messages where id='m'",
                String.class)).isNotBlank();
            assertThat(pool.getHikariPoolMXBean().getActiveConnections()).isZero();
        }
    }

    @ParameterizedTest
    @CsvSource({"direct,auto", "direct,isolation", "lazy,auto", "lazy,isolation", "txLazy,auto", "txLazy,isolation"})
    void publicationSetupAckLossCannotPoisonNextBorrower(String wrapper, String setting) throws SQLException {
        var reserved = new AtomicBoolean();
        var injected = new AtomicBoolean();
        var driver = new DelegatingDataSource(database) {
            @Override public Connection getConnection() throws SQLException {
                Connection physical = super.getConnection();
                return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {Connection.class},
                    (proxy, method, args) -> {
                        Object result = invoke(physical, method, args);
                        if (method.getName().equals("commit")) reserved.set(true);
                        // Only the next transaction's setup, never reservation or its reset.
                        boolean changed = setting.equals("auto")
                            ? method.getName().equals("setAutoCommit") && Boolean.FALSE.equals(args[0])
                            : method.getName().equals("setTransactionIsolation")
                                && (int) args[0] == Connection.TRANSACTION_READ_COMMITTED;
                        if (reserved.get() && changed && injected.compareAndSet(false, true)) {
                            throw new SQLException("test-only lost setup acknowledgement", "45000");
                        }
                        return result;
                    });
            }
        };
        try (var pool = new HikariDataSource()) {
            pool.setDataSource(driver);
            pool.setMaximumPoolSize(1);
            pool.setConnectionTimeout(Duration.ofSeconds(3).toMillis());
            pool.setTransactionIsolation("TRANSACTION_REPEATABLE_READ");
            var source = switch (wrapper) {
                case "direct" -> pool;
                case "lazy" -> new LazyConnectionDataSourceProxy(pool);
                case "txLazy" -> new TransactionAwareDataSourceProxy(new LazyConnectionDataSourceProxy(pool));
                default -> throw new AssertionError(wrapper);
            };
            var query = new ReadOnlyCaseQueryService(new JdbcTemplate(source), json, registry,
                new JdbcTransactionManager(source));
            String token = registry.issue(7, 8, 9, "conversation", "request");
            var pooled = new JdbcTemplate(pool);
            Long affectedSession = pooled.queryForObject("select session_id()", Long.class);
            assertThatThrownBy(() -> query.query(token, json.createObjectNode())).isInstanceOf(RuntimeException.class);
            assertThat(injected).isTrue();
            assertThat(pool.getHikariPoolMXBean().getActiveConnections()).isZero();
            assertThat(query.cachedResultCount()).isZero();
            assertThat(query.lastResult("conversation", "request")).isNull();

            boolean autoCommit;
            int isolation;
            try (Connection next = pool.getConnection(); Statement update = next.createStatement()) {
                autoCommit = next.getAutoCommit();
                isolation = next.getTransactionIsolation();
                assertThat(update.executeUpdate("update assistant_conversation_messages set state='FAILED' where id='m'"))
                    .isOne();
            }
            org.junit.jupiter.api.Assertions.assertAll(
                () -> assertThat(autoCommit).as("next borrower auto-commit").isTrue(),
                () -> assertThat(isolation).as("next borrower isolation").isEqualTo(Connection.TRANSACTION_REPEATABLE_READ),
                () -> assertThat(jdbc.queryForObject("select state from assistant_conversation_messages where id='m'",
                    String.class)).as("independent read after borrower closed").isEqualTo("FAILED"),
                () -> assertThat(pooled.queryForObject("select session_id()", Long.class)).isNotEqualTo(affectedSession));
        }
    }

    @ParameterizedTest
    @CsvSource({"false,false,false", "false,true,false", "true,false,false", "true,true,false",
        "false,false,true", "false,true,true", "true,false,true", "true,true,true"})
    void unsettledPublicationReleasesTheOnlyPoolSlotAndRowLock(boolean loseUpdateAck, boolean rejectAbort,
                                                               boolean wrapped) {
        var trace = new java.util.concurrent.CopyOnWriteArrayList<String>();
        String token = registry.issue(7, 8, 9, "conversation", "request");
        if (loseUpdateAck) {
            service.query(token, json.createObjectNode().put("keyword", "old"));
        }
        String factSql = "select tool_result_json from assistant_conversation_messages where id='m'";
        String before = jdbc.queryForObject(factSql, String.class);
        if (loseUpdateAck) assertThat(before).contains("old");
        try (var pool = new HikariDataSource()) {
            pool.setMaximumPoolSize(1);
            pool.setConnectionTimeout(Duration.ofSeconds(3).toMillis());
            pool.setDataSource(publicationFaults(trace, loseUpdateAck, true, rejectAbort));
            var source = wrapped ? new LazyConnectionDataSourceProxy(pool) : pool;
            var pooled = new JdbcTemplate(source);
            var query = new ReadOnlyCaseQueryService(pooled, json, registry, new JdbcTransactionManager(source));
            Long session = pooled.queryForObject("select session_id()", Long.class);
            assertThatThrownBy(() -> query.query(token, json.createObjectNode().put("keyword", "fresh")))
                .isInstanceOf(RuntimeException.class);
            assertThat(trace).containsSubsequence(loseUpdateAck ? "update-ack-lost" : "commit-rejected",
                "rollback-rejected", "sql-rollback-rejected", rejectAbort ? "abort-rejected" : "abort-noop");
            assertThat(pool.getHikariPoolMXBean().getActiveConnections()).as("checked-out connections").isZero();
            assertThat(pooled.queryForObject("select session_id()", Long.class)).isNotEqualTo(session);
            assertThat(jdbc.update("update assistant_conversation_messages set state='FAILED' where id='m'")).isOne();
            assertThat(jdbc.queryForObject(factSql, String.class)).isEqualTo(before);
            assertThat(trace).contains("physical-close").doesNotContain("unsafe-reset");
            assertThat(query.cachedResultCount()).isZero();
        }
    }

    private DelegatingDataSource publicationFaults(java.util.List<String> trace, boolean loseUpdateAck,
                                                   boolean rejectSqlRollback, boolean rejectAbort) {
        // The marker is connection-local: publication uses a different transaction from reservation.
        return new DelegatingDataSource(database) {
            @Override public Connection getConnection() throws SQLException {
                Connection delegate = super.getConnection();
                var isPublication = new AtomicBoolean(false);
                return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(),
                    new Class<?>[] {Connection.class}, (proxy, method, args) -> {
                        if (method.getName().equals("prepareStatement")) {
                            PreparedStatement statement = (PreparedStatement) invoke(delegate, method, args);
                            String sql = String.valueOf(args[0]);
                            if (!sql.contains("set tool_result_json=?, query_attempt_id=null")) return statement;
                            isPublication.set(true);
                            return Proxy.newProxyInstance(getClass().getClassLoader(),
                                new Class<?>[] {PreparedStatement.class}, (ps, psMethod, psArgs) -> {
                                    if (!psMethod.getName().equals("executeUpdate")) {
                                        return invoke(statement, psMethod, psArgs);
                                    }
                                    int rows = statement.executeUpdate();
                                    if (loseUpdateAck) {
                                        trace.add("update-ack-lost");
                                        throw new SQLException("test-only update acknowledgement loss", "45000");
                                    }
                                    return rows;
                                });
                        }
                        if (method.getName().equals("commit") && isPublication.get()) {
                            trace.add("commit-rejected");
                            throw new SQLException("test-only publication commit rejection", "45000");
                        }
                        if (method.getName().equals("rollback") && isPublication.get()) {
                            trace.add("rollback-rejected");
                            throw new SQLException("test-only publication rollback rejection", "45000");
                        }
                        if (rejectSqlRollback && isPublication.get()) {
                            switch (method.getName()) {
                                case "createStatement" -> {
                                    Statement statement = (Statement) invoke(delegate, method, args);
                                    return Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {Statement.class},
                                        (ps, action, values) -> {
                                            if (action.getName().equals("execute") && "ROLLBACK".equals(values[0])) {
                                                trace.add("sql-rollback-rejected");
                                                throw new SQLException("test-only SQL rollback rejection", "45000");
                                            }
                                            return invoke(statement, action, values);
                                        });
                                }
                                case "abort" -> {
                                    trace.add(rejectAbort ? "abort-rejected" : "abort-noop");
                                    if (rejectAbort) throw new SQLException("test-only abort rejection", "45000");
                                    return null;
                                }
                                case "setAutoCommit" -> { if (Boolean.TRUE.equals(args[0])) trace.add("unsafe-reset"); }
                                case "close" -> trace.add("physical-close");
                            }
                        }
                        return invoke(delegate, method, args);
                    });
            }
        };
    }

    private static Object invoke(Object target, java.lang.reflect.Method method, Object[] args) throws Throwable {
        try {
            return method.invoke(target, args);
        } catch (InvocationTargetException failure) {
            throw failure.getCause();
        }
    }

    private static final class MutableClock extends Clock {
        private volatile Instant now;
        MutableClock(Instant now) { this.now = now; }
        @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }
}
