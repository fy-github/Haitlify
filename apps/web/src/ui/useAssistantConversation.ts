import { ref, computed, watch, onScopeDispose } from 'vue'
import type { AuthUser } from '../domain/authRepository'
import type { FetchLike } from '../domain/http'
import { AssistantConversationRequestError, createConversation, submitConversationMessage, listConversationMessages, streamConversationReply, type AssistantConversationMessage, type AssistantConversationSubmitReceipt } from '../domain/assistantConversationRepository'

const followConfig = {
  initialMs: Number(import.meta.env.VITE_ASSISTANT_FOLLOW_INITIAL_MS) || 100,
  retryMs: Number(import.meta.env.VITE_ASSISTANT_FOLLOW_RETRY_MS) || 1500,
  readTimeoutMs: Number(import.meta.env.VITE_ASSISTANT_READ_TIMEOUT_MS) || 15000,
  maxFollowMs: Number(import.meta.env.VITE_ASSISTANT_MAX_FOLLOW_MS) || 330000
}

export interface AssistantConversationContext {
  user?: AuthUser | null
  projectId?: number | null
  tenantId?: number | null
  fetchImpl?: FetchLike
}

// A valid receipt shape does not make arbitrary upstream detail safe to display.
const safeQueryRefusals = new Set([
  '查询工具未配置，未派发',
  '查询工具授权不可用，未派发',
  '查询工具配置/回读失败，未派发',
  '查询工具没有返回结构化结果，不能把模型文本当作查询事实'
])

