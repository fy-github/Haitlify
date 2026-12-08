package com.haitlify.aitest.platform.assistant.mcp;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.springframework.web.filter.GenericFilterBean;
import tools.jackson.core.StreamReadConstraints;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.core.json.JsonFactory;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Strict MCP machine endpoint for the independent read-only case-query capability. */
final class ReadOnlyCaseMcpEndpoint extends GenericFilterBean {
    public static final String PATH = "/mcp-query";
    private static final String VERSION = "2025-11-25";
    private static final int MAX_BODY = 65536;
    private final boolean enabled;
    private final ReadOnlyCaseCapabilityRegistry capabilities;
    private final ReadOnlyCaseQueryService queries;
    private final Clock clock;
    private final Map<String, Session> sessions = new HashMap<>();
    private final SecureRandom random = new SecureRandom();
    private final JsonMapper json = JsonMapper.builder(JsonFactory.builder()
        .streamReadConstraints(StreamReadConstraints.builder().maxNestingDepth(32).maxStringLength(MAX_BODY).maxNumberLength(128).build())
        .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build())
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();

    ReadOnlyCaseMcpEndpoint(boolean enabled, ReadOnlyCaseCapabilityRegistry capabilities,
                            ReadOnlyCaseQueryService queries) {
        this(enabled, capabilities, queries, Clock.systemUTC());
    }
    ReadOnlyCaseMcpEndpoint(boolean enabled, ReadOnlyCaseCapabilityRegistry capabilities,
                            ReadOnlyCaseQueryService queries, Clock clock) {
        this.enabled = enabled; this.capabilities = capabilities; this.queries = queries; this.clock = clock;
    }

