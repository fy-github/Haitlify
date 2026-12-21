<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AlertCircle, ArrowDown, Check, Clock3, Plus, RefreshCw, Send, Sparkles, X } from '@lucide/vue'
import type { AuthUser } from '../../domain/authRepository'
import { createAssistantWorkspace, type AssistantWorkspace } from '../../ui/useAssistantWorkspace'

import GenerationRequestForm from '../assistant/GenerationRequestForm.vue'

const props = withDefaults(defineProps<{
  user?: AuthUser | null
  workspace?: AssistantWorkspace
  variant?: 'page' | 'panel'
  closable?: boolean
}>(), { variant: 'page', closable: false })
const emit = defineEmits<{ close: [] }>()

// The panel and the /assistant page share one workspace instance. A standalone
// mount (tests, storybook-like isolation) still gets its own internal state.
const workspace = props.workspace ?? createAssistantWorkspace({ getUser: () => props.user })
const { projects, selectedProjectId, projectError, projectLoading, conversations, selectedConversationId, conversationError, conversationLoading, chat } = workspace
const { input, pendingText, messages, state, busy, error, contextError, canSend, canRetry, unresolved,
  conversationId, hasOlder, taskMode, streamingText, following } = chat
const working = computed(() => busy.value || following.value)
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
const status = computed(() => busy.value ? '正在请求，请稍候…' : following.value ? '已提交，正在接收回复…' : (state.value === 'idle' && contextError.value) ? contextError.value : ({
  idle: '选择项目，开始一段对话。',
  SUBMITTED: '已提交，助手处理中，回复会自动显示。',
  UNKNOWN: '结果未确认（UNKNOWN）。请先刷新核对，不要重复发送新消息。',
  FAILED: '助手本轮处理失败。请核对消息后再继续。',
  REJECTED: '本次请求被拒绝，请修正输入或检查服务后再发送。',
  COMPLETED: '助手回复已完成；这不代表测试通过，请以业务执行记录为准。'
}[state.value] ?? '结果未确认'))
const statusLabel = computed(() => busy.value ? '处理中' : following.value ? '接收中' : ({
  idle: '准备就绪',
  SUBMITTED: '等待回复',
  UNKNOWN: '结果待核对',
  FAILED: '处理失败',
  REJECTED: '请求被拒绝',
  COMPLETED: '已完成'
}[state.value] ?? '待核对'))
const statusTone = computed(() => working.value ? 'working' : ({
  idle: 'idle',
  SUBMITTED: 'working',
  UNKNOWN: 'unknown',
  FAILED: 'danger',
  REJECTED: 'danger',
  COMPLETED: 'success'
}[state.value] ?? 'unknown'))
const pendingVisible = computed(() => {
  const text = pendingText.value.trim()
  if (!text) return false
  // loadConversation mirrors the persisted pending turn into pendingText; once
  // the matching USER message is in the log the temporary bubble must not repeat it.
  const receiptId = chat.receipt.value?.messageId
  if (receiptId && messages.value.some(message => message.role === 'USER' && message.messageId === receiptId)) return false
  return true
})
const streamingVisible = computed(() => {
  return Boolean(streamingText.value.trim()) || following.value
})
const shortcuts = [
  { label: '分析需求', text: '请帮我分析以下需求，梳理需要澄清的问题：' },
  { label: '梳理测试思路', text: '请和我一起梳理这个需求的测试思路：' },
  { label: '解读问题', text: '请帮我分析这个问题及需要补充的证据：' }
]
const inputElement = ref<HTMLTextAreaElement | null>(null)
const logElement = ref<HTMLElement | null>(null)
const stickToBottom = ref(true)
const BOTTOM_THRESHOLD = 24
const scrollToLatest = async () => {
  await nextTick()
  const element = logElement.value
  if (!element) return
  element.scrollTop = element.scrollHeight
  stickToBottom.value = true
}
const onHistoryScroll = () => {
  const element = logElement.value
  if (!element) return
  stickToBottom.value = element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_THRESHOLD
}
watch(
  () => [
    messages.value.length, messages.value[messages.value.length - 1]?.text,
    pendingText.value, streamingText.value, following.value,
    state.value, error.value, contextError.value, canRetry.value, showGeneration.value, taskMode.value
  ],
  () => { if (stickToBottom.value) void scrollToLatest() },
  { flush: 'post' }
)
let logResizeObserver: ResizeObserver | null = null
onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !logElement.value) return
  logResizeObserver = new ResizeObserver(() => { if (stickToBottom.value) void scrollToLatest() })
  logResizeObserver.observe(logElement.value)
})
onBeforeUnmount(() => { logResizeObserver?.disconnect(); logResizeObserver = null })
const sendMessage = async () => {
  stickToBottom.value = true
  const sent = chat.send()
  await nextTick()
  void scrollToLatest()
  await sent
}
const loadOlderMessages = async () => {
  const element = logElement.value
  const previousHeight = element?.scrollHeight ?? 0
  const previousTop = element?.scrollTop ?? 0
  const wasStuck = stickToBottom.value
  await chat.loadOlder()
  await nextTick()
  if (element && !wasStuck) element.scrollTop = previousTop + (element.scrollHeight - previousHeight)
}
const returnToLatest = () => { void scrollToLatest() }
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
        <span class="assistant-avatar" aria-hidden="true"><Sparkles :size="variant === 'panel' ? 15 : 18" /></span>
        <div v-if="variant === 'page'" class="chat-title-copy"><span class="eyebrow">HAITLIFY · ASSISTANT</span><h1>项目助手</h1><p>围绕当前项目，把问题说清楚，一起推进下一步。</p></div>
        <div v-else class="chat-title-copy"><strong class="chat-panel-title">项目助手</strong></div>
      </div>
      <div class="chat-header-actions">
        <span class="status-pill" :class="`status-pill--${statusTone}`" role="status"><Clock3 v-if="statusTone === 'working' || statusTone === 'unknown'" :size="13" /><Check v-else-if="statusTone === 'success'" :size="13" /><AlertCircle v-else-if="statusTone === 'danger'" :size="13" /><span>{{ statusLabel }}</span></span>
        <button class="new-conversation" :disabled="busy || unresolved || generationLocked || conversationLoading" @click="workspace.newConversation"><Plus :size="15" aria-hidden="true" />新建对话</button>
        <button v-if="variant === 'panel' && closable" type="button" class="panel-close" aria-label="收起项目助手" title="收起项目助手（仅隐藏界面，不取消已提交处理）" @click="emit('close')"><X :size="16" aria-hidden="true" /></button>
      </div>
    </header>
    <section class="context-bar" aria-label="对话上下文">
      <div class="context-bar__head">
        <span class="context-kicker">工作上下文</span>
        <button class="refresh-button" :disabled="busy || !conversationId" @click="chat.refresh"><RefreshCw :size="14" aria-hidden="true" />刷新消息</button>
      </div>
      <div class="context-fields">
        <div class="context-field"><label for="assistant-project">当前项目</label><select id="assistant-project" v-model="selectedProjectId" :disabled="busy || unresolved || projectLoading || generationLocked"><option value="">请选择项目</option><option v-for="item in projects" :key="item.id" :value="String(item.id)">{{ item.name }}</option></select></div>
        <div class="context-field"><label for="assistant-conversation">历史对话</label><select id="assistant-conversation" data-testid="conversation-picker" v-model="selectedConversationId" :disabled="busy || unresolved || conversationLoading || generationLocked" @change="workspace.selectConversation(selectedConversationId)">
          <option value="">{{ conversationLoading ? '正在读取历史…' : '选择历史对话' }}</option>
          <option v-for="item in conversations" :key="item.conversationId" :value="item.conversationId">{{ item.title || '未命名对话' }}</option>
        </select></div>
      </div>
    </section>
    <p v-if="projectError" role="alert" class="error">{{ projectError }}</p>
    <p v-if="conversationError" role="alert" class="error">{{ conversationError }}</p>
    <button v-if="projectError" @click="workspace.reloadProjects()">重新加载项目</button>
    <p v-if="projectLoading" role="status">正在读取项目…</p>
    <div ref="logElement" class="chat-history" role="log" aria-label="对话消息" aria-live="polite" :aria-busy="working" @scroll="onHistoryScroll">
      <div v-if="!messages.length && !pendingText" class="welcome">
        <span class="assistant-mark" aria-hidden="true"><Sparkles :size="22" /></span><span class="welcome-kicker">你的项目工作台</span><h2>从一个问题开始</h2>
        <p>描述你的目标、需求或遇到的问题。业务工具尚未全部接通，快捷任务只填入问题，不会直接执行操作。</p>
        <div v-if="!showGeneration" class="shortcuts"><button v-for="item in shortcuts" :key="item.label" :disabled="busy || unresolved" @click="chat.selectPrompt(item.text)">{{ item.label }}</button></div>
      </div>
      <button v-if="hasOlder" class="load-older" :disabled="busy" @click="loadOlderMessages">加载更早消息</button>
      <article v-for="message in messages" :key="message.messageId" class="message" :class="{ 'message--user': message.role === 'USER' }">
        <div class="message__meta"><span v-if="message.role !== 'USER'" class="message__avatar" aria-hidden="true">H</span><strong>{{ message.role === 'USER' ? '你' : '项目助手' }}</strong></div>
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
      <article v-if="pendingVisible" data-testid="pending-message" class="message message--user message--pending"><div class="message__meta"><strong>你</strong></div><p class="message__body">{{ pendingText }}</p><small>本地请求 · 等待消息回读核对</small></article>
      <article v-if="streamingVisible" class="message message--assistant message--streaming" data-testid="streaming-message">
        <div class="message__meta"><span class="message__avatar" aria-hidden="true">H</span><strong>项目助手</strong></div>
        <p class="message__body"><template v-if="streamingText">{{ streamingText }}<span class="streaming-caret" aria-hidden="true"></span></template><span v-else class="streaming-wait">正在生成回复…</span></p>
      </article>
    </div>
    <footer class="composer">
      <div class="composer-status"><span class="composer-status__dot" :class="`composer-status__dot--${statusTone}`" aria-hidden="true"></span><p id="conversation-status" data-testid="conversation-status" role="status" aria-live="polite">{{ status }}</p><button v-if="!stickToBottom" type="button" class="jump-latest" data-testid="jump-latest" @click="returnToLatest"><ArrowDown :size="13" aria-hidden="true" />回到底部</button></div>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <button v-if="canRetry" class="retry-button" :disabled="busy" @click="chat.retry">重试原请求</button>

      <div class="selected-task" data-testid="selected-task" role="status" aria-live="polite">
        <template v-if="!showGeneration">
          <template v-if="taskMode === 'QUERY_CASES'">查询接口用例 <button type="button" :disabled="busy || unresolved" @click="cancelQueryTask">取消任务</button></template>
          <button v-else type="button" :disabled="busy || unresolved" @click="selectQueryTask">查询接口用例</button>
        </template>
        <button type="button" data-testid="generation-toggle" :aria-expanded="showGeneration" :disabled="!showGeneration && !generationLocked && !generation.receipt.value && (busy || unresolved || !chat.historyReady.value || !!contextError)" @click="toggleGeneration">
          {{ showGeneration ? '返回对话' : generationLocked || generation.receipt.value ? '查看生成请求' : '生成 Web 用例' }}
        </button>
      </div>
      <div v-if="showGeneration" class="generation-panel" data-testid="generation-panel">
        <div class="generation-scroll">
          <GenerationRequestForm :form="generation" />
        </div>
      </div>
      <form v-else @submit.prevent="sendMessage">
        <label class="input-label" for="assistant-input">发送给项目助手</label>
        <textarea id="assistant-input" ref="inputElement" v-model="input" rows="3" maxlength="8000" :disabled="busy || unresolved" aria-describedby="conversation-status" placeholder="描述你的问题或希望达成的目标（最多 8000 字符）…" />
        <div class="composer-actions"><span>操作结果以业务记录为准</span><button class="send" type="submit" :disabled="!canSend"><Send :size="15" aria-hidden="true" />发送</button></div>
      </form>
    </footer>
  </section>