export const useAssistantConversation = (context: AssistantConversationContext) => {
  const input = ref('')
  const pendingText = ref('')
  const following = ref(false)
  const streamingText = ref('')
  const conversationId = ref('')
  const messages = ref<AssistantConversationMessage[]>([])
  const receipt = ref<AssistantConversationSubmitReceipt | null>(null)
  const busy = ref(false)
  const state = ref('idle')
  const error = ref('')
  const unresolved = ref(false)
  const taskMode = ref<string | null>(null)
  const historyReady = ref(true)
  const historyOffset = ref(0)
  const contextError = computed(() => {
    if (!context.user?.username?.trim()) return '请先登录后使用项目助手。'
    if (!Number.isSafeInteger(context.projectId) || (context.projectId ?? 0) <= 0) return '请选择有效项目后发送消息。'
    return ''
  })
  const canSend = computed(() => historyReady.value && !contextError.value && !!input.value.trim() && input.value.length <= 8000 && !busy.value && !unresolved.value)
  let pending: { createId: string; requestId: string; text: string; task?: string | null } | null = null
  let epoch = 0
  let disposed = false
  let controller = new AbortController()

  const reset = () => {
    epoch += 1
    controller.abort()
    controller = new AbortController()
    pending = null; pendingText.value = ''
    input.value = ''; conversationId.value = ''; messages.value = []; receipt.value = null; taskMode.value = null
    busy.value = false; unresolved.value = false; historyReady.value = true; error.value = ''; state.value = 'idle'; historyOffset.value = 0
  }
  watch(() => [context.user?.id, context.user?.username, context.projectId, context.tenantId], reset, { flush: 'sync' })
  onScopeDispose(() => { disposed = true; reset() })
  const publishReceipt = (result: AssistantConversationSubmitReceipt) => {
    receipt.value = result
    state.value = result.state
    unresolved.value = !['COMPLETED', 'FAILED'].includes(result.state)
    if (result.state === 'FAILED') taskMode.value = pending?.task ?? null
    else input.value = ''
  }
  const submit = async () => {
    if (!pending || disposed) return
    const generation = epoch
    const active = () => !disposed && generation === epoch
    const payload = pending
    const wasUncertain = unresolved.value
    const options = { fetchImpl: context.fetchImpl, signal: controller.signal }
    const projectId = context.projectId!
    busy.value = true
    error.value = ''
    try {
      if (!conversationId.value) {
        const result = await createConversation(options, { projectId, requestId: payload.createId })
        if (!active()) return
        conversationId.value = result.conversationId
      }
      const result = await submitConversationMessage(options, conversationId.value, { text: payload.text, requestId: payload.requestId, task: payload.task ?? undefined })
      if (!active()) return
      publishReceipt(result)
    } catch (value) {
      if (!active()) return
      // A rejection of a retry cannot prove the original attempt did not execute.
      if (!wasUncertain && value instanceof AssistantConversationRequestError
        && [400, 401, 403, 404, 413, 422].includes(value.status) && !value.receipt) {
        state.value = 'REJECTED'; unresolved.value = false; pending = null; pendingText.value = ''
        error.value = `请求被拒绝（HTTP ${value.status}），请检查输入、登录状态或服务是否启用。`
        return
      }
      if (value instanceof AssistantConversationRequestError && value.receipt) publishReceipt(value.receipt)
      else { state.value = 'UNKNOWN'; unresolved.value = true }
      if (state.value !== 'COMPLETED') error.value = state.value === 'FAILED'
        ? (payload.task === 'QUERY_CASES' && value instanceof AssistantConversationRequestError
          && safeQueryRefusals.has(value.receipt?.detail ?? '')
          ? value.receipt!.detail!
          : '助手本轮处理失败，不代表业务执行结果。请核对消息后再继续。')
        : '请求结果未确认或服务不可用。请刷新消息核对，或重试原请求；不会自动重复提交。'
    } finally {
      if (active()) busy.value = false
    }
  }
  const send = async () => {
    if (!canSend.value) return
    receipt.value = null
    pending = { createId: crypto.randomUUID(), requestId: crypto.randomUUID(), text: input.value.trim(), task: taskMode.value }
    taskMode.value = null
    pendingText.value = pending.text
    await submit()
  }
  /**
   * 复用现有建会话端点取得本人会话 id；同一 requestId 重放由服务端幂等返回既有会话。
   * 只建会话，不发送任何消息轮：生成需求走会话级受理端点，不能借普通聊天入口。
   */
  const ensureConversation = async (requestId: string): Promise<string | null> => {
    if (disposed || contextError.value || !/^[A-Za-z0-9._-]{1,64}$/.test(requestId)) return null
    if (conversationId.value) return conversationId.value
    const generation = epoch
    const active = () => !disposed && generation === epoch
    busy.value = true
    error.value = ''
    try {
      const result = await createConversation({ fetchImpl: context.fetchImpl, signal: controller.signal },
        { projectId: context.projectId!, requestId })
      if (!active()) return null
      // 并发建会话只认第一个结果，后到者复用同一会话，避免受理落进不同会话。
      if (!conversationId.value) {
        conversationId.value = result.conversationId
        historyReady.value = true
      }
      return conversationId.value
    } catch {
      if (active()) error.value = '对话建立失败，本轮未提交任何生成请求。'
      return null
    } finally {
      if (active()) busy.value = false
    }
  }
  const readHistory = async (older = false, background = false, signal = controller.signal) => {
    if (busy.value || disposed || !conversationId.value) return
    const generation = epoch
    const active = () => !disposed && generation === epoch && !signal.aborted && (!background || !busy.value)
    const options = { fetchImpl: context.fetchImpl, signal }
    const id = conversationId.value
    if (!background) busy.value = true
    try {
      const offset = older ? Math.max(0, historyOffset.value - 50) : 0
      const limit = older ? historyOffset.value - offset : 50
      let result = await listConversationMessages(options, id, limit, offset)
      if (!active()) return
      // Two reads at most: discover total, then read the latest window. No unbounded polling.
      if (!older && result.total > 50) result = await listConversationMessages(options, id, 50, result.total - 50)
      if (!active()) return
      if (!older && result.offset + result.messages.length !== result.total) throw new Error('History window changed')
      const message = result.messages.find(item => item.role === 'USER'
        && item.messageId === receipt.value?.messageId && item.turnId === receipt.value?.turnId)
      if (background && (!message || message.state === 'SUBMITTED')) return
      if (!older && result.offset >= historyOffset.value && messages.value.length) {
        const keep = result.offset - historyOffset.value
        const prefix = messages.value.slice(0, keep)
        if (prefix.length === keep && result.messages.every(row => !prefix.some(p => p.messageId === row.messageId))) {
          messages.value = [...prefix, ...result.messages]
        } else {
          historyOffset.value = result.offset
          messages.value = result.messages
        }
      } else {
        historyOffset.value = result.offset
        messages.value = older ? [...result.messages, ...messages.value] : result.messages
      }
      if (message) {
        pendingText.value = ''
        state.value = message.state
        unresolved.value = !['COMPLETED', 'FAILED'].includes(message.state)
        if (!background && message.state === 'SUBMITTED' && !following.value && receipt.value) {
          receipt.value = { ...receipt.value, state: message.state, reconcileRequired: false }
        }
      }
      error.value = ''
    } catch {
      if (!background && active()) error.value = '读取消息失败，当前结果未更新。请重试刷新；不会重新提交消息。'
    } finally {
      if (!background && active()) busy.value = false
    }
  }
  // Shared by the page and drawer. The watcher owns exactly one read-only follower per accepted turn.
  watch([receipt, state], ([turn, phase], _, onCleanup) => {
    if (!turn || phase !== 'SUBMITTED' || disposed) return
    const generation = epoch
    const active = () => following.value && !disposed && epoch === generation && receipt.value === turn && state.value === 'SUBMITTED'
    let timer: ReturnType<typeof setTimeout>
    let request: AbortController | undefined
    let useStream = true
    following.value = true
    const stop = setTimeout(() => {
      if (!active()) return
      clearTimeout(timer)
      following.value = false
      request?.abort()
      streamingText.value = ''
      error.value = '自动接收超时，请点“刷新消息”核对本轮结果，不要重复发送。'
    }, followConfig.maxFollowMs)
    onCleanup(() => {
      clearTimeout(stop)
      clearTimeout(timer)
      request?.abort()
      following.value = false
      streamingText.value = ''
    })
    const cycle = async () => {
      if (!active()) return
      const current = new AbortController()
      request = current
      const deadline = setTimeout(() => current.abort(), followConfig.readTimeoutMs)
      try {
        if (useStream && !busy.value) {
          useStream = await streamConversationReply({ fetchImpl: context.fetchImpl, signal: current.signal }, turn, prefix => {
            if (active() && !current.signal.aborted && prefix.length >= streamingText.value.length) streamingText.value = prefix
          })
        }
      } catch {
        // A broken preview is not a rejected message. Continue with history GETs only.
        useStream = false
      } finally {
        clearTimeout(deadline)
      }
      if (!active()) return
      const read = new AbortController()
      request = read
      const timeout = setTimeout(() => read.abort(), followConfig.readTimeoutMs)
      try {
        await readHistory(false, true, read.signal)
      } finally {
        clearTimeout(timeout)
      }
      if (active()) timer = setTimeout(cycle, followConfig.retryMs)
    }
    timer = setTimeout(cycle, followConfig.initialMs)
  }, { flush: 'sync' })
  const loadConversation = async (id: string) => {
    if (busy.value || unresolved.value || !id || disposed) return false
    epoch += 1
    controller.abort()
    controller = new AbortController()
    const generation = epoch
    const active = () => !disposed && generation === epoch
    pending = null; pendingText.value = ''; input.value = ''; receipt.value = null; taskMode.value = null
    conversationId.value = ''; messages.value = []; historyOffset.value = 0
    unresolved.value = false; state.value = 'idle'; error.value = ''; historyReady.value = false; busy.value = true
    try {
      const options = { fetchImpl: context.fetchImpl, signal: controller.signal }
      let result = await listConversationMessages(options, id)
      if (!active()) return false
      if (result.total > 50) result = await listConversationMessages(options, id, 50, result.total - 50)
      if (!active()) return false
      if (result.offset + result.messages.length !== result.total) throw new Error('History window changed')
      conversationId.value = id
      messages.value = result.messages
      historyOffset.value = result.offset
      const latestUser = [...result.messages].reverse().find(message => message.role === 'USER')
      if (latestUser) {
        state.value = latestUser.state
        if (['SUBMITTED', 'UNKNOWN'].includes(latestUser.state)) {
          unresolved.value = true
          pendingText.value = latestUser.text
          if (latestUser.requestId) pending = { createId: '', requestId: latestUser.requestId, text: latestUser.text, task: latestUser.taskMode }
          receipt.value = { conversationId: id, messageId: latestUser.messageId, turnId: latestUser.turnId!,
            state: latestUser.state, reconcileRequired: latestUser.state === 'UNKNOWN' }
        }
      }
      historyReady.value = true
      return true
    } catch {
      if (active()) {
        conversationId.value = ''; messages.value = []; historyReady.value = false
        error.value = '读取历史对话失败，当前结果未更新。请重试；不会重新提交消息。'
      }
      return false
    } finally {
      if (active()) busy.value = false
    }
  }
  return { input, pendingText, following, streamingText, conversationId, messages, receipt, busy, state, error, unresolved, taskMode, contextError,
    hasOlder: computed(() => historyOffset.value > 0), loadOlder: async () => { if (historyOffset.value > 0) await readHistory(true) },
    reset, canSend, canRetry: computed(() => !busy.value && state.value === 'UNKNOWN' && pending != null), send, refresh: () => readHistory(),
    retry: async () => { if (!contextError.value && !busy.value && state.value === 'UNKNOWN') await submit() },
    loadConversation, historyReady, ensureConversation,
    newConversation: () => { if (!busy.value && !unresolved.value) reset() },
    selectPrompt: (text: string) => { if (!busy.value && !unresolved.value) { taskMode.value = null; input.value = text } },
    clearTask: () => { if (!busy.value && !unresolved.value) { taskMode.value = null; if (input.value === '查询接口用例') input.value = '' } },
    queryCases: () => { if (!busy.value && !unresolved.value) { taskMode.value = 'QUERY_CASES'; input.value = '查询接口用例' } } }
}
