package com.haitlify.aitest.platform.assistant.conversation;

import static com.haitlify.aitest.platform.assistant.conversation.AssistantConversationGenerationService.digest;

import com.haitlify.aitest.platform.assistant.compile.AssistantInputBindingService;
import com.haitlify.aitest.platform.assistant.compile.AssistantScriptCompiler;
import com.haitlify.aitest.platform.assistant.conversation.AssistantConversationRepository.Conversation;
import com.haitlify.aitest.platform.assistant.draft.AssistantDraftService;
import com.haitlify.aitest.platform.assistant.draft.AssistantDraftService.DraftView;
import com.haitlify.aitest.platform.security.SecretCipher;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.ObjectMapper;

@Service
@ConditionalOnProperty(name = "app.assistant.conversation.enabled", havingValue = "true")
@Transactional(isolation = Isolation.READ_COMMITTED)
class AssistantConversationGenerationReviewService {
    private final AssistantConversationGenerationService generations;
    private final JdbcTemplate jdbc;
    private final AssistantDraftService drafts;
    private final SecretCipher cipher;
    private final ObjectMapper json;
    private final AssistantScriptCompiler compiler;

    AssistantConversationGenerationReviewService(AssistantConversationGenerationService generations,
            JdbcTemplate jdbc, AssistantDraftService drafts, SecretCipher cipher, ObjectMapper json,
            AssistantScriptCompiler compiler) {
        this.compiler = compiler;
        this.generations = generations;
        this.jdbc = jdbc;
        this.drafts = drafts;
        this.cipher = cipher;
        this.json = json;
    }

    private record Source(String requestId, String requestDigest, String targetRevision,
                          String encrypted, String snapshotDigest) {}
    private record Artifact(String id, String ref, String json, String specDigest, String inputs,
                            Long project, long creator, boolean confirmedAt) {}

    public DraftView draft(String conversationId, String generationId) {
        return reviewed(conversationId, generationId).draft();
    }

    record Pin(String draftId, int revision, String specDigest) {
        void requireMatch(DraftView draft) {
            if (!draft.draftId().equals(draftId) || draft.revision() != revision || !draft.specDigest().equals(specDigest))
                throw conflict();
        }
    }

    private record Review(Conversation owner, DraftView draft) {}

    public DraftView confirm(String conversationId, String generationId, Pin pin) {
        var review = reviewed(conversationId, generationId);
        pin.requireMatch(review.draft());
        var owner = review.owner();
        var confirmed = drafts.confirm(review.draft().draftId(), owner.tenantId(), owner.actorId());
        pin.requireMatch(confirmed);
        if (!"CONFIRMED".equals(confirmed.state()) || !Long.valueOf(owner.actorId()).equals(confirmed.confirmedBy()))
            throw conflict();
        return confirmed;
    }

    public AssistantScriptCompiler.CompiledScript compile(String conversationId, String generationId, Pin pin) {
        var draft = reviewed(conversationId, generationId).draft();
        pin.requireMatch(draft);
        if (!"CONFIRMED".equals(draft.state())) throw conflict();
        try {
            return compiler.compile(draft.spec());
        } catch (IllegalArgumentException invalidSpec) {
            throw conflict();
        }
    }

    private Review reviewed(String conversationId, String generationId) {
        var owner = generations.authorized(conversationId, false);
        if (!owner.id().equals(conversationId)) throw missing();
        var source = source(owner, generationId);
        var artifact = artifact(owner, generationId, source.snapshotDigest());
        // Do not hold membership locks while waiting for the generation or draft. Recheck
        // live authorization under the admission locks and keep them through commit.
        var current = generations.authorized(conversationId, true);
        if (owner.actorId() != current.actorId() || owner.projectId() != current.projectId()
                || owner.tenantId() != current.tenantId()) throw missing();
        try {
            String text = verifySnapshot(source, generationId, current.projectId(), artifact.ref());
            if (!Long.valueOf(current.projectId()).equals(artifact.project()) || artifact.creator() != current.actorId()
                    || !artifact.inputs().startsWith("enc:v1:") || !"{}".equals(cipher.decrypt(artifact.inputs()))
                    || !artifact.specDigest().equals(digest(artifact.json()))) throw conflict();
            var view = drafts.get(artifact.id(), current.tenantId());
            boolean confirmed = "CONFIRMED".equals(view.state());
            if (!(confirmed || "DRAFT".equals(view.state())) || confirmed != artifact.confirmedAt()
                    || (confirmed ? !Long.valueOf(current.actorId()).equals(view.confirmedBy()) : view.confirmedBy() != null)
                    || view.rejectedBy() != null || view.supersededBy() != null || view.revision() != 1
                    || !artifact.id().equals(view.draftId()) || !artifact.json().equals(json.writeValueAsString(view.spec()))
                    || !artifact.specDigest().equals(view.specDigest()) || !"web.run".equals(view.actionCode())
                    || !("project:" + current.projectId()).equals(view.targetRef())
                    || !source.targetRevision().equals(view.targetRevision()) || !view.inputs().isEmpty()
                    || !AssistantInputBindingService.digest(Map.of()).equals(view.inputsDigest())
                    || !digest(artifact.ref() + "|" + text + "|" + artifact.json()).equals(view.requirementDigest())
                    || !validSummary(view.requirementSummary(), text)) throw conflict();
            return new Review(current, view);
        } catch (DataAccessException failure) {
            throw failure;
        } catch (RuntimeException invalid) {
            // Never expose decrypted input, parser errors or stored model output.
            throw conflict();
        }
    }