</template>

<style scoped>
.assistant-chat {
  grid-row: 1 / -1;
  display: flex;
  min-width: 0;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  padding: 24px clamp(16px, 4vw, 56px);
  overflow-x: hidden;
  overflow-y: auto;
  color: var(--text-primary);
  background: radial-gradient(circle at 12% 0%, rgba(226,243,240,.7), transparent 34%);
}
.assistant-chat *, .assistant-chat *::before { box-sizing: border-box; }
.chat-header, .chat-title, .chat-header-actions, .message__meta, .composer-status,
.send, .refresh-button, .new-conversation { display: flex; align-items: center; }
.chat-header { justify-content: space-between; gap: 14px; width: 100%; max-width: 960px; margin: 0 auto 14px; flex: 0 0 auto; }
.chat-title { min-width: 0; gap: 12px; }
.chat-title-copy { min-width: 0; }
.assistant-avatar, .assistant-mark {
  display: inline-grid; flex: 0 0 auto; place-items: center;
  color: var(--brand-primary-contrast); background: var(--gradient-primary);
  box-shadow: 0 8px 20px var(--brand-primary-shadow);
}
.assistant-avatar { width: 40px; height: 40px; border-radius: 13px; }
.chat-panel-title { font-size: 14px; font-weight: var(--font-weight-semibold); white-space: nowrap; }
.eyebrow, .context-kicker, .welcome-kicker {
  color: var(--brand-primary); font-size: 10px; font-weight: var(--font-weight-bold);
  letter-spacing: .12em; text-transform: uppercase;
}
h1 { margin: 4px 0; font-size: clamp(22px, 2vw, 28px); letter-spacing: -.02em; }
h2 { margin: 9px 0 8px; font-size: 22px; letter-spacing: -.02em; }
.chat-header p, .welcome p { margin: 0; color: var(--text-secondary); font-size: 13px; line-height: 1.7; }
.chat-header-actions { flex: 0 0 auto; gap: 8px; }
button, select, textarea {
  font: inherit; color: inherit; border: 1px solid var(--border-default);
  border-radius: var(--radius-control); background: var(--surface-raised);
}
button {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 9px 13px; cursor: pointer; font-size: 13px;
  transition: border-color var(--motion-fast) var(--ease-standard), background-color var(--motion-fast) var(--ease-standard), transform var(--motion-fast) var(--ease-standard);
}
button:not(:disabled):hover { border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); }
button:not(:disabled):active { transform: translateY(1px); }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid var(--brand-primary); outline-offset: 3px; }
.new-conversation { color: var(--brand-primary-active); border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); white-space: nowrap; }
.panel-close {
  display: inline-grid; width: 30px; height: 30px; flex: 0 0 30px; padding: 0; place-items: center;
  color: var(--text-secondary); background: transparent; border: 1px solid var(--border-default); border-radius: 50%;
}
.panel-close:hover { color: var(--brand-primary); background: var(--surface-subtle); }
.status-pill {
  display: inline-flex; align-items: center; gap: 5px; padding: 6px 9px;
  border: 1px solid var(--border-default); border-radius: 999px;
  color: var(--text-secondary); background: var(--surface-raised); font-size: 11px; white-space: nowrap;
}
.status-pill--working { color: var(--brand-primary-active); border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); }
.status-pill--success { color: var(--status-success-text); border-color: var(--color-success-border); background: var(--color-success-soft); }
.status-pill--unknown { color: var(--status-warning-text); border-color: var(--color-warning-border); background: var(--color-warning-soft); }
.status-pill--danger { color: var(--status-danger-text); border-color: var(--color-danger-border); background: var(--color-danger-soft); }