    @Override public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain) throws IOException {
        var req = (HttpServletRequest) request; var res = (HttpServletResponse) response;
        begin(res);
        try {
            if (!enabled) throw new Failure(404);
            if (req.getHeader("Origin") != null) throw new Failure(403);
            if (!Collections.list(req.getHeaders("Authorization")).isEmpty()
                || req.getHeader("Cookie") != null || req.getQueryString() != null) throw new Failure(401);
            String capability = capability(req);
            if (capabilities.resolve(capability).isEmpty()) throw new Failure(401);
            serve(req, res, capability);
        } catch (Failure ex) { fail(res, ex.status); }
          catch (RuntimeException ex) { fail(res, 503); }
    }

    private void serve(HttpServletRequest req, HttpServletResponse res, String capability) throws IOException {
        if (!"POST".equals(req.getMethod())) { res.setHeader("Allow", "POST"); throw new Failure(405); }
        if (!accepts(req)) throw new Failure(406);
        String type = single(req, "Content-Type");
        if (type == null || !type.matches("(?i)application/json(?:\\s*;\\s*charset=\"?utf-8\"?)?")) throw new Failure(415);
        byte[] bytes = req.getInputStream().readNBytes(MAX_BODY + 1);
        if (bytes.length > MAX_BODY) throw new Failure(413);
        JsonNode message;
        try { message = json.readTree(new String(bytes, StandardCharsets.UTF_8)); }
        catch (Exception ex) { throw new Failure(400); }
        if (message == null || !message.isObject() || !"2.0".equals(message.path("jsonrpc").asString())
            || !message.path("method").isString() || !Set.of("jsonrpc", "id", "method", "params").containsAll(message.propertyNames())
            || (message.has("id") && !(message.path("id").isString() || message.path("id").isIntegralNumber()))
            || (message.has("params") && !message.path("params").isObject())) throw new Failure(400);
        String sessionId = single(req, "Mcp-Session-Id");
        String method = message.path("method").asString();
        if ("initialize".equals(method)) {
            if (!message.has("id") || sessionId != null) throw new Failure(400);
            JsonNode params = message.path("params");
            if (!params.path("protocolVersion").isString() || !params.path("capabilities").isObject()
                || !params.path("clientInfo").path("name").isString() || !params.path("clientInfo").path("version").isString()) throw new Failure(400);
            String created = newSession(capability);
            res.setHeader("Mcp-Session-Id", created);
            reply(res, message.get("id"), Map.of("protocolVersion", VERSION, "capabilities", Map.of("tools", Map.of()),
                "serverInfo", Map.of("name", "haitlify-readonly-case-query", "version", "1")));
            return;
        }
        Session session = session(sessionId, capability);
        if (!message.has("id")) {
            if ("notifications/initialized".equals(method)) { session.ready = true; res.setStatus(202); return; }
            throw new Failure(400);
        }
        if ("ping".equals(method)) { reply(res, message.get("id"), Map.of()); return; }
        if (!session.ready) throw new Failure(400);
        JsonNode params = message.path("params");
        if ("tools/list".equals(method)) {
            if (!params.isMissingNode() && !params.isObject()) { rpcError(res, message.get("id"), -32602); return; }
            reply(res, message.get("id"), Map.of("tools", List.of(Map.of("name", "query_interface_cases",
                "description", "Read project interface cases. Returns safe case projections only.",
                "inputSchema", Map.of("type", "object", "properties", Map.of(
                    "keyword", Map.of("type", "string", "maxLength", 200),
                    "limit", Map.of("type", "integer", "minimum", 1, "maximum", 50)),
                    "additionalProperties", false)))));
            return;
        }
        if ("tools/call".equals(method)) {
            if (!params.isObject() || !Set.of("name", "arguments", "_meta").containsAll(params.propertyNames())
                || !"query_interface_cases".equals(params.path("name").asString())
                || (params.has("arguments") && !params.path("arguments").isObject())) { rpcError(res, message.get("id"), -32602); return; }
            session.admitTool();
            ReadOnlyCaseQueryService.QueryResult result;
            try {
                result = queries.query(capability,
                    params.has("arguments") ? params.get("arguments") : json.createObjectNode());
            } catch (ReadOnlyCaseQueryService.InvalidArgumentsException invalid) {
                rpcError(res, message.get("id"), -32602);
                return;
            } catch (org.springframework.web.server.ResponseStatusException denied) {
                throw new Failure(denied.getStatusCode().value());
            }
            Map<String, Object> safe = Map.of("isError", false, "structuredContent", result,
                "content", List.of(Map.of("type", "text", "text", queries.json(result))));
            reply(res, message.get("id"), safe);
            return;
        }
        rpcError(res, message.get("id"), -32601);
    }

    private synchronized String newSession(String capability) {
        purge();
        if (sessions.size() >= 256) throw new Failure(503);
        byte[] bytes = new byte[32]; random.nextBytes(bytes);
        String id = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        var scope = capabilities.resolve(capability).orElseThrow(() -> new Failure(401));
        sessions.put(id, new Session(capability, scope.expiresAt())); return id;
    }
    private synchronized Session session(String id, String capability) {
        purge();
        Session session = sessions.get(id);
        if (session == null || !session.capability.equals(capability)) throw new Failure(404);
        if (capabilities.resolve(capability).isEmpty()) { sessions.remove(id); throw new Failure(401); }
        return session;
    }
    private void purge() { sessions.entrySet().removeIf(item -> !item.getValue().expiresAt.isAfter(clock.instant())); }
    private static String capability(HttpServletRequest req) {
        String context = req.getContextPath(); String path = req.getRequestURI();
        if (context != null && !context.isEmpty() && path.startsWith(context)) path = path.substring(context.length());
        if (!path.startsWith(PATH + "/") || path.indexOf(';') >= 0 || path.contains("//")) throw new Failure(404);
        String value = path.substring((PATH + "/").length());
        if (!value.matches("[A-Za-z0-9_-]{43}")) throw new Failure(404);
        return value;
    }
    private static String single(HttpServletRequest req, String name) {
        var values = Collections.list(req.getHeaders(name)); if (values.size() > 1) throw new Failure(400);
        return values.isEmpty() ? null : values.getFirst();
    }
    private static boolean accepts(HttpServletRequest req) {
        String value = req.getHeader("Accept"); return value != null && value.contains("application/json") && value.contains("text/event-stream");
    }
    private void rpcError(HttpServletResponse res, JsonNode id, int code) throws IOException {
        res.setStatus(200); res.setContentType("application/json"); res.setCharacterEncoding("UTF-8");
        json.writeValue(res.getOutputStream(), Map.of("jsonrpc", "2.0", "id", id,
            "error", Map.of("code", code, "message", code == -32601 ? "Method not found" : "Invalid params")));
    }
    private void reply(HttpServletResponse res, JsonNode id, Object result) throws IOException { res.setStatus(200); res.setContentType("application/json"); res.setCharacterEncoding("UTF-8"); json.writeValue(res.getOutputStream(), Map.of("jsonrpc", "2.0", "id", id, "result", result)); }
    private static void begin(HttpServletResponse res) { res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); }
    static void fail(HttpServletResponse res, int status) throws IOException { res.setStatus(status); if (status == 401) res.setHeader("WWW-Authenticate", "Bearer"); res.setContentType("application/json"); res.getWriter().write("{\"error\":\"MCP request rejected\"}"); }
    private static final class Session { final String capability; final Instant expiresAt; volatile boolean ready; int calls; Session(String c, Instant e) { capability=c; expiresAt=e; } synchronized void admitTool() { if (++calls > 120) throw new Failure(429); } }
    static final class Failure extends RuntimeException { final int status; Failure(int status) { this.status=status; } }
}
