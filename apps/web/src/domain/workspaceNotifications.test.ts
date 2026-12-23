import { describe, expect, it } from 'vitest'
import { workspaceNotices } from './workspaceNotifications'

const project = { id: 3, tenantId: 5, name: '示例', code: 'DEMO' }
const report: Parameters<typeof workspaceNotices>[1][number] = {
  name: '接口回归', project: project.name, reportId: 'r1', endedAt: '2026-03-12T12:00:00Z', environmentName: '集成',
  results: [
    { name: '查询', status: 'passed', actualStatus: 200, durationMs: 20 },
    { name: '修改', status: 'failed', actualStatus: 500, durationMs: 80 },
    { name: '删除', status: 'error', durationMs: 30000 }
  ]
}
const draft: Parameters<typeof workspaceNotices>[2][number] = {
  defectId: 'd1', status: 'pending_jira_export', projectName: project.name, priority: 'P1', summary: '接口异常',
  sourceCaseId: 'a1', issueType: '缺陷', createdAt: report.endedAt, updatedAt: '2026-03-12T12:10:00Z'
}
const run: Parameters<typeof workspaceNotices>[3][number] = {
  id: 'run', project: project.name, name: '登录', kind: 'web', state: 'paused', updatedAt: '2026-03-12T12:30:00Z',
  target: { navKey: 'automation', automationKind: 'web', runId: 'run' }
}
describe('workspace notifications', () => {
  it('summarizes real failures and errors without making an abnormal report a pending action', () => {
    const rows = workspaceNotices([project], [report], [draft], [run])
    expect(rows.map(n => n.kind)).toEqual(['pause', 'bug', 'report'])
    expect(rows.map(n => n.pending)).toEqual([true, true, false])
    expect(rows[2].facts).toEqual([['通过率', '33.3%'], ['失败', '1 条'], ['错误', '1 条']])
    expect(rows[2].rows).toEqual([['修改', 'HTTP 500 · 80 ms'], ['删除', '错误 · 30 s']])
    expect(rows[0].target).toEqual(run.target)
  })
  it('excludes ambiguous or inaccessible projects and scopes identities to the tenant', () => {
    expect(workspaceNotices([], [report], [draft], [run])).toEqual([])
    const other = { ...project, tenantId: 6 }
    expect(workspaceNotices([project, other], [report], [draft], [run])).toEqual([])
    expect(workspaceNotices([project], [report], [], [])[0].key)
      .not.toBe(workspaceNotices([other], [report], [], [])[0].key)
  })
  it('drops resolved items and empty reports', () => {
    const rows = workspaceNotices([project], [{ ...report, results: [] }, { ...report, results: report.results.slice(0, 1) }],
      [{ ...draft, status: 'exported_jira_csv' }], [{ ...run, state: 'running' }])
    expect(rows.map(n => n.kind)).toEqual(['success'])
  })
})
