// @vitest-environment jsdom
import { describe, expect, it, vi, afterEach } from 'vitest'
import { effectScope, ref } from 'vue'
import { useGenerationRequest } from './useGenerationRequest'
import { setUnauthorizedHandler } from '../domain/http'

const user = { id: 73, username: 'qa', displayName: 'QA', role: 'EDITOR', mustChangePassword: false }
const project = { id: 8, tenantId: 42, code: 'A', name: '项目 A' }
const receipt = { generationId: 'gen-1', conversationId: 'conv-1',
  state: 'WAITING_WORKER', createdAt: '2026-12-08T10:00:00Z', reconcileRequired: false, targetRevision: 'r42' }
const body = { requirementRef: 'jira:QA-1', requirementText: '验证订单列表',
  targetUrl: 'https://example.com/orders', targetRevision: 'r42' }

const setup = (overrides: Partial<Parameters<typeof useGenerationRequest>[0]> = {}) => {
  const scope = effectScope()
  const ensured = vi.fn(async () => 'conv-1')
  const form = scope.run(() => useGenerationRequest({
    user, project, conversationId: '', ensureConversation: ensured, ...overrides
  }))!
  Object.assign(form.fields, body)
  return { form, ensured, stop: () => scope.stop() }
}
const ok = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const json = (init?: RequestInit) => JSON.parse(String(init?.body))
const at = (url: unknown) => new URL(String(url), 'http://localhost')
/** 服务端如实回显请求键：受理与回读必须对上同一 (conversationId, requestId)。 */
const admitted = (requestId: string | null, conversationId = 'conv-1') => ({ ...receipt, requestId, conversationId })

