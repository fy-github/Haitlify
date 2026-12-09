package com.haitlify.aitest.platform.assistant.conversation;

import java.util.Map;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/assistant/conversations/{conversationId}/generation-requests")
@ConditionalOnProperty(name = "app.assistant.conversation.enabled", havingValue = "true")
class AssistantConversationGenerationController {
    private final AssistantConversationGenerationService service;
    AssistantConversationGenerationController(AssistantConversationGenerationService service) { this.service = service; }

    @PostMapping
    @ResponseStatus(HttpStatus.ACCEPTED)
    AssistantConversationGenerationService.Receipt create(@PathVariable String conversationId,
                                                          @RequestBody Map<String, Object> request) {
        if (request == null) {
            throw new org.springframework.web.server.ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid generation request");
        }
        return service.admit(conversationId, request);
    }

    @GetMapping("/{generationId}")
    AssistantConversationGenerationService.Receipt get(@PathVariable String conversationId,
                                                       @PathVariable String generationId) {
        return service.get(conversationId, generationId);
    }

    @GetMapping
    AssistantConversationGenerationService.Receipt getByRequestId(@PathVariable String conversationId,
                                                                  @RequestParam String requestId) {
        return service.getByRequestId(conversationId, requestId);
    }
}
