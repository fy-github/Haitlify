import { describe, expect, it } from 'vitest'
import { memberWorkload, overviewWindow, passRate, projectOverview } from './projectOverview'
import type { SavedAutomationReport } from './automationReportRepository'
import type { DefectDraft } from './defectRepository'

const project = { name: '云平台', id: 1, code: 'CLOUD' }
const cases = [{ row: { project: project.name, executor: ' 林悦 ' } }]
const now = new Date(2026, 0, 2, 12)
const report = (day: number, statuses: string[]) => ({
  project: project.name, reportId: String(day), name: '回归',
  endedAt: new Date(2026, 0, day, 1).toISOString(),
  results: statuses.map(status => ({ status }))
} as SavedAutomationReport)

describe('project overview of saved workspace data', () => {
  it('requires both unique project access and saved records', () => {
    expect(projectOverview([project], [], [], [])).toEqual([])
    expect(projectOverview([], cases, [report(1, ['passed'])], [])).toEqual([])
    expect(projectOverview([project, { ...project, id: 2 }], cases, [], [])).toEqual([])
  })

  it('counts executions by local calendar day across years without averaging percentages', () => {
    const records = [report(-5, ['passed']), report(-4, ['passed']), report(1, ['failed', 'error', 'passed']),
      report(3, ['passed']), report(2, ['unknown'])]
    const data = overviewWindow(projectOverview([project], cases, records, []), 7, now)
    expect(data.days.map(d => d.total)).toEqual([1, 0, 0, 0, 0, 3, 0])
    expect(passRate(data.passed, data.total)).toBe('50.0%')
    expect(data.recent.map(row => row.id)).toEqual(['1', '-4'])
    expect(passRate(0, 0)).toBe('—')
    expect(passRate(0, 1)).toBe('0.0%')
  })

  it('keeps draft assignees separate from case executors and excludes unrelated projects', () => {
    const drafts = [{ projectName: project.name, assignee: '陈宇' }, { projectName: '别的项目', assignee: '陈宇' }] as DefectDraft[]
    const rows = projectOverview([project], cases, [], drafts)
    expect(memberWorkload(rows, 'byAssignee')).toEqual([{ name: '陈宇', count: 1 }])
    expect(memberWorkload(rows, 'byExecutor')).toEqual([{ name: '林悦', count: 1 }])
    expect(overviewWindow(projectOverview([project], cases, [], undefined), 7, now).drafts).toBeNull()
  })
})
