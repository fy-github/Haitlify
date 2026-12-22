import { createServer } from 'vite'
import { chromium, expect } from '@playwright/test'

const server = await createServer({ root: process.cwd(), server: { host: '127.0.0.1', port: 0 } })
let browser
const installMockApi = async (page) => {
  const state = { turn: 0, text: '', creates: 0, historyPosts: [], historyOffsets: [] }
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname
    let body = {}, status = 200
    if (path === '/api/auth/me') body = { id: 73, username: 'browser-fixture', displayName: 'UI 测试夹具', role: 'ADMIN', mustChangePassword: false }
    else if (path === '/api/projects') body = { items: [{ id: 8, tenantId: 42, code: 'A', name: '界面验证项目（接口替身）' }] }
    else if (path === '/api/assistant/conversations' && req.method() === 'GET') {
      body = { projectId: 8, limit: 50, offset: 0, total: 1,
        conversations: [{ conversationId: 'history', projectId: 8, title: '浏览器历史对话', createdAt: '2026-12-03T09:00:00Z', updatedAt: '2026-12-03T09:00:00Z' }] }
    } else if (path === '/api/assistant/conversations' && req.method() === 'POST') {
      state.creates++
      const input = req.postDataJSON()
      body = { conversationId: 'c', projectId: 8, requestId: input.requestId, title: null, createdAt: '2026-12-03T10:00:00Z', created: true }
      status = 201
    } else if (path === '/api/assistant/conversations/c/messages' && req.method() === 'POST') {
      state.turn++; state.text = req.postDataJSON().text
      body = { conversationId: 'c', messageId: `u${state.turn}`, turnId: `t${state.turn}`, state: state.turn === 1 ? 'SUBMITTED' : 'UNKNOWN', reconcileRequired: state.turn !== 1 }
      status = state.turn === 1 ? 202 : 503
    } else if (path === '/api/assistant/conversations/c/messages') {
      body = { conversationId: 'c', limit: 50, offset: 0, total: 2, messages: [
        { messageId: 'u1', role: 'USER', state: 'COMPLETED', text: state.text, turnId: 't1', requestId: 'browser-request', createdAt: '2026-12-03T10:00:00Z' },
        { messageId: 'a1', role: 'ASSISTANT', state: 'COMPLETED', text: '界面测试夹具回复：请补充需求材料。此回复不是实际模型结果。', turnId: null, requestId: null, createdAt: '2026-12-03T10:00:01Z' }
      ] }
    } else if (path === '/api/assistant/conversations/history/messages' && req.method() === 'POST') {
      state.historyPosts.push(req.postDataJSON())
      body = { conversationId: 'history', messageId: 'history-user', turnId: 'history-turn', state: 'UNKNOWN', reconcileRequired: true }
      status = 503
    } else if (path === '/api/assistant/conversations/history/messages') {
      const offset = Number(new URL(req.url()).searchParams.get('offset'))
      state.historyOffsets.push(offset)
      const messages = Array.from({ length: 103 }, (_, i) => ({ messageId: `old-${i}`, role: 'USER', state: 'COMPLETED',
        text: `浏览器旧消息${i}`, turnId: `old-turn-${i}`, requestId: `old-request-${i}`, createdAt: '2026-12-03T09:00:00Z' }))
      messages[102] = { messageId: 'history-user', role: 'USER', state: 'UNKNOWN', text: '浏览器夹具中的未决请求',
        turnId: 'history-turn', requestId: 'browser-history-request', createdAt: '2026-12-03T10:00:00Z' }
      body = { conversationId: 'history', limit: 50, offset, total: messages.length, messages: messages.slice(offset, offset + 50) }
    }
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
  })
  return state
}

