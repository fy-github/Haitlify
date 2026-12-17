import { describe, expect, it, vi } from 'vitest'
import {
  getAssistantGenerationRequest,
  getAssistantGenerationRequestByRequestId,
  submitAssistantGenerationRequest,
  type AssistantGenerationRequest
} from './assistantGenerationRequestRepository'

const now = '2026-12-08T10:00:00Z'
const request: AssistantGenerationRequest = { requestId: 'request-one', taskType: 'web_case_generation', requirementRef: 'requirement:one',
  requirementText: '登录需求', targetUrl: 'https://example.com/login', targetRevision: 'revision-one' }
const receipt = { generationId: 'generation-one', conversationId: 'conversation-one', requestId: request.requestId,
  state: 'WAITING_WORKER', createdAt: now, reconcileRequired: false, targetRevision: request.targetRevision }
const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('conversation-linked generation request', () => {
  it('submits only public intent to the selected conversation, without a chat turn', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => respond(receipt, 202))
    expect(await submitAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, request)).toEqual(receipt)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(new URL(url).pathname).toBe('/api/assistant/conversations/conversation-one/generation-requests')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual(request)
  })

  it('reads back the exact generation and conversation without replaying POST', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => respond(receipt))
    expect(await getAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, receipt.generationId)).toEqual(receipt)
    expect(new URL(fetchImpl.mock.calls[0]![0]).pathname).toBe('/api/assistant/conversations/conversation-one/generation-requests/generation-one')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('reads back by the stable public request key', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => respond(receipt))
    expect(await getAssistantGenerationRequestByRequestId({ fetchImpl }, receipt.conversationId, request.requestId)).toEqual(receipt)
    expect(new URL(fetchImpl.mock.calls[0]![0]).searchParams.get('requestId')).toBe(request.requestId)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('accepts CONFIGURING on both readback paths while reconciliation is not required', async () => {
    const configuring = { ...receipt, state: 'CONFIGURING', reconcileRequired: false }
    const byIdFetch = vi.fn(async () => respond(configuring))
    const byKeyFetch = vi.fn(async () => respond(configuring))

    await expect(getAssistantGenerationRequest({ fetchImpl: byIdFetch }, receipt.conversationId, receipt.generationId))
      .resolves.toEqual(configuring)
    await expect(getAssistantGenerationRequestByRequestId({ fetchImpl: byKeyFetch }, receipt.conversationId, request.requestId))
      .resolves.toEqual(configuring)
  })

  it('rejects CONFIGURING as a POST 202 admission snapshot', async () => {
    const fetchImpl = async () => respond({ ...receipt, state: 'CONFIGURING', reconcileRequired: false }, 202)
    await expect(submitAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, request))
      .rejects.toThrow('生成受理回执无效')
  })

  it.each([
    { state: 'CONFIGURING', reconcileRequired: true },
    { state: 'UNKNOWN', reconcileRequired: false },
    { state: 'COMPLETED', reconcileRequired: false }
  ])('rejects invalid progress on both GET paths: %j', async progress => {
    const fetchImpl = async () => respond({ ...receipt, ...progress })
    await expect(getAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, receipt.generationId))
      .rejects.toThrow('生成受理回执无效')
    await expect(getAssistantGenerationRequestByRequestId({ fetchImpl }, receipt.conversationId, request.requestId))
      .rejects.toThrow('生成受理回执无效')
  })

  it('rejects a request-key readback whose receipt belongs to another key', async () => {
    const fetchImpl = vi.fn(async () => respond({ ...receipt, requestId: 'other-request' }))
    await expect(getAssistantGenerationRequestByRequestId({ fetchImpl }, receipt.conversationId, request.requestId)).rejects.toThrow()
  })

  it.each([
    { ...receipt, conversationId: 'other' },
    { ...receipt, generationId: '' },
    { ...receipt, state: 'COMPLETED' },
    { ...receipt, reconcileRequired: true },
    { ...receipt, requestId: 'different' },
    { ...receipt, targetRevision: null },
    { ...receipt, actorId: 7 }
  ])('rejects an unproven admission receipt without inventing success', async value => {
    const fetchImpl = vi.fn(async () => respond(value, 202))
    await expect(submitAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, request)).rejects.toThrow()
  })

  it('refuses a readback that names a different generation', async () => {
    const fetchImpl = vi.fn(async () => respond({ ...receipt, generationId: 'different' }))
    await expect(getAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, receipt.generationId)).rejects.toThrow()
  })

  it('reads UNKNOWN as a reconciliation state rather than a generated artifact', async () => {
    const unknown = { ...receipt, state: 'UNKNOWN', reconcileRequired: true }
    const fetchImpl = vi.fn(async () => respond(unknown))
    expect(await getAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, receipt.generationId)).toEqual(unknown)
  })

  it('rejects a readback with a contradictory reconciliation flag', async () => {
    const fetchImpl = vi.fn(async () => respond({ ...receipt, state: 'UNKNOWN' }))
    await expect(getAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, receipt.generationId)).rejects.toThrow()
  })

  it('does not accept an ordinary HTTP 200 as a new generation admission', async () => {
    const fetchImpl = vi.fn(async () => respond(receipt, 200))
    await expect(submitAssistantGenerationRequest({ fetchImpl }, receipt.conversationId, request)).rejects.toThrow()
  })
})
