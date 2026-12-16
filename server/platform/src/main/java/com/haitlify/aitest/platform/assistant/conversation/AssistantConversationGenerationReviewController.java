package com.haitlify.aitest.platform.assistant.conversation;

import com.haitlify.aitest.platform.assistant.compile.AssistantScriptCompiler.CompiledScript;
import com.haitlify.aitest.platform.assistant.draft.AssistantDraftService.DraftView;
import java.util.Set;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

@RestController
@RequestMapping("/api/assistant/conversations/{conversationId}/generation-requests/{generationId}")
@ConditionalOnProperty(name = "app.assistant.conversation.enabled", havingValue = "true")
class AssistantConversationGenerationReviewController {
    private final AssistantConversationGenerationReviewService service;

    AssistantConversationGenerationReviewController(AssistantConversationGenerationReviewService service) {
        this.service = service;
    }

    private static final JsonMapper STRICT = JsonMapper.builder()
        .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
        .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();

    private static AssistantConversationGenerationReviewService.Pin pin(byte[] body) {
        try {
            var request = STRICT.readTree(body);
            var revision = request.path("revision");
            if (request.isObject() && request.propertyNames().equals(Set.of("draftId", "revision", "specDigest"))
                    && request.path("draftId").isString() && !request.path("draftId").asString().isBlank()
                    && request.path("draftId").asString().length() <= 36
                    && revision.isIntegralNumber() && revision.canConvertToInt() && revision.asInt() > 0
                    && request.path("specDigest").isString() && request.path("specDigest").asString().matches("[0-9a-f]{64}")) {
                return new AssistantConversationGenerationReviewService.Pin(request.path("draftId").asString(),
                    revision.asInt(), request.path("specDigest").asString());
            }
        } catch (tools.jackson.core.JacksonException malformed) {
            // Use the same sanitized error for duplicate keys, trailing tokens and invalid types.
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid generation draft reference");
    }

    @ExceptionHandler({org.springframework.dao.DataAccessException.class, org.springframework.transaction.TransactionException.class})
    void unavailable(jakarta.servlet.http.HttpServletResponse response) throws java.io.IOException {
        response.sendError(HttpStatus.SERVICE_UNAVAILABLE.value(), "Generation review unavailable");
    }

    @PostMapping(value = "/confirm", consumes = MediaType.APPLICATION_JSON_VALUE)
    DraftView confirm(@PathVariable String conversationId, @PathVariable String generationId, @RequestBody byte[] body) {
        return service.confirm(conversationId, generationId, pin(body));
    }

    @PostMapping(value = "/compile", consumes = MediaType.APPLICATION_JSON_VALUE)
    CompiledScript compile(@PathVariable String conversationId, @PathVariable String generationId, @RequestBody byte[] body) {
        return service.compile(conversationId, generationId, pin(body));
    }

    @GetMapping("/draft")
    DraftView draft(@PathVariable String conversationId, @PathVariable String generationId) {
        return service.draft(conversationId, generationId);
    }
}
