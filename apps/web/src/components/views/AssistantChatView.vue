<script setup lang="ts">
import { inject, computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, ArrowRight, Bot, ChevronDown, Copy, History, Link2, ListChecks, MessageSquare, Globe, Maximize2, Minimize2, RefreshCw, SquarePen, X } from '@lucide/vue'
import type { AuthUser } from '../../domain/authRepository'
import { createAssistantWorkspace, type AssistantWorkspace } from '../../ui/useAssistantWorkspace'

import { assistantReportKey } from '../../ui/assistantReport'
import GenerationRequestForm from '../assistant/GenerationRequestForm.vue'

const props = withDefaults(defineProps<{
  user?: AuthUser | null
  workspace?: AssistantWorkspace
  variant?: 'page' | 'panel'
  closable?: boolean
  expanded?: boolean
}>(), { variant: 'page', closable: false })
const emit = defineEmits<{ close: []; expand: [] }>()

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
  idle: selectedProjectId.value ? '' : '请选择项目',
  SUBMITTED: '已提交，助手处理中，回复会自动显示。',
  UNKNOWN: '结果未确认（UNKNOWN）。请先刷新核对，不要重复发送新消息。',
  FAILED: '助手本轮处理失败。请核对消息后再继续。',
  REJECTED: '本次请求被拒绝，请修正输入或检查服务后再发送。',
  COMPLETED: '助手回复已完成；这不代表测试通过，请以业务执行记录为准。'
}[state.value] ?? '结果未确认'))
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
const historyOpen = ref(false)
const keyword = ref('')
const search = ref<HTMLInputElement>()
const historyButton = ref<HTMLButtonElement>()
const historyPane = ref<HTMLElement>()
const historyItems = computed(() => conversations.value.filter(item =>
  (item.title || '未命名对话').toLowerCase().includes(keyword.value.trim().toLowerCase())))
const toggleHistory = async () => {
  historyOpen.value = !historyOpen.value
  await nextTick()
  if (historyOpen.value) search.value?.focus()
  else historyButton.value?.focus()
}
const onEscape = (event: KeyboardEvent) => {
  if (historyOpen.value) {
    event.stopPropagation()
    void toggleHistory()
  } else if (showGeneration.value) {
    event.stopPropagation()
    toggleGeneration()
  }
}
const dismissHistory = (event: Event) => {
  const target = event.target as Node
  if (!historyPane.value?.contains(target) && !historyButton.value?.contains(target)) historyOpen.value = false
}
onMounted(() => document.addEventListener('pointerdown', dismissHistory))
onBeforeUnmount(() => document.removeEventListener('pointerdown', dismissHistory))
watch(selectedProjectId, () => { keyword.value = ''; historyOpen.value = false })
const report = inject(assistantReportKey, null)
const reference = computed(() => report?.value && report.value.project === workspace.project.value?.name ? report.value.text : '')
const insertReport = () => {
  if (!reference.value) return
  input.value = [input.value, reference.value].filter(Boolean).join('\n')
  inputElement.value?.focus()
}
const copyStatus = ref('')
let copyTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(copyTimer))
const copyText = async (text: string, id: string) => {
  try { await navigator.clipboard.writeText(text); copyStatus.value = id }
  catch { copyStatus.value = 'error' }
  clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copyStatus.value = '' }, 1800)
}
const onInputKey = (event: KeyboardEvent) => {
  if (event.isComposing || event.keyCode === 229 || event.shiftKey) return
  event.preventDefault()
  if (canSend.value) void sendMessage()
}
</script>

