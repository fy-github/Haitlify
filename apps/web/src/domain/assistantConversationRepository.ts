import { joinBackendPath } from './backendBaseUrl'
import { authedFetch, type FetchLike } from './http'

export interface AssistantConversationOptions {
  baseUrl?: string
  fetchImpl?: FetchLike
  signal?: AbortSignal
}

export interface AssistantConversation {
  conversationId: string
  projectId: number
  requestId: string
  title?: string | null
  createdAt: string
  created: boolean
}

export interface AssistantConversationSummary {
  conversationId: string
  projectId: number
  title?: string | null
  createdAt: string
}

export interface AssistantConversationPage {
  projectId: number
  limit: number
  offset: number
  total: number
  conversations: AssistantConversationSummary[]
}

export interface AssistantConversationSubmitReceipt {
  conversationId: string
  messageId: string
  turnId: string
  state: string
  acceptance?: string | null
  upstreamTurnRef?: string | null
  reconcileRequired: boolean
  detail?: string | null
}

export interface AssistantConversationMessage {
  messageId: string
  role: string
  state: string
  text: string
  turnId?: string | null
  /** Only the authenticated actor's USER message carries its original idempotency key. */
  requestId?: string | null
  taskMode?: string | null
  toolResultJson?: string | null
  createdAt: string
}

export interface AssistantConversationMessagePage {
  conversationId: string
  limit: number
  offset: number
  total: number
  messages: AssistantConversationMessage[]
}

export class AssistantConversationRequestError extends Error {
  constructor(public readonly status: number, public readonly detail: string,
    public readonly receipt?: AssistantConversationSubmitReceipt) {
    super(`Assistant conversation request failed: ${status}${detail ? ` ${detail}` : ''}`)
    this.name = 'AssistantConversationRequestError'
  }
}

const jsonHeaders = (): HeadersInit => ({ 'Content-Type': 'application/json' })
const fetcher = (options: AssistantConversationOptions): FetchLike => options.fetchImpl ?? authedFetch

const requestJson = async <T>(
  options: AssistantConversationOptions,
  path: string,
  init?: RequestInit
): Promise<T> => {
  const response = await fetcher(options)(joinBackendPath(path, options.baseUrl), options.signal ? { ...init, signal: options.signal } : init)
  const payload = await response.json().catch(() => undefined) as { message?: string; error?: string } | undefined
  if (!response.ok) {
    throw new AssistantConversationRequestError(response.status, payload?.message || payload?.error || '')
  }
  return payload as T
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const timestamp = (value: unknown): value is string => nonempty(value) && Number.isFinite(Date.parse(value))
const invalid = (): never => { throw new Error('助手响应无效，结果未确认，请勿重复提交') }

export const createConversation = async (
  options: AssistantConversationOptions,
  body: { requestId: string; projectId: number; title?: string }
): Promise<AssistantConversation> => {
  const result: unknown = await requestJson(options, '/api/assistant/conversations', {
    method: 'POST', headers: jsonHeaders(),
    body: JSON.stringify({ requestId: body.requestId, projectId: body.projectId, title: body.title })
  })
  if (!object(result) || !nonempty(result.conversationId) || result.projectId !== body.projectId
    || result.requestId !== body.requestId || typeof result.created !== 'boolean' || !timestamp(result.createdAt)
    || (result.title != null && typeof result.title !== 'string')) invalid()
  return result as unknown as AssistantConversation
}

export const listConversations = async (
  options: AssistantConversationOptions,
  projectId: number,
  limit = 50,
  offset = 0
): Promise<AssistantConversationPage> => {
  const result: unknown = await requestJson(options,
    `/api/assistant/conversations?projectId=${projectId}&limit=${limit}&offset=${offset}`)
  if (!object(result) || result.projectId !== projectId || result.limit !== limit || result.offset !== offset
    || typeof result.total !== 'number' || !Number.isSafeInteger(result.total) || result.total < 0
    || !Array.isArray(result.conversations)
    || result.conversations.length !== Math.min(limit, Math.max(0, result.total - offset))
    || new Set(result.conversations.map(row => object(row) ? row.conversationId : null)).size !== result.conversations.length
    || result.conversations.some(row => !object(row) || !nonempty(row.conversationId) || row.projectId !== projectId
      || (row.title != null && typeof row.title !== 'string') || !timestamp(row.createdAt))) invalid()
  return result as unknown as AssistantConversationPage
}

const states = new Set(['SUBMITTED', 'COMPLETED', 'FAILED', 'UNKNOWN'])
const validReceipt = (value: unknown, id: string): value is AssistantConversationSubmitReceipt =>
  object(value) && value.conversationId === id && nonempty(value.messageId) && nonempty(value.turnId)
  && typeof value.state === 'string' && states.has(value.state) && typeof value.reconcileRequired === 'boolean'
  && value.reconcileRequired === (value.state === 'UNKNOWN')
  && (value.detail == null || typeof value.detail === 'string')
  && (value.acceptance == null || ['ACCEPTED_NOW', 'QUEUED', 'STEERED', 'REDIRECTED'].includes(String(value.acceptance)))

export const submitConversationMessage = async (
  options: AssistantConversationOptions,
  conversationId: string,
  body: { requestId: string; text: string; task?: string }
): Promise<AssistantConversationSubmitReceipt> => {
  const response = await fetcher(options)(joinBackendPath(`/api/assistant/conversations/${encodeURIComponent(conversationId)}/messages`, options.baseUrl), {
    method: 'POST', headers: jsonHeaders(), signal: options.signal,
    body: JSON.stringify({ requestId: body.requestId, text: body.text, ...(body.task ? { task: body.task } : {}) })
  })
  const payload: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    // Only this endpoint's validated receipt is retained, never arbitrary upstream error text.
    const receipt = response.status === 503 && validReceipt(payload, conversationId) ? payload : undefined
    throw new AssistantConversationRequestError(response.status, receipt?.detail ?? '', receipt)
  }
  if (!validReceipt(payload, conversationId)) invalid()
  return payload as AssistantConversationSubmitReceipt
}

