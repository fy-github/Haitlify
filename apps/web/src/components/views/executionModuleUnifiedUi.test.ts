import { describe, expect, it } from 'vitest'
// @ts-expect-error Test-only Node API is outside the browser type set.
import { readFileSync } from 'node:fs'
declare const process: { cwd: () => string }

const read = (relative: string): string => {
  for (const candidate of [`${process.cwd()}${relative}`, `${process.cwd()}/apps/web${relative}`]) {
    try {
      return readFileSync(candidate, 'utf8') as string
    } catch {
      // try next candidate
    }
  }
  throw new Error(`${relative} not found from ${process.cwd()}`)
}

const api = read('/src/components/views/ApiExecutionPage.vue')
const webHeader = read('/src/components/automation/WebAutomationTaskHeader.vue')
const webDesign = read('/src/components/automation/web-execution-design.css')
const webWorkspace = read('/src/components/automation/WebAutomationWorkspace.vue')
const webTable = read('/src/components/automation/WebAutomationCaseTable.vue')
const env = read('/src/components/views/EnvironmentManagementView.vue')
const globalCanvas = read('/src/styles/studio-canvas.css')

const rule = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] || ''
}

describe('execution module pages share one visual language', () => {
  it('uses the same page-heading scale and names the API entry by its real menu label', () => {
    expect(api).toContain('<h1>API 自动化</h1>')
    expect(webHeader).toContain('Web 自动化')

    const headings: Array<[string, string]> = [
      [api, '.automation-topbar__title h1'],
      [webDesign, '.web-ed-head__title'],
    ]
    for (const [css, selector] of headings) {
      const body = rule(css, selector)
      expect(body, selector).toMatch(/font-size:\s*24px/)
      expect(body, selector).toMatch(/font-weight:\s*600/)
      expect(body, selector).toMatch(/color:\s*#222936/)
      expect(body, selector).toMatch(/letter-spacing:\s*-0\.6px/)
      expect(body, selector).toMatch(/line-height:\s*1\.35/)
    }
  })

  it('keeps one subtitle treatment across API and Web pages', () => {
    const subtitles: Array<[string, string]> = [
      [api, '.automation-topbar__subtitle'],
      [webDesign, '.web-ed-head__sub'],
    ]
    for (const [css, selector] of subtitles) {
      const body = rule(css, selector)
      expect(body, selector).toMatch(/font-size:\s*12px/)
      expect(body, selector).toMatch(/color:\s*#6c7480/)
      expect(body, selector).toMatch(/line-height:\s*1\.6/)
    }
  })

  it('flattens header chrome and uses the platform secondary pill on both execution pages', () => {
    const apiTopbar = rule(api, '.automation-topbar')
    expect(apiTopbar).toContain('background: transparent')
    expect(apiTopbar).toMatch(/border-bottom:\s*0/)
    const apiToolbar = rule(api, '.automation-topbar .toolbar')
    expect(apiToolbar).toContain('background: transparent')
    expect(apiToolbar).toContain('border: 0')
    expect(apiToolbar).toContain('padding: 0')

    const webHeaderChrome = rule(webDesign, '.web-automation-workspace .web-task-header.web-ed-head')
    expect(webHeaderChrome).toContain('background: transparent')
    expect(webHeaderChrome).toContain('border: 0')
    expect(webHeaderChrome).toContain('box-shadow: none')

    const secondary: string[] = [
      rule(globalCanvas, '.automation-topbar .toolbar .el-button:not(.is-link):not(.is-text)'),
      rule(webDesign, '.web-ed-btn'),
    ]
    for (const body of secondary) {
      expect(body).toMatch(/border:\s*1px solid #e5ece8/)
      expect(body).toContain('border-radius: 20px')
      expect(body).toContain('background: #f4f7f6')
      expect(body).toContain('color: #3f5a50')
      expect(body).toMatch(/font-size:\s*11px/)
      expect(body).toMatch(/font-weight:\s*500/)
      expect(body).toContain('box-shadow: none')
    }
  })

  it('uses the same mint primary pill on both execution pages', () => {
    const primary: string[] = [
      rule(globalCanvas, '.automation-topbar .toolbar .el-button--primary:not(.is-plain):not(.is-link):not(.is-text)'),
      rule(webDesign, '.web-ed-btn--primary'),
    ]
    for (const body of primary) {
      expect(body).toContain('background: #54d9b5')
      expect(body).toContain('color: #153d32')
      expect(body).toMatch(/border(?:-color)?:\s*(?:1px solid )?#42c5a3/)
      expect(body).toContain('box-shadow: none')
    }
  })

  it('shares a calm canvas, 12px panels and flat cards across the execution pages', () => {
    expect(api).toContain('background: #f7f8fa')
    expect(webDesign).toContain('background: #f7f8fa')

    expect(rule(api, '.automation-panel')).toContain('border-radius: 12px')
    expect(rule(api, '.automation-metrics')).toContain('border-radius: 12px')
    expect(rule(api, '.automation-topbar')).toMatch(/padding:\s*16px 24px 12px/)
    expect(webDesign).toMatch(/\.web-automation-workspace\[data-testid="web-automation-workspace"\]\s*\{[^}]*padding:\s*16px 24px/s)
    expect(rule(webDesign, '.web-automation-workspace .web-automation-case-table')).toContain('border-radius: 12px')
  })

  it('keeps environment switching above a flat directory and independently scrolling editor', () => {
    expect(rule(env, '.environment-page .environment-page__head h1')).toContain('font-size: 19px')
    expect(rule(env, '.environment-page__directory')).toContain('background: #fafbfc')
    expect(rule(env, '.mode-menu')).toContain('var(--directory-width)')
    expect(rule(env, '.environment-page__body')).toContain('minmax(0,1fr)')
    const mobile = env.slice(env.indexOf('@media (max-width: 760px)'))
    expect(rule(mobile, '.environment-page__body')).toContain('flex-direction: column')
    const panel = read('/src/components/automation/EnvironmentEditorPanel.vue')
    expect(panel).toMatch(/\.environment-drawer-actions \{[^}]*position: sticky;/)
  })

  it('keeps the Web session toolbar on the same secondary control system', () => {
    expect(webWorkspace).toContain('background: #f4f7f6')
    expect(webWorkspace).toContain('border-radius: 16px')
    expect(webWorkspace).toMatch(/\.web-automation-workspace__session-entry:hover[\s\S]*?filter:\s*brightness\(0\.96\)/s)
    expect(webWorkspace).toMatch(/\.web-automation-workspace__session-entry\.is-retry\s*\{[^}]*color:\s*#a8610d/s)
  })

  it('gives narrow screens full-width primary actions, 14px gutters and never hides the Web subtitle', () => {
    const apiMobile = api.slice(api.indexOf('@media (max-width: 640px)'))
    expect(apiMobile).toMatch(/\.automation-topbar\s*\{[^}]*padding:\s*14px 14px 12px/s)
    expect(apiMobile).toMatch(/\.automation-topbar \.toolbar \.el-button--primary[^}]*flex:\s*1 1 100%/s)

    const webMobile = webDesign.slice(webDesign.indexOf('@media (max-width: 640px)'))
    expect(webDesign).toMatch(/@media \(max-width: 640px\)[\s\S]*\.web-automation-workspace\[data-testid="web-automation-workspace"\]\s*\{[^}]*padding:\s*14px 14px 18px/)
    expect(webMobile).toMatch(/\.web-ed-actions \.web-ed-btn--primary\s*\{[^}]*flex:\s*1 1 100%/s)
    expect(webMobile).not.toMatch(/\.web-ed-head__sub\s*\{[^}]*display:\s*none/s)

  })

  it('keeps mobile action rows and table filters inside the viewport width', () => {
    expect(rule(api, '.automation-topbar .toolbar .el-button')).toContain('margin-left: 0')
    const apiMobile = api.slice(api.indexOf('@media (max-width: 640px)'))
    expect(apiMobile).toMatch(/\.automation-topbar \.toolbar \.el-button--primary[^}]*order:\s*3/s)

    const tableMobile = webTable.slice(webTable.indexOf('@media (max-width: 640px)'))
    expect(tableMobile).toMatch(/\.web-automation-case-table__filters\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/s)
    expect(tableMobile).toMatch(/\.web-automation-case-table__filters :deep\(\.el-input\)\s*\{[^}]*min-width:\s*0/s)
  })
})
