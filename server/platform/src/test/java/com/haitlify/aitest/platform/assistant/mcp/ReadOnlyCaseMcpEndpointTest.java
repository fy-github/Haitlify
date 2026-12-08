package com.haitlify.aitest.platform.assistant.mcp;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.filter.GenericFilterBean;

import jakarta.servlet.FilterChain;
import tools.jackson.databind.ObjectMapper;

class ReadOnlyCaseMcpEndpointTest {
    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void invalidToolArgumentsAreJsonRpc32602AndNotHttp503() throws Exception {
        var registry = new ReadOnlyCaseCapabilityRegistry(4, Clock.systemUTC(), Duration.ofSeconds(30));
        String capability = registry.issue(7, 8, 9, "conversation", "request");
        var queries = mock(ReadOnlyCaseQueryService.class);
        when(queries.query(eq(capability), any())).thenThrow(new ReadOnlyCaseQueryService.InvalidArgumentsException());
        var endpoint = new ReadOnlyCaseMcpEndpoint(true, registry, queries);
        String session = initialize(endpoint, capability);
        initializeNotification(endpoint, capability, session);

        var request = request("tools/call", "{\"name\":\"query_interface_cases\",\"arguments\":{\"limit\":0}}", capability);
        request.addHeader("Mcp-Session-Id", session);
        var response = invoke(endpoint, request);

        assertThat(response.getStatus()).isEqualTo(200);
        var body = JSON.readTree(response.getContentAsString());
        assertThat(body.path("error").path("code").asInt()).isEqualTo(-32602);
    }

    @Test
    void capabilityLossRemainsAuthenticationFailureRatherThanInfrastructure503() throws Exception {
        var registry = new ReadOnlyCaseCapabilityRegistry(4, Clock.systemUTC(), Duration.ofSeconds(30));
        String capability = registry.issue(7, 8, 9, "conversation", "request");
        var endpoint = new ReadOnlyCaseMcpEndpoint(true, registry, mock(ReadOnlyCaseQueryService.class));
        String session = initialize(endpoint, capability);
        registry.revoke(capability);

        var request = request("ping", "{}", capability);
        request.addHeader("Mcp-Session-Id", session);
        var response = invoke(endpoint, request);

        assertThat(response.getStatus()).isEqualTo(401);
    }

    private static String initialize(ReadOnlyCaseMcpEndpoint endpoint, String capability) throws Exception {
        var request = request("initialize", "{\"protocolVersion\":\"2025-11-25\",\"capabilities\":{},\"clientInfo\":{\"name\":\"test\",\"version\":\"1\"}}", capability);
        var response = invoke(endpoint, request);
        assertThat(response.getStatus()).isEqualTo(200);
        return response.getHeader("Mcp-Session-Id");
    }

    private static void initializeNotification(ReadOnlyCaseMcpEndpoint endpoint, String capability, String session) throws Exception {
        var request = new MockHttpServletRequest("POST", "/mcp-query/" + capability);
        request.setContent("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\",\"params\":{}}".getBytes(StandardCharsets.UTF_8));
        request.addHeader("Content-Type", "application/json");
        request.addHeader("Accept", "application/json, text/event-stream");
        request.addHeader("Mcp-Session-Id", session);
        endpoint.doFilter(request, new MockHttpServletResponse(), (req, res) -> {});
    }

    private static MockHttpServletRequest request(String method, String params, String capability) {
        var request = new MockHttpServletRequest("POST", "/mcp-query/" + capability);
        request.setContent(("{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"" + method + "\",\"params\":" + params + "}").getBytes(StandardCharsets.UTF_8));
        request.addHeader("Content-Type", "application/json");
        request.addHeader("Accept", "application/json, text/event-stream");
        return request;
    }

    private static MockHttpServletResponse invoke(ReadOnlyCaseMcpEndpoint endpoint, MockHttpServletRequest request) throws Exception {
        var response = new MockHttpServletResponse();
        endpoint.doFilter(request, response, (req, res) -> {});
        return response;
    }
}
