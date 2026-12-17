import { describe, expect, it, vi } from 'vitest'
import {
  compileAssistantGenerationDraft,
  confirmAssistantGenerationDraft,
  getAssistantGenerationDraft,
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

const draft = {
  draftId: 'draft-one',
  state: 'DRAFT',
  requirementDigest: 'a'.repeat(64),
  specDigest: 'b'.repeat(64),
  spec: {
    id: 'case-one',
    name: '验证登录',
    startUrl: 'https://example.com/login',
    steps: [
      { id: 'step-1', action: 'goto', target: 'https://example.com/login', value: null },
      { id: 'step-2', action: 'assertVisible', target: '#welcome', value: null }
    ]
  },
  confirmedBy: null,
  actionCode: 'web.run',
  targetRef: 'project:8',
  targetRevision: 'revision-one',
  inputs: {},
  inputsDigest: 'c'.repeat(64),
  rejectedBy: null,
  revision: 1,
  supersededBy: null,
  requirementSummary: { lineCount: 1, charCount: 4, tableCount: 0, imageCount: 0, imageRefs: [], warnings: [] }
}
const confirmedDraft = { ...draft, state: 'CONFIRMED', confirmedBy: 73 }
const identity = { draftId: draft.draftId, revision: draft.revision, specDigest: draft.specDigest }
const compiled = { payloadJson: JSON.stringify({ mode: 'sequential', cases: [] }), digest: 'd'.repeat(64), stepCount: 2 }
const draftPath = '/api/assistant/conversations/conversation-one/generation-requests/generation-one/draft'

describe('conversation-linked generation draft review contract', () => {
  it.each([draft, confirmedDraft])('reads Spring NON_NULL responses for $state', async expected => {
    const wire = JSON.parse(JSON.stringify(expected, (_, value) => value === null ? undefined : value))
    const fetchImpl = vi.fn(async () => respond(wire))
    expect(await getAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId)).toEqual(expected)
  })

  it('reads the READY draft from the exact generation-scoped path', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => respond(draft))
    expect(await getAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId)).toEqual(draft)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(new URL(url).pathname).toBe(draftPath)
    expect(init?.method ?? 'GET').toBe('GET')
  })

  it.each([
    ['extra field', { ...draft, extra: true }],
    ['missing spec digest', (() => { const { specDigest: _digest, ...rest } = draft; return rest })()],
    ['confirmed missing confirmer', (() => { const { confirmedBy: _id, ...rest } = confirmedDraft; return rest })()],
    ['unknown state', { ...draft, state: 'APPROVED' }],
    ['confirmed without confirmer', { ...draft, state: 'CONFIRMED' }],
    ['bad revision', { ...draft, revision: 0 }],
    ['bad step field', { ...draft, spec: { ...draft.spec, steps: [{ ...draft.spec.steps[0], script: 'x' }, draft.spec.steps[1]] } }],
    ['missing step target', { ...draft, spec: { ...draft.spec, steps: [{ id: 'step-1', action: 'goto' }] } }],
    ['non-string step value', { ...draft, spec: { ...draft.spec, steps: [{ ...draft.spec.steps[0], value: false }] } }],
    ['empty steps', { ...draft, spec: { ...draft.spec, steps: [] } }],
    ['non-string input', { ...draft, inputs: { username: 12 } }],
    ['array summary', { ...draft, requirementSummary: [] }],
    ['wrong draft status code', null]
  ])('rejects an unproven draft view: %s', async (_name, value) => {
    const fetchImpl = vi.fn(async () => value === null ? respond(draft, 201) : respond(value))
    await expect(getAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId)).rejects.toThrow()
  })

  it('confirms with exactly the confirmed draft identity tuple', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => respond(confirmedDraft))
    expect(await confirmAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId, identity)).toEqual(confirmedDraft)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(new URL(url).pathname).toBe('/api/assistant/conversations/conversation-one/generation-requests/generation-one/confirm')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual(identity)
    expect(Object.keys(JSON.parse(String(init?.body))).sort()).toEqual(['draftId', 'revision', 'specDigest'])
  })

  it.each([
    ['another draft', { ...confirmedDraft, draftId: 'draft-two' }],
    ['another revision', { ...confirmedDraft, revision: 2 }],
    ['another spec digest', { ...confirmedDraft, specDigest: 'e'.repeat(64) }],
    ['still draft', { ...draft }]
  ])('rejects a confirmation response that is not the confirmed identity: %s', async (_name, value) => {
    const fetchImpl = vi.fn(async () => respond(value))
    await expect(confirmAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId, identity)).rejects.toThrow()
  })

  it.each([
    { ...identity, draftId: '' },
    { ...identity, revision: 0 },
    { ...identity, revision: 1.5 },
    { ...identity, specDigest: ' ' }
  ])('refuses to send a malformed or non-finite confirmation identity', async bad => {
    const fetchImpl = vi.fn(async () => respond(confirmedDraft))
    await expect(confirmAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId, bad)).rejects.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('compiles only the exact confirmed identity and parses the runner payload', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => respond(compiled))
    expect(await compileAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId, identity)).toEqual(compiled)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(new URL(url).pathname).toBe('/api/assistant/conversations/conversation-one/generation-requests/generation-one/compile')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual(identity)
  })

  it.each([
    ['extra field', { ...compiled, extra: 1 }],
    ['missing digest', (() => { const { digest: _digest, ...rest } = compiled; return rest })()],
    ['invalid payload JSON', { ...compiled, payloadJson: 'not-json' }],
    ['non-object payload JSON', { ...compiled, payloadJson: '[]' }],
    ['empty digest', { ...compiled, digest: '' }],
    ['short digest', { ...compiled, digest: 'abc' }],
    ['zero steps', { ...compiled, stepCount: 0 }],
    ['fractional steps', { ...compiled, stepCount: 1.5 }]
  ])('rejects an unproven compiled runner response: %s', async (_name, value) => {
    const fetchImpl = vi.fn(async () => respond(value))
    await expect(compileAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId, identity)).rejects.toThrow()
  })

  it('refuses to send malformed compile identity or accept non-200 compile replies', async () => {
    const fetchImpl = vi.fn(async () => respond(compiled))
    await expect(compileAssistantGenerationDraft({ fetchImpl }, receipt.conversationId, receipt.generationId, { ...identity, revision: 0 })).rejects.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
    const wrongStatus = vi.fn(async () => respond(compiled, 201))
    await expect(compileAssistantGenerationDraft({ fetchImpl: wrongStatus }, receipt.conversationId, receipt.generationId, identity)).rejects.toThrow()
  })
})
