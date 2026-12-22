// @vitest-environment jsdom
// View-level integration test: mounts the real DefectsView with ElementPlus and verifies
// seeded draft defects flow from localStorage into the view's draft count.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { saveDefectDrafts } from '../../domain/defectRepository'

enableAutoUnmount(afterEach)

const loadView = async () => {
  vi.resetModules()
  const { default: DefectsView } = await import('./DefectsView.vue')
  return DefectsView as unknown as { new (): unknown }
}

const mountView = (Component: { new (): unknown }) =>
  mount(Component as never, { attachTo: document.body, global: { plugins: [ElementPlus] } })

const makeDraft = (defectId: string) => ({
  defectId,
  sourceReportCaseId: 'c-1',
  sourceCaseId: 'API-0001',
  projectName: 'Haitlify API',
  issueType: '缺陷',
  summary: '登录接口偶发超时',
  priority: 'P1',
  assignee: 'lify',
  description: 'desc',
  blocksIssueKey: '',
  faultCategory: '性能',
  status: 'pending_jira_export' as const,
  jiraIssueKey: '',
  jiraExportMode: 'csv' as const,
  createdAt: '2026-08-01T00:00:00Z',
  updatedAt: '2026-08-01T00:00:00Z',
  jiraFieldValues: {}
})

describe('DefectsView integration', () => {
  it('mounts with an empty defect list and shows the defects header', async () => {
    localStorage.clear()
    const wrapper = mountView(await loadView())
    expect(wrapper.find('h1').text()).toContain('缺陷')
  })

  it('keeps assignee matches and the batch operation scope consistent', async () => {
    localStorage.clear()
    saveDefectDrafts(localStorage, [makeDraft('def-1'), { ...makeDraft('def-2'), assignee: 'test-owner' }])
    const wrapper = mountView(await loadView())
    await wrapper.get('input[aria-label="搜索缺陷"]').setValue('test-owner')
    expect(wrapper.findAll('.d-table .q-row')).toHaveLength(1)
    await wrapper.get('[data-action="toggle-scope"]').trigger('click')
    expect(wrapper.get('[data-action="delete-scope"]').text()).toContain('筛选 1 条')
    await wrapper.get('tbody input[type="checkbox"]').setValue(true)
    expect(wrapper.get('[data-action="delete-scope"]').text()).toContain('已选 1 条')
    await wrapper.get('[data-action="clear-selection"]').trigger('click')
    expect(wrapper.get('[data-action="delete-scope"]').isVisible()).toBe(false)
  })

  it('renders the seeded draft defect count', async () => {
    localStorage.clear()
    saveDefectDrafts(localStorage, [makeDraft('def-1')])
    const wrapper = mountView(await loadView())
    // 设计稿改为「缺陷列表 + 来源视图切换」，草稿数量体现在「缺陷草稿 N」页签上
    expect(wrapper.text()).toContain('缺陷草稿 1')
    expect(wrapper.get('[data-action="export-json-scope"]').isVisible()).toBe(false)
    await wrapper.get('[data-action="toggle-scope"]').trigger('click')
    expect(wrapper.get('[data-action="export-json-scope"]').isVisible()).toBe(true)
    expect(wrapper.get('[data-action="export-json-scope"]').text()).toContain('JSON · 筛选 1 条')
    expect(wrapper.find('[data-action="import-defect-json"]').exists()).toBe(true)
  })
})
