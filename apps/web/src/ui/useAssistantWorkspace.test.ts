// @vitest-environment jsdom
import { effectScope, reactive } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAssistantWorkspace } from './useAssistantWorkspace'
import type { AuthUser } from '../domain/authRepository'

const user: AuthUser = { id: 7, username: 'alice', displayName: 'Alice', role: 'ADMIN', mustChangePassword: false }
const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
const scopes: ReturnType<typeof effectScope>[] = []

afterEach(() => scopes.splice(0).forEach(scope => scope.stop()))

describe('createAssistantWorkspace', () => {
  it.each(['id', 'username', 'tenant', 'dispose'])('aborts pending history and prevents stale publication on %s change', async change => {
    let settle!: (r: Response) => void
    const fetchImpl = vi.fn((url: string, _init?: RequestInit) => url === '/api/projects'
      ? Promise.resolve(response({ items: [{ id: 8, tenantId: 2, name: 'Project', code: 'P' }] }))
      : new Promise<Response>(ok => { settle = ok }))
    const context = reactive({ user: { ...user } })
    const scope = effectScope(); scopes.push(scope)
    const workspace = scope.run(() => createAssistantWorkspace({ getUser: () => context.user, fetchImpl }))!
    await vi.waitFor(() => expect(workspace.projects.value).toHaveLength(1))
    workspace.selectedProjectId.value = '8'
    const oldSettle = settle
    const oldSignal = fetchImpl.mock.calls[1]![1]?.signal
    if (change === 'id') context.user.id = 99
    if (change === 'username') context.user.username = 'bob'
    if (change === 'tenant') workspace.projects.value[0]!.tenantId = 3
    if (change === 'dispose') scope.stop()
    expect(oldSignal?.aborted).toBe(true)
    oldSettle(response({ projectId: 8, limit: 50, offset: 0, total: 1, conversations: [
      { conversationId: 'old', projectId: 8, title: null, createdAt: '2026-12-03T10:00:00Z' }
    ] }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(workspace.conversations.value).toEqual([])
    expect(workspace.conversationError.value).toBe('')
  })
  it.each(['success', 'failure'])('does not publish an older conversation list %s or clear the newer loading flag', async outcome => {
    let resolveOld!: (value: Response) => void
    let rejectOld!: (reason: Error) => void
    let resolveNew!: (value: Response) => void
    const fetchImpl = vi.fn((url: string) => {
      if (url === '/api/projects') return Promise.resolve(response({ items: [
        { id: 8, tenantId: 2, name: '旧项目', code: 'OLD' }, { id: 9, tenantId: 3, name: '新项目', code: 'NEW' }
      ] }))
      const projectId = new URL(url, 'https://test.local').searchParams.get('projectId')
      return new Promise<Response>((resolve, reject) => { if (projectId === '8') { resolveOld = resolve; rejectOld = reject } else resolveNew = resolve })
    })
    const context = reactive({ user, fetchImpl })
    const scope = effectScope(); scopes.push(scope)
    const workspace = scope.run(() => createAssistantWorkspace({ getUser: () => context.user, fetchImpl }))!
    await vi.waitFor(() => expect(workspace.projects.value).toHaveLength(2))
    workspace.selectedProjectId.value = '8'
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining('projectId=8'), expect.anything()))
    workspace.selectedProjectId.value = '9'
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledWith(expect.stringContaining('projectId=9'), expect.anything()))
    if (outcome === 'success') resolveOld(response({ projectId: 8, limit: 50, offset: 0, total: 1, conversations: [{ conversationId: 'old', projectId: 8, title: null, createdAt: '2026-12-03T10:00:00Z' }] }))
    else rejectOld(new Error('old failure'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(workspace.conversations.value).toEqual([])
    expect(workspace.conversationError.value).toBe('')
    expect(workspace.conversationLoading.value).toBe(true)
    expect(workspace.chat.historyReady.value).toBe(false)
    resolveNew(response({ projectId: 9, limit: 50, offset: 0, total: 1, conversations: [{ conversationId: 'new', projectId: 9, title: null, createdAt: '2026-12-03T10:00:00Z' }] }))
    await vi.waitFor(() => expect(workspace.conversations.value[0]?.conversationId).toBe('new'))
    expect(workspace.conversations.value).not.toContainEqual(expect.objectContaining({ conversationId: 'old' }))
  })

  it.each(['success', 'failure'])('clears conversation loading on logout and ignores late %s', async outcome => {
    let resolve!: (r: Response) => void; let reject!: (e: Error) => void
    const fetchImpl = vi.fn((url: string) => url === '/api/projects'
      ? Promise.resolve(response({ items: [{ id: 8, tenantId: 2, name: 'Project', code: 'P' }] }))
      : new Promise<Response>((ok, fail) => { resolve = ok; reject = fail }))
    const context = reactive({ user: { ...user } as AuthUser | null })
    const scope = effectScope(); scopes.push(scope)
    const workspace = scope.run(() => createAssistantWorkspace({ getUser: () => context.user, fetchImpl }))!
    await vi.waitFor(() => expect(workspace.projects.value).toHaveLength(1))
    workspace.selectedProjectId.value = '8'
    expect(workspace.conversationLoading.value).toBe(true)
    context.user = null
    expect(workspace.conversationLoading.value).toBe(false)
    if (outcome === 'success') resolve(response({ projectId: 8, limit: 50, offset: 0, total: 0, conversations: [] }))
    else reject(new Error('old failure'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(workspace.projects.value).toEqual([])
    expect(workspace.conversations.value).toEqual([])
    expect(workspace.conversationError.value).toBe('')
    expect(workspace.conversationLoading.value).toBe(false)
  })
})
