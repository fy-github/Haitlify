import type { BackendProject } from './platformBackendRepository'
import type { HomeNavigateTarget, HomeRun } from './homeWorkbench'
import type { SavedAutomationReport } from './automationReportRepository'
import type { DefectDraft } from './defectRepository'
import { uniqueWorkspaceProjects } from './workspaceProjects'

type Report = Pick<SavedAutomationReport, 'reportId' | 'name' | 'project' | 'endedAt' | 'environmentName'> & {
  results: Pick<SavedAutomationReport['results'][number], 'status' | 'name' | 'actualStatus' | 'durationMs'>[]
}
type Draft = Pick<DefectDraft, 'defectId' | 'projectName' | 'status' | 'summary' | 'priority' | 'updatedAt' | 'createdAt' | 'sourceCaseId' | 'issueType'>
type Fields = [string, string][]
export interface WorkspaceNotice {
  key: string
  id: string
  project: string
  timestamp: number
  kind: 'pause' | 'report' | 'success' | 'bug'
  title: string
  summary: string
  pending: boolean
  facts: Fields
  rows: Fields
  target: HomeNavigateTarget
}
export interface NotificationSource {
  projects: () => Promise<BackendProject[]>
  snapshot: BackendProject[]
  status: string
  notices: (projects: BackendProject[]) => WorkspaceNotice[]
  navigate: (target: HomeNavigateTarget) => void
  defectsBlocked: boolean
}

export function workspaceNotices(projects: BackendProject[], reports: Report[], drafts: Draft[], runs: HomeRun[]) {
  const owners = uniqueWorkspaceProjects(projects)
  const notices: WorkspaceNotice[] = []
  function add(notice: Omit<WorkspaceNotice, 'key'>) {
    const owner = owners.get(notice.project)
    if (!owner || !notice.id || !Number.isFinite(notice.timestamp)) return
    const key = JSON.stringify([owner.tenantId, owner.id, notice.kind, notice.id, notice.timestamp])
    notices.push({ ...notice, key })
  }
  for (const report of reports) {
    const { project, reportId: id, results } = report
    if (!owners.get(project) || !results?.length || results.some(r => !r || !['passed', 'failed', 'error'].includes(r.status))) continue
    const issues = results.filter(r => r.status !== 'passed')
    const failed = issues.filter(r => r.status === 'failed').length
    const passed = results.length - issues.length
    const rate = Number((passed * 100 / results.length).toFixed(1))
    add({
      id, project, timestamp: Date.parse(report.endedAt), pending: false,
      kind: issues.length ? 'report' : 'success',
      title: report.name + (issues.length ? '有 ' + issues.length + ' 条异常' : '全部通过'),
      summary: [report.environmentName, results.length + ' 条用例，' + passed + ' 条通过'].filter(Boolean).join(' · '),
      facts: [['通过率', rate + '%'], ['失败', failed + ' 条'], ['错误', issues.length - failed + ' 条']],
      rows: issues.map(r => {
        const duration = Number.isFinite(r.durationMs) && r.durationMs > 0
          ? (r.durationMs >= 1000 ? r.durationMs / 1000 + ' s' : r.durationMs + ' ms') : ''
        const status = r.actualStatus ? 'HTTP ' + r.actualStatus : r.status === 'error' ? '错误' : '失败'
        return [r.name, [status, duration].filter(Boolean).join(' · ')]
      }),
      target: { navKey: 'reports', reportId: id, project }
    })
  }
  for (const d of drafts) {
    if (d.status !== 'pending_jira_export') continue
    add({
      id: d.defectId, project: d.projectName, timestamp: Date.parse(d.updatedAt || d.createdAt),
      kind: 'bug', pending: true, title: '缺陷等待导出 Jira', summary: d.summary,
      facts: [['状态', '待导出'], ['优先级', d.priority || '—'], ['类型', d.issueType || '—']],
      rows: d.sourceCaseId ? [['来源用例', d.sourceCaseId]] : [],
      target: { navKey: 'defects', defectId: d.defectId, project: d.projectName }
    })
  }
  for (const run of runs) {
    if (!['paused', 'waiting_user'].includes(run.state)) continue
    add({
      id: run.target.runId || run.id, project: run.project, timestamp: Date.parse(run.updatedAt || ''),
      kind: 'pause', pending: true, title: run.state === 'paused' ? '执行已暂停' : '执行等待确认', summary: run.name,
      facts: [['测试方式', run.kind === 'web' ? 'Web' : 'API'], ['进度', (run.completed ?? 0) + ' / ' + (run.total ?? '—')], ['异常', String((run.failed ?? 0) + (run.error ?? 0))]],
      rows: run.stage ? [['当前步骤', run.stage]] : [], target: run.target
    })
  }
  return notices.sort((a, b) => b.timestamp - a.timestamp)
}