/* Context selection: compact header row plus two aligned selectors, no duplicate helper copy. */
.context-bar {
  display: grid; flex: 0 0 auto; gap: 9px; width: 100%; max-width: 960px;
  margin: 0 auto 10px; padding: 11px 14px;
  border: 1px solid var(--border-subtle); border-radius: var(--radius-xl);
  background: rgba(255,255,255,.78); box-shadow: var(--shadow-xs); font-size: 13px;
}
.context-bar__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.context-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.context-field { display: grid; min-width: 0; gap: 4px; }
.context-field label { color: var(--text-secondary); font-size: 11px; font-weight: var(--font-weight-semibold); }
select { width: 100%; min-width: 0; max-width: 100%; padding: 8px 9px; text-overflow: ellipsis; }
.refresh-button { flex: 0 0 auto; padding: 5px 9px; color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.assistant-chat > .error, .assistant-chat > [role="status"] {
  width: 100%; max-width: 960px; margin: 0 auto 8px; font-size: 12px;
}
.error { color: var(--color-danger, #bd3947); overflow-wrap: anywhere; }
.retry-button { display: flex; margin: 6px 0 0; color: var(--status-danger-text); border-color: var(--color-danger-border); background: var(--color-danger-soft); }

.selected-task { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; font-size: 13px; }
.selected-task > button { padding: 5px 9px; font-size: 12px; }
.chat-history {
  flex: 1 1 auto; min-height: clamp(64px, 10vh, 120px); width: 100%; max-width: 960px;
  margin: 0 auto; padding: 10px 4px 20px; overflow-y: auto;
  overscroll-behavior: contain; scrollbar-gutter: stable;
}
.load-older { display: flex; margin: 0 auto 12px; }
.welcome { max-width: 580px; margin: 28px auto; padding: 0 8px; text-align: center; }
.assistant-mark { width: 56px; height: 56px; margin-bottom: 14px; border-radius: 18px; }
.welcome .assistant-mark { display: grid; margin-inline: auto; }
.shortcuts { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 20px; }
.shortcuts button { color: var(--brand-primary-active); border-color: var(--brand-primary-border); background: var(--brand-primary-subtle); }
.message {
  width: fit-content; max-width: 84%; margin: 0 0 16px; padding: 13px 16px;
  border: 1px solid var(--border-default); border-radius: 4px 16px 16px 16px;
  background: var(--surface-raised); box-shadow: var(--shadow-xs);
  font-size: 14px; overflow-wrap: anywhere;
}
.message--user { margin-left: auto; border-color: var(--brand-primary-border); border-radius: 16px 4px 16px 16px; background: var(--brand-primary-subtle); }
.message--streaming { border-color: var(--brand-primary-border); background: linear-gradient(180deg, rgba(255,255,255,.96), var(--brand-primary-subtle)); }
.message__meta { gap: 7px; color: var(--text-secondary); }
.message__meta strong { font-size: 12px; font-weight: var(--font-weight-semibold); }
.message__avatar {
  display: inline-grid; width: 22px; height: 22px; place-items: center; border-radius: 7px;
  color: var(--brand-primary-active); background: var(--brand-primary-soft);
  font-size: 10px; font-weight: var(--font-weight-bold);
}
.message--user .message__avatar { color: var(--text-regular); background: rgba(255,255,255,.72); }
.message__body { margin: 9px 0 0; white-space: pre-wrap; line-height: 1.7; }
.message small { display: block; margin-top: 8px; color: var(--text-secondary); }
.streaming-caret {
  display: inline-block; width: 2px; height: 1.05em; margin-left: 3px;
  vertical-align: -.16em; background: var(--brand-primary); animation: caret-blink 1s steps(2, start) infinite;
}
.streaming-wait { color: var(--text-secondary); }
@keyframes caret-blink { to { visibility: hidden; } }
.tool-result {
  display: grid; gap: 6px; margin-top: 10px; padding: 11px;
  border: 1px solid var(--border-subtle); border-radius: var(--radius-md);
  background: var(--surface-subtle); font-size: 12px;
}
.tool-result ul { margin: 4px 0 0; padding-left: 18px; }
.tool-result li { margin: 5px 0; }
.tool-result li small { margin-top: 2px; color: var(--text-secondary); }

.composer {
  flex: 0 0 auto; width: 100%; max-width: 960px; margin: 0 auto; padding: 12px 14px 14px;
  border: 1px solid var(--border-default); border-radius: var(--radius-xl);
  background: rgba(255,255,255,.94); box-shadow: var(--shadow-sm);
}
.composer-status { gap: 7px; min-height: 20px; }
.composer-status p { flex: 1 1 auto; margin: 0; font-size: 12px; line-height: 1.55; }
.composer-status__dot { width: 7px; height: 7px; flex: 0 0 7px; border-radius: 50%; background: var(--text-tertiary); }
.composer-status__dot--working { background: var(--brand-primary); box-shadow: 0 0 0 4px var(--brand-primary-soft); }
.composer-status__dot--success { background: var(--color-success); }
.composer-status__dot--unknown { background: var(--color-warning); }
.composer-status__dot--danger { background: var(--color-danger); }
.jump-latest {
  flex: 0 0 auto; padding: 4px 8px; font-size: 11px; border-radius: 999px;
  color: var(--brand-primary-active); border-color: var(--brand-primary-border); background: var(--brand-primary-subtle);
}
.context-hint, .composer-actions span { color: var(--text-secondary); font-size: 12px; }
.composer > .error { margin: 6px 0 0; font-size: 12px; }
.generation-panel { min-width: 0; margin-top: 4px; padding-top: 4px; border-top: 1px solid var(--border-subtle); }
.generation-scroll {
  max-height: clamp(120px, 30vh, 260px);
  overflow-y: auto; overscroll-behavior: contain; padding-right: 4px;
}
.input-label { display: block; margin: 10px 0 6px; color: var(--text-regular); font-size: 12px; font-weight: var(--font-weight-semibold); }
textarea { width: 100%; min-height: 76px; padding: 10px 12px; resize: vertical; border-color: var(--border-strong); line-height: 1.6; }
textarea::placeholder { color: var(--text-placeholder); }
.composer-actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; }
.send {
  min-width: 78px; color: var(--brand-primary-contrast); background: var(--gradient-primary);
  border-color: transparent; box-shadow: 0 4px 12px var(--brand-primary-shadow);
}
.send:not(:disabled):hover { color: var(--brand-primary-contrast); background: var(--brand-primary-hover); transform: translateY(-1px); }

/* Docked panel: single compact header, its own scroll history and a pinned composer. */
.assistant-chat--panel {
  flex: 1 1 auto; min-height: 0; height: auto; padding: 0; overflow-x: hidden; overflow-y: auto;
  background: var(--surface-panel);
}
.assistant-chat--panel .chat-header {
  max-width: none; gap: 8px; margin: 0; padding: 10px 12px 8px;
  border-bottom: 1px solid var(--border-subtle);
}
.assistant-chat--panel .chat-title { gap: 8px; }
.assistant-chat--panel .assistant-avatar { width: 28px; height: 28px; border-radius: 9px; box-shadow: 0 4px 10px var(--brand-primary-shadow); }
.assistant-chat--panel .chat-header-actions { gap: 6px; }
.assistant-chat--panel .status-pill { padding: 4px 7px; font-size: 10px; }
.assistant-chat--panel .new-conversation { gap: 4px; padding: 6px 8px; font-size: 12px; }
.assistant-chat--panel .panel-close { width: 28px; height: 28px; flex-basis: 28px; }
.assistant-chat--panel .context-bar {
  width: auto; max-width: none; gap: 8px; margin: 10px 12px 0; padding: 9px 10px;
  border-radius: var(--radius-lg); background: var(--surface-subtle); box-shadow: none;
}
.assistant-chat--panel .context-bar__head { min-height: 24px; }
.assistant-chat--panel .refresh-button { padding: 4px 8px; font-size: 11px; }
.assistant-chat--panel .context-fields { gap: 8px; }
.assistant-chat--panel .context-field label { font-size: 10px; }
.assistant-chat--panel select { padding: 7px 8px; font-size: 12px; }
.assistant-chat--panel .chat-history { width: auto; max-width: none; margin: 0 12px; padding: 12px 0 16px; }
.assistant-chat--panel .welcome { margin: 8px auto; }
.assistant-chat--panel .welcome p { font-size: 12px; }
.assistant-chat--panel .welcome h2 { font-size: 18px; }
.assistant-chat--panel .assistant-mark { width: 44px; height: 44px; margin-bottom: 10px; border-radius: 14px; }
.assistant-chat--panel .shortcuts { gap: 6px; margin-top: 14px; }
.assistant-chat--panel .shortcuts button { padding: 6px 9px; font-size: 12px; }
.assistant-chat--panel .message { max-width: 94%; margin-bottom: 12px; padding: 10px 12px; font-size: 13px; }
.assistant-chat--panel .composer {
  width: auto; max-width: none; margin: 0 12px 12px; padding: 10px;
  border-radius: var(--radius-lg);
}
.assistant-chat--panel .composer-status p { font-size: 11px; }
.assistant-chat--panel .selected-task { gap: 6px; margin-bottom: 6px; font-size: 12px; }
.assistant-chat--panel .selected-task > button { padding: 4px 8px; font-size: 11px; }
.assistant-chat--panel .generation-scroll { max-height: clamp(120px, 28vh, 240px); }
.assistant-chat--panel .input-label { margin: 8px 0 5px; font-size: 11px; }
.assistant-chat--panel textarea { min-height: 64px; padding: 9px 10px; font-size: 13px; }
.assistant-chat--panel .composer-actions { gap: 8px; margin-top: 7px; }
.assistant-chat--panel .composer-actions span { font-size: 11px; }
.assistant-chat--panel .send { min-width: 68px; padding: 7px 11px; }
.assistant-chat--panel > .error, .assistant-chat--panel > [role="status"] { width: auto; max-width: none; margin: 8px 12px 0; font-size: 11px; }
.assistant-chat--panel .composer > .error, .assistant-chat--panel .context-hint { margin: 6px 0 0; font-size: 11px; }

@media (max-width: 600px) {
  .assistant-chat { padding: 12px 10px; }
  .chat-header { align-items: flex-start; }
  .assistant-chat--page .chat-header { margin-bottom: 8px; }
  .assistant-chat--page .eyebrow,
  .assistant-chat--page .chat-header p { display: none; }
  .assistant-chat--page h1 { margin: 0; font-size: 20px; }
  .assistant-chat--page .context-bar { gap: 6px; margin-bottom: 8px; padding: 8px 10px; }
  .assistant-chat--page .context-bar__head { min-height: 22px; }
  .refresh-button { padding: 4px 8px; font-size: 11px; }
  .assistant-chat--page .composer { padding: 8px 10px; }
  .assistant-chat--page .selected-task { gap: 6px; margin-bottom: 4px; }
  .assistant-chat--page .generation-scroll { max-height: clamp(96px, 16vh, 140px); }
  .chat-header-actions { align-items: flex-end; flex-direction: column; }
  .chat-header-actions .status-pill { display: none; }
  .message { max-width: 94%; }
  .composer-actions { align-items: flex-end; }
  .composer-actions span { max-width: 65%; }
  .assistant-chat--panel .chat-header-actions { flex-direction: row; align-items: center; }
  .assistant-chat--panel .context-fields { grid-template-columns: minmax(0, 1fr); }
  .assistant-chat--panel .generation-scroll { max-height: clamp(110px, 24vh, 180px); }
}
@media (prefers-reduced-motion: reduce) {
  .assistant-chat *, .streaming-caret { animation: none !important; transition: none !important; }
}
</style>
