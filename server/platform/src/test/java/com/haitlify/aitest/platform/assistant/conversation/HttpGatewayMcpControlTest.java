package com.haitlify.aitest.platform.assistant.conversation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import tools.jackson.databind.ObjectMapper;

class HttpGatewayMcpControlTest {

    private HttpServer server;
    private final AtomicReference<String> method = new AtomicReference<>();
    private final AtomicReference<String> token = new AtomicReference<>();
    private final AtomicReference<String> body = new AtomicReference<>();

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/control/mcp", exchange -> {
            capture(exchange);
            respond(exchange, 200, "{\"status\":\"updated\",\"configured\":true}");
        });
        server.createContext("/control/reload", exchange -> {
            capture(exchange);
            respond(exchange, 200, "{\"status\":\"reloaded\",\"loaded_rev\":\"abc123\",\"coalesced\":false}");
        });
        server.start();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    @Test
    void writesWithTokenAndRequiresBridgeReadbackThenReloadsSeparately() {
        HttpGatewayMcpControl control = new HttpGatewayMcpControl(
            "http://127.0.0.1:" + server.getAddress().getPort(), "token-value-that-is-never-logged-1234567890",
            new ObjectMapper(), Duration.ofSeconds(2));

        control.writeServerEntry("https://assistant.internal/mcp-lease/opaque");
        assertThat(method).hasValue("POST");
        assertThat(token).hasValue("token-value-that-is-never-logged-1234567890");
        assertThat(body).hasValue("{\"url\":\"https://assistant.internal/mcp-lease/opaque\"}");

        control.reload();
        assertThat(method).hasValue("POST");
        assertThat(body).hasValue("{}");
        assertThat(control.toString()).doesNotContain("token-value").doesNotContain("opaque");
    }

    @Test
    void rejectsUnexpectedStatusAndDoesNotExposeRequestValues() {
        server.removeContext("/control/mcp");
        server.createContext("/control/mcp", exchange -> {
            capture(exchange);
            respond(exchange, 200, "{\"status\":\"updated\",\"configured\":false}");
        });
        HttpGatewayMcpControl control = new HttpGatewayMcpControl(
            "http://127.0.0.1:" + server.getAddress().getPort(), "token-value-that-is-never-logged-1234567890",
            new ObjectMapper(), Duration.ofSeconds(2));
        assertThatThrownBy(() -> control.writeServerEntry("https://assistant.internal/mcp-lease/opaque"))
            .isInstanceOf(GatewayMcpControlException.class);
    }

    @Test
    void requiresInternalHttpEndpointAndSufficientToken() {
        assertThatThrownBy(() -> new HttpGatewayMcpControl("https://hermes:9421", "token-value-that-is-never-logged-1234567890",
            new ObjectMapper(), Duration.ofSeconds(2))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new HttpGatewayMcpControl("http://hermes:9421", "short",
            new ObjectMapper(), Duration.ofSeconds(2))).isInstanceOf(IllegalArgumentException.class);
    }

    private void capture(HttpExchange exchange) throws IOException {
        method.set(exchange.getRequestMethod());
        token.set(exchange.getRequestHeaders().getFirst("X-Hermes-Control-Token"));
        body.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
    }

    private void respond(HttpExchange exchange, int status, String text) throws IOException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        exchange.sendResponseHeaders(status, bytes.length);
        try (var output = exchange.getResponseBody()) {
            output.write(bytes);
        }
    }
}
