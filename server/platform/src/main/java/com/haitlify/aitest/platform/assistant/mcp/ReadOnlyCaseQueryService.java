package com.haitlify.aitest.platform.assistant.mcp;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.regex.Pattern;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.UUID;

import javax.sql.DataSource;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceUtils;
import org.springframework.jdbc.datasource.DelegatingDataSource;
import org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.jdbc.datasource.TransactionAwareDataSourceProxy;
import org.springframework.jdbc.support.JdbcTransactionManager;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import com.zaxxer.hikari.HikariDataSource;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Database-backed, read-only projection exposed only through a read capability. */
@Service
public final class ReadOnlyCaseQueryService {
    private static final int DEFAULT_LIMIT = 20;
    private static final int MAX_LIMIT = 50;
    private static final int MAX_KEYWORD = 200;
    private static final Pattern SAFE_TEXT = Pattern.compile("[\\s\\S]{0,200}");

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final ReadOnlyCaseCapabilityRegistry capabilities;
    private final Duration resultTtl;
    private final int resultCapacity;
    private final Map<String, CachedResult> results = new LinkedHashMap<>();
    private final TransactionTemplate transaction;

    @org.springframework.beans.factory.annotation.Autowired
    ReadOnlyCaseQueryService(JdbcTemplate jdbc, ObjectMapper json, ReadOnlyCaseCapabilityRegistry capabilities) {
        // The rollback policy belongs to the query only, never the shared application manager.
        this(jdbc, json, capabilities, new JdbcTransactionManager(jdbc.getDataSource()));
    }

    public ReadOnlyCaseQueryService(JdbcTemplate jdbc, ObjectMapper json,
                                    ReadOnlyCaseCapabilityRegistry capabilities, PlatformTransactionManager manager) {
        this(jdbc, json, capabilities, capabilities.ttl(), capabilities.capacity(), manager);
    }

