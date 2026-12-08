package com.haitlify.aitest.platform.assistant.mcp;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;
import java.util.regex.Pattern;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;


import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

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

    @org.springframework.beans.factory.annotation.Autowired
    public ReadOnlyCaseQueryService(JdbcTemplate jdbc, ObjectMapper json,
                                    ReadOnlyCaseCapabilityRegistry capabilities) {
        this(jdbc, json, capabilities, capabilities.ttl(), capabilities.capacity());
    }

    public ReadOnlyCaseQueryService(JdbcTemplate jdbc, ObjectMapper json,
                                    ReadOnlyCaseCapabilityRegistry capabilities,
                                    Duration resultTtl, int resultCapacity) {
        if (jdbc == null || json == null || capabilities == null || resultTtl == null
                || resultTtl.isZero() || resultTtl.isNegative() || resultCapacity < 1) {
            throw new IllegalArgumentException("Invalid query result lifecycle configuration");
        }
        this.jdbc = jdbc;
        this.json = json;
        this.capabilities = capabilities;
        this.resultTtl = resultTtl;
        this.resultCapacity = resultCapacity;
    }

    public record CaseItem(String caseId, String libraryId, String title, String module, String caseType) {}
    public record QueryResult(int total, List<CaseItem> items, boolean truncated, String keyword, int limit) {}

    public QueryResult query(String capability, JsonNode arguments) {
        ReadOnlyCaseCapabilityRegistry.Resolved scope = capabilities.resolve(capability)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.UNAUTHORIZED, "read capability unavailable"));
        authorize(scope);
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
        int persisted = jdbc.update("update assistant_conversation_messages set task_mode='QUERY_CASES', tool_result_json=?, updated_at=?"
                + " where conversation_id=? and actor_id=? and request_id=? and role='USER'",
            resultJson, Instant.now(), scope.conversationId(), scope.actorId(), scope.requestId());
        if (persisted != 1) throw new IllegalStateException("query result fact could not be persisted");
        synchronized (results) {
            purgeResults();
            results.put(scope.conversationId() + "\u0000" + scope.requestId(),
                new CachedResult(result, capabilities.clock().instant().plus(resultTtl)));
            while (results.size() > resultCapacity) results.remove(results.keySet().iterator().next());
        }
        return result;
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
        String stored = jdbc.query("select tool_result_json from assistant_conversation_messages where conversation_id=? and request_id=? and role='USER'",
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

    private void authorize(ReadOnlyCaseCapabilityRegistry.Resolved scope) {
        record Actor(String username, String role) {}
        Actor actor = jdbc.query("select username,role from platform_users where id=? and enabled=true",
            (rs, row) -> new Actor(rs.getString("username"), rs.getString("role")), scope.actorId())
            .stream().findFirst().orElseThrow(() -> denied());
        Long tenantId = jdbc.query("select tenant_id from projects where id=? and active=true",
            (rs, row) -> rs.getLong(1), scope.projectId()).stream().findFirst().orElseThrow(() -> denied());
        if (tenantId != scope.tenantId() || jdbc.queryForObject("select count(*) from tenants where id=? and active=true",
                Integer.class, scope.tenantId()) == 0) throw denied();
        if (!"ADMIN".equals(actor.role()) && !"EDITOR".equals(actor.role())) throw denied();
        if (!"ADMIN".equals(actor.role())) {
            Integer tenantMember = jdbc.queryForObject("select count(*) from tenant_members where tenant_id=? and username=?",
                Integer.class, scope.tenantId(), actor.username());
            Integer projectMember = jdbc.queryForObject("select count(*) from project_members where project_id=? and username=?",
                Integer.class, scope.projectId(), actor.username());
            if ((tenantMember == null || tenantMember == 0) || (projectMember == null || projectMember == 0)) throw denied();
        }
    }

    private static ResponseStatusException denied() {
        return new ResponseStatusException(HttpStatus.UNAUTHORIZED, "read capability unavailable");
    }
}
