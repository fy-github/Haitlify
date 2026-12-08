package com.haitlify.aitest.platform.assistant.conversation;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import com.haitlify.aitest.platform.assistant.mcp.ReadOnlyCaseCapabilityRegistry;
import com.haitlify.aitest.platform.assistant.mcp.ReadOnlyCaseQueryService;
import org.springframework.jdbc.core.JdbcTemplate;

/** Issues only the query capability; it never touches generation grants or the old MCP lease registry. */
final class AssistantReadOnlyQueryProvisioner {
    static final String MODE = "QUERY_CASES";
    private final ReadOnlyCaseCapabilityRegistry registry;
    private final String baseUrl;
    private final Map<String, String> armed = new java.util.concurrent.ConcurrentHashMap<>();

    AssistantReadOnlyQueryProvisioner(ReadOnlyCaseCapabilityRegistry registry, String baseUrl) {
        if (registry == null || baseUrl == null
            || !(baseUrl.startsWith("http://") || baseUrl.startsWith("https://")))
            throw new IllegalArgumentException("query capability configuration required");
        this.registry = registry; this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    String arm(String conversationId, String requestId, long actorId, long tenantId, long projectId) {
        disarm(conversationId);
        String capability = registry.issue(actorId, tenantId, projectId, conversationId, requestId);
        armed.put(conversationId, capability);
        return baseUrl + "/mcp-query/" + capability;
    }

    void disarm(String conversationId) {
        String capability = armed.remove(conversationId);
        if (capability != null) registry.revoke(capability);
    }

    int armedCount() { return armed.size(); }
}
