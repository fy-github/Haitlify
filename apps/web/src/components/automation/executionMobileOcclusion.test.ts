import { describe, expect, it } from 'vitest'
// @ts-expect-error Test-only Node API is outside the browser type set.
import { readFileSync } from 'node:fs'
declare const process: { cwd: () => string }

const read = (relative: string): string => {
  for (const candidate of [`${process.cwd()}${relative}`, `${process.cwd()}/apps/web${relative}`]) {
    try {
      return readFileSync(candidate, 'utf8') as string
    } catch {
      // try the next candidate
    }
  }
  throw new Error(`${relative} not found from ${process.cwd()}`)
}

const webDesign = read('/src/components/automation/web-execution-design.css')
const envSurface = read('/src/components/automation/EnvironmentEditorSurface.vue')

const rule = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  return match?.[1] || ''
}

describe('execution mobile occlusion regressions', () => {
  it('keeps the narrow compact Web workspace in natural flex flow so header actions stay above the session bar', () => {
    // 360px 宽度下四行网格在内容高于视口时会压缩 auto 行，页头动作溢出后被会话条盖住。
    const mobileStart = webDesign.indexOf('@media (max-width: 899px)')
    const mobileDesign = mobileStart >= 0 ? webDesign.slice(mobileStart) : ''
    expect(mobileDesign, 'narrow compact flow override must exist').not.toBe('')

    const compact = rule(mobileDesign, '.web-automation-workspace.is-compact:has(> .web-task-header)')
    expect(compact).toContain('display: flex;')
    expect(compact).toContain('flex-direction: column;')

    const children = rule(mobileDesign, '.web-automation-workspace.is-compact:has(> .web-task-header) > *')
    expect(children).toContain('flex: none;')

    const grid = rule(mobileDesign, '.web-automation-workspace.is-compact:has(> .web-task-header) > .web-automation-workspace__grid')
    expect(grid).toContain('grid-row: auto;')
  })

  it('keeps the inline environment footer in natural document flow instead of floating over controls', () => {
    // 内联 sticky 底栏在页面自然滚动时会盖住参数区按钮，且会被表格固定列表头压住。
    const actions = rule(envSurface, '.environment-inline-surface .environment-drawer-actions')
    expect(actions).toContain('position: static;')
    expect(actions).not.toContain('sticky')

    const logoutStart = envSurface.indexOf('.environment-inline-surface:has(.web-logout-step-row) .environment-drawer-actions')
    expect(logoutStart).toBeGreaterThanOrEqual(0)
    const logout = envSurface.slice(logoutStart, envSurface.indexOf('}', logoutStart) + 1)
    expect(logout).toContain('position: static;')
  })
})
