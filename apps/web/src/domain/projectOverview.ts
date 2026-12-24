import type { BackendProject } from './platformBackendRepository'
import type { SavedAutomationReport } from './automationReportRepository'
import type { DefectDraft } from './defectRepository'

interface CaseRow { row: { project: string; executor?: string } }
export interface WorkspaceProject {
  name: string
  cases: number
  byExecutor: Map<string, number>
  byAssignee: Map<string, number>
  drafts: number | null
  reports: Array<{ id: string; name: string; ended: number; total: number; passed: number }>
}

function add(map: Map<string, number>, raw?: string) {
  const label = typeof raw === 'string' ? raw.trim() : ''
  if (label) map.set(label, (map.get(label) ?? 0) + 1)
}

// Workspace records reference project names. Exclude ambiguous matches rather
// than merging distinct projects or treating a project list as statistics.
export function projectOverview(
  accessible: readonly BackendProject[],
  cases: readonly CaseRow[],
  reports: readonly SavedAutomationReport[],
  drafts: readonly DefectDraft[] | undefined
): WorkspaceProject[] {
  const names = new Map<string, number>()
  for (const { name } of accessible) {
    if (typeof name === 'string' && name.trim()) names.set(name, (names.get(name) ?? 0) + 1)
  }
  const groups = new Map<string, WorkspaceProject>()
  function find(name: string) {
    if (names.get(name) !== 1) return
    if (!groups.has(name)) groups.set(name, {
      name, cases: 0, drafts: drafts ? 0 : null, byExecutor: new Map(), byAssignee: new Map(), reports: []
    })
    return groups.get(name)
  }
  for (const { row } of cases) {
    const group = find(row.project)
    if (!group) continue
    group.cases++
    add(group.byExecutor, row.executor)
  }
  for (const report of reports) {
    const ended = Date.parse(report.endedAt)
    if (!Number.isFinite(ended) || !Array.isArray(report.results) ||
        report.results.some(row => !row || !['passed', 'failed', 'error'].includes(row.status))) continue
    const group = find(report.project)
    if (!group) continue
    group.reports.push({
      id: report.reportId, name: report.name, ended,
      total: report.results.length, passed: report.results.filter(row => row.status === 'passed').length
    })
  }
  for (const draft of drafts ?? []) {
    const group = find(draft.projectName)
    if (!group || group.drafts === null) continue
    group.drafts++
    add(group.byAssignee, draft.assignee)
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export type Workload = 'byExecutor' | 'byAssignee'
export function overviewWindow(projects: readonly WorkspaceProject[], period: number, now: Date) {
  const days = Array.from({ length: period }, (_, i) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - period + 1 + i)
    return { start: day.getTime(), label: `${day.getMonth() + 1}/${day.getDate()}`, total: 0, passed: 0 }
  })
  const rows = projects.map(project => {
    const reports = project.reports.filter(r => r.ended >= days[0].start && r.ended <= now.getTime())
    let total = 0
    let passed = 0
    for (const report of reports) {
      const index = days.findIndex((_, i) => !days[i + 1] || days[i + 1].start > report.ended)
      days[index].total += report.total
      days[index].passed += report.passed
      total += report.total
      passed += report.passed
    }
    return { ...project, reports, total, passed }
  })
  return {
    rows, days,
    cases: rows.reduce((n, p) => n + p.cases, 0),
    total: rows.reduce((n, p) => n + p.total, 0),
    passed: rows.reduce((n, p) => n + p.passed, 0),
    drafts: rows.some(p => p.drafts === null) ? null : rows.reduce((n, p) => n + (p.drafts ?? 0), 0),
    recent: rows.flatMap(p => p.reports.map(r => ({ ...r, project: p.name }))).sort((a, b) => b.ended - a.ended)
  }
}

export function memberWorkload(projects: readonly WorkspaceProject[], key: Workload) {
  const totals = new Map<string, number>()
  for (const project of projects) {
    for (const [name, n] of project[key]) totals.set(name, (totals.get(name) ?? 0) + n)
  }
  return [...totals].map(([name, count]) => ({ name, count })).sort((a, b) =>
    b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
}

export const passRate = (passed: number, total: number) => total ? `${(100 * passed / total).toFixed(1)}%` : '—'
