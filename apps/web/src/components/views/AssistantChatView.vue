<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { AuthUser } from '../../domain/authRepository'
import { createAssistantWorkspace, type AssistantWorkspace } from '../../ui/useAssistantWorkspace'

import GenerationRequestForm from '../assistant/GenerationRequestForm.vue'

const props = withDefaults(defineProps<{
  user?: AuthUser | null
  workspace?: AssistantWorkspace
  variant?: 'page' | 'panel'
}>(), { variant: 'page' })

// The panel and the /assistant page share one workspace instance. A standalone
// mount (tests, storybook-like isolation) still gets its own internal state.
const workspace = props.workspace ?? createAssistantWorkspace({ getUser: () => props.user })
const { projects, selectedProjectId, projectError, projectLoading, conversations, selectedConversationId, conversationError, conversationLoading, chat } = workspace
const { input, pendingText, messages, state, busy, error, contextError, canSend, canRetry, unresolved, conversationId, hasOlder, taskMode } = chat
const { generation, generationLocked, showGeneration } = workspace
const toggleGeneration = () => { showGeneration.value = !showGeneration.value }
type ParsedToolResult = { total: number; items: Array<{ caseId: string; libraryId: string; title: string; module: string; caseType: string }>; truncated: boolean; keyword: string; limit: number }
const parseToolResult = (value: string): ParsedToolResult | null => {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const row = parsed as Record<string, unknown>
    const keys = Object.keys(row).sort().join('|')
    const total = row.total
    const keyword = row.keyword
    const limit = row.limit
    const truncated = row.truncated
    const rawItems = row.items
    if (keys !== 'items|keyword|limit|total|truncated'
      || !Number.isSafeInteger(total) || (total as number) < 0
      || typeof keyword !== 'string' || keyword.length > 200
      || !Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 50
      || typeof truncated !== 'boolean' || !Array.isArray(rawItems)) return null
    const items = rawItems.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const candidate = item as Record<string, unknown>
      return Object.keys(candidate).sort().join('|') === 'caseId|caseType|libraryId|module|title'
        && Object.values(candidate).every(field => typeof field === 'string')
        ? candidate as ParsedToolResult['items'][number] : null
    })
    const itemCount = rawItems.length
    if (items.some(item => item === null)
      || new Set(items.map(item => item!.libraryId)).size !== itemCount
      || new Set(items.map(item => item!.caseId)).size !== itemCount
      || itemCount > (total as number)
      || itemCount > (limit as number)
      || (truncated as boolean) !== ((total as number) > itemCount)
      || (!(truncated as boolean) && (total as number) !== itemCount)) return null
    return { total: total as number, keyword: keyword as string, limit: limit as number,
      truncated: truncated as boolean, items: items as ParsedToolResult['items'] }
  } catch { return null }
}
const status = computed(() => busy.value ? '正在请求，请稍候…' : ({
  idle: '选择项目，开始一段对话。',
  SUBMITTED: '已提交，助手处理中。请刷新消息查看回复。',
  UNKNOWN: '结果未确认（UNKNOWN）。请先刷新核对，不要重复发送新消息。',
  FAILED: '助手本轮处理失败。请核对消息后再继续。',
  REJECTED: '本次请求被拒绝，请修正输入或检查服务后再发送。',
  COMPLETED: '助手回复已完成；这不代表测试通过，请以业务执行记录为准。'
}[state.value] ?? '结果未确认'))
const shortcuts = [
  { label: '分析需求', text: '请帮我分析以下需求，梳理需要澄清的问题：' },
  { label: '梳理测试思路', text: '请和我一起梳理这个需求的测试思路：' },
  { label: '解读问题', text: '请帮我分析这个问题及需要补充的证据：' }
]
const inputElement = ref<HTMLTextAreaElement | null>(null)
const selectQueryTask = async () => {
  chat.queryCases()
  await nextTick()
  inputElement.value?.focus()
}
const cancelQueryTask = async () => {
  chat.clearTask()
  await nextTick()
  inputElement.value?.focus()
}
</script>

