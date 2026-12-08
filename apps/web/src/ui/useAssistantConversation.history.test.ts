import { effectScope, reactive } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAssistantConversation } from './useAssistantConversation'
import type { AuthUser } from '../domain/authRepository'
import type { FetchLike } from '../domain/http'

const now = '2026-12-03T10:00:00Z'
const user: AuthUser = { id: 7, username: 'alice', displayName: 'Alice', role: 'EDITOR', mustChangePassword: false }
const reply = (body: unknown) => new Response(JSON.stringify(body))
const row = (i: number, state = 'COMPLETED') => ({ messageId: `m${i}`, role: 'USER', state,
  text: ` 原文${i}\n `, turnId: `t${i}`, requestId: `original-${i}`, createdAt: now })
const page = (messages = [row(0, 'UNKNOWN')], offset = 0, total = messages.length) => ({ conversationId: 'c1', limit: 50, offset, total, messages })
const scopes: ReturnType<typeof effectScope>[] = []
const setup = (fetchImpl: FetchLike) => {
  const context = reactive({ user: { ...user }, projectId: 8, tenantId: 2, fetchImpl })
  const scope = effectScope(); scopes.push(scope)
  return { context, scope, chat: scope.run(() => useAssistantConversation(context))! }
}
afterEach(() => scopes.splice(0).forEach(scope => scope.stop()))

describe('history recovery', () => {
  it('refreshes a recovered pending turn to its matching terminal state without replay', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply(page())).mockResolvedValueOnce(reply(page([row(0)])))
    const { chat } = setup(fetch)
    await chat.loadConversation('c1')
    expect(chat.unresolved.value).toBe(true)
    await chat.refresh()
    expect(chat.state.value).toBe('COMPLETED')
    expect(chat.unresolved.value).toBe(false)
    expect(chat.canRetry.value).toBe(false)
    chat.input.value = 'new'; expect(chat.canSend.value).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('restores UNKNOWN for explicit exact-key/exact-text retry, never automatic replay', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
      ? reply({ conversationId: 'c1', messageId: 'm0', turnId: 't0', state: 'UNKNOWN', reconcileRequired: true }) : reply(page()))
    const { chat } = setup(fetch)
    expect(await chat.loadConversation('c1')).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(chat.canRetry.value).toBe(true)
    chat.input.value = '不能替换原文'
    await chat.send(); chat.newConversation()
    expect(await chat.loadConversation('c2')).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
    await chat.retry()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toEqual({ requestId: 'original-0', text: row(0).text })
  })

  it.each(['SUBMITTED', 'UNKNOWN'])('loads the tail, not the first 50 completed messages, before restoring %s', async state => {
    const history = Array.from({ length: 103 }, (_, i) => row(i, i === 102 ? state : 'COMPLETED'))
    const fetch = vi.fn(async (url: string) => {
      const offset = Number(new URL(url, 'https://test').searchParams.get('offset'))
      return reply(page(history.slice(offset, offset + 50), offset, history.length))
    })
    const { chat } = setup(fetch)
    expect(await chat.loadConversation('c1')).toBe(true)
    expect(fetch.mock.calls.map(([url]) => { const u = new URL(url, 'https://test'); return u.pathname + u.search })).toEqual([
      '/api/assistant/conversations/c1/messages?limit=50&offset=0',
      '/api/assistant/conversations/c1/messages?limit=50&offset=53'
    ])
    expect(chat.messages.value[49]?.messageId).toBe('m102')
    expect(chat.hasOlder.value).toBe(true)
    expect(chat.state.value).toBe(state)
    expect(chat.unresolved.value).toBe(true)
    expect(chat.canRetry.value).toBe(state === 'UNKNOWN')
    chat.input.value = 'new'
    expect(chat.canSend.value).toBe(false)
  })

  it('does not let an old UNKNOWN page override the latest completed user turn', async () => {
    const history = Array.from({ length: 103 }, (_, i) => row(i, i === 0 ? 'UNKNOWN' : 'COMPLETED'))
    const fetch = vi.fn(async (url: string) => {
      const offset = Number(new URL(url, 'https://test').searchParams.get('offset'))
      const limit = Number(new URL(url, 'https://test').searchParams.get('limit'))
      return reply({ ...page(history.slice(offset, offset + limit), offset, history.length), limit })
    })
    const { chat } = setup(fetch)
    await chat.loadConversation('c1'); await chat.loadOlder(); await chat.loadOlder()
    expect(chat.state.value).toBe('COMPLETED')
    expect(chat.canRetry.value).toBe(false)
    chat.input.value = 'new'; expect(chat.canSend.value).toBe(true)
  })

  it('keeps retry disabled but the send gate closed when the explicit key is unavailable', async () => {
    const fetch = vi.fn(async () => reply({ ...page(), messages: [{ ...row(0, 'UNKNOWN'), requestId: null }] }))
    const { chat } = setup(fetch)
    await chat.loadConversation('c1')
    expect(chat.unresolved.value).toBe(true)
    expect(chat.canRetry.value).toBe(false)
    chat.input.value = 'new'; await chat.retry(); await chat.send()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('fails closed when the total grows past the fetched tail window', async () => {
    const history = Array.from({ length: 103 }, (_, i) => row(i))
    const fetch = vi.fn(async (url: string) => {
      const offset = Number(new URL(url, 'https://test').searchParams.get('offset'))
      return reply(page(history.slice(offset, offset + 50), offset, offset === 0 ? 103 : 104))
    })
    const { chat } = setup(fetch)
    expect(await chat.loadConversation('c1')).toBe(false)
    chat.input.value = 'new'
    expect(chat.historyReady.value).toBe(false)
    expect(chat.canSend.value).toBe(false)
    expect(chat.canRetry.value).toBe(false)
  })

  it.each(['success', 'failure'])('ignores the old tail %s after project/tenant change while a new history load is busy', async outcome => {
    let resolve!: (r: Response) => void; let reject!: (e: Error) => void
    const fetch = vi.fn((url: string) => url.endsWith('offset=0')
      ? Promise.resolve(reply(page(Array.from({ length: 50 }, (_, i) => row(i)), 0, 103)))
      : new Promise<Response>((ok, fail) => { resolve = ok; reject = fail }))
    const { chat, context } = setup(fetch)
    const oldLoad = chat.loadConversation('c1')
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    context.projectId = 9; context.tenantId = 3
    context.fetchImpl = () => new Promise<Response>(() => {})
    void chat.loadConversation('new')
    if (outcome === 'success') resolve(reply(page(Array.from({ length: 50 }, (_, i) => row(i + 53, 'UNKNOWN')), 53, 103)))
    else reject(new Error('late failure'))
    expect(await oldLoad).toBe(false)
    expect(chat.messages.value).toEqual([])
    expect(chat.error.value).toBe('')
    expect(chat.canRetry.value).toBe(false)
    expect(chat.busy.value).toBe(true)
  })
})
