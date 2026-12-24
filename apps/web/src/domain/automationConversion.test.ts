// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { createConversionReview } from './automationConversion'
import { CASE_LIBRARY_STORAGE_KEY, WEB_AUTOMATION_CASE_LIBRARY_STORAGE_KEY, listSavedCases, listSavedWebAutomationCases } from './caseRepository'
import { AUTOMATION_LIBRARY_STORAGE_KEY, saveAutomationCases } from './automationRepository'
import { generateAutomationCasesFromInterfaceCases } from './apiAutomation'
import { generateWebAutomationCasesFromSavedCases } from './webAutomation'
import { saveWebAutomationRunCases } from './webAutomationRepository'

const row = {
  caseId: 'C1', title: '查询', project: '甲', module: '信息', priority: 'P1', caseType: '功能',
  tags: '信息,功能', remark: '', sourceFile: 'manual.yaml', viewport: '1440x900'
}
const item = { libraryId: 'source', savedAt: '2026-12-01', row,
  metadata: { path: '/list', method: 'GET', expectedStatus: 200, assertions: ['ok'], headers: { Authorization: 'sample-value' } } }
const web = { ...item, row: { ...row, pageName: '列表', startUrl: '/home', title: '查询' },
  metadata: {
    sourceFile: 'manual.yaml', sourceDocumentType: 'yaml', pageName: '列表', startUrl: '/home', browser: 'chromium', viewport: '1440x900',
    steps: [{ id: 'step-1', name: '点击查询', action: 'click', targetType: 'locator', target: '#test' }],
    locators: [{ id: 'locator-1', name: '查询按钮', locatorType: 'css', value: '#test', confirmed: true }],
    assertions: [], variables: {}, runOrder: 1
  } }

describe('automation conversion snapshot', () => {
  beforeEach(() => localStorage.clear())
  it('uses repository identity, shows changed assertions and keeps headers out of the preview', () => {
    localStorage.setItem(CASE_LIBRARY_STORAGE_KEY, JSON.stringify([item]))
    const cases = listSavedCases(localStorage)
    const [draft] = generateAutomationCasesFromInterfaceCases(cases)
    saveAutomationCases(localStorage, [{ ...draft, assertions: ['previous'], headers: {} }])
    const review = createConversionReview(localStorage, 'interface', cases, cases)
    expect(review.plan.rows).toHaveLength(1)
    expect(review.plan.rows[0].status).toBe('update')
    expect(review.plan.rows[0].differences).toContainEqual({ label: '断言规则', before: 'previous', after: 'ok' })
    expect(JSON.stringify(review.plan)).not.toContain('sample-value')
    expect(review.resolve(['source'])).toEqual(cases)
    expect(() => review.resolve(['source', 'source'])).toThrow()
    expect(() => review.resolve(['unknown'])).toThrow()
  })
  it('refuses a stale insert when another tab saves the same target', () => {
    localStorage.setItem(CASE_LIBRARY_STORAGE_KEY, JSON.stringify([item]))
    const cases = listSavedCases(localStorage)
    const review = createConversionReview(localStorage, 'interface', cases, [])
    expect(review.plan.rows[0].status).toBe('insert')
    saveAutomationCases(localStorage, generateAutomationCasesFromInterfaceCases(cases))
    expect(() => review.resolve(['source'])).toThrow('已变化')
  })
  it('rejects changed sources, duplicate destinations and an unreadable automation library', () => {
    localStorage.setItem(CASE_LIBRARY_STORAGE_KEY, JSON.stringify([item]))
    const cases = listSavedCases(localStorage)
    const review = createConversionReview(localStorage, 'interface', cases, [])
    localStorage.setItem(CASE_LIBRARY_STORAGE_KEY, '[]')
    expect(() => review.resolve(['source'])).toThrow('已变化')
    const duplicate = createConversionReview(localStorage, 'interface', [...cases, { ...cases[0], libraryId: 'other' }], [])
    expect(duplicate.plan.rows.map(r => r.status)).toEqual(['blocked', 'blocked'])
    localStorage.setItem(AUTOMATION_LIBRARY_STORAGE_KEY, '[{}]')
    expect(() => createConversionReview(localStorage, 'interface', cases, [])).toThrow('无法完整读取')
  })
  it('separates Web updates, manual steps and unconfirmed locators', () => {
    localStorage.setItem(WEB_AUTOMATION_CASE_LIBRARY_STORAGE_KEY, JSON.stringify([
      web, { ...web, libraryId: 'manual', row: { ...web.row, caseId: 'C2' },
        metadata: { steps: [{ action: 'manual' }], locators: [] } },
      { ...web, libraryId: 'locator', row: { ...web.row, caseId: 'C3' },
        metadata: { steps: [], locators: [{ confirmed: false }] } }
    ]))
    const cases = listSavedWebAutomationCases(localStorage)
    saveWebAutomationRunCases(localStorage, generateWebAutomationCasesFromSavedCases([cases[0]]))
    const review = createConversionReview(localStorage, 'web_automation', cases, [])
    expect(review.plan.rows.map(r => r.status)).toEqual(['update', 'blocked', 'blocked'])
    expect(review.plan.rows[1].problems.join()).toContain('manual')
    expect(review.plan.rows[2].problems.join()).toContain('定位')
    expect(() => review.resolve(['manual', 'source'])).toThrow()
    expect(review.resolve(['source'])).toEqual([cases[0]])
  })
})
