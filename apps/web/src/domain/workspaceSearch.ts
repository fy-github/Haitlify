import type { HomeNavigateTarget, HomeRun, HomeWorkItem, HomeWorkKind } from './homeWorkbench'
import type { BackendProject } from './platformBackendRepository'

export const labels = { all: '全部', case: '用例', report: '报告', defect: '缺陷', task: '任务', project: '项目' } as const
export type SearchKind = keyof typeof labels
export interface SearchRecord {
  key: string
  id: string
  kind: HomeWorkKind
  title: string
  project: string
  context: string
  facts: [string, string][]
  target?: HomeNavigateTarget
  sourceCaseId?: string
  index: string
}
export interface SearchSource {
  projects: () => Promise<BackendProject[]>
  records: (projects: BackendProject[]) => SearchRecord[]
  navigate: (target: HomeNavigateTarget) => void
  status: string
  defectsBlocked: boolean
}
interface LibraryEntry { libraryId: string; id: string; row: { project: string; caseId?: string; priority?: string; executionResult?: string } }
interface AutomationEntry { automationLibraryId: string; id: string; project: string }
interface Sources {
  items: readonly HomeWorkItem[]
  runs: readonly HomeRun[]
  cases: readonly LibraryEntry[]
  webCases: readonly LibraryEntry[]
  api: readonly AutomationEntry[]
  web: readonly AutomationEntry[]
  reports: readonly { project: string; reportId: string; moduleScope: string[] }[]
  defectsBlocked: boolean
  defects: readonly { projectName: string; defectId: string; sourceCaseId: string; priority: string }[]
}
const states: Record<HomeRun['state'], string> = {
  running: '执行中', preparing: '准备中', paused: '已暂停', queued: '排队中',
  pause_requested: '暂停中', stop_requested: '停止中', waiting_user: '等待操作',
  completed: '已完成', failed: '失败', stopped: '已停止'
}
const normalize = (s: string) => String(s ?? '').toLowerCase().replace(/[\s-]/g, '')
const key = (...parts: unknown[]) => JSON.stringify(parts)

export function searchIndex(projects: BackendProject[], sources: Sources): SearchRecord[] {
  // Local records only carry names. A duplicate name cannot establish ownership.
  const unique = new Map<string, BackendProject | null>()
  for (const project of projects) {
    if (typeof project.name !== 'string' || !project.name.trim()) continue
    const valid = Number.isSafeInteger(project.id) && project.id > 0
    unique.set(project.name, !valid || unique.has(project.name) ? null : project)
  }
  const rows: SearchRecord[] = []
  function add(project: string, kind: HomeWorkKind, id: string, title: string, context: string,
    facts: SearchRecord['facts'], target?: HomeNavigateTarget, sourceCaseId?: string) {
    const owner = unique.get(project)
    if (!owner || !id || !title) return
    const identity = key(owner.tenantId, owner.id, project, kind, target?.navKey, target?.automationKind,
      target?.caseId || id)
    rows.push({ key: identity, id, kind, title, project, context, facts, target, sourceCaseId,
      index: [title, id, context, project, labels[kind], sourceCaseId || '', ...facts.map(pair => pair[1])].map(normalize).join(' ') })
  }
  const library = new Map<string, { id: string; result?: string; priority?: string }>()
  for (const group of ['cases', 'webCases'] as const) {
    for (const x of sources[group]) library.set(key(group, x.row.project, x.libraryId), { id: x.row.caseId || x.id, result: x.row.executionResult, priority: x.row.priority })
  }
  for (const group of ['api', 'web'] as const) {
    for (const x of sources[group]) library.set(key(group, x.project, x.automationLibraryId), { id: x.id })
  }
  const drafts = new Map(sources.defects.map(d => [key(d.projectName, d.defectId), d]))
  const modules = new Map(sources.reports.map(r => [key(r.project, r.reportId), r.moduleScope.join(' / ')]))
  for (const item of sources.items) {
    const { project, kind, target, name, id } = item
    if (!unique.get(project)) continue
    const context = item.context || ''
    if (kind === 'case') {
      const source = target.automationKind || target.navKey
      const entry = library.get(key(source, project, id))
      if (!entry) continue
      const type = source === 'web' || source === 'webCases' ? 'Web' : 'API'
      const facts: SearchRecord['facts'] = [['模块', context || '未分组'], ['类型', type + (target.automationKind ? ' 自动化' : ' 用例')]]
      if (entry.priority) facts.push(['优先级', entry.priority])
      if (entry.result) facts.push(['执行结果', entry.result])
      add(project, kind, entry.id, name, context, facts, target)
    } else if (kind === 'report' && item.execution) {
      const { total, passed } = item.execution
      add(project, kind, id, name, modules.get(key(project, id)) || context,
        [['运行环境', context || '—'], ['执行总数', String(total)], ['通过', String(passed)]], target)
    } else if (kind === 'defect' && !sources.defectsBlocked) {
      const draft = drafts.get(key(project, id))
      const facts: SearchRecord['facts'] = [['类型', context || '—'], ['状态', item.statusLabel || '—']]
      if (draft?.priority) facts.push(['优先级', draft.priority])
      add(project, kind, id, name, context, facts, target, draft?.sourceCaseId)
    }
  }
  for (const run of sources.runs) {
    add(run.project, 'task', run.target.runId || run.id, run.name, run.kind === 'web' ? 'Web 自动化' : 'API 自动化',
      [['状态', states[run.state]], ['进度', run.total == null ? '—' : (run.completed ?? 0) + ' / ' + run.total]], run.target)
  }
  for (const [name, p] of unique) {
    if (p) add(name, 'project', p.code || String(p.id), name, '', [['项目编号', p.code || String(p.id)]])
  }
  return rows
}

export function matches(rows: SearchRecord[], query: string, scope: string) {
  const terms = query.trim().split(/\s+/).map(normalize).filter(Boolean)
  const exact = normalize(query)
  const score = (row: SearchRecord) => normalize(row.id) === exact ? 3 :
    normalize(row.title).startsWith(exact) ? 2 : normalize(row.title).includes(exact) ? 1 : 0
  const found = rows.filter(row => (!scope || row.project === scope) && terms.every(t => row.index.includes(t)))
  return exact ? found.sort((a, b) => score(b) - score(a)) : found
}