try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({ headless: true })
  const results = []

  // Scenario 0: history reopening restores an unresolved user turn and never replays it.
  {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const state = await installMockApi(page)
    await page.goto(`${origin}/assistant`)
    await page.locator('#assistant-project').selectOption('8')
    await expect(page.getByTestId('conversation-picker')).toContainText('浏览器历史对话')
    await expect(page.locator('.history-pane')).toHaveCSS('background-color', 'rgb(250, 251, 252)')
    await page.getByTestId('conversation-picker').getByRole('button', { name: '浏览器历史对话' }).click()
    await expect(page.getByRole('log')).toContainText('浏览器夹具中的未决请求')
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
    expect(state.creates, 'history load must not create a conversation').toBe(0)
    expect(state.historyOffsets).toEqual([0, 53])
    expect(state.historyPosts).toEqual([])
    await expect(page.getByRole('button', { name: '重试原请求' })).toBeEnabled()
    await page.getByRole('button', { name: '重试原请求' }).click()
    await expect.poll(() => state.historyPosts.length).toBe(1)
    expect(state.historyPosts[0]).toEqual({ requestId: 'browser-history-request', text: '浏览器夹具中的未决请求' })
    await page.close()
    results.push({ width: 1440, mode: 'history reopen gate', result: 'PASS' })
  }

  // Scenario 1: /assistant deep link remains the expanded, single assistant page.
  for (const width of [1440, 1080, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    const state = await installMockApi(page)
    await page.goto(`${origin}/assistant`)
    await expect(page.getByRole('heading', { name: 'AI 助手', exact: true })).toBeVisible()
    await expect(page.getByTestId('assistant-panel')).toHaveCount(0)
    await page.locator('#assistant-project').selectOption('8')
    await page.getByRole('button', { name: '分析需求', exact: true }).click()
    await expect(page.locator('#assistant-input')).not.toHaveValue('')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByTestId('conversation-status')).toContainText('已提交')
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: '刷新消息', exact: true }).click()
    await expect(page.getByRole('log')).toContainText('界面测试夹具回复')
    await page.locator('#assistant-input').fill('继续分析')
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByTestId('conversation-status')).toContainText('UNKNOWN')
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '重试原请求' })).toBeVisible()
    await expect(page.getByTestId('assistant-panel')).toHaveCount(0)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    if (overflow) throw new Error(`horizontal overflow at ${width}`)
    await expect(page.getByText('手工 JSON 调试', { exact: true })).toHaveCount(0)
    const overlap = await page.evaluate(() => document.querySelector('.message:last-child').getBoundingClientRect().bottom > document.querySelector('.composer').getBoundingClientRect().top)
    expect(overlap, `message/composer overlap at ${width}`).toBe(false)
    await page.locator('.send').scrollIntoViewIfNeeded()
    const visible = await page.locator('.send').evaluate(el => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    expect(visible, 'send button must not be covered').toBe(true)
    expect(state.creates, 'one conversation only').toBe(1)
    if (process.env.CHAT_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.CHAT_SCREENSHOT_DIR}/assistant-chat-${width}.png`, fullPage: true })
    if (errors.length) throw new Error(JSON.stringify(errors))
    results.push({ width, mode: 'deep-link /assistant', result: 'PASS' })
    await page.close()
  }

  // Scenario 2: docked right panel beside the business workspace, one shared
  // conversation across hide/show and navigation; overlay drawer when compact.
  for (const width of [1440, 1080, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    const state = await installMockApi(page)
    await page.goto(`${origin}/overview`)
    await expect(page.getByTestId('overview-availability-checked')).toBeVisible()
    const pathname = new URL(page.url()).pathname

    await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
    await expect(page.getByTestId('assistant-panel')).toBeVisible()
    expect(new URL(page.url()).pathname, 'assistant must not navigate away').toBe(pathname)
    await expect(page.getByTestId('overview-availability-checked')).toBeVisible()

    const panel = page.getByTestId('assistant-panel')
    const checkAlignment = async () => {
      await expect.poll(() => panel.evaluate(el => {
        const canvas = document.querySelector('.studio-app-shell__canvas').getBoundingClientRect()
        const rect = el.getBoundingClientRect()
        return Math.max(Math.abs(rect.top - canvas.top), Math.abs(rect.bottom - canvas.bottom))
      })).toBeLessThan(1)
    }
    await checkAlignment()
    await expect(panel.getByRole('heading', { name: 'AI 助手', exact: true })).toBeVisible()
    await expect(panel).toHaveCSS('border-left', '1px solid rgb(230, 235, 238)')
    await expect(panel).toHaveCSS('border-top', '1px solid rgb(233, 237, 242)')
    if (width >= 900) {
      const grip = panel.getByRole('separator')
      await expect(grip).toBeVisible()
      const before = Number(await grip.getAttribute('aria-valuenow'))
      await grip.hover()
      const handle = await grip.boundingBox()
      const x = handle.x + handle.width / 2
      const y = handle.y + handle.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x - 48, y, { steps: 5 })
      await page.mouse.up()
      await expect(grip).toHaveAttribute('aria-valuenow', String(before + 48))
      await checkAlignment()
      await panel.getByLabel('展开助手').click()
      await expect(grip).toBeHidden()
      await panel.getByLabel('收回侧栏').click()
      await expect(grip).toHaveAttribute('aria-valuenow', String(before + 48))
    } else await expect(panel.getByRole('separator')).toHaveCount(0)

    await page.locator('#assistant-project').selectOption('8')
    await page.getByRole('button', { name: '分析需求', exact: true }).click()
    await page.getByRole('button', { name: '发送', exact: true }).click()
    await expect(page.getByTestId('conversation-status')).toContainText('已提交')
    await expect(page.getByRole('log')).toContainText('需求')

    await page.getByRole('button', { name: '收起AI 助手' }).click()
    // The docked panel unmounts; the narrow overlay drawer keeps hidden DOM,
    // so assert visibility instead of node count for both modes.
    await expect(page.getByTestId('assistant-panel')).not.toBeVisible()
    await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
    await expect(page.getByTestId('assistant-panel')).toBeVisible()
    await expect(page.getByRole('log')).toContainText('需求')
    expect(state.creates, 'hide/show must reuse one conversation').toBe(1)
    const panelGeometry = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="assistant-panel"]')
      const history = panel.querySelector('.chat-history')
      const composer = panel.querySelector('.composer')
      const panelRect = panel.getBoundingClientRect()
      const composerRect = composer.getBoundingClientRect()
      return {
        scroll: getComputedStyle(history).overflowY,
        overlap: history.getBoundingClientRect().bottom > composerRect.top,
        inside: composerRect.bottom <= panelRect.bottom + 1 && composerRect.top >= panelRect.top - 1
      }
    })
    expect(panelGeometry.scroll, 'history must own its scroll').toBe('auto')
    expect(panelGeometry.overlap, 'history must not cover the composer').toBe(false)
    expect(panelGeometry.inside, 'composer must stay inside the panel').toBe(true)
    if (process.env.CHAT_SCREENSHOT_DIR && width < 1180) {
      await page.waitForTimeout(400) // let the drawer enter transition settle for evidence
      await page.screenshot({ path: `${process.env.CHAT_SCREENSHOT_DIR}/assistant-drawer-${width}.png`, fullPage: true })
    }

    if (width >= 1180) {
      await page.getByRole('button', { name: '质量交付', exact: true }).click()
      await expect.poll(() => new URL(page.url()).pathname).toBe('/reports')
      await expect(page.getByTestId('assistant-panel')).toBeVisible()
      await expect(page.getByRole('log')).toContainText('需求')
    } else {
      // The narrow overlay is modal: close it before using the page behind it.
      await page.getByRole('button', { name: '收起AI 助手' }).click()
      await expect(page.getByTestId('assistant-panel')).not.toBeVisible()
      await page.getByRole('button', { name: '质量交付', exact: true }).click()
      await expect.poll(() => new URL(page.url()).pathname).toBe('/reports')
    }

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    if (overflow) throw new Error(`docked horizontal overflow at ${width}`)
    if (process.env.CHAT_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.CHAT_SCREENSHOT_DIR}/assistant-docked-${width}.png`, fullPage: true })
    if (errors.length) throw new Error(JSON.stringify(errors))
    results.push({ width, mode: 'docked right panel', result: 'PASS' })
    await page.close()
  }

  console.log(JSON.stringify(results, null, 2))
} finally { await browser?.close(); await server.close() }
