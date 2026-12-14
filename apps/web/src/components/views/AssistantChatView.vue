<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { AlertCircle, Check, Clock3, Plus, RefreshCw, Send, Sparkles } from '@lucide/vue'
import type { AuthUser } from '../../domain/authRepository'
import { createAssistantWorkspace, type AssistantWorkspace } from '../../ui/useAssistantWorkspace'
import { useGenerationRequest } from '../../ui/useGenerationRequest'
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
const generation = useGenerationRequest({
  get user() { return props.user },
  get project() { return workspace.project.value },
  get conversationId() { return chat.conversationId.value },
  ensureConversation: chat.ensureConversation
})
const showGeneration = ref(false)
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
const statusLabel = computed(() => busy.value ? '处理中' : ({
  idle: '准备就绪',
  SUBMITTED: '等待回复',
  UNKNOWN: '结果待核对',
  FAILED: '处理失败',
  REJECTED: '请求被拒绝',
  COMPLETED: '已完成'
}[state.value] ?? '待核对'))
const statusTone = computed(() => busy.value ? 'working' : ({
  idle: 'idle',
  SUBMITTED: 'working',
  UNKNOWN: 'unknown',
  FAILED: 'danger',
  REJECTED: 'danger',
  COMPLETED: 'success'
}[state.value] ?? 'unknown'))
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
      <div class="chat-title">
        <span class="assistant-avatar" aria-hidden="true"><Sparkles :size="18" /></span>
        <div v-if="variant === 'page'" class="chat-title-copy"><span class="eyebrow">HAITLIFY · ASSISTANT</span><h1>项目助手</h1><p>围绕当前项目，把问题说清楚，一起推进下一步。</p></div>
        <div v-else class="chat-title-copy"><span class="eyebrow">当前工作区</span><strong>继续这段对话</strong></div>
      </div>
      <div class="chat-header-actions">
        <span class="status-pill" :class="`status-pill--${statusTone}`" role="status"><Clock3 v-if="statusTone === 'working' || statusTone === 'unknown'" :size="13" /><Check v-else-if="statusTone === 'success'" :size="13" /><AlertCircle v-else-if="statusTone === 'danger'" :size="13" /><span>{{ statusLabel }}</span></span>
        <button class="new-conversation" :disabled="busy || unresolved" @click="chat.newConversation"><Plus :size="15" aria-hidden="true" />新建对话</button>
      </div>
    </header>
    <section class="context-bar" aria-label="对话上下文">
      <div class="context-heading"><span class="context-kicker">工作上下文</span><span>回答会基于当前项目和会话。</span></div>
      <div class="context-field"><label for="assistant-project">当前项目</label><select id="assistant-project" v-model="selectedProjectId" :disabled="busy || unresolved || projectLoading"><option value="">请选择项目</option><option v-for="item in projects" :key="item.id" :value="String(item.id)">{{ item.name }}</option></select></div>
      <div class="context-field"><label for="assistant-conversation">历史对话</label><select id="assistant-conversation" data-testid="conversation-picker" v-model="selectedConversationId" :disabled="busy || unresolved || conversationLoading" @change="workspace.selectConversation(selectedConversationId)">
        <option value="">{{ conversationLoading ? '正在读取历史…' : '选择历史对话' }}</option>
        <option v-for="item in conversations" :key="item.conversationId" :value="item.conversationId">{{ item.title || '未命名对话' }}</option>
      </select></div>
      <button class="refresh-button" :disabled="busy || !conversationId" @click="chat.refresh"><RefreshCw :size="14" aria-hidden="true" />刷新消息</button>
    </section>
    <p v-if="projectError" role="alert" class="error">{{ projectError }}</p>
    <p v-if="conversationError" role="alert" class="error">{{ conversationError }}</p>
    <button v-if="projectError" @click="workspace.reloadProjects()">重新加载项目</button>
    <p v-if="projectLoading" role="status">正在读取项目…</p>
    <div class="chat-history" role="log" aria-label="对话消息" aria-live="polite" :aria-busy="busy">
      <div v-if="!messages.length && !pendingText" class="welcome">
        <span class="assistant-mark" aria-hidden="true"><Sparkles :size="22" /></span><span class="welcome-kicker">你的项目工作台</span><h2>从一个问题开始</h2>
        <p>描述你的目标、需求或遇到的问题。业务工具尚未全部接通，快捷任务只填入问题，不会直接执行操作。</p>
        <div class="shortcuts"><button v-for="item in shortcuts" :key="item.label" :disabled="busy || unresolved" @click="chat.selectPrompt(item.text)">{{ item.label }}</button></div>
      </div>
      <button v-if="hasOlder" :disabled="busy" @click="chat.loadOlder">加载更早消息</button>
      <article v-for="message in messages" :key="message.messageId" class="message" :class="{ 'message--user': message.role === 'USER' }">
        <div class="message__meta"><span class="message__avatar" aria-hidden="true">{{ message.role === 'USER' ? '你' : 'H' }}</span><strong>{{ message.role === 'USER' ? '你' : '项目助手' }}</strong></div>
        <p class="message__body">{{ message.text }}</p>
        <section v-if="message.taskMode === 'QUERY_CASES' && message.toolResultJson" class="tool-result" data-testid="query-cases-result">
          <strong>接口用例查询结果</strong>
          <template v-if="parseToolResult(message.toolResultJson)">
            <span>共 {{ parseToolResult(message.toolResultJson)?.total }} 条<span v-if="parseToolResult(message.toolResultJson)?.truncated">，仅显示前 {{ parseToolResult(message.toolResultJson)?.items.length }} 条</span></span>
            <ul><li v-for="item in parseToolResult(message.toolResultJson)?.items" :key="item.libraryId"><b>{{ item.title || item.caseId }}</b><small>{{ item.module || '未分组' }} · {{ item.caseType || '未分类' }} · {{ item.caseId }}</small></li></ul>
          </template><p v-else class="tool-result-unavailable">查询结果不可用，未展示未验证的数据。</p>
        </section>
        <small v-if="message.state === 'SUBMITTED'">处理中</small><small v-else-if="message.state === 'UNKNOWN'">结果未确认</small><small v-else-if="message.state === 'FAILED'">本轮处理失败</small>
      </article>
      <article v-if="pendingText" class="message message--user"><div class="message__meta"><span class="message__avatar" aria-hidden="true">你</span><strong>你</strong></div><p class="message__body">{{ pendingText }}</p><small>本地请求 · 等待消息回读核对</small></article>
    </div>
    <footer class="composer">
      <div class="composer-status"><span class="composer-status__dot" :class="`composer-status__dot--${statusTone}`" aria-hidden="true"></span><p id="conversation-status" data-testid="conversation-status" role="status" aria-live="polite">{{ status }}</p></div>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <button v-if="canRetry" :disabled="busy" @click="chat.retry">重试原请求</button>
      <p v-if="contextError" class="context-hint" role="status">{{ contextError }}</p>
      <GenerationRequestForm v-if="showGeneration" :form="generation" />
      <form @submit.prevent="chat.send">
        <label class="input-label" for="assistant-input">发送给项目助手</label>
        <div class="selected-task" data-testid="selected-task" role="status" aria-live="polite"><template v-if="taskMode === 'QUERY_CASES'">查询接口用例 <button type="button" :disabled="busy || unresolved" @click="cancelQueryTask">取消任务</button></template><button v-else type="button" :disabled="busy || unresolved" @click="selectQueryTask">查询接口用例</button><button type="button" data-testid="generation-toggle" :aria-expanded="showGeneration" :disabled="busy || unresolved" @click="toggleGeneration">{{ showGeneration ? '收起生成入口' : '生成 Web 用例' }}</button></div>
        <textarea id="assistant-input" ref="inputElement" v-model="input" rows="3" maxlength="8000" :disabled="busy || unresolved" aria-describedby="conversation-status" placeholder="描述你的问题或希望达成的目标（最多 8000 字符）…" />
        <div class="composer-actions"><span>仅发送对话请求，操作结果需业务记录验证</span><button class="send" type="submit" :disabled="!canSend"><Send :size="15" aria-hidden="true" />发送</button></div>
      </form>
    </footer>
  </section>