describe('conversation-linked generation request form', () => {
  afterEach(() => { setUnauthorizedHandler(null); vi.unstubAllGlobals() })

  it('creates one conversation then admits on it, with no chat message turn', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      if (at(url).pathname === '/api/assistant/conversations') {
        return ok({ conversationId: 'conv-1', projectId: 8, requestId: json(init).requestId, createdAt: '2026-12-08T10:00:00Z', created: true }, 201)
      }
      return ok(admitted(json(init).requestId), 202)
    }))
    const { form, ensured, stop } = setup()
    try {
      expect(form.canSubmit.value).toBe(true)
      await form.submit()
      expect(ensured).toHaveBeenCalledTimes(1)
      expect(form.receipt.value?.state).toBe('WAITING_WORKER')
      expect(form.receipt.value?.conversationId).toBe('conv-1')
      expect(calls.map(call => at(call.url).pathname)).toEqual(['/api/assistant/conversations/conv-1/generation-requests'])
      expect(json(calls[0]!.init)).toEqual({ ...body, requestId: form.receipt.value!.requestId, taskType: 'web_case_generation' })
      expect(calls.some(call => at(call.url).pathname.endsWith('/messages'))).toBe(false)
    } finally { stop() }
  })

  it('keeps the form alive when real ensureConversation updates the shared conversation ref', async () => {
    const conversationId = ref('')
    const ensured = vi.fn(async () => { conversationId.value = 'conv-1'; return 'conv-1' })
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => ok(admitted(json(init).requestId), 202)))
    const scope = effectScope()
    const form = scope.run(() => useGenerationRequest({
      user, project, get conversationId() { return conversationId.value }, ensureConversation: ensured
    }))!
    Object.assign(form.fields, body)
    try {
      await form.submit()
      expect(ensured).toHaveBeenCalledTimes(1)
      expect(form.receipt.value?.conversationId).toBe('conv-1')
    } finally { scope.stop() }
  })

  it('reuses the workspace conversation instead of creating another one', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      ok(admitted(json(init).requestId, at(url).pathname.split('/')[4]), 202)))
    const { form, ensured, stop } = setup({ conversationId: 'conv-existing' })
    try {
      await form.submit()
      expect(ensured).not.toHaveBeenCalled()
      expect(form.receipt.value?.conversationId).toBe('conv-existing')
    } finally { stop() }
  })

  it('does not admit anything when context is invalid', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const { form, stop } = setup({ user: { ...user, id: 0 } })
    try {
      expect(form.contextError.value).toContain('上下文')
      await form.submit()
      expect(fetcher).not.toHaveBeenCalled()
    } finally { stop() }
  })

  it('adopts an already-admitted receipt when the POST reply is lost', async () => {
    let post = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (at(url).searchParams.has('requestId')) return ok(admitted(at(url).searchParams.get('requestId')))
      post += 1
      throw new TypeError('network down')
    }))
    const { form, stop } = setup({ conversationId: 'conv-1' })
    try {
      await form.submit()
      expect(post).toBe(1)
      // 回读只按请求标识查一次，绝不重投
      expect(form.receipt.value?.generationId).toBe('gen-1')
      expect(form.unknown.value).toBe(false)
    } finally { stop() }
  })

  it('locks the request id when the readback cannot prove anything', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (at(url).searchParams.has('requestId')) return ok({ message: 'boom' }, 503)
      throw new TypeError('network down')
    }))
    const { form, stop } = setup({ conversationId: 'conv-1' })
    try {
      await form.submit()
      expect(form.unknown.value).toBe(true)
      expect(form.canSubmit.value).toBe(false)
      expect(form.error.value).toContain('未确认')
      const before = vi.mocked(fetch).mock.calls.length
      await form.submit()
      expect(vi.mocked(fetch).mock.calls.length).toBe(before)
    } finally { stop() }
  })

  it('proves non-admission before allowing a retry with the same request id', async () => {
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const target = at(url)
      if (target.searchParams.has('requestId')) return ok({ message: 'not found' }, 404)
      seen.push(json(init).requestId)
      throw new TypeError('network down')
    }))
    const { form, stop } = setup({ conversationId: 'conv-1' })
    try {
      await form.submit()
      expect(form.unknown.value).toBe(false)
      expect(form.canSubmit.value).toBe(true)
      await form.submit()
      expect(seen).toHaveLength(2)
      expect(new Set(seen).size).toBe(1)
    } finally { stop() }
  })

  it('releases the request key only after a successful admission is displayed', async () => {
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const requestId = json(init).requestId
      sent.push(requestId)
      return ok(admitted(requestId), 202)
    }))
    const { form, stop } = setup({ conversationId: 'conv-1' })
    try {
      await form.submit()
      form.clearDisplay()
      await form.submit()
      expect(sent).toHaveLength(2)
      expect(new Set(sent).size).toBe(2)
    } finally { stop() }
  })

  it('treats a 401 as a deterministic refusal without probing or admitting', async () => {
    const fetcher = vi.fn(async () => ok({ message: 'unauthorized' }, 401))
    vi.stubGlobal('fetch', fetcher)
    const { form, stop } = setup({ conversationId: 'conv-1' })
    try {
      await form.submit()
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(form.error.value).toContain('登录状态失效')
      expect(form.unknown.value).toBe(false)
      expect(form.receipt.value).toBeNull()
    } finally { stop() }
  })

  it('reports conversation creation failure without entering an unrecoverable unknown state', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const { form, stop } = setup({ ensureConversation: vi.fn(async () => { throw new Error('create failed') }) })
    try {
      await form.submit()
      expect(form.unknown.value).toBe(false)
      expect(form.error.value).toContain('对话建立失败')
      await form.refresh()
      expect(fetcher).not.toHaveBeenCalled()
    } finally { stop() }
  })

  it('does not replace an in-flight payload when fields change', async () => {
    let release!: (value: Response) => void
    let sent: { requirementText: string; requestId: string } | undefined
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>(resolve => {
      sent = json(init)
      release = resolve
    })))
    const { form, stop } = setup({ conversationId: 'conv-1' })
    try {
      const pending = form.submit()
      await Promise.resolve()
      form.fields.requirementText = '不得改写在途请求'
      expect(form.fields.requirementText).toBe(body.requirementText)
      expect(sent?.requirementText).toBe(body.requirementText)
      release(ok(admitted(sent!.requestId), 202))
      await pending
      expect(form.receipt.value?.generationId).toBe('gen-1')
    } finally { stop() }
  })

  it('drops a late receipt after the conversation context changes', async () => {
    let release!: (value: Response) => void
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { release = resolve })))
    const conversationId = ref('conv-1')
    const scope = effectScope()
    const form = scope.run(() => useGenerationRequest({
      user, project, get conversationId() { return conversationId.value }, ensureConversation: async () => 'conv-1'
    }))!
    Object.assign(form.fields, body)
    try {
      const pending = form.submit()
      await Promise.resolve()
      conversationId.value = 'conv-2'
      release(ok(admitted('request-1'), 202))
      await pending
      expect(form.receipt.value).toBeNull()
    } finally { scope.stop() }
  })
})
