// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import HelpDrawer from './HelpDrawer.vue'
import { topics, recommendations, matchTopic } from './helpTopics'

function fixture() {
  document.body.innerHTML = '<div class="studio-app-shell__canvas"><main class="workspace"><div class="report-detail-page"><button data-help="filter">异常</button></div></main></div><div id="help-dock"></div>'
  const wrapper = mount(HelpDrawer, { props: { nav: 'reports', compact: false, modelValue: false }, attachTo: document.body })
  const get = (selector: string) => document.querySelector<HTMLElement>(selector)!
  return { wrapper, get }
}
afterEach(() => { document.body.innerHTML = '' })

describe('contextual help', () => {
  it('resolves every page recommendation and searches both steps and notes', () => {
    const ids = topics.map(t => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of Object.values(recommendations).flat()) expect(ids).toContain(id)
    const topic = topics.find(t => t.id === 'assistant')!
    expect(matchTopic(topic, 'runner')).toContain('Runner')
    expect(matchTopic(topic, '结果未知')).toContain('结果未知')
  })

  it('only locates a control on request, clears highlights on use and never invokes that control', async () => {
    const { wrapper, get } = fixture()
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    get('[data-topic=abnormal]').click()
    await flushPromises()
    const target = get('[data-help=filter]')
    const click = vi.fn()
    target.addEventListener('click', click)
    vi.spyOn(target, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
    get('.locate').click()
    expect(target.classList.contains('help-target')).toBe(true)
    expect(click).not.toHaveBeenCalled()
    target.click()
    expect(target.classList.contains('help-target')).toBe(false)
    get('.locate').click()
    await wrapper.setProps({ modelValue: false })
    expect(target.classList.contains('help-target')).toBe(false)
    wrapper.unmount()
  })

  it('keeps recent documents in this session and changes recommendations when navigating', async () => {
    const { wrapper, get } = fixture()
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    get('[data-topic=abnormal]').click()
    await flushPromises()
    await wrapper.setProps({ nav: 'environments' })
    await flushPromises()
    expect(get('.topic').dataset.topic).toBe('environment')
    get('.tabs button:last-child').click()
    await flushPromises()
    expect(get('.topic').dataset.topic).toBe('abnormal')
    get('.muted').click()
    await flushPromises()
    expect(get('.empty').textContent).toContain('还没有查看记录')
    wrapper.unmount()
  })
})
