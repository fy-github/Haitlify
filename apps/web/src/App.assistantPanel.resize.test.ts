// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ElementPlus from 'element-plus'

const user = { id: 1, username: 'qa', displayName: 'QA', role: 'ADMIN', mustChangePassword: false }
const projects = { items: [{ id: 8, tenantId: 2, name: '业务项目', code: 'WEB' }] }
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const now = '2026-12-03T10:00:00Z'
const WIDTH_KEY = 'ai-test-platform.assistant-panel-width'

const boot = async (path: string, width = 1440, preserveStorage = false) => {
  vi.resetModules()
  if (!preserveStorage) localStorage.clear()
  sessionStorage.clear(); document.body.innerHTML = ''
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  window.history.replaceState({}, '', path)
  const fetcher = vi.fn(async (url: string) => {
    const target = String(url)
    if (target.endsWith('/api/auth/me')) return reply(user)
    if (target.includes('/api/auth/login')) return reply(user)
    if (target.includes('/api/auth/logout')) return reply({})
    if (target.endsWith('/api/projects')) return reply(projects)
    if (target.includes('/api/assistant/conversations?')) return reply({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
    return reply({})
  })
  vi.stubGlobal('fetch', fetcher)
  const { default: App } = await import('./App.vue')
  const wrapper = mount(App as never, { attachTo: document.body, global: { plugins: [ElementPlus] } })
  return { wrapper }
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

describe('App assistant panel width preferences', () => {
  it('resizes with the keyboard, persists the width and restores it after remount', async () => {
    const { wrapper } = await boot('/overview', 1440)
    await vi.waitFor(() => expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    await openPanel(wrapper)
    const shell = wrapper.get('.studio-app-shell')
    expect(shell.attributes('style')).toContain('--assistant-panel-width: 400px')

    const separator = wrapper.get('[role="separator"]')
    await separator.trigger('keydown', { key: 'ArrowLeft', shiftKey: true })
    await flushPromises()
    expect(shell.attributes('style')).toContain('--assistant-panel-width: 448px')
    expect(localStorage.getItem(WIDTH_KEY)).toBe('448')
    wrapper.unmount()

    const remounted = await boot('/overview', 1440, true)
    await vi.waitFor(() => expect(remounted.wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    await openPanel(remounted.wrapper)
    expect(remounted.wrapper.get('.studio-app-shell').attributes('style')).toContain('--assistant-panel-width: 448px')
    remounted.wrapper.unmount()
  })

  it('opens full width on narrow viewports without exposing docked resize controls', async () => {
    const { wrapper } = await boot('/overview', 600)
    await vi.waitFor(() => expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    await openPanel(wrapper)
    const drawer = document.querySelector('.studio-assistant-drawer') as HTMLElement | null
    expect(drawer, 'assistant drawer should render on narrow viewports').not.toBeNull()
    expect(drawer?.getAttribute('style') ?? '').toContain('width: 100%')
    expect(document.querySelector('[data-testid="assistant-panel"] [role="separator"]')).toBeNull()
    wrapper.unmount()
  })

  it('resizes the compact overlay drawer and preserves the stored preference across narrow viewports', async () => {
    const { wrapper } = await boot('/overview', 1024)
    await vi.waitFor(() => expect(wrapper.find('[data-testid="overview-availability-checked"]').exists()).toBe(true))
    await openPanel(wrapper)
    const drawer = () => document.querySelector('.studio-assistant-drawer') as HTMLElement | null
    expect(drawer()?.getAttribute('style') ?? '').toContain('width: 400px')
    const separator = document.querySelector('[data-testid="assistant-panel"] [role="separator"]') as HTMLElement | null
    expect(separator).not.toBeNull()

    separator!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }))
    await flushPromises()
    expect(localStorage.getItem(WIDTH_KEY)).toBe('448')
    expect(drawer()?.getAttribute('style') ?? '').toContain('width: 448px')

    Object.defineProperty(window, 'innerWidth', { value: 600, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(drawer()?.getAttribute('style') ?? '').toContain('width: 100%')
    expect(document.querySelector('[data-testid="assistant-panel"] [role="separator"]')).toBeNull()
    expect(localStorage.getItem(WIDTH_KEY)).toBe('448')

    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true })
    window.dispatchEvent(new Event('resize'))
    await flushPromises()
    expect(wrapper.get('.studio-app-shell').attributes('style')).toContain('--assistant-panel-width: 448px')
    expect(localStorage.getItem(WIDTH_KEY)).toBe('448')
    wrapper.unmount()
  })
})