<template>
  <section class="assistant-chat" :class="[`assistant-chat--${variant}`, { wide: variant === 'page' || expanded }]" @keydown.esc="onEscape" aria-label="AI 助手">
    <header class="chat-header">
      <span class="assistant-avatar"><Bot :size="18" /></span>
      <h1>AI 助手</h1>
      <div class="project-picker">
        <span aria-hidden="true">{{ workspace.project.value?.name || '请选择项目' }}</span>
        <ChevronDown aria-hidden="true" />
        <select id="assistant-project" v-model="selectedProjectId" aria-label="当前项目" :title="workspace.project.value?.name" :disabled="busy || unresolved || projectLoading || generationLocked">
          <option value="">请选择项目</option>
          <option v-for="item in projects" :key="item.id" :value="String(item.id)">{{ item.name }}</option>
        </select>
      </div>
      <button ref="historyButton" class="history-toggle" title="历史对话" aria-label="历史对话" :aria-expanded="historyOpen" @click="toggleHistory"><History /></button>
      <button title="刷新消息" :disabled="busy || !conversationId" @click="chat.refresh"><RefreshCw /><span class="sr">刷新消息</span></button>
      <button title="新建对话" aria-label="新建对话" :disabled="busy || unresolved || generationLocked || conversationLoading" @click="workspace.newConversation"><SquarePen /></button>
      <button v-if="variant === 'panel'" class="expand" :title="expanded ? '收回侧栏' : '展开助手'" :aria-label="expanded ? '收回侧栏' : '展开助手'" @click="emit('expand')"><Minimize2 v-if="expanded" /><Maximize2 v-else /></button>
      <button v-if="closable" aria-label="收起AI 助手" title="收起AI 助手" @click="emit('close')"><X /></button>
    </header>
    <aside ref="historyPane" class="history-pane" :class="{ open: historyOpen }">
      <strong>历史对话</strong>
      <input ref="search" v-model="keyword" type="search" aria-label="搜索历史对话" placeholder="搜索历史对话" />
      <div class="history-list" data-testid="conversation-picker" role="group" aria-label="历史对话">
        <small v-if="!historyItems.length">{{ conversationLoading ? '读取中…' : '暂无对话' }}</small>
        <button v-for="item in historyItems" :key="item.conversationId" type="button"
          :value="item.conversationId" :title="item.title || undefined"
          :aria-current="item.conversationId === selectedConversationId"
          :disabled="busy || unresolved || conversationLoading || generationLocked"
          @click="workspace.selectConversation(item.conversationId); historyOpen = false">
          <MessageSquare aria-hidden="true" /><span>{{ item.title || '未命名对话' }}</span>
        </button>
      </div>
    </aside>
    <p v-if="projectError" role="alert" class="error">{{ projectError }}</p>
    <p v-if="conversationError" role="alert" class="error">{{ conversationError }}</p>
    <button v-if="projectError" @click="workspace.reloadProjects()">重新加载项目</button>
    <p v-if="projectLoading" role="status">正在读取项目…</p>
    <div v-show="!showGeneration" ref="logElement" class="chat-history" role="log" aria-label="对话消息" aria-live="polite" :aria-busy="working" @scroll="onHistoryScroll">
      <div v-if="!messages.length && !pendingText" class="welcome">
        <h2 title="快捷任务只填入问题，不会直接执行操作">想从哪里开始？<span class="sr">业务工具尚未全部接通，快捷任务只填入问题，不会直接执行操作。</span></h2>
        <div v-if="!showGeneration" class="shortcuts"><button v-for="item in shortcuts" :key="item.label" :disabled="busy || unresolved" @click="chat.selectPrompt(item.text); inputElement?.focus()">{{ item.label }}<ArrowRight /></button></div>
      </div>
      <button v-if="hasOlder" class="load-older" :disabled="busy" @click="loadOlderMessages">加载更早消息</button>
      <article v-for="message in messages" :key="message.messageId" class="message" :class="{ 'message--user': message.role === 'USER' }">
        <div class="message__meta"><span v-if="message.role !== 'USER'" class="message__avatar" aria-hidden="true"><Bot /></span><strong>{{ message.role === 'USER' ? '你' : 'AI 助手' }}</strong></div>
        <p class="message__body">{{ message.text }}</p>
        <section v-if="message.taskMode === 'QUERY_CASES' && message.toolResultJson" class="tool-result" data-testid="query-cases-result">
          <strong>接口用例查询结果</strong>
          <template v-if="parseToolResult(message.toolResultJson)">
            <span>共 {{ parseToolResult(message.toolResultJson)?.total }} 条<span v-if="parseToolResult(message.toolResultJson)?.truncated">，仅显示前 {{ parseToolResult(message.toolResultJson)?.items.length }} 条</span></span>
            <ul><li v-for="item in parseToolResult(message.toolResultJson)?.items" :key="item.libraryId"><b>{{ item.title || item.caseId }}</b><small>{{ item.module || '未分组' }} · {{ item.caseType || '未分类' }} · {{ item.caseId }}</small></li></ul>
          </template><p v-else class="tool-result-unavailable">查询结果不可用，未展示未验证的数据。</p>
        </section>
        <button v-if="message.role !== 'USER' && message.text" class="copy" @click="copyText(message.text, message.messageId)"><Copy />{{ copyStatus === message.messageId ? '已复制' : '复制' }}</button>
        <small v-if="message.state === 'SUBMITTED'">处理中</small><small v-else-if="message.state === 'UNKNOWN'">结果未确认</small><small v-else-if="message.state === 'FAILED'">本轮处理失败</small>
      </article>
      <article v-if="pendingVisible" data-testid="pending-message" class="message message--user message--pending"><div class="message__meta"><strong>你</strong></div><p class="message__body">{{ pendingText }}</p><small>本地请求 · 等待消息回读核对</small></article>
      <article v-if="streamingVisible" class="message message--assistant message--streaming" data-testid="streaming-message">
        <div class="message__meta"><span class="message__avatar" aria-hidden="true"><Bot /></span><strong>AI 助手</strong></div>
        <p class="message__body"><template v-if="streamingText">{{ streamingText }}<span class="streaming-caret" aria-hidden="true"></span></template><span v-else class="streaming-wait">正在生成回复…</span></p>
      </article>
    </div>
    <footer class="composer" :class="{ generating: showGeneration }">
      <p v-if="copyStatus === 'error'" role="alert">复制失败，请手动选择文本</p>
      <div class="composer-status" :class="{ sr: stickToBottom && (!status || statusTone === 'success') }"><span class="composer-status__dot" :class="`composer-status__dot--${statusTone}`" aria-hidden="true"></span><p id="conversation-status" data-testid="conversation-status" role="status" aria-live="polite">{{ status }}</p><button v-if="!stickToBottom" type="button" class="jump-latest" data-testid="jump-latest" @click="returnToLatest"><ArrowDown :size="13" aria-hidden="true" />回到底部</button></div>
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <button v-if="canRetry" class="retry-button" :disabled="busy" @click="chat.retry">重试原请求</button>

      <div class="selected-task" data-testid="selected-task" role="status" aria-live="polite">
        <template v-if="!showGeneration">
          <template v-if="taskMode === 'QUERY_CASES'">查询接口用例 <button type="button" :disabled="busy || unresolved" @click="cancelQueryTask">取消任务</button></template>
          <button v-else type="button" :disabled="busy || unresolved" @click="selectQueryTask"><ListChecks />查询接口用例</button>
        </template>
        <button type="button" data-testid="generation-toggle" :aria-expanded="showGeneration" :disabled="!showGeneration && !generationLocked && !generation.receipt.value && (busy || unresolved || !chat.historyReady.value || !!contextError)" @click="toggleGeneration">
          <Globe v-if="!showGeneration" />{{ showGeneration ? '返回对话' : generationLocked || generation.receipt.value ? '查看生成请求' : '生成 Web 用例' }}
        </button>
      </div>
      <div v-if="showGeneration" class="generation-panel" data-testid="generation-panel">
        <div class="generation-scroll">
          <h2>生成 Web 用例</h2>
          <GenerationRequestForm :form="generation" />
        </div>
      </div>
      <form v-else @submit.prevent="sendMessage">
        <textarea id="assistant-input" ref="inputElement" v-model="input" aria-label="发送给AI 助手" rows="3" maxlength="8000" :disabled="busy || unresolved" aria-describedby="conversation-status" :placeholder="taskMode === 'QUERY_CASES' ? '输入接口用例关键词' : '输入问题，或描述测试目标'" @keydown.enter="onInputKey" />
        <button v-if="reference && !taskMode" type="button" class="reference" aria-label="引用报告" title="将报告统计填入输入框" :disabled="busy || unresolved || input.includes(reference) || input.length + reference.length + 1 > 8000" @click="insertReport"><Link2 /><span>引用报告</span></button>
        <button class="send" type="submit" :disabled="!canSend" title="发送"><ArrowUp /><span class="sr">发送</span></button>
      </form>
    </footer>
  </section>
