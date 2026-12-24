// @vitest-environment jsdom
import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AssistantChatView from './AssistantChatView.vue'
import type { AuthUser } from '../../domain/authRepository'
import AppRouteView from '../AppRouteView.vue'
import type { AppRouteViewModel } from '../../ui/appRouteModel'

const user: AuthUser = { id: 7, username: 'alice', displayName: 'Alice', role: 'EDITOR', mustChangePassword: false }
const now = '2026-12-03T10:00:00Z'
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const projects = { items: [{ id: 8, tenantId: 2, name: '业务项目', code: 'WEB' }, { id: 9, tenantId: 3, name: '另一个项目', code: 'OTHER' }] }
const mounted: ReturnType<typeof mount>[] = []
const render = () => { const wrapper = mount(AssistantChatView, { props: { user }, attachTo: document.body }); mounted.push(wrapper); return wrapper }
afterEach(() => { mounted.splice(0).forEach(wrapper => wrapper.unmount()); vi.unstubAllGlobals() })
const button = (wrapper: ReturnType<typeof mount>, label: string) => wrapper.findAll('button').find(item => item.text() === label)!

describe('AssistantChatView', () => {
  it('opens the generation entry from the selected project without sending a chat turn', async () => {
    let requestId = ''
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      if (url.endsWith('/api/assistant/conversations') && init?.method === 'POST') {
        return response({ conversationId: 'c-new', projectId: 8, requestId: JSON.parse(String(init.body)).requestId, createdAt: now, created: true }, 201)
      }
      if (url.includes('/generation-requests')) {
        if (init?.method !== 'POST' && url.endsWith('/generation-requests/g-1')) {
          return response({ generationId: 'g-1', conversationId: 'c-new', requestId,
            state: 'READY', createdAt: now, reconcileRequired: false, targetRevision: 'r1' })
        }
        requestId = JSON.parse(String(init?.body)).requestId
        return response({ generationId: 'g-1', conversationId: 'c-new', requestId,
          state: 'WAITING_WORKER', createdAt: now, reconcileRequired: false, targetRevision: 'r1' }, 202)
      }
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('[data-testid="generation-toggle"]').trigger('click'); await flushPromises()
    const form = wrapper.get('[data-testid="generation-request-form"]')
    for (const [name, value] of Object.entries({ requirementRef: 'QA-1', requirementText: '验证下单',
      targetUrl: 'https://example.com/order', targetRevision: 'r1' })) {
      await form.get(`[name="${name}"]`).setValue(value)
    }
    await form.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('[data-testid="generation-receipt"]').text()).toContain('WAITING_WORKER')
    const submit = form.get('button[type="submit"]')
    expect.soft(submit.attributes('disabled')).toBeDefined()
    await submit.trigger('click'); await flushPromises()
    await form.get('form').trigger('submit'); await flushPromises()
    const writes = () => fetchImpl.mock.calls.filter(([url, init]) => url.includes('/generation-requests') && init?.method === 'POST')
    expect(writes()).toHaveLength(1)
    expect(wrapper.find('#assistant-input').exists()).toBe(false)
    await button(wrapper, '刷新状态').trigger('click'); await flushPromises()
    await form.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('[data-testid="generation-receipt"]').text()).toContain('READY')
    expect(writes()).toHaveLength(1)
    await button(wrapper, '返回对话').trigger('click')
    expect(wrapper.find('#assistant-input').exists()).toBe(true)
    expect(fetchImpl.mock.calls.some(call => String(call[0]).includes('/c-new/messages'))).toBe(false)
  })

  it('replaces the ordinary composer form when the generation entry opens', async () => {
    const fetchImpl = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()

    expect(wrapper.findAll('form')).toHaveLength(1)
    await wrapper.get('[data-testid="generation-toggle"]').trigger('click'); await flushPromises()
    // Opening the generation entry replaces the ordinary input instead of stacking two forms.
    expect(wrapper.findAll('form')).toHaveLength(1)
    expect(wrapper.find('#assistant-input').exists()).toBe(false)
    expect(wrapper.find('[data-testid="generation-request-form"]').exists()).toBe(true)
    expect(wrapper.find('.generation-scroll').exists()).toBe(true)
    const toggle = wrapper.get('[data-testid="generation-toggle"]')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(toggle.element.closest('form')).toBeNull()

    await toggle.trigger('click'); await flushPromises()
    expect(wrapper.findAll('form')).toHaveLength(1)
    expect(wrapper.find('#assistant-input').exists()).toBe(true)
    expect(wrapper.find('[data-testid="generation-request-form"]').exists()).toBe(false)
  })

  it('keeps query task selection available after a completed conversation has messages', async () => {
    const fetchImpl = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 1, conversations: [{ conversationId: 'c-history', projectId: 8, title: '历史查询', createdAt: now }] })
      if (url.includes('/c-history/messages')) return response({ conversationId: 'c-history', limit: 50, offset: 0, total: 1, messages: [{ messageId: 'm1', role: 'USER', state: 'COMPLETED', text: '查询用例', requestId: 'r1', turnId: 't1', createdAt: now }] })
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('[data-testid="conversation-picker"] button[value="c-history"]').trigger('click'); await flushPromises()
    await button(wrapper, '查询接口用例').trigger('click'); await flushPromises()
    expect(wrapper.get('[data-testid="selected-task"]').attributes('role')).toBe('status')
    expect(wrapper.get('[data-testid="selected-task"]').attributes('aria-live')).toBe('polite')
    expect(document.activeElement).toBe(wrapper.get('textarea').element)
    expect(wrapper.get('[data-testid="selected-task"]').text()).toContain('查询接口用例')
    await wrapper.get('textarea').setValue('查询支付回调接口用例')
    expect(wrapper.get('[data-testid="selected-task"]').text()).toContain('查询接口用例')
    await button(wrapper, '取消任务').trigger('click')
    expect(button(wrapper, '查询接口用例').exists()).toBe(true)
    expect(button(wrapper, '取消任务')).toBeUndefined()
    expect(fetchImpl.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })
  it.each(['disabled', 'UNKNOWN', 'FAILED'])('shows %s API results without inventing success or resubmitting automatically', async (failure) => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      const body = JSON.parse(String(init?.body))
      if ('projectId' in body) {
        if (failure === 'disabled') return response({ message: 'Conversation API disabled' }, 503)
        return response({ conversationId: 'c1', projectId: 8, requestId: body.requestId, createdAt: now, created: true })
      }
      return response({ conversationId: 'c1', messageId: 'm1', turnId: 't1', state: failure, reconcileRequired: failure === 'UNKNOWN' }, 503)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('select').setValue('8'); await flushPromises(); await wrapper.get('textarea').setValue('请求内容')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain(failure === 'FAILED' ? '处理失败' : '未确认')
    expect(wrapper.text()).not.toContain('执行成功')
    expect(fetchImpl).toHaveBeenCalledTimes(failure === 'disabled' ? 3 : 4)
    if (failure !== 'FAILED') {
      expect(button(wrapper, '发送').attributes('disabled')).toBeDefined()
      expect(button(wrapper, '重试原请求').exists()).toBe(true)
      expect(wrapper.get('#assistant-project').attributes('disabled')).toBeDefined()
    } else {
      await wrapper.get('#assistant-project').setValue('9')
      expect(wrapper.get('[role="log"]').text()).not.toContain('请求内容')
      expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toBe('')
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    }
  })
  it('shows the server-provided refusal detail for a failed query task', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      const body = JSON.parse(String(init?.body))
      if ('projectId' in body) return response({ conversationId: 'c1', projectId: 8, requestId: body.requestId, createdAt: now, created: true })
      return response({ conversationId: 'c1', messageId: 'm1', turnId: 't1', state: 'FAILED', reconcileRequired: false, detail: '查询工具未配置，未派发' }, 503)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await button(wrapper, '查询接口用例').trigger('click')
    await wrapper.get('textarea').setValue('查询登录接口')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('查询工具未配置，未派发')
  })
  it('does not render arbitrary upstream detail in a failed query receipt', async () => {
    const secret = 'UPSTREAM-CANARY private-payload'
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      const body = JSON.parse(String(init?.body))
      if ('projectId' in body) return response({ conversationId: 'c1', projectId: 8, requestId: body.requestId, createdAt: now, created: true })
      return response({ conversationId: 'c1', messageId: 'm1', turnId: 't1', state: 'FAILED', reconcileRequired: false, detail: secret }, 503)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await button(wrapper, '查询接口用例').trigger('click')
    await wrapper.get('textarea').setValue('查询登录接口')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('处理失败')
    expect(wrapper.text()).not.toContain(secret)
  })
  it('routes assistant navigation to the chat rather than the legacy debug page', () => {
    const wrapper = shallowMount(AppRouteView, { props: { model: { activeNav: 'assistant', currentUser: user } as AppRouteViewModel }, global: { stubs: { 'el-button': true, 'el-tag': true } } })
    expect(wrapper.findComponent(AssistantChatView).exists()).toBe(true)
    expect(wrapper.find('assistant-chain-view-stub').exists()).toBe(false)
    expect(wrapper.findComponent(AssistantChatView).props('user')).toEqual(user)
    wrapper.unmount()
  })
  it.each(['id', 'username', 'unmount'])('aborts project discovery on %s change and ignores late results', async (change) => {
    let finish!: (value: Response) => void
    const fetchImpl = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(done => { finish = done }))
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render()
    const late = finish
    const first = fetchImpl.mock.calls[0]![1]!
    if (change === 'unmount') wrapper.unmount()
    else await wrapper.setProps({ user: { ...user, ...(change === 'id' ? { id: 10 } : { username: 'bob' }) } })
    expect(first.signal?.aborted).toBe(true)
    late(response(projects)); await flushPromises()
    if (change !== 'unmount') expect(wrapper.findAll('#assistant-project option')).toHaveLength(1)
  })
  it('shows project discovery errors and retries through the real transport', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({}, 503)).mockResolvedValueOnce(response(projects))
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('项目列表读取失败')
    await button(wrapper, '重新加载项目').trigger('click'); await flushPromises()
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAll('#assistant-project option')).toHaveLength(3)
  })

  it('loads a scoped conversation picker after selecting a project without starting a model request', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({
        projectId: 8, limit: 50, offset: 0, total: 1,
        conversations: [{ conversationId: 'c-history', projectId: 8, title: '历史需求', createdAt: now, updatedAt: now }]
      })
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('select').setValue('8'); await flushPromises()

    expect(wrapper.get('[data-testid="conversation-picker"]').text()).toContain('历史需求')
    expect(fetchImpl.mock.calls.filter(([url]) => url.includes('/generate')).length).toBe(0)
    expect(fetchImpl.mock.calls.filter(([url]) => url.includes('/assistant/conversations')).length).toBe(1)
  })

  it('reopens a persisted pending user turn and keeps the send gate closed without replaying it', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({
        projectId: 8, limit: 50, offset: 0, total: 1,
        conversations: [{ conversationId: 'c-history', projectId: 8, title: '未完成需求', createdAt: now, updatedAt: now }]
      })
      if (url.includes('/api/assistant/conversations/c-history/messages')) return response({
        conversationId: 'c-history', limit: 50, offset: 0, total: 1,
        messages: [{ messageId: 'm-history', role: 'USER', state: 'SUBMITTED', text: '原始未决请求', turnId: 't-history', requestId: 'history-request', createdAt: now }]
      })
      throw new Error(`unexpected request: ${init?.method ?? 'GET'} ${url}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('[data-testid="conversation-picker"] button[value="c-history"]').trigger('click'); await flushPromises()

    expect(wrapper.get('[role="log"]').text()).toContain('原始未决请求')
    expect(wrapper.get('[data-testid="conversation-status"]').text()).toContain('已提交')
    expect(wrapper.get('textarea').attributes('disabled')).toBeDefined()
    expect(button(wrapper, '发送').attributes('disabled')).toBeDefined()
    expect(fetchImpl.mock.calls.some(([, request]) => request?.method === 'POST')).toBe(false)
  })
  it('shows an unavailable state instead of rendering unknown tool result fields', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        if ('projectId' in body) return response({ conversationId: 'c', projectId: 8, requestId: body.requestId, title: null, createdAt: now, created: true })
        return response({ conversationId: 'c', messageId: 'm', turnId: 't', state: 'COMPLETED', reconcileRequired: false })
      }
      return response({ conversationId: 'c', limit: 50, offset: 0, total: 1, messages: [{
        messageId: 'm', role: 'USER', state: 'COMPLETED', text: '查询', turnId: 't', requestId: 'r', taskMode: 'QUERY_CASES',
        toolResultJson: JSON.stringify({ total: 1, items: [{ caseId: 'c', libraryId: 'l', title: '伪造', module: '', caseType: '', secret: 'no' }], truncated: false }), createdAt: now
      }] })
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('textarea').setValue('查询'); await wrapper.get('form').trigger('submit'); await flushPromises()
    await button(wrapper, '刷新消息').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('查询结果不可用')
    expect(wrapper.text()).not.toContain('伪造')
  })

  it('rejects malformed query result boundaries instead of rendering items', async () => {
    const malformed = [
      { total: 1, items: [], truncated: false, keyword: 'x', limit: 20 },
      { total: 1, items: [{ caseId: 'c1', libraryId: 'l1', title: '一', module: 'm', caseType: 't' }], truncated: true, keyword: 'x', limit: 20 },
      { total: 0, items: [], truncated: false, keyword: 'x', limit: 51 },
      { total: 0, items: [], truncated: false, keyword: 'x'.repeat(201), limit: 20 },
      { total: 2, items: [{ caseId: 'c1', libraryId: 'l1', title: '一', module: 'm', caseType: 't' }, { caseId: 'c2', libraryId: 'l2', title: '二', module: 'm', caseType: 't' }], truncated: true, keyword: 'x', limit: 20 },
      { total: 2, items: [{ caseId: 'c1', libraryId: 'l', title: '一', module: 'm', caseType: 't' }, { caseId: 'c2', libraryId: 'l', title: '二', module: 'm', caseType: 't' }], truncated: true, keyword: 'x', limit: 20 }
    ]
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 1,
        conversations: [{ conversationId: 'history', projectId: 8, title: '历史', createdAt: now, updatedAt: now }] })
      return response({ conversationId: 'history', limit: 50, offset: 0, total: malformed.length, messages: malformed.map((result, index) => ({
        messageId: `m${index}`, role: 'USER', state: 'COMPLETED', text: '查询', turnId: `t${index}`, requestId: `r${index}`, taskMode: 'QUERY_CASES',
        toolResultJson: JSON.stringify(result), createdAt: now
      })) })
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('[data-testid="conversation-picker"] button[value="history"]').trigger('click'); await flushPromises()
    expect(wrapper.findAll('.tool-result-unavailable')).toHaveLength(malformed.length)
    expect(wrapper.find('[data-testid="query-cases-result"] ul').exists()).toBe(false)
  })

  it('clears the query task in the mounted view when history selection precedes an ordinary message', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 1,
        conversations: [{ conversationId: 'history', projectId: 8, title: '历史', createdAt: now, updatedAt: now }] })
      if (url.includes('/messages') && !init?.method) return response({ conversationId: 'history', limit: 50, offset: 0, total: 0, messages: [] })
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        if ('projectId' in body) return response({ conversationId: 'new', projectId: 8, requestId: body.requestId, title: null, createdAt: now, created: true })
        return response({ conversationId: 'new', messageId: 'm', turnId: 't', state: 'COMPLETED', reconcileRequired: false })
      }
      throw new Error(`unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await button(wrapper, '查询接口用例').trigger('click')
    await wrapper.get('[data-testid="conversation-picker"] button[value="history"]').trigger('click'); await flushPromises()
    await wrapper.get('textarea').setValue('普通历史消息')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    const submissions = fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)))
    expect(submissions[submissions.length - 1]).not.toHaveProperty('task')
  })

  it('offers draft-only shortcuts and real chat transport without internal debug controls', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        if ('projectId' in body) return response({ conversationId: 'c1', projectId: 8, requestId: body.requestId, title: null, createdAt: now, created: true })
        return response({ conversationId: 'c1', messageId: 'm1', turnId: 't1', state: 'SUBMITTED', reconcileRequired: false }, 202)
      }
      return response({ conversationId: 'c1', offset: 0, limit: 50, total: 2, messages: [
        { messageId: 'm1', role: 'USER', state: 'COMPLETED', text: '分析登录需求', turnId: 't1', requestId: 'message-request', createdAt: now },
        { messageId: 'a1', role: 'ASSISTANT', state: 'COMPLETED', text: '<img src=x onerror=alert(1)>请补充需求', turnId: 't1', requestId: null, createdAt: now }
      ] })
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    expect(wrapper.text()).toContain('业务工具尚未全部接通')
    expect(wrapper.findAll('textarea')).toHaveLength(1)
    expect(wrapper.text()).not.toMatch(/tenantId|actorId|JSON|新建草稿|生成报告/)
    await button(wrapper, '分析需求').trigger('click')
    expect((wrapper.get('textarea').element as HTMLTextAreaElement).value).toContain('需求')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(button(wrapper, '发送').attributes('disabled')).toBeDefined()
    await wrapper.get('select').setValue('8'); await flushPromises()
    await wrapper.get('textarea').setValue('分析登录需求')
    await wrapper.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('[data-testid="conversation-status"]').text()).toContain('已提交')
    expect(wrapper.get('[role="log"]').text()).toContain('分析登录需求')
    expect(button(wrapper, '发送').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).not.toContain('执行成功')
    await button(wrapper, '刷新消息').trigger('click'); await flushPromises()
    expect(wrapper.get('[role="log"]').text()).toContain('请补充需求')
    expect(wrapper.find('[role="log"] img').exists()).toBe(false)
    expect(wrapper.get('[data-testid="conversation-status"]').text()).toContain('回复已完成')
    await wrapper.get('textarea').setValue('补充第二条')
    expect(button(wrapper, '发送').attributes('disabled')).toBeUndefined()
  })

  it('refreshes READY status, reviews draft steps, explicitly confirms, compiles preview and downloads runner JSON without running it', async () => {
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
      targetRevision: 'r1',
      inputs: {},
      inputsDigest: 'c'.repeat(64),
      rejectedBy: null,
      revision: 1,
      supersededBy: null,
      requirementSummary: { lineCount: 1, charCount: 4, tableCount: 0, imageCount: 0, imageRefs: [], warnings: [] }
    }
    const confirmed = { ...draft, state: 'CONFIRMED', confirmedBy: user.id }
    const compiled = { payloadJson: JSON.stringify({ mode: 'sequential', cases: [{ id: 'case-one' }] }), digest: 'd'.repeat(64), stepCount: 2 }
    const calls: Array<{ path: string; method: string; body?: unknown }> = []
    let requestId = ''
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://localhost').pathname
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ path, method, body })
      if (path.includes('/api/projects')) return response(projects)
      if (path === '/api/assistant/conversations' && method === 'GET') return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      if (path === '/api/assistant/conversations' && method === 'POST') {
        return response({ conversationId: 'c-new', projectId: 8, requestId: body.requestId, createdAt: now, created: true }, 201)
      }
      if (path === '/api/assistant/conversations/c-new/generation-requests' && method === 'POST') {
        requestId = body.requestId
        return response({ generationId: 'g-1', conversationId: 'c-new', requestId, state: 'WAITING_WORKER',
          createdAt: now, reconcileRequired: false, targetRevision: 'r1' }, 202)
      }
      if (path === '/api/assistant/conversations/c-new/generation-requests/g-1' && method === 'GET') {
        return response({ generationId: 'g-1', conversationId: 'c-new', requestId, state: 'READY',
          createdAt: now, reconcileRequired: false, targetRevision: 'r1' })
      }
      if (path === '/api/assistant/conversations/c-new/generation-requests/g-1/draft' && method === 'GET') return response(draft)
      if (path === '/api/assistant/conversations/c-new/generation-requests/g-1/confirm' && method === 'POST') return response(confirmed)
      if (path === '/api/assistant/conversations/c-new/generation-requests/g-1/compile' && method === 'POST') return response(compiled)
      throw new Error(`unexpected request: ${method} ${path}`)
    })
    vi.stubGlobal('fetch', fetchImpl)
    const wrapper = render(); await flushPromises()
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('[data-testid="generation-toggle"]').trigger('click'); await flushPromises()
    const form = wrapper.get('[data-testid="generation-request-form"]')
    for (const [name, value] of Object.entries({ requirementRef: 'QA-1', requirementText: '验证下单',
      targetUrl: 'https://example.com/order', targetRevision: 'r1' })) {
      await form.get(`[name="${name}"]`).setValue(value)
    }
    await form.get('form').trigger('submit'); await flushPromises()
    expect(wrapper.get('[data-testid="generation-receipt"]').text()).toContain('WAITING_WORKER')
    const generationCalls = () => calls.filter(call => call.path.includes('/generation-requests'))
    expect(generationCalls().map(call => `${call.method} ${call.path}`)).toEqual([
      'POST /api/assistant/conversations/c-new/generation-requests'
    ])
    expect(wrapper.findAll('button').some(item => item.text() === '查看草稿')).toBe(false)

    await button(wrapper, '刷新状态').trigger('click'); await flushPromises()
    expect(wrapper.get('[data-testid="generation-receipt"]').text()).toContain('READY')
    expect(generationCalls().map(call => `${call.method} ${call.path}`)).toEqual([
      'POST /api/assistant/conversations/c-new/generation-requests',
      'GET /api/assistant/conversations/c-new/generation-requests/g-1'
    ])
    expect(generationCalls().some(call => call.path.endsWith('/draft'))).toBe(false)

    await button(wrapper, '查看草稿').trigger('click'); await flushPromises()
    const draftSection = wrapper.get('[data-testid="generation-draft"]')
    expect(draftSection.text()).toContain('draft-one')
    expect(draftSection.text()).toContain('验证登录')
    expect(draftSection.text()).toContain('assertVisible')
    expect(draftSection.text()).toContain('#welcome')
    expect(generationCalls().some(call => call.path.endsWith('/confirm'))).toBe(false)
    expect(generationCalls().some(call => call.path.endsWith('/compile'))).toBe(false)
    expect(button(wrapper, '确认草稿').attributes('disabled')).toBeDefined()

    await wrapper.get('[data-testid="draft-confirm-checkbox"]').setValue(true)
    expect(button(wrapper, '确认草稿').attributes('disabled')).toBeUndefined()
    await button(wrapper, '确认草稿').trigger('click'); await flushPromises()
    expect(wrapper.get('[data-testid="generation-draft"]').text()).toContain('CONFIRMED')
    const confirmCall = generationCalls().find(call => call.path.endsWith('/confirm'))
    expect(confirmCall?.method).toBe('POST')
    expect(confirmCall?.body).toEqual({ draftId: 'draft-one', revision: 1, specDigest: 'b'.repeat(64) })
    expect(generationCalls().some(call => call.path.endsWith('/compile'))).toBe(false)
    expect(wrapper.find('[data-testid="runner-json-preview"]').exists()).toBe(false)

    await button(wrapper, '生成 Runner JSON').trigger('click'); await flushPromises()
    const compileCall = generationCalls().find(call => call.path.endsWith('/compile'))
    expect(compileCall?.method).toBe('POST')
    expect(compileCall?.body).toEqual({ draftId: 'draft-one', revision: 1, specDigest: 'b'.repeat(64) })
    expect(wrapper.get('[data-testid="runner-json-preview"]').text()).toContain('"mode"')
    expect(wrapper.get('[data-testid="runner-json-preview"]').text()).toContain('sequential')

    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    const blobParts: unknown[] = []
    class CapturingBlob {
      constructor(parts: unknown[]) { blobParts.push(parts) }
    }
    const createObjectURL = vi.fn(() => 'blob:runner')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL })
    vi.stubGlobal('Blob', CapturingBlob)
    const clicked: Array<{ href: string; download: string }> = []
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download })
    })
    try {
      await button(wrapper, '下载 Runner JSON').trigger('click'); await flushPromises()
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(blobParts).toEqual([[compiled.payloadJson]])
      expect(clicked).toHaveLength(1)
      expect(clicked[0]!.download).toBe('runner-case-one.json')
      expect(clicked[0]!.href).toContain('blob:runner')
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:runner')

      // A replay returns the original WAITING_WORKER, not the current READY receipt.
      const accepted = button(wrapper, '已受理')
      expect.soft(accepted.attributes('disabled')).toBeDefined()
      await accepted.trigger('click'); await flushPromises()
      await form.get('form').trigger('submit'); await flushPromises()
      expect.soft(generationCalls().filter(call => call.method === 'POST' && call.path.endsWith('/generation-requests'))).toHaveLength(1)
      expect.soft(wrapper.get('[data-testid="generation-receipt"] span').text()).toBe('READY')
      expect(wrapper.get('[data-testid="generation-draft"]').text()).toContain('CONFIRMED')
      expect(wrapper.get('[data-testid="runner-json-preview"]').text()).toContain('sequential')
      await button(wrapper, '下载 Runner JSON').trigger('click'); await flushPromises()
      expect(blobParts).toEqual([[compiled.payloadJson], [compiled.payloadJson]])
      expect(clicked).toEqual([clicked[0], clicked[0]])
    } finally {
      click.mockRestore()
      if (originalCreate === undefined) delete (URL as unknown as Record<string, unknown>).createObjectURL
      else Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: originalCreate })
      if (originalRevoke === undefined) delete (URL as unknown as Record<string, unknown>).revokeObjectURL
      else Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: originalRevoke })
    }
    expect(calls.some(call => /\/(run|execute|tasks)(\/|$)/.test(call.path))).toBe(false)
  })
})
