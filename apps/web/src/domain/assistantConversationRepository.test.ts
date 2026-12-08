// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  createConversation,
  AssistantConversationRequestError,
  listConversations,
  listConversationMessages,
  submitConversationMessage,
  type AssistantConversationMessagePage
} from './assistantConversationRepository'

describe('assistant conversation repository', () => {
  it('reads the minimal scoped conversation list shape', async () => {
    const fetchImpl = vi.fn(async (_url: string) => new Response(JSON.stringify({
      projectId: 8, limit: 20, offset: 0, total: 1,
      conversations: [{ conversationId: 'c', projectId: 8, title: null,
        createdAt: '2026-12-03T10:00:00Z', updatedAt: '2026-12-03T10:01:00Z' }]
    })))
    const page = await listConversations({ fetchImpl }, 8, 20)
    expect(page.conversations[0]?.conversationId).toBe('c')
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/assistant/conversations?projectId=8&limit=20&offset=0')
  })

  it.each([null, undefined])('accepts the real backend assistant turnId %s without inventing identity', async turnId => {
    const message = { messageId: 'a', role: 'ASSISTANT', state: 'COMPLETED', text: '回复', turnId, requestId: null, createdAt: '2026-12-03T10:00:00Z' }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ conversationId: 'c', offset: 0, limit: 50, total: 1, messages: [message] })))
    expect((await listConversationMessages({ fetchImpl }, 'c')).messages[0]?.turnId).toBe(turnId)
  })
  it('creates a project conversation without client-owned identity fields', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({
      conversationId: 'conversation-1', projectId: 8, requestId: 'conversation-request', title: '项目助手',
      createdAt: '2026-12-03T10:00:00Z', created: true
    }), { status: 201, headers: { 'content-type': 'application/json' } }))

    await createConversation({ fetchImpl, baseUrl: '' }, {
      requestId: 'conversation-request', projectId: 8, title: '项目助手'
    })

    expect(fetchImpl).toHaveBeenCalledWith('/api/assistant/conversations', expect.objectContaining({ method: 'POST' }))
    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))
    expect(body).toEqual({ requestId: 'conversation-request', projectId: 8, title: '项目助手' })
    expect(body).not.toHaveProperty('actorId')
    expect(body).not.toHaveProperty('tenantId')
  })

  it('submits a message and reads the persisted message page', async () => {
    const page: AssistantConversationMessagePage = {
      conversationId: 'conversation-1', limit: 50, offset: 0, total: 1,
      messages: [{ messageId: 'message-1', role: 'USER', state: 'SUBMITTED', text: '查询登录用例', turnId: 'turn-1', requestId: 'message-request', createdAt: '2026-12-03T10:01:00Z' }]
    }
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({
        conversationId: 'conversation-1', messageId: 'message-1', turnId: 'turn-1', state: 'SUBMITTED',
        acceptance: 'ACCEPTED_NOW', upstreamTurnRef: null, reconcileRequired: false, detail: null
      }), { status: 202 })
      return new Response(JSON.stringify(page), { status: 200 })
    })

    await submitConversationMessage({ fetchImpl, baseUrl: '' }, 'conversation-1', {
      requestId: 'message-request', text: '查询登录用例'
    })
    const result = await listConversationMessages({ fetchImpl, baseUrl: '' }, 'conversation-1')

    expect(fetchImpl.mock.calls[0]?.[0]).toBe('/api/assistant/conversations/conversation-1/messages')
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
      requestId: 'message-request', text: '查询登录用例'
    })
    expect(result).toEqual(page)
  })

  it.each([undefined, {}, { conversationId: 'c', projectId: 9 }, {
    conversationId: 'c', projectId: 9, requestId: 'r', title: null,
    createdAt: '2026-12-03T10:00:00Z', created: true
  }])('rejects malformed or different-project creation receipts', async payload => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload), { status: 201 }))
    await expect(createConversation({ fetchImpl }, { projectId: 8, requestId: 'r' })).rejects.toThrow()
  })

  it('preserves the exact structured UNKNOWN receipt on HTTP 503 without replay', async () => {
    const receipt = { conversationId: 'c', messageId: 'm', turnId: 't', state: 'UNKNOWN', reconcileRequired: true, detail: '需对账' }
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(receipt), { status: 503 }))
    const error = await submitConversationMessage({ fetchImpl }, 'c', { requestId: 'r', text: 'hello' }).catch(e => e)
    expect(error).toBeInstanceOf(AssistantConversationRequestError)
    expect(error.receipt).toEqual(receipt)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it.each([
    {},
    { conversationId: 'other', messageId: 'm', turnId: 't', state: 'SUBMITTED', reconcileRequired: false },
    { conversationId: 'c', messageId: 'm', turnId: 't', state: 'SUCCESS', reconcileRequired: false },
    { conversationId: 'c', messageId: 'm', turnId: 't', state: 'SUBMITTED', reconcileRequired: 'false' }
  ])('refuses invalid submit receipts', async receipt => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(receipt), { status: 202 }))
    await expect(submitConversationMessage({ fetchImpl }, 'c', { requestId: 'r', text: 'hello' })).rejects.toThrow()
  })

  it.each([
    {},
    { conversationId: 'other', limit: 50, offset: 0, total: 0, messages: [] },
    { conversationId: 'c', limit: 50, offset: 0, total: 1, messages: [] },
    { conversationId: 'c', limit: 50, offset: 0, total: 1, messages: [{}] },
    { conversationId: 'c', limit: 50, offset: 0, total: 1, messages: [{ messageId: 'm', role: 'ASSISTANT', state: 'COMPLETED', text: '', turnId: 't', createdAt: '2026-12-03T10:00:00Z' }] }
  ])('rejects inconsistent history rather than presenting empty success', async payload => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(payload)))
    await expect(listConversationMessages({ fetchImpl }, 'c')).rejects.toThrow()
  })

  it.each([
    { messageId: 'm', role: 'USER', state: 'COMPLETED', text: '用户消息', turnId: 't', createdAt: '2026-12-03T10:00:00Z' },
    { messageId: 'm', role: 'ASSISTANT', state: 'COMPLETED', text: '助手消息', turnId: null, requestId: 'runtime-token', createdAt: '2026-12-03T10:00:00Z' }
  ])('fails closed when history requestId shape is ambiguous: %j', async message => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ conversationId: 'c', limit: 50, offset: 0, total: 1, messages: [message] })))
    await expect(listConversationMessages({ fetchImpl }, 'c')).rejects.toThrow()
  })

  it('passes cancellation and explicit pagination through to history', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      conversationId: 'c', limit: 20, offset: 20, total: 20, messages: []
    })))
    await listConversationMessages({ fetchImpl, signal: controller.signal }, 'c', 20, 20)
    expect(fetchImpl).toHaveBeenCalledWith('/api/assistant/conversations/c/messages?limit=20&offset=20', { signal: controller.signal })
  })

  it.each([' key ', '', 'x'.repeat(65), 'bad/key', 42])('rejects invalid idempotency key without normalizing it: %j', async requestId => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ conversationId: 'c', limit: 50, offset: 0, total: 1,
      messages: [{ messageId: 'm', role: 'USER', state: 'UNKNOWN', text: '原文', turnId: 't', requestId, createdAt: '2026-12-03T10:00:00Z' }] })))
    await expect(listConversationMessages({ fetchImpl }, 'c')).rejects.toThrow()
  })

  it('rejects two distinct user messages claiming the same original request', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ conversationId: 'c', limit: 50, offset: 0, total: 2,
      messages: ['one', 'two'].map(messageId => ({ messageId, role: 'USER', state: 'UNKNOWN', text: '原文', turnId: messageId,
        requestId: 'same', createdAt: '2026-12-03T10:00:00Z' })) })))
    await expect(listConversationMessages({ fetchImpl }, 'c')).rejects.toThrow()
  })
})
