import type { HomeWorkItem } from './homeWorkbench'

// Use local calendar days, including across daylight-saving changes.
export function homeOverview(items: readonly HomeWorkItem[], project: string, now: Date) {
  const days = Array.from({ length: 7 }, (_, i) => ({
    start: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6 + i).getTime(),
    total: 0, passed: 0
  }))
  let unexecuted = 0
  let defects = 0
  for (const item of items) {
    if (project && item.project !== project) continue
    if (item.kind === 'case' && item.unexecuted) unexecuted++
    if (item.kind === 'defect' && item.pending) defects++
    if (item.kind !== 'report' || !item.execution) continue
    const { endedAt, total, passed } = item.execution
    const time = Date.parse(endedAt)
    if (!Number.isFinite(time) || time > now.getTime() || !Number.isSafeInteger(total) ||
        !Number.isSafeInteger(passed) || passed < 0 || passed > total) continue
    const day = days.find((entry, index) => time >= entry.start && time < (days[index + 1]?.start ?? Infinity))
    if (day) {
      day.total += total
      day.passed += passed
    }
  }
  return {
    unexecuted, defects,
    counts: days.map(day => day.total),
    rates: days.map(day => day.total ? day.passed * 100 / day.total : null)
  }
}
