// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import WorkspaceNotifications from './WorkspaceNotifications.vue'
import type { NotificationSource } from '../../domain/workspaceNotifications'

function fixture() {
  const projects = ['甲', '乙'].map((name, i) => ({ name, id: i + 1, code: name }))
  const source: NotificationSource = {
    snapshot: projects, projects: vi.fn(async () => projects), navigate: vi.fn(), status: 'ready', defectsBlocked: false,
    notices: visible => visible.map(({ name }) => ({
      key: name, id: name, project: name, timestamp: Date.now(), kind: 'bug', title: name + '缺陷',
      summary: '待导出', pending: true, facts: [], rows: [], target: { navKey: 'defects', defectId: name }
    }))
  }
  return { source, wrapper: mount(WorkspaceNotifications, { props: { open: false, source } }) }
}
describe('notification interactions', () => {
  it('scopes read-all and undo to the selected project and keeps read items pending', async () => {
    const { wrapper, source } = fixture()
    await wrapper.setProps({ open: true })
    await flushPromises()
    await wrapper.get('.filter').trigger('click')
    await wrapper.findAll('.menu button')[1].trigger('click')
    await wrapper.get('.quiet').trigger('click')
    expect(wrapper.findAll('.dot')).toHaveLength(0)
    expect(wrapper.emitted('unread')?.slice(-1)).toEqual([[true]])
    await wrapper.get('.toast button').trigger('click')
    expect(wrapper.findAll('.dot')).toHaveLength(1)
    await wrapper.get('.open').trigger('click')
    expect(source.navigate).not.toHaveBeenCalled()
    await wrapper.get('.back').trigger('click')
    await wrapper.findAll('nav button')[2].trigger('click')
    expect(wrapper.findAll('.open')).toHaveLength(1)
    expect(wrapper.findAll('.dot')).toHaveLength(0)
    await wrapper.get('.open').trigger('click')
    await wrapper.get('.primary').trigger('click')
    expect(source.navigate).toHaveBeenCalledWith({ navKey: 'defects', defectId: '甲' })
    wrapper.unmount()
  })
  it('does not restore old results on a late response after access fails', async () => {
    const { wrapper, source } = fixture()
    let resolve!: (projects: NotificationSource['snapshot']) => void
    vi.mocked(source.projects).mockImplementationOnce(() => new Promise(done => { resolve = done }))
      .mockRejectedValueOnce(new Error('denied'))
    await wrapper.setProps({ open: true })
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    resolve(source.snapshot)
    await flushPromises()
    expect(wrapper.text()).toContain('无法读取项目')
    expect(wrapper.find('.open').exists()).toBe(false)
    await wrapper.get('.empty button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.open')).toHaveLength(2)
    wrapper.unmount()
  })
})
