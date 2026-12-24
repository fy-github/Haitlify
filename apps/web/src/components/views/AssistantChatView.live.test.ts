// @vitest-environment jsdom
import { nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AssistantChatView from './AssistantChatView.vue'
import type { AuthUser } from '../../domain/authRepository'
import { createAssistantWorkspace } from '../../ui/useAssistantWorkspace'

const user: AuthUser = { id: 7, username: 'alice', displayName: 'Alice', role: 'EDITOR', mustChangePassword: false }
const now = '2026-12-03T10:00:00Z'
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const projects = { items: [{ id: 8, tenantId: 2, name: '业务项目', code: 'WEB' }] }
const mounted: ReturnType<typeof mount>[] = []
const button = (wrapper: ReturnType<typeof mount>, label: string) => wrapper.findAll('button').find(item => item.text() === label)!

const mountWithLiveChat = async (fetchImpl: ReturnType<typeof vi.fn>) => {
  vi.stubGlobal('fetch', fetchImpl)
  const workspace = createAssistantWorkspace({ getUser: () => user, fetchImpl: fetchImpl as never })
  const chat = workspace.chat
  const wrapper = mount(AssistantChatView, { props: { user, workspace }, attachTo: document.body })
  mounted.push(wrapper)
  await flushPromises()
  return { wrapper, workspace, chat }
}

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('AssistantChatView live stream and layout', () => {
  it('renders provided streaming text, then replaces it with the final message', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) {
        return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      }
      throw new Error(`unexpected request: ${url}`)
    })
    const { wrapper, workspace, chat } = await mountWithLiveChat(fetchImpl)
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()

    chat.following.value = true
    chat.streamingText.value = '流式增量一'
    await nextTick(); await flushPromises()
    expect(wrapper.get('[data-testid="streaming-message"]').text()).toContain('流式增量一')
    expect(wrapper.get('[data-testid="conversation-status"]').text()).toContain('接收')

    chat.streamingText.value = '流式增量一，继续输出'
    await nextTick(); await flushPromises()
    expect(wrapper.get('[data-testid="streaming-message"]').text()).toContain('流式增量一，继续输出')

    chat.following.value = false
    chat.streamingText.value = ''
    workspace.chat.messages.value = [{
      messageId: 'a-final', role: 'ASSISTANT', state: 'COMPLETED', text: '最终回复正文', turnId: 't1', requestId: null, createdAt: now
    }]
    await nextTick(); await flushPromises()
    expect(wrapper.find('[data-testid="streaming-message"]').exists()).toBe(false)
    expect(wrapper.get('[role="log"]').text()).toContain('最终回复正文')
  })

  it('keeps a new streaming preview visible even when it repeats the previous assistant text', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) {
        return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      }
      throw new Error(`unexpected request: ${url}`)
    })
    const { wrapper, workspace, chat } = await mountWithLiveChat(fetchImpl)
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    workspace.chat.messages.value = [{
      messageId: 'a-final', role: 'ASSISTANT', state: 'COMPLETED', text: '相同回复文本', turnId: 't1', requestId: null, createdAt: now
    }]
    chat.following.value = true
    chat.streamingText.value = '相同回复文本'
    await nextTick(); await flushPromises()
    expect(wrapper.get('[data-testid="streaming-message"]').text()).toContain('相同回复文本')
  })

  it('keeps manual refresh available without claiming refresh is required after SUBMITTED', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) {
        return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      }
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        if ('projectId' in body) {
          return response({ conversationId: 'c1', projectId: 8, requestId: body.requestId, createdAt: now, created: true }, 201)
        }
        return response({ conversationId: 'c1', messageId: 'm1', turnId: 't1', state: 'SUBMITTED', reconcileRequired: false }, 202)
      }
      throw new Error(`unexpected request: ${url}`)
    })
    const { wrapper } = await mountWithLiveChat(fetchImpl)
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('textarea').setValue('继续分析'); await wrapper.get('form').trigger('submit'); await flushPromises()

    const status = wrapper.get('[data-testid="conversation-status"]').text()
    expect(status).toContain('已提交')
    expect(status).not.toContain('请刷新')
    expect(status).not.toContain('必须刷新')
    expect(button(wrapper, '刷新消息').exists()).toBe(true)
  })

  it('does not duplicate the history user turn when pendingText mirrors it', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) {
        return response({
          projectId: 8, limit: 50, offset: 0, total: 1,
          conversations: [{ conversationId: 'c-history', projectId: 8, title: '未完成需求', createdAt: now, updatedAt: now }]
        })
      }
      if (url.includes('/api/assistant/conversations/c-history/messages')) {
        return response({
          conversationId: 'c-history', limit: 50, offset: 0, total: 1,
          messages: [{ messageId: 'm-history', role: 'USER', state: 'SUBMITTED', text: '原始未决请求', turnId: 't-history', requestId: 'history-request', createdAt: now }]
        })
      }
      throw new Error(`unexpected request: ${url}`)
    })
    const { wrapper } = await mountWithLiveChat(fetchImpl)
    await wrapper.get('#assistant-project').setValue('8'); await flushPromises()
    await wrapper.get('[data-testid="conversation-picker"] button[value="c-history"]').trigger('click'); await flushPromises()

    const logText = wrapper.get('[role="log"]').text()
    expect(logText.split('原始未决请求').length - 1).toBe(1)
  })

  it('auto-scrolls streaming output but yields when the user scrolls up', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('/api/projects')) return response(projects)
      if (url.includes('/api/assistant/conversations?')) {
        return response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] })
      }
      throw new Error(`unexpected request: ${url}`)
    })
    const { wrapper, chat } = await mountWithLiveChat(fetchImpl)
    const log = wrapper.get('[role="log"]').element as HTMLElement
    let scrollHeight = 1200
    Object.defineProperty(log, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    Object.defineProperty(log, 'clientHeight', { configurable: true, value: 300 })

    chat.streamingText.value = '第一段流式文字'
    await nextTick(); await flushPromises()
    expect(log.scrollTop).toBe(1200)

    log.scrollTop = 200
    await wrapper.get('[role="log"]').trigger('scroll')
    scrollHeight = 1800
    chat.streamingText.value = '第一段流式文字，继续输出更多内容'
    await nextTick(); await flushPromises()
    expect(log.scrollTop).toBe(200)

    const jump = wrapper.get('[data-testid="jump-latest"]')
    await jump.trigger('click'); await nextTick(); await flushPromises()
    expect(log.scrollTop).toBe(1800)
    expect(wrapper.find('[data-testid="jump-latest"]').exists()).toBe(false)
  })
})
