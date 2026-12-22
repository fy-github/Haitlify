import { describe, expect, it } from 'vitest'
// @ts-expect-error Test-only Node API is outside the browser type set.
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../App.vue', import.meta.url), 'utf8') as string
const css = readFileSync(new URL('../components/views/EnvironmentManagementView.vue', import.meta.url), 'utf8') as string
const surface = readFileSync(new URL('../components/automation/EnvironmentEditorSurface.vue', import.meta.url), 'utf8') as string
const panel = readFileSync(new URL('../components/automation/EnvironmentEditorPanel.vue', import.meta.url), 'utf8') as string
const studioCanvas = readFileSync(new URL('./studio-canvas.css', import.meta.url), 'utf8') as string
const styles = readFileSync(new URL('../styles.css', import.meta.url), 'utf8') as string
const block = (text: string, selector: string) => {
  const start = text.indexOf(`${selector} {`)
  expect(start, selector).toBeGreaterThanOrEqual(0)
  return text.slice(start, text.indexOf('}', start) + 1)
}

describe('standalone environment scroll ownership', () => {
  it('keeps the outer workspace fixed while the editor scrolls', () => {
    expect(app).toContain("'is-environment-management': activeNav === 'environments'")
    const workspace = block(css, ':global(.workspace.is-environment-management)')
    for (const declaration of ['display: block;', 'overflow: hidden;']) expect(workspace).toContain(declaration)
  })

  it('gives the inline editor the available height and owns vertical scrolling', () => {
    expect(block(surface, '.environment-inline-surface')).toContain('height: 100%;')
    expect(block(surface, '.environment-inline-surface > .environment-drawer')).toContain('height: 100%;')
    const editor = block(panel, '.environment-inline-surface.environment-control-surface .environment-editor')
    expect(editor).toContain('overflow: auto;')
    expect(editor).toContain('min-height: 0;')
  })

  it('gives compact Web preparation a real outer scroll owner for a mounted monitor summary', () => {
    const compactWorkspace = studioCanvas.slice(studioCanvas.indexOf('.web-automation-workspace.is-compact {'))
    expect(compactWorkspace.slice(0, compactWorkspace.indexOf('}', 1) + 1)).toContain('height: 100%;')
    expect(compactWorkspace.slice(0, compactWorkspace.indexOf('}', 1) + 1)).toContain('grid-template-rows: auto auto auto auto;')
    expect(compactWorkspace.slice(0, compactWorkspace.indexOf('}', 1) + 1)).toContain('overflow-y: auto;')
    const compactGrid = studioCanvas.slice(studioCanvas.indexOf('.web-automation-workspace__grid.is-compact {'))
    expect(compactGrid.slice(0, compactGrid.indexOf('}', 1) + 1)).toContain('display: block;')
    expect(compactGrid.slice(0, compactGrid.indexOf('}', 1) + 1)).toContain('min-height: max-content;')
    expect(studioCanvas).not.toContain('.web-automation-workspace__grid.is-compact > *')
    expect(studioCanvas).not.toContain('.web-automation-workspace__grid.is-compact .web-run-summary')
  })

  it('stacks logout step controls on narrow screens so the target input stays inside the form', () => {
    const row = styles.slice(styles.indexOf('.web-logout-step-row'))
    expect(row).toContain('.web-logout-step-row')
    expect(row).toContain('@media (max-width: 640px)')
    expect(row).toContain('grid-template-columns: 28px minmax(0, 1fr);')
    expect(row).toContain('"target target"')
  })

  it('keeps an expanded inline Web logout target above the footer instead of overlaying it', () => {
    const footer = block(panel, '.environment-inline-surface .environment-editor .environment-drawer-actions')
    expect(footer).toContain('position: sticky;')
    expect(footer).toContain('bottom: 0;')
    expect(block(panel, '.environment-inline-surface.environment-control-surface .environment-editor')).toContain('scroll-padding-bottom:')
  })
})
