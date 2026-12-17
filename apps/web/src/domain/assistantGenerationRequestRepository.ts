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

export type AssistantDraftState = 'DRAFT' | 'CONFIRMED' | 'REJECTED' | 'SUPERSEDED'

export interface AssistantDraftStep {
  id: string
  action: string
  target: string
  value: string | null
}

export interface AssistantDraftSpec {
  id: string
  name: string
  startUrl: string
  steps: AssistantDraftStep[]
}

/** Mirrors the existing AssistantDraftService.DraftView record returned by the conversation endpoints. */
export interface AssistantDraftView {
  draftId: string
  state: AssistantDraftState
  requirementDigest: string
  specDigest: string
  spec: AssistantDraftSpec
  confirmedBy: number | null
  actionCode: string
  targetRef: string
  targetRevision: string
  inputs: Record<string, string>
  inputsDigest: string
  rejectedBy: number | null
  revision: number
  supersededBy: string | null
  requirementSummary: Record<string, unknown>
}

export interface AssistantDraftIdentity {
  draftId: string
  revision: number
  specDigest: string
}

/** Deterministic compiler result, returned only after the draft is confirmed. */
export interface AssistantRunnerScript {
  payloadJson: string
  digest: string
  stepCount: number
}

const invalid = (): never => { throw new Error('生成受理回执无效，结果未确认') }
function invalidDraft(): never { throw new Error('生成草稿数据无效，结果未确认') }
function invalidConfirmation(): never { throw new Error('草稿确认回执无效，结果未确认') }
function invalidCompiled(): never { throw new Error('Runner JSON 编译结果无效，结果未确认') }
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const exactKeys = (value: Record<string, unknown>, expected: string): boolean => Object.keys(value).sort().join('|') === expected
const optionalText = (value: unknown): value is string | null => value === null || text(value)
const optionalPositiveId = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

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

function parseDraftStep(value: unknown): AssistantDraftStep {
  if (!object(value)) invalidDraft()
  const row: Record<string, unknown> = { value: null, ...value }
  if (!exactKeys(row, 'action|id|target|value')) invalidDraft()
  const id = row.id; const action = row.action; const target = row.target; const stepValue = row.value
  if (!text(id) || !text(action) || !text(target)
    || (stepValue !== null && typeof stepValue !== 'string')) invalidDraft()
  return { id, action, target, value: stepValue }
}

function parseDraftSpec(value: unknown): AssistantDraftSpec {
  if (!object(value) || !exactKeys(value, 'id|name|startUrl|steps')) invalidDraft()
  const row = value as Record<string, unknown>
  const id = row.id; const name = row.name; const startUrl = row.startUrl; const rawSteps = row.steps
  if (!text(id) || !text(name) || !text(startUrl)
    || !Array.isArray(rawSteps) || rawSteps.length === 0) invalidDraft()
  const steps = rawSteps.map(parseDraftStep)
  if (new Set(steps.map(step => step.id)).size !== steps.length) invalidDraft()
  return { id, name, startUrl, steps }
}

function parseDraftView(value: unknown): AssistantDraftView {
  if (!object(value)) invalidDraft()
  // Spring NON_NULL omits unset decision fields and step values. Never infer a decision.
  const row: Record<string, unknown> = { confirmedBy: null, rejectedBy: null, supersededBy: null, ...value }
  if (!exactKeys(row,
      'actionCode|confirmedBy|draftId|inputs|inputsDigest|rejectedBy|requirementDigest|requirementSummary|revision|spec|specDigest|state|supersededBy|targetRef|targetRevision')) invalidDraft()
  const draftId = row.draftId; const state = row.state
  const requirementDigest = row.requirementDigest; const specDigest = row.specDigest
  const inputsDigest = row.inputsDigest; const actionCode = row.actionCode
  const targetRef = row.targetRef; const targetRevision = row.targetRevision
  const confirmedBy = row.confirmedBy; const rejectedBy = row.rejectedBy
  const revision = row.revision; const supersededBy = row.supersededBy
  const inputs = row.inputs; const requirementSummary = row.requirementSummary
  if (!text(draftId) || !text(state) || !['DRAFT', 'CONFIRMED', 'REJECTED', 'SUPERSEDED'].includes(state)
    || !text(requirementDigest) || !text(specDigest) || !text(inputsDigest)
    || !text(actionCode) || !text(targetRef) || !text(targetRevision)
    || !optionalPositiveId(confirmedBy) || !optionalPositiveId(rejectedBy)
    || !positiveId(revision) || !optionalText(supersededBy)
    || !object(inputs) || !Object.values(inputs).every(entry => typeof entry === 'string')
    || !object(requirementSummary)) invalidDraft()
  if (state === 'CONFIRMED' && typeof confirmedBy !== 'number') invalidDraft()
  if (state === 'REJECTED' && typeof rejectedBy !== 'number') invalidDraft()
  if (state === 'SUPERSEDED' && !text(supersededBy)) invalidDraft()
  const spec = parseDraftSpec(row.spec)
  return {
    draftId, state: state as AssistantDraftState,
    requirementDigest, specDigest, spec,
    confirmedBy, actionCode, targetRef,
    targetRevision, inputs: inputs as Record<string, string>,
    inputsDigest, rejectedBy, revision,
    supersededBy, requirementSummary
  }
}