</template>

<style scoped>
.assistant-chat { grid-row: 1 / -1; min-width: 0; min-height: 0; height: 100%; display: flex; flex-direction: column; padding: 30px clamp(18px, 4vw, 64px); color: var(--text-primary); overflow-y: auto; background: radial-gradient(circle at 12% 0%, rgba(226,243,240,.7), transparent 34%); }
.assistant-chat *, .assistant-chat *::before { box-sizing: border-box; }
.chat-header, .context-bar, .composer-actions { display: flex; align-items: center; gap: 12px; }
.chat-header { justify-content: space-between; margin-bottom: 24px; gap: 18px; }
.chat-title, .chat-header-actions, .message__meta, .composer-status, .send, .refresh-button, .new-conversation { display: flex; align-items: center; }
.chat-title { min-width: 0; gap: 12px; }
.chat-title-copy { min-width: 0; }
.assistant-avatar, .assistant-mark { display: inline-grid; flex: 0 0 auto; place-items: center; color: var(--brand-primary-contrast); background: var(--gradient-primary); box-shadow: 0 8px 20px var(--brand-primary-shadow); }
.assistant-avatar { width: 40px; height: 40px; border-radius: 13px; }
.eyebrow, .context-kicker, .welcome-kicker { color: var(--brand-primary); font-size: 10px; font-weight: var(--font-weight-bold); letter-spacing: .12em; text-transform: uppercase; }
h1 { margin: 4px 0; font-size: clamp(22px, 2vw, 28px); letter-spacing: -.02em; } h2 { font-size: 22px; letter-spacing: -.02em; margin: 9px 0 8px; }
.chat-header p, .welcome p { color: var(--text-secondary); font-size: 13px; line-height: 1.7; margin: 0; }
.chat-header-actions { flex: 0 0 auto; gap: 8px; }
button, select, textarea { font: inherit; color: inherit; border: 1px solid var(--border-default); border-radius: var(--radius-control); background: var(--surface-raised); }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 9px 13px; cursor: pointer; font-size: 13px; transition: border-color var(--motion-fast) var(--ease-standard), background-color var(--motion-fast) var(--ease-standard), transform var(--motion-fast) var(--ease-standard); }
button:not(:disabled):hover { border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); }
button:not(:disabled):active { transform: translateY(1px); }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: 3px; }
.new-conversation { color: var(--brand-primary-active); border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); white-space: nowrap; }
.status-pill { display: inline-flex; align-items: center; gap: 5px; padding: 6px 9px; border: 1px solid var(--border-default); border-radius: 999px; color: var(--text-secondary); background: var(--surface-raised); font-size: 11px; white-space: nowrap; }
.status-pill--working { color: var(--brand-primary-active); border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); }
.status-pill--success { color: var(--status-success-text); border-color: var(--color-success-border); background: var(--color-success-soft); }
.status-pill--unknown { color: var(--status-warning-text); border-color: var(--color-warning-border); background: var(--color-warning-soft); }
.status-pill--danger { color: var(--status-danger-text); border-color: var(--color-danger-border); background: var(--color-danger-soft); }
.context-bar { flex-wrap: wrap; align-items: flex-end; padding: 14px; border: 1px solid var(--border-subtle); border-radius: var(--radius-xl); background: rgba(255,255,255,.76); box-shadow: var(--shadow-xs); font-size: 13px; }
.context-heading { display: grid; min-width: 180px; flex: 1 1 190px; gap: 3px; color: var(--text-secondary); font-size: 11px; line-height: 1.45; }
.context-field { display: grid; min-width: 150px; flex: 1 1 170px; gap: 5px; }
.context-field label { color: var(--text-secondary); font-size: 11px; font-weight: var(--font-weight-semibold); }
select { width: 100%; min-width: 0; max-width: 100%; padding: 9px 10px; }
.refresh-button { flex: 0 0 auto; color: var(--text-secondary); white-space: nowrap; }
.chat-header, .context-bar, .composer { flex-shrink: 0; }
.selected-task { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; font-size: 13px; }
.selected-task > button { padding: 5px 9px; font-size: 12px; }
.chat-history { flex: 1 0 auto; min-height: 260px; max-width: 860px; width: 100%; margin: 0 auto; padding: 32px 0; }
.welcome { max-width: 580px; margin: 34px auto; text-align: center; }
.assistant-mark { width: 56px; height: 56px; margin-bottom: 14px; border-radius: 18px; }
.shortcuts { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 22px; }
.shortcuts button { color: var(--brand-primary-active); border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); }
.message { max-width: 84%; width: fit-content; padding: 14px 17px; border: 1px solid var(--border-default); border-radius: 4px 16px 16px 16px; background: var(--surface-raised); box-shadow: var(--shadow-xs); margin: 0 0 16px; font-size: 14px; overflow-wrap: anywhere; }
.message--user { margin-left: auto; border-color: var(--brand-primary-border); border-radius: 16px 4px 16px 16px; background: var(--brand-primary-subtle); }
.message__meta { gap: 7px; color: var(--text-secondary); }
.message__meta strong { font-size: 12px; font-weight: var(--font-weight-semibold); }
.message__avatar { display: inline-grid; width: 22px; height: 22px; place-items: center; border-radius: 7px; color: var(--brand-primary-active); background: var(--brand-primary-soft); font-size: 10px; font-weight: var(--font-weight-bold); }
.message--user .message__avatar { color: var(--text-regular); background: rgba(255,255,255,.72); }
.message__body { white-space: pre-wrap; line-height: 1.7; margin: 9px 0 0; }
.message small { display: block; margin-top: 8px; color: var(--text-secondary); }
.tool-result { margin-top: 10px; padding: 11px; border: 1px solid var(--border-subtle); border-radius: var(--radius-md); background: var(--surface-subtle); display: grid; gap: 6px; font-size: 12px; }
.tool-result ul { margin: 4px 0 0; padding-left: 18px; }
.tool-result li { margin: 5px 0; }
.tool-result li small { margin-top: 2px; color: var(--text-secondary); }
.composer { max-width: 860px; width: 100%; margin: 0 auto; padding: 14px 16px 16px; border: 1px solid var(--border-default); border-radius: var(--radius-xl); background: rgba(255,255,255,.92); box-shadow: var(--shadow-sm); }
.composer-status { gap: 7px; min-height: 20px; }
.composer-status p { margin: 0; font-size: 12px; line-height: 1.6; }
.composer-status__dot { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: var(--text-tertiary); }
.composer-status__dot--working { background: var(--brand-primary); box-shadow: 0 0 0 4px var(--brand-primary-soft); }
.composer-status__dot--success { background: var(--color-success); }
.composer-status__dot--unknown { background: var(--color-warning); }
.composer-status__dot--danger { background: var(--color-danger); }
.error { color: var(--color-danger, #bd3947); overflow-wrap: anywhere; }
.context-hint, .composer-actions span { color: var(--text-secondary); font-size: 12px; }
.input-label { display: block; color: var(--text-regular); font-size: 12px; font-weight: var(--font-weight-semibold); margin: 12px 0 7px; }
textarea { width: 100%; min-height: 84px; resize: vertical; padding: 12px 13px; border-color: var(--border-strong); line-height: 1.6; }
textarea::placeholder { color: var(--text-placeholder); }
.composer-actions { justify-content: space-between; margin-top: 9px; }
.send { min-width: 78px; color: var(--brand-primary-contrast); background: var(--gradient-primary); border-color: transparent; box-shadow: 0 4px 12px var(--brand-primary-shadow); }
.send:not(:disabled):hover { color: var(--brand-primary-contrast); background: var(--brand-primary-hover); transform: translateY(-1px); }
@media (max-width: 600px) { .assistant-chat { padding: 18px 12px; } .chat-header { align-items: flex-start; } .chat-header-actions { align-items: flex-end; flex-direction: column; } .chat-header-actions .status-pill { display: none; } .message { max-width: 94%; } .composer-actions { align-items: flex-end; } .composer-actions span { max-width: 65%; } }

/* Docked panel: keep the composer visible and scroll only the message history. */
.assistant-chat--panel { flex: 1 1 auto; min-height: 0; height: auto; padding: 0 14px 12px; overflow: hidden; }
.assistant-chat--panel .chat-header { margin-bottom: 10px; flex-shrink: 0; }
.assistant-chat--panel .chat-title { display: none; }
.assistant-chat--panel .chat-header-actions { margin-left: auto; }
.assistant-chat--panel .chat-history { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 14px 0; }
.assistant-chat--panel .welcome { margin: 8px auto; }
.assistant-chat--panel .chat-history h2 { font-size: 18px; }
.assistant-chat--panel .message { max-width: 94%; }
.assistant-chat--panel textarea { min-height: 68px; }
</style>