    public ReadOnlyCaseQueryService(JdbcTemplate jdbc, ObjectMapper json,
                                    ReadOnlyCaseCapabilityRegistry capabilities,
                                    Duration resultTtl, int resultCapacity, PlatformTransactionManager manager) {
        if (jdbc == null || json == null || capabilities == null || resultTtl == null
                || resultTtl.isZero() || resultTtl.isNegative() || resultCapacity < 1) {
            throw new IllegalArgumentException("Invalid query result lifecycle configuration");
        }
        this.jdbc = jdbc;
        this.json = json;
        this.capabilities = capabilities;
        this.resultTtl = resultTtl;
        this.resultCapacity = resultCapacity;
        if (!(manager instanceof AbstractPlatformTransactionManager platformManager)) {
            throw new IllegalArgumentException("Read-only query facts require a JDBC transaction manager");
        }
        // Rollback is best effort. A failed rollback must not publish a result.
        platformManager.setRollbackOnCommitFailure(true);
        this.transaction = new TransactionTemplate(platformManager);
        transaction.setIsolationLevel(TransactionDefinition.ISOLATION_READ_COMMITTED);
        transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public record CaseItem(String caseId, String libraryId, String title, String module, String caseType) {}
    public record QueryResult(int total, List<CaseItem> items, boolean truncated, String keyword, int limit) {}

    public QueryResult query(String capability, JsonNode arguments) {
        ReadOnlyCaseCapabilityRegistry.Resolved scope = capabilities.resolve(capability)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.UNAUTHORIZED, "read capability unavailable"));
        authorize(jdbc, scope, false);
        if (arguments == null || !arguments.isObject()
                || !Set.of("keyword", "limit").containsAll(arguments.propertyNames())) {
            throw new InvalidArgumentsException();
        }
        String keyword = "";
        if (arguments.has("keyword")) {
            JsonNode value = arguments.get("keyword");
            if (!value.isTextual() || value.asString().length() > MAX_KEYWORD || !SAFE_TEXT.matcher(value.asString()).matches())
                throw new InvalidArgumentsException();
            keyword = value.asString();
        }
        int limit = DEFAULT_LIMIT;
        if (arguments.has("limit")) {
            JsonNode value = arguments.get("limit");
            if (!value.isIntegralNumber() || !value.canConvertToInt() || value.asInt() < 1 || value.asInt() > MAX_LIMIT)
                throw new InvalidArgumentsException();
            limit = value.asInt();
        }
        String like = "%" + keyword + "%";
        String predicate = "project_id=? and (case_id like ? or title like ? or module_name like ?)";
        Integer total = jdbc.queryForObject("select count(*) from interface_cases where " + predicate,
            Integer.class, scope.projectId(), like, like, like);
        List<CaseItem> items = jdbc.query("select case_id,library_id,title,module_name,case_type from interface_cases where "
                + predicate + " order by run_order asc, saved_at desc, id asc limit ?",
            (rs, row) -> new CaseItem(rs.getString("case_id"), rs.getString("library_id"), rs.getString("title"),
                rs.getString("module_name"), rs.getString("case_type")), scope.projectId(), like, like, like, limit);
        int count = total == null ? 0 : total;
        if (items.size() > limit || items.size() > count
                || new HashSet<>(items.stream().map(CaseItem::libraryId).toList()).size() != items.size()
                || new HashSet<>(items.stream().map(CaseItem::caseId).toList()).size() != items.size()) {
            throw new IllegalStateException("query result violates its safe projection contract");
        }
        QueryResult result = new QueryResult(count, List.copyOf(items), count > items.size(), keyword, limit);
        // V84's message row is the durable fact. Persist it before the model can
        // publish prose; the in-memory value is only a bounded terminal-turn cache.
        String resultJson = json(result);
        String attempt = UUID.randomUUID().toString();
        // A reset to auto-commit can persist this transaction even after *both*
        // commit and rollback throw. Never put result bytes or erase a prior fact
        // here. Only this invocation knows the random attempt it can publish.
        try (var fence = capabilities.fence(capability)) {
            transaction.executeWithoutResult(status -> {
                int reserved = jdbc.update("""
                    update assistant_conversation_messages set query_attempt_id=?
                     where conversation_id=? and actor_id=? and request_id=? and role='USER'
                       and task_mode='QUERY_CASES' and state='SUBMITTED'
                    """, attempt, scope.conversationId(), scope.actorId(), scope.requestId());
                if (reserved != 1) throw denied();
                authorize(jdbc, scope, true);
                if (!fence.acquire(scope)) throw denied();
            });
            // Publish in a separate transaction. The message row is locked again
            // after reservation, so authorization changes committed while the
            // publisher waited are observed before the durable update.
            publishInOwnTransaction(capability, scope, attempt, resultJson);
            synchronized (results) {
                if (capabilities.resolve(capability).filter(scope::equals).isEmpty()) throw denied();
                purgeResults();
                results.put(scope.conversationId() + "\u0000" + scope.requestId(),
                    new CachedResult(result, capabilities.clock().instant().plus(resultTtl)));
                while (results.size() > resultCapacity) results.remove(results.keySet().iterator().next());
            }
            return result;
        }
    }

    public String json(QueryResult result) {
        try { return json.writeValueAsString(result); }
        catch (Exception ex) { throw new IllegalStateException("query result serialization failed"); }
    }

    public QueryResult lastResult(String conversationId, String requestId) {
        String key = conversationId + "\u0000" + requestId;
        synchronized (results) {
            purgeResults();
            CachedResult cached = results.get(key);
            if (cached != null) return cached.result();
        }
        String stored = jdbc.query("select tool_result_json from assistant_conversation_messages where conversation_id=? and request_id=? and role='USER' and task_mode='QUERY_CASES'",
            (rs, row) -> rs.getString(1), conversationId, requestId).stream()
            // 账本行存在但工具从未写入事实时，该列是 NULL。这是「本轮没有查询事实」，必须返回
            // null 交由调用方落 FAILED；用 findFirst() 会把 null 塞进 Optional.of(null) 抛 NPE，
            // 把明确的「没有事实」变成结果未知。
            .filter(java.util.Objects::nonNull).findFirst().orElse(null);
        if (stored == null || stored.isBlank()) return null;
        try { return json.readValue(stored, QueryResult.class); }
        catch (Exception invalid) { throw new IllegalStateException("durable query result is invalid", invalid); }
    }

    /** Terminal cleanup removes only the ephemeral cache; V84 remains authoritative. */
    public void clearResult(String conversationId, String requestId) {
        synchronized (results) { results.remove(conversationId + "\u0000" + requestId); }
    }

    int cachedResultCount() {
        synchronized (results) { purgeResults(); return results.size(); }
    }

    private void purgeResults() {
        Instant now = capabilities.clock().instant();
        results.entrySet().removeIf(item -> !item.getValue().expiresAt().isAfter(now));
    }

    private record CachedResult(QueryResult result, Instant expiresAt) {}

    public static final class InvalidArgumentsException extends RuntimeException {
        public InvalidArgumentsException() { super("Invalid query arguments", null, false, false); }
    }

    private void authorize(JdbcTemplate db, ReadOnlyCaseCapabilityRegistry.Resolved scope, boolean lock) {
        // Match generation admission's authorization lock order. Lock rows, not counts:
        // membership, ownership and active status must stay valid until commit.
        String suffix = lock ? " for update" : "";
        if (db.queryForList("select id from assistant_conversations where id=? and actor_id=? and tenant_id=? and project_id=?" + suffix,
                String.class, scope.conversationId(), scope.actorId(), scope.tenantId(), scope.projectId()).isEmpty()) throw denied();
        record Actor(String username, String role) {}
        Actor actor = db.query("select username,role from platform_users where id=? and enabled=true" + suffix,
            (rs, row) -> new Actor(rs.getString("username"), rs.getString("role")), scope.actorId())
            .stream().findFirst().orElseThrow(() -> denied());
        Long tenantId = db.query("select tenant_id from projects where id=? and active=true" + suffix,
            (rs, row) -> rs.getLong(1), scope.projectId()).stream().findFirst().orElseThrow(() -> denied());
        if (tenantId != scope.tenantId() || db.queryForList("select id from tenants where id=? and active=true" + suffix,
                Long.class, scope.tenantId()).isEmpty()) throw denied();
        if (!"ADMIN".equals(actor.role()) && !"EDITOR".equals(actor.role())) throw denied();
        if (!"ADMIN".equals(actor.role())) {
            if (db.queryForList("select username from project_members where project_id=? and username=?" + suffix,
                    String.class, scope.projectId(), actor.username()).isEmpty()) throw denied();
            if (db.queryForList("select username from tenant_members where tenant_id=? and username=?" + suffix,
                    String.class, scope.tenantId(), actor.username()).isEmpty()) throw denied();
        }
    }

    /**
     * Publication owns its JDBC connection. A transaction manager reports commit
     * failure before rolling back; if that rollback also fails, resetting
     * auto-commit during pool cleanup can silently commit pending result bytes.
     * Only a confirmed commit or rollback permits resetting the connection.
     * Otherwise discard the borrowed session without returning it for reuse.
     */
    private void publishInOwnTransaction(String capability, ReadOnlyCaseCapabilityRegistry.Resolved scope,
                                         String attempt, String resultJson) {
        var dataSource = jdbc.getDataSource();
        // Publication owns commit/rollback. Do not enlist the caller's connection
        // or let a lazy proxy apply settings and return a failed handle before
        // we can evict it. Keep the configured writer (including routing/pooling).
        while (dataSource instanceof DelegatingDataSource proxy
                && (proxy instanceof TransactionAwareDataSourceProxy || proxy instanceof LazyConnectionDataSourceProxy)) {
            dataSource = proxy.getTargetDataSource();
        }
        if (dataSource == null) throw new IllegalStateException("query publication requires a datasource");
        Connection connection;
        try {
            connection = dataSource.getConnection();
        } catch (SQLException failure) {
            throw new TransactionSystemException("JDBC query publication connection failed", failure);
        }
        Throwable rolledBack = null;
        try {
            boolean originalAutoCommit = connection.getAutoCommit();
            int originalIsolation = connection.getTransactionIsolation();
            connection.setTransactionIsolation(Connection.TRANSACTION_READ_COMMITTED);
            connection.setAutoCommit(false);
            try {
                publish(new JdbcTemplate(new SingleConnectionDataSource(connection, true)),
                    capability, scope, attempt, resultJson);
                connection.commit();
            } catch (Throwable failure) {
                if (!rollbackPublication(connection, failure)) throw failure;
                rolledBack = failure;
            }
            if (originalAutoCommit) connection.setAutoCommit(true);
            connection.setTransactionIsolation(originalIsolation);
            connection.close();
        } catch (Throwable failure) {
            discardPublication(dataSource, connection, failure);
            if (rolledBack == null) throwPublicationFailure(failure);
            else suppress(rolledBack, failure);
        }
        if (rolledBack != null) throwPublicationFailure(rolledBack);
    }

    private static boolean rollbackPublication(Connection connection, Throwable failure) {
        try {
            connection.rollback();
            return true;
        } catch (Throwable rollbackFailure) {
            suppress(failure, rollbackFailure);
        }
        // A JDBC rollback can be refused before delegation on a still usable connection.
        try (var statement = connection.createStatement()) {
            statement.execute("ROLLBACK");
            return true;
        } catch (Throwable rollbackFailure) {
            suppress(failure, rollbackFailure);
            return false;
        }
    }

    private static void discardPublication(DataSource source, Connection connection, Throwable failure) {
        try {
            connection.abort(Runnable::run);
        } catch (Throwable abortFailure) {
            suppress(failure, abortFailure);
        }
        // H2 abort() can be a no-op. Hikari isClosed() describes the proxy, not
        // the physical session. Evict while we still own this specific pool entry.
        try {
            if (source.isWrapperFor(HikariDataSource.class)) {
                // Hikari only recognizes its own handle, not a Spring lazy proxy.
                source.unwrap(HikariDataSource.class).evictConnection(DataSourceUtils.getTargetConnection(connection));
                return;
            }
        } catch (Throwable evictionFailure) {
            suppress(failure, evictionFailure);
        }
        try {
            connection.close();
        } catch (Throwable closeFailure) {
            suppress(failure, closeFailure);
        }
    }

    private static void suppress(Throwable failure, Throwable secondary) {
        if (failure != secondary) failure.addSuppressed(secondary);
    }

    private static void throwPublicationFailure(Throwable failure) {
        if (failure instanceof Error error) throw error;
        if (failure instanceof RuntimeException runtime) throw runtime;
        throw new TransactionSystemException("JDBC query publication failed", failure);
    }

    private void publish(JdbcTemplate db, String capability, ReadOnlyCaseCapabilityRegistry.Resolved scope,
                         String attempt, String resultJson) {
        // Reacquire the message row after the reservation commit. This conditional
        // no-op UPDATE is deliberate: it obtains the database row lock before the
        // authority recheck, and remains observable as a real waiter on MySQL/H2.
        // The value is read only to avoid changing a previous fact while acquiring
        // the lock; the final UPDATE below is the sole publication.
        String existing = db.query("select tool_result_json from assistant_conversation_messages"
                + " where conversation_id=? and actor_id=? and request_id=? and role='USER'"
                + " and task_mode='QUERY_CASES' and state='SUBMITTED' and query_attempt_id=?",
                (rs, row) -> rs.getString(1), scope.conversationId(), scope.actorId(), scope.requestId(), attempt)
            .stream().filter(java.util.Objects::nonNull).findFirst().orElse(null);
        int locked = db.update("""
            update assistant_conversation_messages set tool_result_json=?
             where conversation_id=? and actor_id=? and request_id=? and role='USER'
               and task_mode='QUERY_CASES' and state='SUBMITTED' and query_attempt_id=?
            """, existing, scope.conversationId(), scope.actorId(), scope.requestId(), attempt);
        if (locked != 1) throw denied();
        authorize(db, scope, true);
        if (capabilities.resolve(capability).filter(scope::equals).isEmpty()) throw denied();
        int published = db.update("""
            update assistant_conversation_messages set tool_result_json=?, query_attempt_id=null, updated_at=?
             where conversation_id=? and actor_id=? and request_id=? and role='USER'
               and task_mode='QUERY_CASES' and state='SUBMITTED' and query_attempt_id=?
            """, resultJson, java.sql.Timestamp.from(Instant.now()), scope.conversationId(), scope.actorId(),
            scope.requestId(), attempt);
        if (published != 1) throw denied();
    }

    private static ResponseStatusException denied() {
        return new ResponseStatusException(HttpStatus.UNAUTHORIZED, "read capability unavailable");
    }
}
