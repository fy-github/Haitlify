// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCaseBackup, formats, openCaseBackup, planCaseRestore, readCaseBackup, type LibraryKind } from './caseLibraryBackup'
import { PROJECT_DATA_KIND } from './projectDataRepository'

const date = '2026-04-10T12:00:00Z'
function record(id: string, web = false) {
  const row = { caseId: id, project: 'P', module: 'M', title: id, caseType: '功能', tags: '', remark: '', sourceFile: 'demo',
    steps: '', assertions: '', priority: 'P1', executionResult: '未执行', executor: '', executedAt: '', defectId: '', precondition: '' }
  const metadata = { sourceFile: 'demo', runOrder: 1, assertions: [] }
  return {
    id, libraryId: 'library-' + id, savedAt: date,
    row: web ? { ...row, pageName: '首页', startUrl: '/start', browser: 'chromium', viewport: '1440x900',
      locators: '', waitStrategy: 'load', screenshotStrategy: 'on_failure', environmentId: 'env1' }
      : { ...row, interfaceName: '列表', method: 'GET', path: '/api', headers: '{}', queryParams: '{}', pathParams: '{}', body: '' },
    metadata: web ? { ...metadata, pageName: '首页', startUrl: '/start', browser: 'chromium', viewport: '1440x900',
      steps: [{ id: 's1', action: 'click', target: 'button', targetType: 'locator', name: '提交' }],
      locators: [{ id: 'l1', name: '提交', locatorType: 'css', value: 'button', confirmed: true }],
      variables: {}, artifactEvidenceIds: ['evidence'] }
      : { ...metadata, sourceOperationId: 'list', method: 'GET', path: '/api', expectedStatus: 200, headers: {}, queryParams: {},
        pathParams: {}, variableExtractions: ['id'], dependsOnCaseIds: ['C1'], expectedBodyRules: [] }
  }
}
const wrap = (kind: LibraryKind, rows: unknown[]) => ({
  kind: formats[kind].kind, version: 1, exportedAt: date, [formats[kind].field]: rows
})
function fixture(kind: LibraryKind) {
  const key = formats[kind].storageKey
  const records = ['A','B'].map(id => record(id, kind === 'web_automation'))
  localStorage.setItem(key, JSON.stringify(records))
  const access = { storage: localStorage, current: vi.fn(() => true), writable: vi.fn(() => true), download: vi.fn(), refresh: vi.fn() }
  return { access, records, key, session: openCaseBackup(kind, access) }
}
describe('independent case library backups', () => {
  beforeEach(() => localStorage.clear())
  it.each(['interface','web_automation'] as const)('round trips the complete %s library, without workspace secrets', kind => {
    localStorage.setItem('environment', 'other-secret')
    const { session, access, records } = fixture(kind)
    session.download()
    const [filename, content] = access.download.mock.calls[0]
    expect(filename.endsWith(formats[kind].suffix)).toBe(true)
    expect(content).not.toContain('other-secret')
    expect(readCaseBackup(kind, '\uFEFF' + content).items).toEqual(records)
    expect(() => readCaseBackup(kind === 'interface' ? 'web_automation' : 'interface', content)).toThrow('切换')
    expect(planCaseRestore(session.items, readCaseBackup(kind, content).items, false).total).toBe(0)
  })
  it.each([false, true])('isolates restore writes, replace=%s', replace => {
    const { session, access, key } = fixture('interface')
    fixture('web_automation')
    localStorage.setItem('template', 'unchanged')
    const before = { ...localStorage }
    const changed = record('B')
    changed.row.priority = 'P0'
    const incoming = readCaseBackup('interface', JSON.stringify(wrap('interface', [changed, record('C')]))).items
    const plan = planCaseRestore(session.items, incoming, replace)
    expect(plan.counts).toEqual({ add: 1, update: 1, keep: replace ? 0 : 1, remove: replace ? 1 : 0, same: 0 })
    expect({ ...localStorage }).toEqual(before)
    session.commit(plan)
    expect(access.refresh).toHaveBeenCalledOnce()
    expect({ ...localStorage }).toEqual({ ...before, [key]: JSON.stringify(plan.result) })
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(replace ? [changed, record('C')] : [record('A'), changed, record('C')])
  })
  it('fails closed for old packages, wrong shapes, duplicates, unsupported versions and empty replacements', () => {
    const row = record('A')
    const good = wrap('interface', [row])
    const before = JSON.stringify(good)
    for (const x of [{ kind: PROJECT_DATA_KIND }, { ...good, version: 9 }, { ...good, webCases: [] },
      wrap('interface', []), wrap('interface', [row, row]), wrap('interface', [record('A', true)]),
      wrap('interface', [{ ...row, metadata: {} }])]) {
      expect(() => readCaseBackup('interface', JSON.stringify(x))).toThrow()
    }
    expect(() => readCaseBackup('interface', before.slice(0,-3))).toThrow()
    expect(() => buildCaseBackup('web_automation', readCaseBackup('interface', before).items)).toThrow()
  })
  it('invalidates the preview when the account, write access or local data changes', () => {
    const { session, access, key } = fixture('interface')
    const incoming = readCaseBackup('interface', JSON.stringify(wrap('interface', [record('C')]))).items
    const plan = planCaseRestore(session.items, incoming, true)
    access.current.mockReturnValue(false)
    expect(() => session.commit(plan)).toThrow('登录状态')
    expect(() => session.download()).toThrow('登录状态')
    access.current.mockReturnValue(true)
    access.writable.mockReturnValue(false)
    expect(() => session.commit(plan)).toThrow('权限')
    access.writable.mockReturnValue(true)
    localStorage.setItem(key, '[]')
    expect(() => session.commit(plan)).toThrow('已变化')
    expect(access.refresh).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBe('[]')
  })
})

it('reports metadata-only changes without exposing the values in the summary', () => {
  const raw = record('API1')
  const current = readCaseBackup('interface', JSON.stringify(wrap('interface', [raw]))).items
  raw.metadata.runOrder = 3
  const incoming = readCaseBackup('interface', JSON.stringify(wrap('interface', [raw]))).items
  expect(planCaseRestore(current, incoming, false).changes[0].fields).toEqual(['元数据'])
})

it('keeps local data intact on a write failure and refuses restore during sync', () => {
  const { access, key } = fixture('web_automation')
  const before = localStorage.getItem(key)
  const syncing = vi.fn(() => true)
  const session = openCaseBackup('web_automation', {
    ...access, syncing, storage: {
      getItem: k => localStorage.getItem(k),
      setItem: () => { throw new Error('存储空间不足') }
    }
  })
  const plan = planCaseRestore(session.items, session.items.slice(0, 1), true)
  expect(() => session.commit(plan)).toThrow('同步')
  syncing.mockReturnValue(false)
  expect(() => session.commit(plan)).toThrow('存储空间不足')
  expect(localStorage.getItem(key)).toBe(before)
  expect(access.refresh).not.toHaveBeenCalled()
})
