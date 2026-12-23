// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import type { AutomationConversionDialogModel } from '../../ui/automationConversionModel'
import type { ConversionRow } from '../../domain/automationConversion'
import AutomationConversionDialog from './AutomationConversionDialog.vue'

const rows: ConversionRow[] = ['a', 'b', 'c', 'd'].map((id, index) => ({
  id, code: 'WEB-' + id, name: '用例 ' + id, row: { project: index === 3 ? '乙' : '甲', module: index === 1 ? '权限' : '消息' },
  priority: 'P1', type: '功能测试', method: '', location: '消息列表',
  status: index === 2 ? 'blocked' : index === 1 ? 'update' : 'insert',
  differences: [], problems: index === 2 ? ['步骤未确认'] : []
}))
function render(canEdit = true) {
  const confirm = vi.fn()
  const model = reactive<AutomationConversionDialogModel>({
    automationGenerateVisible: true, canEdit, confirmGenerateAutomationFromLibrary: confirm,
    conversionPlan: { kind: 'web_automation', rows, checked: ['a', 'b', 'c'], filtered: rows.map(r => r.id), single: false }
  })
  const wrapper = mount(AutomationConversionDialog, { props: { model }, global: { stubs: { teleport: true } } })
  return { wrapper, confirm, model }
}
afterEach(() => { document.body.innerHTML = '' })
describe('automation conversion review', () => {
  it('uses checked scope initially and scopes the project, module and counts to the active source', async () => {
    const { wrapper } = render()
    await flushPromises()
    expect(wrapper.findAll('.item')).toHaveLength(3)
    expect(wrapper.get('#convert-project').text()).toContain('3 条')
    expect(wrapper.get('#convert-module').text()).toContain('3 条')
    await wrapper.get('#convert-scope').trigger('click')
    await wrapper.findAll('.options button')[1].trigger('click')
    expect(wrapper.findAll('.item')).toHaveLength(4)
    await wrapper.get('#convert-project').trigger('click')
    await wrapper.findAll('.options button')[1].trigger('click')
    await wrapper.get('#convert-module').trigger('click')
    await wrapper.findAll('.options button')[2].trigger('click')
    expect(wrapper.findAll('.item').map(r => r.text())).toEqual([expect.stringContaining('WEB-b')])
    expect(wrapper.get('.bar .primary').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
  it('requires opt-in for updates, blocks invalid rows and commits exactly the reviewed items', async () => {
    const { wrapper, confirm } = render()
    const boxes = wrapper.findAll<HTMLInputElement>('.tr:not(.head) input')
    expect(boxes.map(b => b.element.checked)).toEqual([true, false, false])
    expect(boxes[2].element.disabled).toBe(true)
    await wrapper.findAll('.item')[1].trigger('click')
    await wrapper.get('.bar .primary').trigger('click')
    await wrapper.get('.find input').setValue('WEB-b')
    expect(wrapper.get('.bar').text()).toContain('1 条未显示')
    await wrapper.get('.bar .primary').trigger('click')
    expect(wrapper.findAll('.check .line')).toHaveLength(2)
    expect(confirm).not.toHaveBeenCalled()
    await wrapper.get('.bar .primary').trigger('click')
    expect(confirm).toHaveBeenCalledWith(['a', 'b'])
    wrapper.unmount()
  })
  it('does not submit in read-only mode', async () => {
    const { wrapper, confirm } = render(false)
    expect(wrapper.get('.bar .primary').attributes('disabled')).toBeDefined()
    await wrapper.get('.bar .primary').trigger('click')
    expect(confirm).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})
