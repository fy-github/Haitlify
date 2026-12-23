import { describe, expect, it } from 'vitest'
import { searchIndex, matches } from './workspaceSearch'

const project = { id: 1, tenantId: 20, name: '云平台', code: 'CL' }
const sources: Parameters<typeof searchIndex>[1] = {
  cases: [{ libraryId: 'internal', id: 'generated', row: { project: project.name, caseId: 'API-1042' } }],
  api: [], web: [], webCases: [], defectsBlocked: false,
  items: [
    { kind: 'case', name: '已读同步', id: 'internal', project: project.name, context: '消息中心', target: { navKey: 'cases', caseId: 'internal' } },
    { kind: 'report', name: '回归', id: 'RPT-1', project: project.name, execution: { endedAt: '', total: 8, passed: 7 }, target: { navKey: 'reports', reportId: 'RPT-1' } },
    { kind: 'defect', name: '消息异常', id: 'D2', project: project.name, target: { navKey: 'defects', defectId: 'D2' } },
    { kind: 'defect', name: '不可见', id: 'D3', project: '其他项目', target: { navKey: 'defects', defectId: 'D3' } }
  ],
  defects: [{ projectName: project.name, defectId: 'D2', sourceCaseId: 'API-1042', priority: 'P1' }],
  reports: [{ project: project.name, reportId: 'RPT-1', moduleScope: ['消息中心'] }],
  runs: [{ id: 'run', project: project.name, name: '接口回归', kind: 'api', state: 'running', target: { navKey: 'automation', monitor: true } }]
}
describe('workspace search', () => {
  it('indexes only accessible records across the five categories', () => {
    const rows = searchIndex([project], sources)
    expect(rows.map(r => r.kind)).toEqual(['case', 'report', 'defect', 'task', 'project'])
    expect(matches(rows, '消息 云平台', '').map(r => r.id)).toEqual(['API-1042', 'RPT-1', 'D2'])
  })
  it('matches displayed case IDs without exposing the library identifier as a search term', () => {
    const rows = searchIndex([project], sources)
    expect(matches(rows, 'api1042', project.name)[0].target?.caseId).toBe('internal')
    expect(matches(rows, 'internal', '')).toEqual([])
    expect(matches(rows, '消息', '其他项目')).toEqual([])
  })
  it('excludes unavailable, invalid and ambiguous projects and blocked defects', () => {
    expect(searchIndex([], sources)).toEqual([])
    expect(searchIndex([{ ...project, id: 0 }], sources)).toEqual([])
    expect(searchIndex([project, { ...project, tenantId: 2, id: 3 }], sources)).toEqual([])
    expect(searchIndex([project], { ...sources, defectsBlocked: true }).some(r => r.kind === 'defect')).toBe(false)
  })
})
