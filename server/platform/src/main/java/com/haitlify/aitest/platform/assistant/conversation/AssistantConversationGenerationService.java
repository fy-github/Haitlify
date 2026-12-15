package com.haitlify.aitest.platform.assistant.conversation;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;

import com.haitlify.aitest.platform.assistant.generation.GenerationTargetPolicy;
import com.haitlify.aitest.platform.security.SecretCipher;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

/** R2-A admission only. No worker, binding, MCP, model or ordinary chat dispatch dependency. */
@Service
@ConditionalOnProperty(name = "app.assistant.conversation.enabled", havingValue = "true")
class AssistantConversationGenerationService {
    private static final Set<String> KEYS = Set.of("requestId", "taskType", "requirementRef", "requirementText", "targetUrl", "targetRevision");
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AssistantConversationRepository conversations;
    private final AssistantConversationAccess access;
    private final SecretCipher cipher;
    private final ObjectMapper json;

    AssistantConversationGenerationService(JdbcTemplate jdbc, PlatformTransactionManager manager,
            AssistantConversationRepository conversations, AssistantConversationAccess access,
            SecretCipher cipher, ObjectMapper json) {
        this.jdbc = jdbc;
        this.transaction = new TransactionTemplate(manager);
        // A request may wait for another admission. Do not retain a pre-lock
        // MySQL REPEATABLE READ snapshot of either authorization or idempotency.
        this.transaction.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_READ_COMMITTED);
        this.conversations = conversations;
        this.access = access;
        this.cipher = cipher;
        this.json = json;
    }

    record Receipt(String generationId, String conversationId, String state, String requestId,
                   String createdAt, boolean reconcileRequired, String targetRevision) {}

    Receipt admit(String conversationId, Map<String, Object> payload) {
        try {
            return transaction.execute(status -> {
                var conversation = authorized(conversationId, true);
                validate(payload);
                String requestId = (String) payload.get("requestId");
                String requestDigest = digest(json.writeValueAsString(new TreeMap<>(payload)));
                var existing = jdbc.query("select request_digest,generation_id from assistant_conversation_generation_requests where conversation_id=? and request_id=?",
                    (rs, n) -> Map.entry(rs.getString(1), rs.getString(2)), conversationId, requestId);
                if (!existing.isEmpty()) {
                    if (!existing.getFirst().getKey().equals(requestDigest))
                        throw new ResponseStatusException(HttpStatus.CONFLICT, "Request conflicts with existing admission");
                    return receipt(conversation, existing.getFirst().getValue(), true);
                }
                String id = UUID.randomUUID().toString();
                // Keep the existing generation snapshot format consumed by GenerationDraftTools.
                // The public request key belongs to the normalized conversation request ledger.
                var snapshot = new TreeMap<String, Object>(payload);
                snapshot.remove("taskType");
                snapshot.put("projectId", conversation.projectId());
                snapshot.put("requestId", id);
                String plain = json.writeValueAsString(snapshot);
                String encrypted;
                try { encrypted = cipher.encrypt(plain); }
                catch (RuntimeException unavailable) { throw unavailable(); }
                if (plain.equals(encrypted) || encrypted == null || !encrypted.startsWith("enc:v1:")) throw unavailable();
                jdbc.update("insert into assistant_generations(id,actor_id,project_id,tenant_id,request_id,payload_digest,snapshot_ciphertext,state,created_at) values (?,?,?,?,?,?,?,'WAITING_WORKER',?)",
                    id, conversation.actorId(), conversation.projectId(), conversation.tenantId(), id,
                    digest(plain), encrypted, Instant.now());
                jdbc.update("insert into assistant_conversation_generation_requests(conversation_id,request_id,generation_id,task_type,request_digest,target_revision,admission_state) values (?,?,?,?,?,?,'WAITING_WORKER')",
                    conversationId, requestId, id, payload.get("taskType"), requestDigest, payload.get("targetRevision"));
                // This is a transactional intent only. A future dispatcher must
                // claim it with owner/lease fencing before any external I/O.
                // Admission never creates an execution, binding, grant or worker.
                Instant now = Instant.now();
                jdbc.update("insert into assistant_generation_dispatch_intents(generation_id,actor_id,project_id,tenant_id,task_type,target_revision,status,created_at,updated_at) values (?,?,?,?,?,?, 'PENDING',?,?)",
                    id, conversation.actorId(), conversation.projectId(), conversation.tenantId(),
                    payload.get("taskType"), payload.get("targetRevision"), now, now);
                return receipt(conversation, id, true);
            });
        } catch (DataAccessException | TransactionException failure) {
            // This includes commit uncertainty: no receipt or generated-success is invented.
            throw unavailable();
        }
    }

    Receipt get(String conversationId, String generationId) {
        try {
            return transaction.execute(status -> receipt(authorized(conversationId, false), generationId, false));
        } catch (DataAccessException | TransactionException failure) { throw unavailable(); }
    }

    Receipt getByRequestId(String conversationId, String requestId) {
        if (requestId == null || !requestId.matches("[A-Za-z0-9._-]{1,64}")) throw notFound();
        try {
            return transaction.execute(status -> {
                var conversation = authorized(conversationId, false);
                return jdbc.query("select generation_id from assistant_conversation_generation_requests where conversation_id=? and request_id=?",
                    (rs, n) -> rs.getString(1), conversationId, requestId).stream().findFirst()
                    .map(id -> receipt(conversation, id, false)).orElseThrow(AssistantConversationGenerationService::notFound);
            });
        } catch (DataAccessException | TransactionException failure) { throw unavailable(); }
    }

    private AssistantConversationRepository.Conversation authorized(String id, boolean lock) {
        var actor = access.requireActor();
        // Database lock, not a JVM monitor: serializes admissions for a conversation
        // across platform instances. A duplicate sees the committed winner after this lock.
        if (lock) jdbc.query("select id from assistant_conversations where id=? for update", (rs, n) -> rs.getString(1), id);
        var conversation = conversations.findConversation(id)
            .filter(row -> row.actorId() == actor.id()).orElseThrow(AssistantConversationGenerationService::notFound);
        if (lock) lockAuthorization(conversation, actor);
        // Re-resolve AFTER the potentially blocking row locks. A revoked/disabled
        // principal captured before waiting is not admission authority.
        var currentActor = access.requireActor();
        if (currentActor.id() != conversation.actorId()
            || access.requireProject(currentActor, conversation.projectId()) != conversation.tenantId())
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Access denied");
        return conversation;
    }

    private void lockAuthorization(AssistantConversationRepository.Conversation conversation,
                                   AssistantConversationAccess.Actor actor) {
        // Hold existing authorization rows to commit so concurrent removal/disable
        // is serialized with admission. Missing rows are rejected by live checks.
        jdbc.query("select id from platform_users where id=? for update", (rs, n) -> rs.getLong(1), actor.id());
        jdbc.query("select id from projects where id=? for update", (rs, n) -> rs.getLong(1), conversation.projectId());
        jdbc.query("select id from tenants where id=? for update", (rs, n) -> rs.getLong(1), conversation.tenantId());
        jdbc.query("select username from project_members where project_id=? and username=? for update", (rs, n) -> rs.getString(1), conversation.projectId(), actor.username());
        jdbc.query("select username from tenant_members where tenant_id=? and username=? for update", (rs, n) -> rs.getString(1), conversation.tenantId(), actor.username());
    }

    private Receipt receipt(AssistantConversationRepository.Conversation conversation, String id, boolean admission) {
        String stateColumn = admission ? "r.admission_state" : "g.state";
        return jdbc.query("select g.id," + stateColumn + " as state,g.created_at,r.request_id,r.target_revision from assistant_conversation_generation_requests r join assistant_generations g on g.id=r.generation_id where r.conversation_id=? and g.id=? and g.actor_id=? and g.project_id=? and g.tenant_id=?",
            (rs, n) -> new Receipt(rs.getString("id"), conversation.id(), rs.getString("state"), rs.getString("request_id"),
                rs.getTimestamp("created_at").toInstant().toString(), "UNKNOWN".equals(rs.getString("state")), rs.getString("target_revision")),
            conversation.id(), id, conversation.actorId(), conversation.projectId(), conversation.tenantId())
            .stream().findFirst().orElseThrow(AssistantConversationGenerationService::notFound);
    }

    private static void validate(Map<String, Object> payload) {
        if (!payload.keySet().equals(KEYS) || !"web_case_generation".equals(payload.get("taskType"))) throw invalid();
        text(payload, "requestId", 64);
        if (!((String) payload.get("requestId")).matches("[A-Za-z0-9._-]{1,64}")) throw invalid();
        text(payload, "requirementRef", 512);
        text(payload, "requirementText", 65536);
        text(payload, "targetUrl", 2048);
        text(payload, "targetRevision", 128);
        GenerationTargetPolicy.validate((String) payload.get("targetUrl"));
    }
    private static void text(Map<String, Object> body, String field, int max) {
        if (!(body.get(field) instanceof String value) || value.isBlank() || value.length() > max) throw invalid();
    }
    private static ResponseStatusException invalid() { return new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid generation request"); }
    private static ResponseStatusException notFound() { return new ResponseStatusException(HttpStatus.NOT_FOUND, "Generation request not found"); }
    private static ResponseStatusException unavailable() { return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Generation admission unavailable"); }
    private static String digest(String text) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8))); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException("SHA-256 unavailable", impossible); }
    }
}
