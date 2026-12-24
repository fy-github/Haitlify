// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'

const user = { id: 1, username: 'qa', displayName: 'QA', role: 'ADMIN', mustChangePassword: false }
const projects = { items: [{ id: 8, tenantId: 2, name: '业务项目', code: 'WEB' }] }
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const now = '2026-12-03T10:00:00Z'

const boot = async (path: string, width = 1440) => {
  vi.resetModules()
  localStorage.clear(); sessionStorage.clear(); document.body.innerHTML = ''
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  window.history.replaceState({}, '', path)
  let creates = 0; let posts = 0
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const target = String(url)
    if (target.endsWith('/api/auth/me')) return reply(user)
    if (target.includes('/api/auth/login')) return reply(user)
    if (target.includes('/api/auth/logout')) return reply({})
    if (target.endsWith('/api/projects')) return reply(projects)
    if (target.includes('/api/assistant/conversations?')) return reply({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
    if (target.endsWith('/api/assistant/conversations') && init?.method === 'POST') {
      creates++
      const body = JSON.parse(String(init.body))
      return reply({ conversationId: 'c1', projectId: body.projectId, requestId: body.requestId, title: null, createdAt: now, created: true }, 201)
    }
    if (target.includes('/api/assistant/conversations/c1/messages') && init?.method === 'POST') {
      posts++
      return reply({ conversationId: 'c1', messageId: 'm1', turnId: 't1', state: 'SUBMITTED', reconcileRequired: false }, 202)
    }
    if (target.includes('/api/assistant/conversations/c1/messages')) {
      return reply({ conversationId: 'c1', limit: 50, offset: 0, total: 0, messages: [] })
    }
    return reply({})
  })
  vi.stubGlobal('fetch', fetcher)
  const { default: App } = await import('./App.vue')
  const wrapper = mount(App as never, { attachTo: document.body, global: { plugins: [ElementPlus] } })
  return { wrapper, fetcher, counts: () => ({ creates, posts }) }
}

const openPanel = async (wrapper: ReturnType<typeof mount>) => {
  await wrapper.get('.studio-assistant-entry').trigger('click')
  await flushPromises()
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  window.history.replaceState({}, '', '/')
})

describe('App global assistant panel', () => {
  it('docks beside the current business page and retains one conversation across hide/show and navigation', async () => {
    const { wrapper, counts } = await boot('/overview')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    const businessPath = window.location.pathname

    await openPanel(wrapper)
    const panel = wrapper.get('[data-testid="assistant-panel"]')
    expect(window.location.pathname).toBe(businessPath)
    expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true)

    await panel.get('select').setValue('8'); await flushPromises()
    await panel.get('textarea').setValue('检查登录需求')
    await panel.get('form').trigger('submit')
    await flushPromises()
    expect(panel.get('[role="log"]').text()).toContain('检查登录需求')

    await panel.get('[aria-label="收起AI 助手"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="assistant-panel"]').exists()).toBe(false)

    await openPanel(wrapper)
    expect(wrapper.get('[data-testid="assistant-panel"] [role="log"]').text()).toContain('检查登录需求')
    expect(counts().creates).toBe(1)

    const quality = wrapper.findAll('.studio-primary-capsule button').find(item => item.text() === '质量交付')!
    await quality.trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/reports')
    expect(wrapper.find('[data-testid="assistant-panel"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="assistant-panel"] [role="log"]').text()).toContain('检查登录需求')
  })

  it('keeps /assistant a single expanded assistant without a duplicate docked copy', async () => {
    const { wrapper, counts } = await boot('/assistant')
    await vi.waitFor(() => expect(wrapper.find('.assistant-chat').exists()).toBe(true))
    expect(document.querySelectorAll('[data-testid="assistant-panel"]')).toHaveLength(0)

    await wrapper.get('select').setValue('8'); await flushPromises()
    await wrapper.get('textarea').setValue('深链会话')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(counts().creates).toBe(1)

    await wrapper.get('.studio-assistant-entry').trigger('click')
    await flushPromises()
    expect(document.querySelectorAll('[data-testid="assistant-panel"]')).toHaveLength(0)
    expect(wrapper.findAll('[role="log"]')).toHaveLength(1)

    const quality = wrapper.findAll('.studio-primary-capsule button').find(item => item.text() === '质量交付')!
    await quality.trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe('/reports')
    await openPanel(wrapper)
    expect(wrapper.get('[data-testid="assistant-panel"] [role="log"]').text()).toContain('深链会话')
    expect(counts().creates).toBe(1)
  })

  it('renders the assistant as an overlay drawer on narrow viewports without leaving the page', async () => {
    const { wrapper } = await boot('/overview', 600)
    await vi.waitFor(() => expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    const businessPath = window.location.pathname

    await openPanel(wrapper)
    await vi.waitFor(() => expect(document.querySelector('[data-testid="assistant-panel"]')).not.toBeNull())
    expect(window.location.pathname).toBe(businessPath)
    expect(document.querySelector('.studio-app-shell__inspector')).toBeNull()
  })

  it('opens the same panel from the sidebar and the home footer without navigating', async () => {
    const { wrapper } = await boot('/')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="home-open-chain"]').exists()).toBe(true))
    const homePath = window.location.pathname

    await wrapper.get('.studio-sidebar button[aria-label="AI 助手"]').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe(homePath)
    expect(wrapper.find('[data-testid="assistant-panel"]').exists()).toBe(true)

    await wrapper.get('[aria-label="收起AI 助手"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-testid="assistant-panel"]').exists()).toBe(false)

    await wrapper.get('[data-testid="home-open-chain"]').trigger('click')
    await flushPromises()
    expect(window.location.pathname).toBe(homePath)
    expect(wrapper.find('[data-testid="assistant-panel"]').exists()).toBe(true)
  })

  it('clears the conversation and closes the panel on logout', async () => {
    const { wrapper } = await boot('/overview')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    await openPanel(wrapper)
    const panel = wrapper.get('[data-testid="assistant-panel"]')
    await panel.get('select').setValue('8'); await flushPromises()
    await panel.get('textarea').setValue('登出前的问题')
    await panel.get('form').trigger('submit')
    await flushPromises()
    expect(panel.get('[role="log"]').text()).toContain('登出前的问题')

    wrapper.findComponent({ name: 'GlobalTopbar' }).vm.$emit('logout')
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.find('[name="username"]').exists()).toBe(true))
    expect(document.querySelector('[data-testid="assistant-panel"]')).toBeNull()

    await wrapper.get('[name="username"]').setValue('qa')
    await wrapper.get('[name="password"]').setValue('test-password')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    await openPanel(wrapper)
    const reopened = wrapper.get('[data-testid="assistant-panel"]')
    expect(reopened.get('[role="log"]').text()).not.toContain('登出前的问题')
    expect(reopened.text()).toContain('想从哪里开始？')
  })
})