function parseDraftIdentity(value: unknown): AssistantDraftIdentity {
  if (!object(value) || !exactKeys(value, 'draftId|revision|specDigest')) invalidDraft()
  const row = value as Record<string, unknown>
  const draftId = row.draftId; const revision = row.revision; const specDigest = row.specDigest
  if (!text(draftId) || !positiveId(revision) || !text(specDigest)) invalidDraft()
  return { draftId, revision, specDigest }
}

function parseRunnerScript(value: unknown): AssistantRunnerScript {
  if (!object(value) || !exactKeys(value, 'digest|payloadJson|stepCount')) invalidCompiled()
  const row = value as Record<string, unknown>
  const payloadJson = row.payloadJson; const digest = row.digest; const stepCount = row.stepCount
  if (!text(payloadJson) || !text(digest) || !/^[0-9a-f]{64}$/.test(digest)
    || !positiveId(stepCount)) invalidCompiled()
  let payload: unknown
  try { payload = JSON.parse(payloadJson) } catch { invalidCompiled() }
  if (!object(payload)) invalidCompiled()
  return { payloadJson, digest, stepCount }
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

const scopedUrl = (options: AssistantGenerationRequestOptions, conversationId: string, generationId: string, suffix: string): string =>
  `${urlFor(options, conversationId)}/${encodeURIComponent(generationId)}${suffix}`
const jsonBody = (identity: AssistantDraftIdentity): string =>
  JSON.stringify({ draftId: identity.draftId, revision: identity.revision, specDigest: identity.specDigest })

/** READY generation draft review. The draft view carries the immutable revision identity used for confirm/compile. */
export async function getAssistantGenerationDraft(
  options: AssistantGenerationRequestOptions, conversationId: string, generationId: string
): Promise<AssistantDraftView> {
  if (!text(conversationId) || !text(generationId)) invalidDraft()
  const response = await (options.fetchImpl ?? authedFetch)(
    scopedUrl(options, conversationId, generationId, '/draft'), { signal: options.signal })
  if (!response.ok) throw requestError(response.status, '生成草稿读取失败')
  if (response.status !== 200) invalidDraft()
  return parseDraftView(await response.json().catch(() => undefined))
}

/** Explicit human confirmation of the exact viewed revision; only CONFIRMED views are accepted. */
export async function confirmAssistantGenerationDraft(
  options: AssistantGenerationRequestOptions, conversationId: string, generationId: string, identity: AssistantDraftIdentity
): Promise<AssistantDraftView> {
  if (!text(conversationId) || !text(generationId)) invalidDraft()
  const expected = parseDraftIdentity(identity)
  const response = await (options.fetchImpl ?? authedFetch)(
    scopedUrl(options, conversationId, generationId, '/confirm'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: options.signal, body: jsonBody(expected)
    })
  if (!response.ok) throw requestError(response.status, '草稿确认失败')
  if (response.status !== 200) invalidConfirmation()
  const view = parseDraftView(await response.json().catch(() => undefined))
  if (view.state !== 'CONFIRMED'
    || view.draftId !== expected.draftId || view.revision !== expected.revision || view.specDigest !== expected.specDigest) invalidConfirmation()
  return view
}

/** Deterministic compile of the confirmed revision into a Runner JSON payload (never executes it). */
export async function compileAssistantGenerationDraft(
  options: AssistantGenerationRequestOptions, conversationId: string, generationId: string, identity: AssistantDraftIdentity
): Promise<AssistantRunnerScript> {
  if (!text(conversationId) || !text(generationId)) invalidDraft()
  const expected = parseDraftIdentity(identity)
  const response = await (options.fetchImpl ?? authedFetch)(
    scopedUrl(options, conversationId, generationId, '/compile'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: options.signal, body: jsonBody(expected)
    })
  if (!response.ok) throw requestError(response.status, 'Runner JSON 生成失败')
  if (response.status !== 200) invalidCompiled()
  return parseRunnerScript(await response.json().catch(() => undefined))
}