<template>
  <section class="assistant-chat" :class="`assistant-chat--${variant}`" aria-label="项目助手">
    <header class="chat-header">
      <div v-if="variant === 'page'"><span class="eyebrow">HAITLIFY · ASSISTANT</span><h1>项目助手</h1><p>围绕当前项目，把问题说清楚，一起推进下一步。</p></div>
      <button :disabled="busy || unresolved || generationLocked || conversationLoading" @click="workspace.newConversation">新建对话</button>
    </header>
    <div class="context-bar">
      <label for="assistant-project">当前项目</label>
      <select id="assistant-project" v-model="selectedProjectId" :disabled="busy || unresolved || projectLoading || generationLocked"><option value="">请选择项目</option><option v-for="item in projects" :key="item.id" :value="String(item.id)">{{ item.name }}</option></select>
      <label for="assistant-conversation">历史对话</label>
      <select id="assistant-conversation" data-testid="conversation-picker" v-model="selectedConversationId" :disabled="busy || unresolved || conversationLoading || generationLocked" @change="workspace.selectConversation(selectedConversationId)">
        <option value="">{{ conversationLoading ? '正在读取历史…' : '选择历史对话' }}</option>
        <option v-for="item in conversations" :key="item.conversationId" :value="item.conversationId">{{ item.title || '未命名对话' }}</option>
      </select>
      <button :disabled="busy || !conversationId" @click="chat.refresh">刷新消息</button>
    </div>
    <p v-if="projectError" role="alert" class="error">{{ projectError }}</p>
    <p v-if="conversationError" role="alert" class="error">{{ conversationError }}</p>
    <button v-if="projectError" @click="workspace.reloadProjects()">重新加载项目</button>
    <p v-if="projectLoading" role="status">正在读取项目…</p>
    <div class="chat-history" role="log" aria-label="对话消息" aria-live="polite" :aria-busy="busy">
      <div v-if="!messages.length && !pendingText" class="welcome">
        <span class="assistant-mark" aria-hidden="true">H</span><h2>从一个问题开始</h2>
        <p>描述你的目标、需求或遇到的问题。业务工具尚未全部接通，快捷任务只填入问题，不会直接执行操作。</p>
        <div v-if="!showGeneration" class="shortcuts"><button v-for="item in shortcuts" :key="item.label" :disabled="busy || unresolved" @click="chat.selectPrompt(item.text)">{{ item.label }}</button></div>
      </div>
      <button v-if="hasOlder" :disabled="busy" @click="chat.loadOlder">加载更早消息</button>
      <article v-for="message in messages" :key="message.messageId" class="message" :class="{ 'message--user': message.role === 'USER' }">
        <strong>{{ message.role === 'USER' ? '你' : '项目助手' }}</strong>
        <p>{{ message.text }}</p>
        <section v-if="message.taskMode === 'QUERY_CASES' && message.toolResultJson" class="tool-result" data-testid="query-cases-result">
          <strong>接口用例查询结果</strong>
          <template v-if="parseToolResult(message.toolResultJson)">
            <span>共 {{ parseToolResult(message.toolResultJson)?.total }} 条<span v-if="parseToolResult(message.toolResultJson)?.truncated">，仅显示前 {{ parseToolResult(message.toolResultJson)?.items.length }} 条</span></span>
            <ul><li v-for="item in parseToolResult(message.toolResultJson)?.items" :key="item.libraryId"><b>{{ item.title || item.caseId }}</b><small>{{ item.module || '未分组' }} · {{ item.caseType || '未分类' }} · {{ item.caseId }}</small></li></ul>
          </template><p v-else class="tool-result-unavailable">查询结果不可用，未展示未验证的数据。</p>
        </section>
        <small v-if="message.state === 'SUBMITTED'">处理中</small><small v-else-if="message.state === 'UNKNOWN'">结果未确认</small><small v-else-if="message.state === 'FAILED'">本轮处理失败</small>
      </article>
      <article v-if="pendingText" class="message message--user"><strong>你</strong><p>{{ pendingText }}</p><small>本地请求 · 等待消息回读核对</small></article>
    </div>
    <footer class="composer" :class="{ 'generation-mode': showGeneration }">
      <button v-if="showGeneration" type="button" @click="toggleGeneration">返回对话</button>
      <p v-else id="conversation-status" data-testid="conversation-status" role="status" aria-live="polite">{{ status }}</p>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <button v-if="canRetry" :disabled="busy" @click="chat.retry">重试原请求</button>
      <p v-if="contextError" class="context-hint" role="status">{{ contextError }}</p>
      <GenerationRequestForm v-if="showGeneration" :form="generation" />
      <form v-else @submit.prevent="chat.send">
        <label class="input-label" for="assistant-input">发送给项目助手</label>
        <div class="selected-task" data-testid="selected-task" role="status" aria-live="polite">
          <template v-if="taskMode === 'QUERY_CASES'">查询接口用例 <button type="button" :disabled="busy || unresolved" @click="cancelQueryTask">取消任务</button></template>
          <button v-else type="button" :disabled="busy || unresolved" @click="selectQueryTask">查询接口用例</button>
          <button type="button" data-testid="generation-toggle" :disabled="!generationLocked && !generation.receipt.value && (busy || unresolved || !chat.historyReady.value || !!contextError)" @click="toggleGeneration">
            {{ generationLocked || generation.receipt.value ? '查看生成请求' : '生成 Web 用例' }}
          </button>
        </div>
        <textarea id="assistant-input" ref="inputElement" v-model="input" rows="3" maxlength="8000" :disabled="busy || unresolved" aria-describedby="conversation-status" placeholder="描述你的问题或希望达成的目标（最多 8000 字符）…" />
        <div class="composer-actions"><span>仅发送对话请求，操作结果需业务记录验证</span><button class="send" type="submit" :disabled="!canSend">发送</button></div>
      </form>
    </footer>
  </section>
