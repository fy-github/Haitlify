import { describe, expect, it } from 'vitest'
import { homeOverview } from './homeOverview'
import type { HomeWorkItem } from './homeWorkbench'

const now = new Date(2026, 11, 21, 12)
const item: HomeWorkItem = { id: '1', name: 'case', kind: 'case', project: 'A', target: { navKey: 'cases' } }
function report(total: number, passed: number, day = 21): HomeWorkItem {
  return { ...item, kind: 'report', execution: { total, passed, endedAt: new Date(2026, 11, day).toISOString() } }
}

describe('workspace overview', () => {
  it('weights by executions and uses seven local days, keeping no data separate from zero percent', () => {
    const data = homeOverview([report(3, 2), report(1, 1), report(2, 0, 15), report(9, 9, 14),
      report(2, 4), report(1, 1, 22), { ...report(4, 3), project: 'B' }], 'A', now)
    expect(data.counts).toEqual([2, 0, 0, 0, 0, 0, 4])
    expect(data.rates).toEqual([0, null, null, null, null, null, 75])
  })

  it('counts only explicit states in scope', () => {
    const items: HomeWorkItem[] = [item, { ...item, unexecuted: true },
      { ...item, kind: 'defect', project: 'B', pending: { label: '待导出', actionLabel: '处理' } }]
    expect(homeOverview(items, 'A', now)).toMatchObject({ unexecuted: 1, defects: 0 })
    expect(homeOverview(items, '', now)).toMatchObject({ unexecuted: 1, defects: 1 })
  })
})
