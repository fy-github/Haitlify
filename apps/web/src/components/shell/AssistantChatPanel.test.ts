// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AssistantChatPanel from './AssistantChatPanel.vue'
import type { AuthUser } from '../../domain/authRepository'
import { createAssistantWorkspace } from '../../ui/useAssistantWorkspace'

const user: AuthUser = { id: 7, username: 'alice', displayName: 'Alice', role: 'EDITOR', mustChangePassword: false }
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const projects = { items: [{ id: 8, tenantId: 2, name: '业务项目', code: 'WEB' }] }
const mounted: ReturnType<typeof mount>[] = []

const mountPanel = async (props: Record<string, unknown> = {}) => {
  const fetchImpl = vi.fn(async (url: string) => {
    if (url.includes('/api/projects')) return response(projects)
    if (url.includes('/api/assistant/conversations?')) {
      return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
    }
    throw new Error(`unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchImpl)
  const workspace = createAssistantWorkspace({ getUser: () => user, fetchImpl: fetchImpl as never })
  const wrapper = mount(AssistantChatPanel as never, {
    props: { user, workspace, width: 400, minWidth: 320, maxWidth: 560, resizable: true, ...props } as never,
    attachTo: document.body
  }) as ReturnType<typeof mount>
  mounted.push(wrapper)
  await flushPromises()
  return wrapper
}

const pointer = (type: string, clientX: number) => {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clientX', { value: clientX })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  return event
}

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  vi.unstubAllGlobals()
})

describe('AssistantChatPanel resize affordance', () => {
  it('exposes an accessible left-edge separator with current width bounds', async () => {
    const wrapper = await mountPanel()
    const separator = wrapper.get('[role="separator"]')
    expect(separator.attributes('aria-orientation')).toBe('vertical')
    expect(separator.attributes('aria-label')).toContain('宽度')
    expect(separator.attributes('aria-valuemin')).toBe('320')
    expect(separator.attributes('aria-valuemax')).toBe('560')
    expect(separator.attributes('aria-valuenow')).toBe('400')
    expect(separator.attributes('tabindex')).toBe('0')
    const grip = separator.get('.assistant-panel__grip')
    expect(grip.attributes('aria-hidden')).toBe('true')
  })

  it('resizes from the keyboard with arrows, shift steps and bounds', async () => {
    const wrapper = await mountPanel()
    const separator = wrapper.get('[role="separator"]')
    const lastWidth = () => {
      const emitted = wrapper.emitted('update:width') as unknown[][] | undefined
      return emitted ? emitted[emitted.length - 1] : undefined
    }
    await separator.trigger('keydown', { key: 'ArrowLeft' })
    expect(lastWidth()).toEqual([416])
    await separator.trigger('keydown', { key: 'ArrowRight' })
    expect(lastWidth()).toEqual([384])
    await separator.trigger('keydown', { key: 'ArrowLeft', shiftKey: true })
    expect(lastWidth()).toEqual([448])
    await separator.trigger('keydown', { key: 'Home' })
    expect(lastWidth()).toEqual([320])
    await separator.trigger('keydown', { key: 'End' })
    expect(lastWidth()).toEqual([560])
  })

  it('drags the left edge and clamps to the allowed range', async () => {
    const wrapper = await mountPanel()
    const separator = wrapper.get('[role="separator"]').element
    const lastWidth = () => {
      const emitted = wrapper.emitted('update:width') as unknown[][] | undefined
      return emitted ? emitted[emitted.length - 1] : undefined
    }
    separator.dispatchEvent(pointer('pointerdown', 500))
    window.dispatchEvent(pointer('pointermove', 450))
    expect(lastWidth()).toEqual([450])
    window.dispatchEvent(pointer('pointermove', 100))
    expect(lastWidth()).toEqual([560])
    window.dispatchEvent(pointer('pointermove', 900))
    expect(lastWidth()).toEqual([320])
    window.dispatchEvent(pointer('pointerup', 900))
    const before = wrapper.emitted('update:width')?.length
    window.dispatchEvent(pointer('pointermove', 400))
    expect(wrapper.emitted('update:width')?.length).toBe(before)
  })

  it('hides resize controls when the panel is a non-resizable overlay', async () => {
    const wrapper = await mountPanel({ resizable: false })
    expect(wrapper.find('[role="separator"]').exists()).toBe(false)
  })

  it('renders a single header without repeating the close-behaviour note', async () => {
    const wrapper = await mountPanel()
    expect(wrapper.findAll('[aria-label="收起AI 助手"]')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('收起面板只会隐藏界面')
  })
})
