import { effectScope, reactive } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAssistantConversation } from './useAssistantConversation'
import type { AuthUser } from '../domain/authRepository'
import type { FetchLike } from '../domain/http'

const user: AuthUser = { id: 7, username: 'alice', displayName: 'Alice', role: 'EDITOR', mustChangePassword: false }
const now = '2026-12-03T10:00:00Z'
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const created = (requestId: string) => ({ conversationId: 'c1', projectId: 8, requestId, title: null, createdAt: now, created: true })
const receipt = (state = 'SUBMITTED') => ({ conversationId: 'c1', messageId: 'm1', turnId: 't1', state, acceptance: 'ACCEPTED_NOW', reconcileRequired: state === 'UNKNOWN', detail: null })
const page = (state = 'COMPLETED', text = '第一条') => ({ conversationId: 'c1', offset: 0, limit: 50, total: 2, messages: [
  { messageId: 'm1', role: 'USER', state, text, turnId: 't1', requestId: 'history-request', createdAt: now },
  { messageId: 'a1', role: 'ASSISTANT', state, text: '请补充登录流程', turnId: null, requestId: null, createdAt: now }
] })
const scopes: ReturnType<typeof effectScope>[] = []
const setup = (fetchImpl: FetchLike) => {
  const context = reactive({ user: { ...user } as AuthUser | null, projectId: 8, tenantId: 2, fetchImpl })
  const scope = effectScope(); scopes.push(scope)
  const chat = scope.run(() => useAssistantConversation(context))!
  return { chat, context, scope }
}
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()) })

