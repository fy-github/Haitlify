package com.haitlify.aitest.platform.assistant.conversation;

import java.io.IOException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.Objects;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** Isolated Hermes control-plane client; no gateway config path or shared volume is used. */
final class HttpGatewayMcpControl implements GatewayMcpControl {
    private static final String TOKEN_HEADER = "X-Hermes-Control-Token";
    private static final int MIN_TOKEN_LENGTH = 32;

    private final URI baseUri;
    private final String token;
    private final ObjectMapper mapper;
    private final HttpClient client;
    private final Duration timeout;
    private final Object lock = new Object();
    private boolean pending;
    private Thread owner;
    private boolean written;

    HttpGatewayMcpControl(String baseUrl, String token, ObjectMapper mapper, Duration timeout) {
        this.baseUri = validateBaseUrl(baseUrl);
        if (token == null || token.length() < MIN_TOKEN_LENGTH || token.chars().anyMatch(ch -> ch < 0x21 || ch > 0x7e)) {
            throw new IllegalArgumentException("Hermes control token must be at least 32 printable characters");
        }
        this.token = token;
        this.mapper = Objects.requireNonNull(mapper, "object mapper required");
        if (timeout == null || timeout.isZero() || timeout.isNegative()) {
            throw new IllegalArgumentException("positive control timeout required");
        }
        this.timeout = timeout;
        this.client = HttpClient.newBuilder().connectTimeout(timeout).build();
    }

    @Override
    public void writeServerEntry(String leaseEndpoint) {
        synchronized (lock) {
            if (pending) {
                pending = false;
                owner = null;
            }
            ObjectNode body = mapper.createObjectNode();
            if (leaseEndpoint == null) body.putNull("url"); else body.put("url", validateLeaseUrl(leaseEndpoint));
            JsonNode response = post("/control/mcp", body);
            JsonNode configured = response.path("configured");
            if (!configured.isBoolean() || configured.booleanValue() != (leaseEndpoint != null)) {
                throw new GatewayMcpControlException(GatewayMcpControlException.Reason.READBACK_MISMATCH);
            }
            pending = true;
            owner = Thread.currentThread();
            written = leaseEndpoint != null;
        }
    }

    @Override
    public void reload() {
        synchronized (lock) {
            if (!pending || owner != Thread.currentThread()) {
                throw new GatewayMcpControlException(GatewayMcpControlException.Reason.NO_WRITE_PENDING);
            }
            ObjectNode body = mapper.createObjectNode();
            JsonNode response;
            try {
                response = post("/control/reload", body);
                JsonNode status = response.path("status");
                JsonNode revision = response.path("loaded_rev");
                if (!status.isTextual() || !"reloaded".equals(status.asString())
                        || !revision.isTextual() || revision.asString().isBlank()
                        || revision.asString().length() > 64
                        || !revision.asString().chars().allMatch(HttpGatewayMcpControl::isHex)) {
                    throw new GatewayMcpControlException(GatewayMcpControlException.Reason.RELOAD_FAILED);
                }
            } catch (GatewayMcpControlException failure) {
                throw failure;
            } finally {
                pending = false;
                owner = null;
            }
        }
    }

    private JsonNode post(String path, ObjectNode body) {
        try {
            HttpRequest request = HttpRequest.newBuilder(baseUri.resolve(path))
                .timeout(timeout)
                .header(TOKEN_HEADER, token)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                .build();
            HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                throw new GatewayMcpControlException(GatewayMcpControlException.Reason.WRITE_FAILED);
            }
            JsonNode parsed = mapper.readTree(response.body());
            if (parsed == null || !parsed.isObject() || parsed.has("error")) {
                throw new GatewayMcpControlException(GatewayMcpControlException.Reason.READBACK_MISMATCH);
            }
            return parsed;
        } catch (GatewayMcpControlException failure) {
            throw failure;
        } catch (InterruptedException failure) {
            Thread.currentThread().interrupt();
            throw new GatewayMcpControlException(GatewayMcpControlException.Reason.WRITE_FAILED);
        } catch (IOException | RuntimeException failure) {
            throw new GatewayMcpControlException(GatewayMcpControlException.Reason.WRITE_FAILED);
        }
    }

    private static URI validateBaseUrl(String raw) {
        if (raw == null || raw.isBlank() || !raw.equals(raw.trim())) throw new IllegalArgumentException("control URL required");
        try {
            URI uri = new URI(raw);
            if (!"http".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                    || uri.getQuery() != null || uri.getFragment() != null || uri.getPath().contains("..")
                    || (!isLoopback(uri.getHost()) && !"hermes".equalsIgnoreCase(uri.getHost()))
                    || (!isLoopback(uri.getHost()) && uri.getPort() != 9421)) {
                throw new IllegalArgumentException("control URL must be internal HTTP without credentials");
            }
            return URI.create(raw.endsWith("/") ? raw : raw + "/");
        } catch (URISyntaxException | IllegalArgumentException failure) {
            throw new IllegalArgumentException("control URL must be internal HTTP without credentials");
        }
    }

    private static String validateLeaseUrl(String raw) {
        if (raw == null || raw.isBlank() || !raw.equals(raw.trim())) throw new IllegalArgumentException("lease URL invalid");
        try {
            URI uri = new URI(raw);
            if ((!"http".equalsIgnoreCase(uri.getScheme()) && !"https".equalsIgnoreCase(uri.getScheme()))
                    || uri.getHost() == null || uri.getUserInfo() != null || uri.getFragment() != null) {
                throw new IllegalArgumentException("lease URL invalid");
            }
            return raw;
        } catch (URISyntaxException | IllegalArgumentException failure) {
            throw new IllegalArgumentException("lease URL invalid");
        }
    }

    private static boolean isHex(int value) {
        return value >= '0' && value <= '9' || value >= 'a' && value <= 'f' || value >= 'A' && value <= 'F';
    }

    private static boolean isLoopback(String host) {
        return "localhost".equalsIgnoreCase(host) || "127.0.0.1".equals(host) || "::1".equals(host);
    }

    @Override
    public String toString() {
        return "HttpGatewayMcpControl[endpoint=internal, token=redacted]";
    }
}
