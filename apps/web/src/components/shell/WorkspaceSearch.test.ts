// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import WorkspaceSearch from './WorkspaceSearch.vue'
import type { SearchSource } from '../../domain/workspaceSearch'

function fixture() {
  const projects = [{ id: 1, name: '业务项目', code: 'PRJ' }]
  const source: SearchSource = {
    status: 'ready', defectsBlocked: false,
    projects: vi.fn(async () => projects),
    records: visible => visible.flatMap(project => ['报告一', '报告二'].map((title, i) => ({
      id: 'RPT-' + i, key: project.code + i, kind: 'report' as const, context: '模块', facts: [],
      project: project.name, title, index: title, target: { navKey: 'reports' as const, reportId: 'RPT-' + i }
    }))),
    navigate: vi.fn()
  }
  const wrapper = mount(WorkspaceSearch, { props: { open: false, value: '报告', source, placeholder: '搜索' } })
  return { wrapper, source }
}

describe('workspace search dialog', () => {
  it('restores keyboard selection after preview and discards inaccessible recent results', async () => {
    const { wrapper, source } = fixture()
    await wrapper.setProps({ open: true })
    await flushPromises()
    const input = wrapper.get('input')
    await input.trigger('keydown', { key: 'ArrowDown' })
    await input.trigger('keydown', { key: 'Enter', isComposing: true })
    expect(wrapper.find('.detail').exists()).toBe(false)
    await input.trigger('keydown', { key: 'Enter' })
    expect(wrapper.get('.detail h2').text()).toBe('报告二')
    await wrapper.get('.back').trigger('click')
    expect(wrapper.get('[aria-selected=true]').text()).toContain('报告二')
    await wrapper.setProps({ value: '' })
    expect(wrapper.findAll('.item')).toHaveLength(1)
    await wrapper.setProps({ open: false })
    vi.mocked(source.projects).mockResolvedValueOnce([])
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('报告二')
    expect(wrapper.findAll('.item')).toHaveLength(0)
    expect(source.navigate).not.toHaveBeenCalled()
  })
  it('does not let a stale project response replace a newer denied result', async () => {
    const { wrapper, source } = fixture()
    let finish!: (value: Awaited<ReturnType<SearchSource['projects']>>) => void
    vi.mocked(source.projects).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockRejectedValueOnce(new Error('denied'))
    await wrapper.setProps({ open: true })
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    finish([{ id: 2, name: '旧项目', code: 'OLD' }])
    await flushPromises()
    expect(wrapper.text()).toContain('无法读取项目')
    expect(wrapper.findAll('.item')).toHaveLength(0)
    await wrapper.get('.empty button').trigger('click')
    await flushPromises()
    await wrapper.get('.item').trigger('click')
    await wrapper.get('.go').trigger('click')
    expect(source.navigate).toHaveBeenCalledWith({ navKey: 'reports', reportId: 'RPT-0' })
  })
})