describe('live conversation', () => {
  afterEach(() => vi.useRealTimers())
  const frame = (text: string, turnId = 't1') => new TextEncoder().encode(JSON.stringify({
    conversationId: 'c1', messageId: 'm1', turnId, text
  }) + '\n')
  const live = () => {
    vi.useFakeTimers()
    let source!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({ start(c) { source = c } })
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        return reply(body.projectId ? created(body.requestId) : receipt())
      }
      if (url.endsWith('/messages/m1/stream?turnId=t1')) return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } })
      return reply(page())
    })
    const result = setup(fetch)
    result.chat.input.value = '第一条'
    return { ...result, source, fetch }
  }
  it('renders split UTF-8 chunks before EOF and replaces the preview with history without refresh', async () => {
    const { chat, source, fetch } = live()
    await chat.send()
    const bytes = frame('初稿')
    source.enqueue(bytes.slice(0, -5))
    source.enqueue(bytes.slice(-5))
    await vi.advanceTimersByTimeAsync(250)
    expect(chat.streamingText.value).toBe('初稿')
    expect(chat.following.value).toBe(true)
    source.enqueue(frame(' + 下一行\n'))
    await vi.advanceTimersByTimeAsync(10)
    expect(chat.streamingText.value).toBe('初稿 + 下一行\n')
    expect(chat.unresolved.value).toBe(true)
    source.close()
    await vi.advanceTimersByTimeAsync(1000)
    expect(chat.messages.value.map(m => m.text)).toEqual(['第一条', '请补充登录流程'])
    expect(chat.streamingText.value).toBe('')
    expect(chat.pendingText.value).toBe('')
    expect(chat.following.value).toBe(false)
    expect(chat.unresolved.value).toBe(false)
    await vi.advanceTimersByTimeAsync(30000)
    expect(fetch).toHaveBeenCalledTimes(4)
  })
  it('recovers from a missing stream and a transient history failure without posting again', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockResolvedValueOnce(reply({ ...page('SUBMITTED'), total: 1, messages: page('SUBMITTED').messages.slice(0, 1) }))
      .mockResolvedValueOnce(reply({}, 404)).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(reply(page()))
    const { chat } = setup(fetch)
    await chat.loadConversation('c1')
    await vi.advanceTimersByTimeAsync(6000)
    expect(chat.messages.value[1]?.text).toBe('请补充登录流程')
    expect(chat.unresolved.value).toBe(false)
    expect(fetch.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
  })
  it('stops automatic requests after a persistent outage, keeps the lock and supports manual recovery', async () => {
    vi.useFakeTimers()
    const fetch = vi.fn().mockResolvedValueOnce(reply({ ...page('SUBMITTED'), total: 1, messages: page('SUBMITTED').messages.slice(0, 1) }))
      .mockRejectedValue(new Error('offline'))
    const { chat } = setup(fetch)
    await chat.loadConversation('c1')
    await vi.advanceTimersByTimeAsync(360000)
    expect(chat.following.value).toBe(false)
    expect(chat.error.value).toContain('刷新消息')
    expect(chat.unresolved.value).toBe(true)
    expect(chat.canRetry.value).toBe(false)
    const count = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(30000)
    expect(fetch).toHaveBeenCalledTimes(count)
    fetch.mockResolvedValueOnce(reply(page()))
    await chat.refresh()
    expect(chat.state.value).toBe('COMPLETED')
    expect(chat.error.value).toBe('')
    expect(chat.unresolved.value).toBe(false)
  })
  it('reconnects with a replayed prefix without duplicating it or treating EOF as completion', async () => {
    const { chat, source, fetch } = live()
    await chat.send()
    source.enqueue(frame('初稿'))
    await vi.advanceTimersByTimeAsync(200)
    fetch.mockResolvedValueOnce(reply({ ...page('SUBMITTED'), total: 1, messages: page('SUBMITTED').messages.slice(0, 1) }))
    let restarted!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({ start(c) { restarted = c } })
    fetch.mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } }))
    source.close()
    restarted.enqueue(frame('初稿补充'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(chat.streamingText.value).toBe('初稿补充')
    expect(chat.unresolved.value).toBe(true)
    restarted.close()
    await vi.advanceTimersByTimeAsync(500)
    expect(chat.state.value).toBe('COMPLETED')
    expect(chat.streamingText.value).toBe('')
  })
  it('rejects mismatched preview identities and only trusts the readback', async () => {
    const { chat, source } = live()
    await chat.send()
    source.enqueue(frame('another turn', 't2'))
    await vi.advanceTimersByTimeAsync(500)
    expect(chat.streamingText.value).toBe('')
    expect(chat.state.value).toBe('COMPLETED')
  })
  it('aborts the stream and discards its preview on project switch', async () => {
    const { chat, source, context, fetch } = live()
    await chat.send()
    source.enqueue(frame('初稿'))
    await vi.advanceTimersByTimeAsync(250)
    expect(chat.streamingText.value).toBe('初稿')
    context.projectId++
    expect(fetch.mock.calls[2]?.[1]?.signal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(30000)
    expect(chat.messages.value).toEqual([])
    expect(chat.streamingText.value).toBe('')
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})

describe('useAssistantConversation', () => {
  it('cannot settle the pending turn using a different message with the same turnId', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method) { const history = page(); history.messages[0]!.messageId = 'wrong'; return reply(history) }
      const body = JSON.parse(String(init.body))
      return reply('projectId' in body ? created(body.requestId) : receipt())
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '原请求'; await chat.send(); await chat.refresh()
    expect(chat.state.value).toBe('SUBMITTED')
    expect(chat.unresolved.value).toBe(true)
    expect(chat.pendingText.value).toBe('原请求')
  })
  it('blocks oversized input before network and allows editing it', async () => {
    const fetchImpl = vi.fn()
    const { chat } = setup(fetchImpl)
    chat.input.value = '字'.repeat(8001)
    expect(chat.canSend.value).toBe(false)
    await chat.send()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(chat.unresolved.value).toBe(false)
    chat.input.value = '修正后的问题'
    expect(chat.canSend.value).toBe(true)
  })
  it('allows correction after a first-attempt validation rejection without blind replay', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return 'projectId' in body ? reply(created(body.requestId)) : reply({}, 400)
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '拒绝的输入'; await chat.send()
    expect(chat.state.value).toBe('REJECTED')
    expect(chat.unresolved.value).toBe(false)
    expect(chat.input.value).toBe('拒绝的输入')
    expect(chat.canRetry.value).toBe(false)
    expect(chat.error.value).toContain('拒绝')
    chat.newConversation()
    expect(chat.state.value).toBe('idle')
  })
  it('does not clear earlier transport uncertainty on a later rejection', async () => {
    let calls = 0
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if ('projectId' in body) return reply(created(body.requestId))
      if (++calls === 1) throw new Error('lost response')
      return reply({}, 400)
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '不确定'; await chat.send(); await chat.retry()
    expect(chat.state.value).toBe('UNKNOWN')
    expect(chat.unresolved.value).toBe(true)
  })
  it.each(['success', 'failure'])('ignores late submit %s after switching projects and preserves the new busy state', async (outcome) => {
    let resolve!: (value: Response) => void
    let reject!: (value: Error) => void
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      if ('projectId' in body) return reply(created(body.requestId))
      return await new Promise<Response>((done, fail) => { resolve = done; reject = fail })
    })
    const { chat, context } = setup(fetchImpl)
    chat.input.value = '旧请求'; const sending = chat.send()
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2))
    const oldSignal = fetchImpl.mock.calls[1]![1]!.signal
    context.projectId = 9
    expect(oldSignal?.aborted).toBe(true)
    context.fetchImpl = () => new Promise<Response>(() => {})
    chat.input.value = '新请求'; void chat.send()
    if (outcome === 'success') resolve(reply(receipt()))
    else reject(new Error('旧提交失败'))
    await sending
    expect(chat.receipt.value).toBeNull()
    expect(chat.conversationId.value).toBe('')
    expect(chat.error.value).toBe('')
    expect(chat.busy.value).toBe(true)
    expect(chat.input.value).toBe('新请求')
  })
  it('retries uncertain creation with the same creation key and original text', async () => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error('offline')).mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return reply('projectId' in body ? created(body.requestId) : receipt(), 'projectId' in body ? 200 : 202)
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '原消息'; await chat.send()
    expect(chat.state.value).toBe('UNKNOWN')
    chat.input.value = '编辑后内容'; await chat.retry()
    expect(fetchImpl.mock.calls[0]?.[1]?.body).toBe(fetchImpl.mock.calls[1]?.[1]?.body)
    expect(JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body)).text).toBe('原消息')
  })
  it('does not reconcile an uncertain second send using the previous turn receipt', async () => {
    let submissions = 0
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method) return reply(page())
      const body = JSON.parse(String(init.body))
      if ('projectId' in body) return reply(created(body.requestId))
      if (++submissions === 2) throw new Error('connection lost')
      return reply(receipt('COMPLETED'))
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '第一条'; await chat.send(); await chat.refresh()
    chat.input.value = '第二条'; await chat.send(); await chat.refresh()
    expect(chat.receipt.value).toBeNull()
    expect(chat.state.value).toBe('UNKNOWN')
    expect(chat.unresolved.value).toBe(true)
  })
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('refuses invalid project %s before network access', async (id) => {
    const fetchImpl = vi.fn()
    const { chat, context } = setup(fetchImpl)
    context.projectId = id; chat.input.value = '消息'
    await chat.send()
    expect(chat.contextError.value).not.toBe('')
    expect(chat.canSend.value).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('requires authenticated identity and starts a clean conversation only after a resolved turn', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return reply('projectId' in body ? created(body.requestId) : receipt('COMPLETED'), 'projectId' in body ? 200 : 503)
    })
    const { chat, context } = setup(fetchImpl)
    context.user = null; chat.input.value = '消息'; await chat.send()
    expect(fetchImpl).not.toHaveBeenCalled()
    context.user = { ...user }; chat.input.value = '消息'; await chat.send()
    expect(chat.state.value).toBe('COMPLETED')
    expect(chat.error.value).toBe('')
    chat.newConversation()
    expect(chat.conversationId.value).toBe('')
    expect(chat.receipt.value).toBeNull()
    expect(chat.messages.value).toEqual([])
  })
  it('reads the newest page after 50 messages and loads earlier history explicitly', async () => {
    const history = Array.from({ length: 102 }, (_, i) => ({ messageId: i === 100 ? 'm1' : `row${i}`, role: i % 2 ? 'ASSISTANT' : 'USER', state: 'COMPLETED', text: `内容${i}`, turnId: i % 2 ? null : i >= 100 ? 't1' : `turn${i}`, requestId: i % 2 ? null : `request-${i}`, createdAt: now }))
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method) { const body = JSON.parse(String(init.body)); return reply('projectId' in body ? created(body.requestId) : receipt(), 'projectId' in body ? 200 : 202) }
      const params = new URL(url, 'https://test.local').searchParams
      const offset = Number(params.get('offset')); const limit = Number(params.get('limit'))
      return reply({ conversationId: 'c1', offset, limit, total: history.length, messages: history.slice(offset, offset + limit) })
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '最新请求'; await chat.send(); await chat.refresh()
    expect(chat.messages.value[chat.messages.value.length - 1]?.text).toBe('内容101')
    expect(chat.messages.value).toHaveLength(50)
    expect(chat.unresolved.value).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(chat.hasOlder.value).toBe(true)
    await chat.loadOlder()
    expect(chat.messages.value).toHaveLength(100)
    expect(chat.messages.value[0]?.text).toBe('内容2')
    expect(fetchImpl).toHaveBeenCalledTimes(5)
  })
  it.each(['success', 'failure'])('suppresses stale refresh %s including finally while a new project is busy', async (outcome) => {
    let resolve!: (value: Response) => void
    let reject!: (reason: Error) => void
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method) return await new Promise<Response>((done, fail) => { resolve = done; reject = fail })
      const body = JSON.parse(String(init.body))
      return reply('projectId' in body ? created(body.requestId) : receipt(), 'projectId' in body ? 200 : 202)
    })
    const { chat, context } = setup(fetchImpl)
    chat.input.value = '第一条'; await chat.send()
    const refreshing = chat.refresh()
    expect(chat.busy.value).toBe(true)
    context.projectId = 9
    const newer = vi.fn(() => new Promise<Response>(() => {}))
    context.fetchImpl = newer
    chat.input.value = '新项目'; void chat.send()
    if (outcome === 'success') resolve(reply(page()))
    else reject(new Error('旧错误'))
    await refreshing
    expect(chat.messages.value).toEqual([])
    expect(chat.error.value).toBe('')
    expect(chat.busy.value).toBe(true)
    expect(chat.input.value).toBe('新项目')
  })
  it.each(['projectId', 'tenantId', 'userId', 'username', 'unmount'])('aborts and ignores a late creation after %s changes', async (change) => {
    let resolve!: (value: Response) => void
    const fetchImpl = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(done => { resolve = done }))
    const { chat, context, scope } = setup(fetchImpl)
    chat.input.value = '旧消息'
    const sending = chat.send()
    const first = fetchImpl.mock.calls[0]![1]!
    if (change === 'projectId') context.projectId = 9
    if (change === 'tenantId') context.tenantId = 3
    if (change === 'userId') context.user!.id = 9
    if (change === 'username') context.user!.username = 'bob'
    if (change === 'unmount') scope.stop()
    expect(first.signal?.aborted).toBe(true)
    expect(chat.input.value).toBe('')
    resolve(reply(created(JSON.parse(String(first.body)).requestId)))
    await sending
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(chat.conversationId.value).toBe('')
    expect(chat.messages.value).toEqual([])
    expect(chat.error.value).toBe('')
    expect(chat.busy.value).toBe(false)
  })
  it('retains UNKNOWN receipts and explicitly retries the identical request without accepting edited input', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return reply('projectId' in body ? created(body.requestId) : receipt('UNKNOWN'), 'projectId' in body ? 200 : 503)
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '不确定的请求'
    await chat.send()
    expect(chat.receipt.value).toEqual(receipt('UNKNOWN'))
    expect(chat.state.value).toBe('UNKNOWN')
    expect(chat.busy.value).toBe(false)
    expect(chat.canRetry.value).toBe(true)
    chat.input.value = '不能替换原请求'
    await chat.send()
    chat.newConversation()
    expect(chat.conversationId.value).toBe('c1')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    await chat.retry()
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(fetchImpl.mock.calls[2]?.[1]?.body).toBe(fetchImpl.mock.calls[1]?.[1]?.body)
  })
  it('clears QUERY_CASES after a successful send so the next ordinary message has no task', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        return reply('projectId' in body ? created(body.requestId) : receipt('COMPLETED'))
      }
      return reply(page('COMPLETED'))
    })
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    await chat.send()
    chat.input.value = '普通消息'
    await chat.send()
    const submits = fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)))
    expect(submits[1]).toHaveProperty('task', 'QUERY_CASES')
    expect(submits[2]).not.toHaveProperty('task')
    expect(chat.taskMode.value).toBeNull()
  })

  it('clears QUERY_CASES after a rejected send', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return reply('projectId' in body ? created(body.requestId) : {}, 'projectId' in body ? 200 : 400)
    })
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    await chat.send()
    expect(chat.taskMode.value).toBeNull()
    expect(chat.state.value).toBe('REJECTED')
  })

  it('clears QUERY_CASES when a new conversation or context reset occurs', async () => {
    const fetchImpl = vi.fn()
    const { chat, context } = setup(fetchImpl)
    chat.queryCases()
    chat.newConversation()
    expect(chat.taskMode.value).toBeNull()
    chat.queryCases()
    context.projectId = 9
    expect(chat.taskMode.value).toBeNull()
  })

  it('clears QUERY_CASES when switching to a history conversation before sending', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/messages')) return reply({ conversationId: 'history', offset: 0, limit: 50, total: 0, messages: [] })
      return reply({ conversationId: 'history', projectId: 8, requestId: 'history', title: null, createdAt: now, created: true })
    })
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    expect(chat.taskMode.value).toBe('QUERY_CASES')
    expect(await chat.loadConversation('history')).toBe(true)
    expect(chat.taskMode.value).toBeNull()
    chat.input.value = '普通消息'
    expect(chat.canSend.value).toBe(true)
  })

  it('clears stale draft input when switching to a history conversation', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/messages')) return reply({ conversationId: 'history', offset: 0, limit: 50, total: 0, messages: [] })
      return reply({ conversationId: 'history', projectId: 8, requestId: 'history', title: null, createdAt: now, created: true })
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '上一项目遗留输入'
    expect(await chat.loadConversation('history')).toBe(true)
    expect(chat.input.value).toBe('')
  })

  it('retains the historical query task when explicitly retrying an UNKNOWN turn', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method) return reply({ conversationId: 'history', offset: 0, limit: 50, total: 1, messages: [{
        messageId: 'm-history', role: 'USER', state: 'UNKNOWN', text: '查询登录接口', turnId: 't-history',
        requestId: 'r-history', taskMode: 'QUERY_CASES', createdAt: now
      }] })
      return reply(receipt('COMPLETED'))
    })
    const { chat } = setup(fetchImpl)
    expect(await chat.loadConversation('history')).toBe(true)
    expect(chat.canRetry.value).toBe(true)
    await chat.retry()
    const lastCall = fetchImpl.mock.calls[fetchImpl.mock.calls.length - 1]
    const body = JSON.parse(String(lastCall?.[1]?.body))
    expect(body).toMatchObject({ requestId: 'r-history', text: '查询登录接口', task: 'QUERY_CASES' })
  })

  it('clears QUERY_CASES when an ordinary shortcut replaces the query input', async () => {
    const fetchImpl = vi.fn()
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    chat.selectPrompt('请帮我分析这个需求')
    expect(chat.taskMode.value).toBeNull()
  })
  it('preserves the explicitly selected query task when the user edits its search text', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return reply('projectId' in body ? created(body.requestId) : receipt())
    })
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    chat.input.value = '查询支付回调的接口用例'
    expect(chat.taskMode.value).toBe('QUERY_CASES')
    await chat.send()
    const submit = fetchImpl.mock.calls.find(([, init]) => init?.method === 'POST' && !('projectId' in JSON.parse(String(init?.body))))
    expect(JSON.parse(String(submit?.[1]?.body))).toMatchObject({ task: 'QUERY_CASES', text: '查询支付回调的接口用例' })
  })
  it('allows cancelling a selected task before submission', async () => {
    const fetchImpl = vi.fn()
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    chat.clearTask()
    expect(chat.taskMode.value).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('clears the generated query prompt when cancelling an untouched query task', async () => {
    const fetchImpl = vi.fn()
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    chat.clearTask()
    expect(chat.input.value).toBe('')
    expect(chat.taskMode.value).toBeNull()
  })

  it('keeps failed input available for correction instead of discarding it', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return reply('projectId' in body ? created(body.requestId) : receipt('FAILED'), 'projectId' in body ? 200 : 503)
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '查询登录接口'
    await chat.send()
    expect(chat.state.value).toBe('FAILED')
    expect(chat.input.value).toBe('查询登录接口')
    expect(chat.unresolved.value).toBe(false)
  })

  it('does not silently turn a failed query into ordinary chat when correcting the request', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      return reply('projectId' in body ? created(body.requestId) : receipt('FAILED'), 'projectId' in body ? 200 : 503)
    })
    const { chat } = setup(fetchImpl)
    chat.queryCases()
    chat.input.value = '查询登录接口'
    await chat.send()
    expect(chat.state.value).toBe('FAILED')
    expect(chat.taskMode.value).toBe('QUERY_CASES')
    chat.input.value = '查询支付接口'
    await chat.send()
    const submitBodies = fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)))
    expect(submitBodies[2]).toMatchObject({ task: 'QUERY_CASES', text: '查询支付接口' })
    expect(submitBodies[2].requestId).not.toBe(submitBodies[1].requestId)
  })

  it('creates a real conversation, treats 202 as pending, reads back then permits the next turn', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        return reply('projectId' in body ? created(body.requestId) : receipt(), 'projectId' in body ? 200 : 202)
      }
      return reply(page())
    })
    const { chat } = setup(fetchImpl)
    chat.input.value = '第一条'
    expect(chat.canSend.value).toBe(true)
    await chat.send()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(chat.state.value).toBe('SUBMITTED')
    expect(chat.unresolved.value).toBe(true)
    chat.input.value = '第二条'
    await chat.send()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    await chat.refresh()
    expect(chat.messages.value.map(message => message.text)).toEqual(['第一条', '请补充登录流程'])
    expect(chat.state.value).toBe('COMPLETED')
    expect(chat.canSend.value).toBe(true)
    await chat.send()
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    const bodies = fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)))
    expect(bodies[0]).toEqual({ projectId: 8, requestId: expect.any(String) })
    expect(bodies[1]).toEqual({ text: '第一条', requestId: expect.any(String) })
    expect(bodies[2]).toEqual({ text: '第二条', requestId: expect.any(String) })
    expect(bodies[2].requestId).not.toBe(bodies[1].requestId)
  })
})
