import { joinBackendPath } from './backendBaseUrl'
import { authedFetch, type FetchLike } from './http'

export interface AssistantGenerationRequestOptions {
  fetchImpl?: FetchLike
  baseUrl?: string
  signal?: AbortSignal
}

export interface AssistantGenerationRequest {
  requestId: string
  taskType: 'web_case_generation'
  requirementRef: string
  requirementText: string
  targetUrl: string
  targetRevision: string
}

export class AssistantGenerationRequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message)
    this.name = 'AssistantGenerationRequestError'
  }
}

const generationStates = ['WAITING_WORKER', 'CONFIGURING', 'UNKNOWN', 'FAILED', 'RUNNING', 'READY'] as const
export interface AssistantGenerationReceipt {
  generationId: string
  conversationId: string
  requestId: string
  state: typeof generationStates[number]
  createdAt: string
  reconcileRequired: boolean
  targetRevision: string
}

const invalid = (): never => { throw new Error('生成受理回执无效，结果未确认') }
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

function parseReceipt(value: unknown, conversationId: string, generationId?: string, request?: AssistantGenerationRequest): AssistantGenerationReceipt {
  if (!object(value) || Object.keys(value).sort().join('|') !== 'conversationId|createdAt|generationId|reconcileRequired|requestId|state|targetRevision'
    || !text(value.generationId) || value.conversationId !== conversationId
    || (generationId !== undefined && value.generationId !== generationId)
    || !text(value.requestId) || (request && value.requestId !== request.requestId)
    || !text(value.targetRevision) || (request && value.targetRevision !== request.targetRevision)
    || !text(value.createdAt) || !Number.isFinite(Date.parse(value.createdAt))
    || !generationStates.some(state => state === value.state)
    || typeof value.reconcileRequired !== 'boolean'
    || value.reconcileRequired !== (value.state === 'UNKNOWN')) invalid()
  if (request && (value as AssistantGenerationReceipt).state !== 'WAITING_WORKER') invalid()
  return value as unknown as AssistantGenerationReceipt
}

const urlFor = (options: AssistantGenerationRequestOptions, conversationId: string): string =>
  joinBackendPath(`/api/assistant/conversations/${encodeURIComponent(conversationId)}/generation-requests`, options.baseUrl)
const requestError = (status: number, operation: string): AssistantGenerationRequestError =>
  new AssistantGenerationRequestError(status, `${operation}（HTTP ${status}）`)

export async function submitAssistantGenerationRequest(
  options: AssistantGenerationRequestOptions, conversationId: string, request: AssistantGenerationRequest
): Promise<AssistantGenerationReceipt> {
  if (!text(conversationId)) invalid()
  const response = await (options.fetchImpl ?? authedFetch)(urlFor(options, conversationId), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: options.signal,
    body: JSON.stringify(request)
  })
  if (!response.ok) throw requestError(response.status, '生成受理未确认')
  if (response.status !== 202) invalid()
  return parseReceipt(await response.json().catch(() => undefined), conversationId, undefined, request)
}

export async function getAssistantGenerationRequest(
  options: AssistantGenerationRequestOptions, conversationId: string, generationId: string
): Promise<AssistantGenerationReceipt> {
  if (!text(conversationId) || !text(generationId)) invalid()
  const response = await (options.fetchImpl ?? authedFetch)(
    `${urlFor(options, conversationId)}/${encodeURIComponent(generationId)}`, { signal: options.signal })
  if (!response.ok) throw requestError(response.status, '生成状态读取失败')
  if (response.status !== 200) invalid()
  return parseReceipt(await response.json().catch(() => undefined), conversationId, generationId)
}

export async function getAssistantGenerationRequestByRequestId(
  options: AssistantGenerationRequestOptions, conversationId: string, requestId: string
): Promise<AssistantGenerationReceipt> {
  if (!text(conversationId) || !text(requestId)) invalid()
  const response = await (options.fetchImpl ?? authedFetch)(
    `${urlFor(options, conversationId)}?requestId=${encodeURIComponent(requestId)}`, { signal: options.signal })
  if (!response.ok) throw requestError(response.status, '生成状态读取失败')
  if (response.status !== 200) invalid()
  const receipt = parseReceipt(await response.json().catch(() => undefined), conversationId)
  if (receipt.requestId !== requestId) invalid()
  return receipt
}