</template>

<style scoped>
.assistant-chat { grid-row: 1 / -1; min-width: 0; min-height: 0; height: 100%; display: flex; flex-direction: column; padding: 24px clamp(16px, 4vw, 56px); color: var(--text-primary); overflow-y: auto; }
.assistant-chat *, .assistant-chat *::before { box-sizing: border-box; }
.chat-header, .context-bar, .composer-actions { display: flex; align-items: center; gap: 12px; }
.chat-header { justify-content: space-between; margin-bottom: 22px; }
.eyebrow { color: var(--text-secondary); font-size: 10px; letter-spacing: .12em; }
h1 { margin: 5px 0; font-size: 24px; } h2 { font-size: 22px; margin: 16px 0 8px; }
.chat-header p, .welcome p { color: var(--text-secondary); font-size: 13px; line-height: 1.7; margin: 0; }
button, select, textarea { font: inherit; color: inherit; border: 1px solid var(--border-default); border-radius: 10px; background: var(--surface-raised); }
button { padding: 9px 14px; cursor: pointer; font-size: 13px; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid var(--color-primary, #5965da); outline-offset: 3px; }
.context-bar { flex-wrap: wrap; padding-bottom: 16px; border-bottom: 1px solid var(--border-default); font-size: 13px; }
select { padding: 9px; min-width: 160px; max-width: 100%; }
.chat-header, .context-bar, .composer { flex-shrink: 0; }
.selected-task { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-size: 13px; }
.chat-history { flex: 1 0 auto; min-height: 260px; padding: 24px 0; }
.welcome { max-width: 580px; margin: 30px auto; text-align: center; }
.assistant-mark { display: inline-grid; place-items: center; width: 48px; height: 48px; border-radius: 16px; background: var(--surface-subtle); border: 1px solid var(--border-default); font-weight: 700; font-size: 22px; }
.shortcuts { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 22px; }
.message { max-width: 84%; width: fit-content; padding: 14px 18px; border: 1px solid var(--border-default); border-radius: 14px; background: var(--surface-raised); margin: 0 0 16px; font-size: 14px; overflow-wrap: anywhere; }
.message--user { margin-left: auto; background: var(--surface-subtle); }
.message strong { font-size: 12px; color: var(--text-secondary); }
.message p { white-space: pre-wrap; line-height: 1.7; margin: 8px 0 0; }
.message small { display: block; margin-top: 8px; }
.tool-result { margin-top: 10px; padding: 10px; border: 1px solid var(--border-subtle); border-radius: 10px; background: var(--surface-subtle); display: grid; gap: 6px; font-size: 12px; }
.tool-result ul { margin: 4px 0 0; padding-left: 18px; }
.tool-result li { margin: 5px 0; }
.tool-result li small { margin-top: 2px; color: var(--text-secondary); }
.composer { border-top: 1px solid var(--border-default); padding-top: 12px; }
.generation-mode { display: flex; flex-direction: column; align-items: stretch; }
.generation-mode > button { align-self: flex-start; flex-shrink: 0; }
.assistant-chat--panel .generation-mode { min-height: 0; max-height: 60%; flex-shrink: 1; }
.assistant-chat--panel .generation-mode .generation { min-height: 0; overflow-y: auto; }
.composer > p { font-size: 12px; line-height: 1.6; }
.error { color: var(--color-danger, #bd3947); overflow-wrap: anywhere; }
.context-hint, .composer-actions span { color: var(--text-secondary); font-size: 12px; }
.input-label { display: block; font-size: 12px; margin: 10px 0 6px; }
textarea { width: 100%; min-height: 84px; resize: vertical; padding: 12px; }
.composer-actions { justify-content: space-between; margin-top: 8px; }
.send { background: var(--color-primary, #5965da); color: white; min-width: 76px; }
@media (max-width: 600px) { .assistant-chat { padding: 16px 12px; } .chat-header { align-items: flex-start; gap: 8px; } .chat-header button { flex-shrink: 0; } .message { max-width: 94%; } .composer-actions span { max-width: 65%; } }

/* Docked panel: keep the composer visible and scroll only the message history. */
.assistant-chat--panel { flex: 1 1 auto; min-height: 0; height: auto; padding: 0 14px 12px; overflow: hidden; }
.assistant-chat--panel .chat-header { margin-bottom: 10px; justify-content: flex-end; flex-shrink: 0; }
.assistant-chat--panel .chat-history { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 14px 0; }
.assistant-chat--panel .welcome { margin: 8px auto; }
.assistant-chat--panel .chat-history h2 { font-size: 18px; }
.assistant-chat--panel .message { max-width: 94%; }
.assistant-chat--panel textarea { min-height: 68px; }
</style>