    private Source source(Conversation owner, String id) {
        return jdbc.query("""
            select g.id, g.state, g.request_id as snapshot_id, g.payload_digest, g.snapshot_ciphertext,
                   r.conversation_id, r.request_id, r.request_digest, r.target_revision, r.task_type
            from assistant_conversation_generation_requests r join assistant_generations g on g.id=r.generation_id
            where r.conversation_id=? and g.id=? and g.actor_id=? and g.project_id=? and g.tenant_id=? for update
            """, (row, n) -> {
                if (!id.equals(row.getString("id")) || !owner.id().equals(row.getString("conversation_id"))) throw missing();
                if (!"READY".equals(row.getString("state")) || !id.equals(row.getString("snapshot_id"))
                        || !"web_case_generation".equals(row.getString("task_type"))) throw conflict();
                return new Source(row.getString("request_id"), row.getString("request_digest"),
                    row.getString("target_revision"), row.getString("snapshot_ciphertext"), row.getString("payload_digest"));
            }, owner.id(), id, owner.actorId(), owner.projectId(), owner.tenantId()).stream().findFirst()
            .orElseThrow(AssistantConversationGenerationReviewService::missing);
    }

    private Artifact artifact(Conversation owner, String id, String snapshot) {
        // V78 retains historical provenance beyond grant/binding cleanup. Recompute the
        // GenerationDraftTools checksum; it is not a substitute for caller authorization.
        return jdbc.query("""
            select p.*, d.draft_id as stored_id, d.root_draft_id, d.requirement_ref, d.draft_json,
                   d.inputs_json, d.project_id, d.created_by, d.confirmed_at, d.rejected_at
            from assistant_generation_drafts p join assistant_draft d on d.draft_id=p.draft_id
            where p.generation_id=? and d.tenant_id=? for update
            """, (row, n) -> {
                String draft = row.getString("draft_id");
                String binding = row.getString("binding_id");
                long lease = row.getLong("lease_generation");
                String spec = row.getString("spec_digest");
                String checksum = digest(json.writeValueAsString(List.of(id, draft, binding, lease, snapshot, spec)));
                if (!id.equals(row.getString("generation_id")) || !draft.equals(row.getString("stored_id"))
                        || !draft.equals(row.getString("root_draft_id")) || row.getTimestamp("rejected_at") != null
                        || binding.isBlank() || lease <= 0 || !snapshot.equals(row.getString("snapshot_digest"))
                        || !checksum.equals(row.getString("provenance_digest"))) throw conflict();
                return new Artifact(draft, row.getString("requirement_ref"), row.getString("draft_json"), spec,
                    row.getString("inputs_json"), row.getObject("project_id", Long.class), row.getLong("created_by"),
                    row.getTimestamp("confirmed_at") != null);
            }, id, owner.tenantId()).stream().findFirst().orElseThrow(AssistantConversationGenerationReviewService::conflict);
    }

    private String verifySnapshot(Source source, String id, long project, String ref) {
        if (!source.encrypted().startsWith("enc:v1:")) throw conflict();
        String plain = cipher.decrypt(source.encrypted());
        if (plain.length() > 400000 || !digest(plain).equals(source.snapshotDigest())) throw conflict();
        var body = json.readTree(plain);
        String text = body.path("requirementText").asString();
        var request = new TreeMap<String, Object>(Map.of("requestId", id, "projectId", project,
            "requirementRef", ref, "requirementText", text, "targetUrl", body.path("targetUrl").asString(),
            "targetRevision", source.targetRevision()));
        if (!plain.equals(json.writeValueAsString(request))) throw conflict();
        // Restore the public request key rather than comparing it with the generated snapshot key.
        request.remove("projectId");
        request.put("requestId", source.requestId());
        request.put("taskType", "web_case_generation");
        AssistantConversationGenerationService.validate(request);
        if (!source.requestDigest().equals(digest(json.writeValueAsString(request)))) throw conflict();
        return text;
    }

    // RequirementMedia is package-private. Never forward arbitrary summary strings: only
    // image references present in the verified source and the producer's fixed table warning.
    private static final java.util.regex.Pattern IMAGE = java.util.regex.Pattern.compile(
        "!\\[([^\\]]*)]\\(([^)\\s]+)(?:\\s+\"[^\"]*\")?\\)");

    private static boolean validSummary(Map<String, Object> summary, String text) {
        return summary.keySet().equals(Set.of("lineCount", "charCount", "tableCount", "imageCount", "imageRefs", "warnings"))
            && Integer.valueOf(text.length()).equals(summary.get("charCount"))
            && Integer.valueOf(text.split("\\R", -1).length).equals(summary.get("lineCount"))
            && summary.get("tableCount") instanceof Integer tables && tables >= 0 && tables <= text.lines().count() / 2
            && summary.get("imageRefs") instanceof List<?> refs && Integer.valueOf(refs.size()).equals(summary.get("imageCount"))
            && refs.equals(IMAGE.matcher(text).results().map(match -> match.group(2)).toList())
            && (tables == 0 ? List.of() : List.of(tables + " markdown table(s) counted, cell content not verified by the deterministic parser"))
                .equals(summary.get("warnings"));
    }

    private static ResponseStatusException missing() {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Generation request not found");
    }

    private static ResponseStatusException conflict() {
        return new ResponseStatusException(HttpStatus.CONFLICT, "Generation draft conflict");
    }
}
