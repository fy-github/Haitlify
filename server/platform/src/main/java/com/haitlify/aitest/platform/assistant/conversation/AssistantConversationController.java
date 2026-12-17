package com.haitlify.aitest.platform.assistant.conversation;

import java.time.Duration;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.web.servlet.mvc.method.annotation.StreamingResponseBody;
import tools.jackson.databind.ObjectMapper;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 助手对话的 HTTP 入口（默认关闭：{@code app.assistant.conversation.enabled=false} 时本 Bean 不存在，
 * 路由直接 404，且不会建立任何 Hermes 连接）。
 *
 * <p>契约：
 * <ul>
 *   <li>{@code POST /api/assistant/conversations} — 为当前登录主体在其有权访问的项目下建对话；
 *       同一 requestId 重放返回 200 与同一个 conversationId（首次 201）。</li>
 *   <li>{@code POST /api/assistant/conversations/{id}/messages} — 提交文本，服务端派生身份；
 *       受理成功 202 + 自己的 turnId + {@code SUBMITTED}；不可判定/不可用 503 + {@code UNKNOWN/FAILED}
 *       + {@code reconcileRequired}，绝不返回「看起来成功」的响应。</li>
 *   <li>{@code GET /api/assistant/conversations/{id}/messages?limit=&offset=} — 分页读取消息
 *       （状态与文本）；不含任何会话句柄或凭据。</li>
 * </ul>
 *
 * <p>身份字段只能来自登录主体：请求体里出现 {@code actorId/tenantId} 等未知键就是 400。
 */
@RestController
@RequestMapping("/api/assistant/conversations")
@ConditionalOnProperty(name = "app.assistant.conversation.enabled", havingValue = "true")
class AssistantConversationController {

    private final AssistantConversationService service;

    private final ObjectMapper json;
    private final Duration streamWindow;

    AssistantConversationController(AssistantConversationService service, ObjectMapper json,
            @Value("${app.assistant.conversation.stream-window}") Duration streamWindow) {
        this.service = service;
        this.json = json;
        this.streamWindow = streamWindow;
    }

    @PostMapping
    ResponseEntity<AssistantConversationService.ConversationView> create(@RequestBody Map<String, Object> request) {
        AssistantConversationService.ConversationView conversation = service.create(request);
        return ResponseEntity.status(conversation.created() ? HttpStatus.CREATED : HttpStatus.OK).body(conversation);
    }

    @GetMapping
    AssistantConversationService.ConversationPage list(@RequestParam long projectId,
                                                        @RequestParam(required = false) Integer limit,
                                                        @RequestParam(required = false) Integer offset) {
        return service.list(projectId, limit, offset);
    }

    @PostMapping("/{id}/messages")
    ResponseEntity<AssistantConversationService.SubmitReceipt> submit(@PathVariable String id,
                                                                     @RequestBody Map<String, Object> request) {
        AssistantConversationService.SubmitReceipt receipt = service.submit(id, request);
        HttpStatus status = AssistantConversationService.STATE_SUBMITTED.equals(receipt.state())
            ? HttpStatus.ACCEPTED
            : HttpStatus.SERVICE_UNAVAILABLE;
        return ResponseEntity.status(status).body(receipt);
    }

    record ReplyChunk(String conversationId, String messageId, String turnId, String text) {}

    // A reconnect reauthorizes and replays the current prefix. EOF only signals a history read, never success.
    @GetMapping(value = "/{id}/messages/{messageId}/stream", produces = MediaType.APPLICATION_NDJSON_VALUE)
    ResponseEntity<StreamingResponseBody> stream(@PathVariable String id, @PathVariable String messageId,
                                                  @RequestParam String turnId) {
        var preview = service.preview(id, messageId, turnId);
        if (preview == null) return ResponseEntity.noContent().build();
        return ResponseEntity.ok().header("X-Accel-Buffering", "no").header("Cache-Control", "no-store")
            .contentType(MediaType.APPLICATION_NDJSON).body(output -> {
                int offset = 0;
                long until = System.nanoTime() + streamWindow.toNanos();
                try {
                    long remaining;
                    while ((remaining = until - System.nanoTime()) > 0) {
                        String delta = preview.next(offset, remaining);
                        if (delta == null) break;
                        output.write(json.writeValueAsBytes(new ReplyChunk(id, messageId, turnId, delta)));
                        output.write('\n');
                        output.flush();
                        offset += delta.length();
                    }
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                }
            });
    }

    @GetMapping("/{id}/messages")
    AssistantConversationService.MessagePage messages(@PathVariable String id,
                                                      @RequestParam(required = false) Integer limit,
                                                      @RequestParam(required = false) Integer offset) {
        return service.messages(id, limit, offset);
    }
}