</template>

<style scoped>
.assistant-chat {
  grid-row: 1 / -1;
  position: relative;
  --chat-line: #e6ebee;
  --chat-header-height: 58px;
  container: chat / inline-size;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--surface-raised);
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.65;
}
.assistant-chat * { box-sizing: border-box; min-width: 0; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
button, select, input, textarea {
  font: inherit;
  color: inherit;
  background: transparent;
  border: none;
  border-radius: 8px;
}
button, select { cursor: pointer; }
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 7px;
  white-space: nowrap;
  transition: background-color .14s, color .14s, transform .12s;
}
button:enabled:hover, option:hover { background: var(--surface-subtle); color: var(--brand-primary); }
button:enabled:active { transform: scale(.96); }
button:focus-visible, select:focus-visible { outline: 2px solid var(--border-strong); }
button:disabled, select:disabled { opacity: .45; cursor: default; }
svg { width: 16px; height: 16px; flex: none; stroke-width: 1.7; }
.chat-header, .message__meta, .composer-status, .selected-task { display: flex; align-items: center; }
/* Match the adjacent business toolbar while docked. */
.assistant-chat--panel:not(.wide) { --chat-header-height: 75px; }
.chat-header { flex: none; padding: 0 13px; height: var(--chat-header-height); border-bottom: 1px solid var(--chat-line); }
.chat-header button { color: var(--text-secondary); flex: none; }
.project-picker {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  margin-right: auto;
  padding: 4px 8px;
  border-radius: 16px;
  background: #f4f6f7;
  font-size: 12px;
  max-width: 38%;
}
.project-picker span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.project-picker svg { width: 13px; }
.project-picker select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; }
.project-picker:has(select:focus-visible) { outline: 2px solid var(--border-strong); }
.project-picker:has(select:enabled:hover) { color: var(--brand-primary); background: var(--surface-hover); }
.project-picker:has(select:disabled) { opacity: .6; }
.assistant-avatar, .message__avatar {
  display: inline-grid;
  place-items: center;
  width: 29px;
  height: 29px;
  flex: none;
  border-radius: 10px;
  color: #086858;
  background: #d5f7ed;
}
.assistant-avatar svg { width: 19px; height: 19px; }
.assistant-chat .chat-header h1 { margin: 0 7px; font-size: 14px; font-weight: 600; letter-spacing: normal; white-space: nowrap; flex: none; }
h2 { font-size: 17px; margin: 0 0 14px; }
.history-pane {
  display: none;
  position: absolute;
  z-index: 4;
  top: calc(var(--chat-header-height) - 5px);
  right: 12px;
  width: min(300px, 92%);
  max-height: 72%;
  padding: 15px;
  background: var(--surface-raised);
  border: 1px solid var(--border-subtle);
  border-radius: 13px;
  box-shadow: 0 10px 34px #13283814;
}
.history-pane.open { display: flex; flex-direction: column; }
.history-pane strong { line-height: 1.6; font-size: 14px; font-weight: 600; }
.history-pane input { line-height: 1.6; flex: none; width: 100%; margin: 15px 0 6px; padding: 8px 10px; border: 1px solid #dae2e6; }
.history-pane input:focus { outline: none; border-color: var(--border-strong); }
.history-list { overflow: auto; scrollbar-width: thin; }
.history-list button { width: 100%; justify-content: flex-start; min-height: 32px; gap: 7px; padding: 0 9px; }
.history-list button + button { margin-top: 6px; }
.history-list button:enabled:hover { background: #eff3f4; color: #12695f; }
.history-list button[aria-current="true"] { background: #f0f4f4; }
.history-list button:focus-visible { outline-offset: -2px; }
.history-list span { overflow: hidden; text-overflow: ellipsis; }
.chat-history, .generation-scroll { flex: 1; min-height: 0; overflow: auto; padding: 20px; scrollbar-width: thin; }
.welcome { margin: clamp(12px, 10vh, 110px) auto 0; max-width: 390px; }
.shortcuts button { width: 100%; justify-content: space-between; border: 1px solid var(--border-subtle); padding: 12px; border-radius: 11px; margin-bottom: 10px; }
.message { margin: 0 0 18px; overflow-wrap: anywhere; }
.message__meta { gap: 7px; }
.message__body { white-space: pre-wrap; line-height: 1.8; margin: 8px 0; }
.message--user { width: fit-content; max-width: 90%; margin-left: auto; padding: 9px 14px; background: var(--brand-primary-subtle); border-radius: 15px 15px 4px 15px; }
.message--user .message__meta { display: none; }
.message--user p, .composer-status p { margin: 0; }
small, .copy, .composer-status, .tool-result span { color: var(--text-secondary); font-size: 12px; }
.tool-result { border-radius: 12px; border: 1px solid var(--border-subtle); padding: 12px; }
.tool-result span { margin-left: 6px; }
.tool-result ul { list-style: none; padding: 0; margin: 0; }
.tool-result li { padding-top: 8px; margin-top: 8px; border-top: 1px solid var(--border-subtle); }
.tool-result b { font-weight: 500; }
.tool-result small { display: block; }
.composer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  flex: none;
  margin: 0 14px 14px;
  padding: 9px;
  border: 1px solid var(--border-default);
  border-radius: 15px;
  font-size: 12px;
  overflow: auto;
  max-height: 65%;
}
.composer:focus-within { border-color: var(--border-strong); }
.composer form { display: contents; }
.composer textarea { flex: 0 0 100%; resize: none; padding: 5px; font-size: 13px; outline: none; box-shadow: none; background: transparent; }
.composer-status, .error { flex-basis: 100%; padding: 4px; overflow-wrap: anywhere; }
.error { color: var(--color-danger); margin: 0; }
.selected-task { order: 2; flex-wrap: wrap; }
.composer button { padding: 0 5px; }
.reference { order: 1; }
.send { order: 3; margin-left: auto; width: 31px; height: 31px; border-radius: 50%; color: var(--brand-primary-contrast); background: var(--brand-primary); }
.send:enabled:hover { color: var(--brand-primary-contrast); background: var(--text-primary); }
.generating { flex: 1; min-height: 0; max-height: none; flex-direction: column; align-items: stretch; flex-wrap: nowrap; margin: 0; padding: 0; border: none; border-radius: 0; font-size: 13px; }
.generating .selected-task { order: 0; padding: 10px 15px 0; }
.generating .composer-status, .generating .error { flex-basis: auto; }
.generation-panel { display: flex; flex: 1; min-height: 0; }
.generation-scroll { padding-top: 12px; }
@container chat (max-width: 390px) {
  .reference span, .selected-task svg { display: none; }
  .chat-header { padding: 0 9px; }
  .chat-header button { padding: 0 5px; }
  .assistant-chat .chat-header h1 { margin: 0 5px; }
  .composer:not(.generating) { margin: 0 9px 9px; padding: 6px; }
}
@container chat (min-width: 740px) {
  .wide .history-toggle { display: none; }
  .wide .history-pane {
    display: flex;
    flex-direction: column;
    inset: var(--chat-header-height) auto 0 0;
    width: 236px;
    padding: 20px;
    max-height: none;
    border: none;
    border-right: 1px solid var(--chat-line);
    border-radius: 0;
    background: #fafbfc;
    box-shadow: none;
  }
  .wide .history-list { flex: 1; }
  .wide > :is(.chat-history, .composer, p) {
    margin-inline: max(248px, calc(50% - 246px)) max(20px, calc(50% - 474px));
  }
  .wide .chat-history { padding: 32px 0; font-size: 14px; }
  .wide .composer:not(.generating) { margin-bottom: 24px; padding: 13px; }
}
@media (prefers-reduced-motion: reduce) {
  button { transition: none; }
  button:enabled:active { transform: none; }
}
@media (max-width: 899px) {
  .expand { display: none; }
}
@supports (appearance: base-select) {
  #assistant-project, #assistant-project::picker(select) { appearance: base-select; }
  #assistant-project::picker(select) {
    opacity: 1;
    white-space: normal;
    margin-block: 5px;
    max-width: min(300px, 90vw);
    padding: 5px;
    border: 1px solid var(--border-subtle);
    border-radius: 12px;
    box-shadow: 0 8px 26px #13283814;
    font: inherit;
  }
  #assistant-project option { padding: 6px 8px; border-radius: 7px; white-space: normal; overflow-wrap: anywhere; }
  #assistant-project option::checkmark { order: 1; margin-left: auto; color: var(--brand-primary); }
}
</style>