// Each connection replays the current prefix from zero. Only persisted history can settle a turn.
export const streamConversationReply = async (
  options: AssistantConversationOptions,
  { conversationId, messageId, turnId }: Pick<AssistantConversationSubmitReceipt, 'conversationId' | 'messageId' | 'turnId'>,
  publish: (prefix: string) => void
): Promise<boolean> => {
  const path = `/api/assistant/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/stream?turnId=${encodeURIComponent(turnId)}`
  const response = await fetcher(options)(joinBackendPath(path, options.baseUrl), {
    signal: options.signal, headers: { Accept: 'application/x-ndjson' }, cache: 'no-store'
  })
  if (response.status !== 200 || !response.body || response.headers.get('content-type')?.split(';')[0] !== 'application/x-ndjson') {
    await response.body?.cancel()
    return false
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  let prefix = ''
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  options.signal?.addEventListener('abort', cancel, { once: true })
  try {
    while (!options.signal?.aborted) {
      const { value, done } = await reader.read()
      if (done) return buffer.length === 0
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop()!
      if (buffer.length > 512 * 1024) return invalid()
      for (const line of lines) {
        const frame: unknown = JSON.parse(line)
        if (!object(frame) || frame.conversationId !== conversationId || frame.messageId !== messageId
          || frame.turnId !== turnId || typeof frame.text !== 'string') return invalid()
        prefix += frame.text
        if (prefix.length > 64 * 1024) return invalid()
      }
      if (lines.length && !options.signal?.aborted) publish(prefix)
    }
    return false
  } finally {
    options.signal?.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export const listConversationMessages = async (
  options: AssistantConversationOptions,
  conversationId: string,
  limit = 50,
  offset = 0
): Promise<AssistantConversationMessagePage> => {
  const result: unknown = await requestJson(options, `/api/assistant/conversations/${encodeURIComponent(conversationId)}/messages?limit=${limit}&offset=${offset}`)
  if (!object(result) || result.conversationId !== conversationId || result.limit !== limit || result.offset !== offset
    || typeof result.total !== 'number' || !Number.isSafeInteger(result.total) || result.total < 0
    || !Array.isArray(result.messages)) return invalid()
  const messages = result.messages
  if (messages.length !== Math.min(limit, Math.max(0, result.total - offset))
    || new Set(messages.map(row => object(row) ? row.messageId : null)).size !== messages.length
    || messages.some(row => !object(row) || !nonempty(row.messageId) || !['USER', 'ASSISTANT'].includes(String(row.role))
      || typeof row.state !== 'string' || !states.has(row.state) || !nonempty(row.text)
      || (row.role === 'USER' ? !('requestId' in row) || (row.requestId !== null
        && (typeof row.requestId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(row.requestId))) : row.requestId != null)
      || (row.taskMode != null && row.taskMode !== 'QUERY_CASES')
      || (row.toolResultJson != null && typeof row.toolResultJson !== 'string')
      || (row.role === 'USER' ? !nonempty(row.turnId) : row.turnId != null && !nonempty(row.turnId))
      || !timestamp(row.createdAt))) return invalid()
  const requestIds = messages.filter(row => row.role === 'USER' && row.requestId != null).map(row => row.requestId)
  if (new Set(requestIds).size !== requestIds.length) return invalid()
  return result as unknown as AssistantConversationMessagePage
}
