package com.haitlify.aitest.platform.assistant.conversation;

import java.util.Map;

import com.haitlify.aitest.platform.assistant.mcp.ReadOnlyCaseCapabilityRegistry;
import com.haitlify.aitest.platform.assistant.mcp.ReadOnlyCaseQueryService;

/** Issues only the query capability; it never touches generation grants or the old MCP lease registry. */
final class AssistantReadOnlyQueryProvisioner {
    static final String MODE = "QUERY_CASES";
    private final ReadOnlyCaseCapabilityRegistry registry;
    private final String baseUrl;
    private record Armed(String requestId, String capability) {}
    private final Map<String, Armed> armed = new java.util.concurrent.ConcurrentHashMap<>();
    private final ReadOnlyCaseQueryService queries;

    AssistantReadOnlyQueryProvisioner(ReadOnlyCaseCapabilityRegistry registry, String baseUrl, ReadOnlyCaseQueryService queries) {
        if (registry == null || queries == null || baseUrl == null
            || !(baseUrl.startsWith("http://") || baseUrl.startsWith("https://")))
            throw new IllegalArgumentException("query capability configuration required");
        this.queries = queries;
        this.registry = registry; this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    String arm(String conversationId, String requestId, long actorId, long tenantId, long projectId) {
        disarm(conversationId);
        String capability = registry.issue(actorId, tenantId, projectId, conversationId, requestId);
        armed.put(conversationId, new Armed(requestId, capability));
        return baseUrl + "/mcp-query/" + capability;
    }

    void disarm(String conversationId) {
        Armed current = armed.remove(conversationId);
        if (current == null) return;
        // Revoke before eviction: a writer must resolve again inside the cache lock.
        registry.revoke(current.capability());
        queries.clearResult(conversationId, current.requestId());
    }

    int armedCount() { return armed.size(); }
}
