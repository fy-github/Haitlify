import { computed, onScopeDispose, reactive, ref, watch } from 'vue'
import type { AuthUser } from '../domain/authRepository'
import type { FetchLike } from '../domain/http'
import type { BackendProject } from '../domain/platformBackendRepository'
import {
  AssistantGenerationRequestError,
  compileAssistantGenerationDraft,
  confirmAssistantGenerationDraft,
  getAssistantGenerationDraft,
  getAssistantGenerationRequest,
  getAssistantGenerationRequestByRequestId,
  submitAssistantGenerationRequest,
  type AssistantDraftIdentity,
  type AssistantDraftView,
  type AssistantGenerationReceipt,
  type AssistantGenerationRequest,
  type AssistantRunnerScript
} from '../domain/assistantGenerationRequestRepository'

export interface GenerationRequestContext {
  user?: AuthUser | null
  project?: BackendProject | null
  conversationId?: string
  blocked?: boolean
  /** 复用既有建会话端点；返回 null 表示会话没建起来，此时不得提交受理。 */
  ensureConversation(requestId: string): Promise<string | null>
  fetchImpl?: FetchLike
}

/**
 * 会话级生成受理（仅受理，不派发、不产生聊天轮次、不生成草稿）。
 *
 * 失败纪律：只有「只读回读证实未被受理」才允许用同一请求标识显式重试；
 * 回读失败或返回 UNKNOWN 一律锁住并保留标识，绝不自动重投。
 */
export function useGenerationRequest(context: GenerationRequestContext) {
  const fields = reactive({ requirementRef: '', requirementText: '', targetUrl: '', targetRevision: '' })
  const receipt = ref<AssistantGenerationReceipt | null>(null)
  const busy = ref(false)
  const statusBusy = ref(false)
  const draftBusy = ref(false)
  const confirmBusy = ref(false)
  const compileBusy = ref(false)
  const error = ref('')
  const actionError = ref('')
  const unknown = ref(false)
  const draft = ref<AssistantDraftView | null>(null)
  const compiled = ref<AssistantRunnerScript | null>(null)
  const confirmationChecked = ref(false)
  let pendingRequestId: string | null = null
  /** 建会话用的稳定 requestId（重试时复用，服务端幂等返回同一会话）。 */
  let pendingCreateKey: string | null = null
  /** 本次受理实际使用的会话 id（可能是刚建好的，也可能来自工作区当前会话）。 */
  let boundConversationId: string | null = null
  let version = 0
  let draftEpoch = 0
  let compiledFor: AssistantDraftIdentity | null = null
  let disposed = false
  let controller: AbortController | null = null
  let creatingConversation = false
  let restoringFields = false
  let submittedFields: typeof fields | null = null
  const lifecycleControllers = new Set<AbortController>()
  const working = computed(() =>
    busy.value || statusBusy.value || draftBusy.value || confirmBusy.value || compileBusy.value)
  const ensure = context.ensureConversation
  const currentConversation = () => context.conversationId
  const requestId = (prefix = ''): string | null => {
    try {
      const value = crypto.randomUUID()
      return `${prefix}${value}`
    } catch {
      return null
    }
  }

  const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
  const contextError = computed(() => {
    if (!context.user?.username || !positiveId(context.user.id)) return '认证上下文缺失，禁止提交需求。'
    if (!positiveId(context.project?.id) || !positiveId(context.project?.tenantId)) return '请选择具有有效租户信息的项目；上下文缺失时禁止提交需求。'
    return ''
  })
  const complete = computed(() => {
    const limits = { requirementRef: 512, requirementText: 65536, targetUrl: 2048, targetRevision: 128 }
    if (!Object.entries(fields).every(([key, value]) => value.trim().length > 0 && value.length <= limits[key as keyof typeof limits])) return false
    try {
      const url = new URL(fields.targetUrl)
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
    } catch { return false }
  })
  // 重复 POST 只返回初始受理状态；已有回执时只能通过 GET 刷新进度。
  const canSubmit = computed(() => !receipt.value && !working.value && !unknown.value && !context.blocked
    && !contextError.value && complete.value)
  const canConfirm = computed(() => receipt.value?.state === 'READY'
    && draft.value?.state === 'DRAFT' && confirmationChecked.value && !working.value && !unknown.value)
  const canCompile = computed(() => receipt.value?.state === 'READY'
    && draft.value?.state === 'CONFIRMED' && !working.value && !unknown.value)

  const abortLifecycle = () => {
    lifecycleControllers.forEach(item => item.abort())
    lifecycleControllers.clear()
  }
  const resetDraftFlow = () => {
    draftEpoch += 1
    draft.value = null
    compiled.value = null
    compiledFor = null
    confirmationChecked.value = false
  }
  const lifecycleOptions = () => {
    const item = new AbortController()
    lifecycleControllers.add(item)
    return { controller: item, options: { fetchImpl: context.fetchImpl, signal: item.signal } }
  }

  const clearDisplay = () => {
    const wasUnknown = unknown.value
    if (receipt.value) pendingRequestId = null
    version += 1
    controller?.abort()
    controller = null
    abortLifecycle()
    receipt.value = null
    error.value = ''
    actionError.value = ''
    busy.value = false
    statusBusy.value = false
    draftBusy.value = false
    confirmBusy.value = false
    compileBusy.value = false
    // An uncertain admission remains locked across display clearing and input edits.
    // Only a successful request-key readback or a proven 404 may release it.
    unknown.value = wasUnknown
    resetDraftFlow()
  }
  // 改输入或切上下文都作废本次受理显示与请求标识：迟到的响应不能再落到新上下文里。
  const invalidate = () => {
    clearDisplay()
    pendingRequestId = null
    pendingCreateKey = null
    boundConversationId = null
  }
  const resetContext = () => invalidate()
  watch(fields, () => {
    if (restoringFields) return
    if (unknown.value && submittedFields) {
      restoringFields = true
      Object.assign(fields, submittedFields)
      restoringFields = false
      return
    }
    if (busy.value && submittedFields) {
      restoringFields = true
      Object.assign(fields, submittedFields)
      restoringFields = false
      return
    }
    invalidate()
  }, { flush: 'sync' })
  watch(() => [context.user?.id, context.user?.username, context.project?.id, context.project?.tenantId,
    currentConversation()], (next, previous) => {
    const conversationChanged = next[4] !== previous?.[4]
    if (conversationChanged && creatingConversation && next[4]) return
    invalidate()
    Object.assign(fields, { requirementRef: '', requirementText: '', targetUrl: '', targetRevision: '' })
  }, { flush: 'sync' })
  onScopeDispose(() => { disposed = true; invalidate() })

  const options = () => ({ fetchImpl: context.fetchImpl, signal: controller?.signal })

  /** 只读回读：证实「已受理」→ 采用；证实「不存在」→ 可重试；其余一律未知。 */
  const reconcile = async (conversationId: string, requestId: string):
    Promise<{ proven: boolean; receipt: AssistantGenerationReceipt | null }> => {
    try {
      return { proven: true, receipt: await getAssistantGenerationRequestByRequestId(options(), conversationId, requestId) }
    } catch (failure) {
      if (failure instanceof AssistantGenerationRequestError && failure.status === 404) return { proven: true, receipt: null }
      return { proven: false, receipt: null }
    }
  }

  const submit = async () => {
    if (disposed || !canSubmit.value) return
    const currentVersion = version
    const current = () => !disposed && currentVersion === version
    submittedFields = { ...fields }
    busy.value = true
    error.value = ''
    controller = new AbortController()
    try {
      let conversationId = boundConversationId ?? currentConversation() ?? ''
      if (!conversationId) {
        const conversationKey = pendingCreateKey ??= requestId('gen-conv-') ?? ''
        if (!conversationKey) {
          if (current()) error.value = '未提交：无法生成请求标识。'
          return
        }
        creatingConversation = true
        try {
          conversationId = await ensure(conversationKey) ?? ''
        } catch {
          conversationId = ''
        } finally {
          creatingConversation = false
        }
        if (!conversationId) {
          if (current()) error.value = '对话建立失败，未提交生成请求。'
          return
        }
        if (!current()) return
        boundConversationId = conversationId
      }
      const requestKey = pendingRequestId ??= requestId() ?? ''
      if (!requestKey) {
        if (current()) error.value = '未提交：无法生成请求标识。'
        return
      }
      const request: AssistantGenerationRequest = {
        requestId: requestKey, taskType: 'web_case_generation',
        requirementRef: fields.requirementRef, requirementText: fields.requirementText,
        targetUrl: fields.targetUrl, targetRevision: fields.targetRevision
      }
      try {
        const result = await submitAssistantGenerationRequest(options(), conversationId, request)
        if (current()) { receipt.value = result; unknown.value = false }
        return
      } catch (failure) {
        if (!current()) return
        const status = failure instanceof AssistantGenerationRequestError ? failure.status : undefined
        if (status === 401 || status === 403) {
          // 鉴权拒绝不是「可能已受理」：不建会话也不会有受理记录，直接给出确定性提示。
          error.value = status === 401
            ? '登录状态失效，请重新登录；本次未受理。'
            : '无权提交该项目的生成请求；本次未受理。'
          return
        }
        // 传输失败/5xx/冲突都可能已经受理：先只读回读，再决定能不能重试。
        const check = await reconcile(conversationId, requestKey)
        if (!current()) return
        if (status === 409) {
          if (check.proven) {
            error.value = '该请求标识已被不同内容占用，请修改输入后重新提交（会生成新的请求标识）。'
            pendingRequestId = null
          } else {
            unknown.value = true
            error.value = '冲突结果未确认；保留本次请求标识并先回读核对，不会自动重投。'
          }
          return
        }
        if (check.receipt) { receipt.value = check.receipt; unknown.value = false; return }
        if (check.proven) {
          error.value = status === 400
            ? '请检查需求字段及目标 URL；目标地址还需满足服务端安全策略。本次未受理。'
            : status === 409
              ? '该请求标识已被不同内容占用，请修改输入后重新提交（会生成新的请求标识）。'
              : `受理被拒绝（HTTP ${status ?? '未知'}），本次未受理；可核对后用同一请求标识重试。`
          if (status === 409) pendingRequestId = null
          return
        }
        unknown.value = true
        error.value = status
          ? `受理结果未确认（HTTP ${status}）。保留本次请求标识，请先回读核对，不会自动重投。`
          : '需求受理未确认，可能已在服务端受理。保留本次请求标识并先回读核对，不会自动重复提交。'
      }
    } catch {
      if (current()) { unknown.value = true; error.value = '受理流程中断，结果未确认；保留请求标识并先回读核对。' }
    } finally {
      if (current()) {
        busy.value = false
        controller = null
        if (!unknown.value) submittedFields = null
      }
    }
  }

  /** 结果未知时的显式回读：证实已受理就采用，证实不存在才解除锁定。 */
  const refresh = async () => {
    if (disposed || busy.value) return
    // 保留旧调用方的显式刷新入口：未知受理结果走 requestId 回读，
    // 已有受理回执则走 generationId 状态回读。两条路径都不轮询、不重投。
    if (!unknown.value) {
      if (receipt.value) return refreshStatus()
      return
    }
    if (!pendingRequestId) return
    const currentVersion = version
    const current = () => !disposed && currentVersion === version
    const conversationId = boundConversationId ?? currentConversation() ?? ''
    if (!conversationId) return
    busy.value = true
    try {
      const check = await reconcile(conversationId, pendingRequestId)
      if (!current()) return
      if (check.receipt) { receipt.value = check.receipt; unknown.value = false; error.value = '' }
      else if (check.proven) { unknown.value = false; error.value = '回读确认该请求未被受理；可核对后用同一请求标识重试。' }
      else error.value = '回读失败，结果仍未确认；不改动请求标识。'
    } finally {
      if (current()) busy.value = false
    }
  }

  const identityOf = (view: AssistantDraftView): AssistantDraftIdentity =>
    ({ draftId: view.draftId, revision: view.revision, specDigest: view.specDigest })
  const sameIdentity = (left: AssistantDraftIdentity | null, right: AssistantDraftIdentity | null): boolean =>
    !!left && !!right && left.draftId === right.draftId
    && left.revision === right.revision && left.specDigest === right.specDigest
  const failureMessage = (failure: unknown, fallback: string): string =>
    failure instanceof Error && failure.message ? failure.message : fallback

  /** 显式刷新当前受理/生成状态；不轮询、不自动进入后续步骤。 */
  const refreshStatus = async () => {
    if (disposed || working.value || !receipt.value) return
    const expected = receipt.value
    const currentVersion = version
    const current = () => !disposed && currentVersion === version
      && receipt.value?.generationId === expected.generationId
      && receipt.value?.conversationId === expected.conversationId
    actionError.value = ''
    statusBusy.value = true
    busy.value = true
    const { controller: item, options } = lifecycleOptions()
    try {
      const next = await getAssistantGenerationRequest(options, expected.conversationId, expected.generationId)
      if (!current()) return
      if (next.conversationId !== expected.conversationId
        || next.generationId !== expected.generationId
        || next.requestId !== expected.requestId
        || next.targetRevision !== expected.targetRevision) {
        actionError.value = '生成状态回执身份不一致，已拒绝。'
        error.value = '刷新失败：生成状态回执身份不一致，已拒绝。'
        return
      }
      receipt.value = next
      if (next.state !== 'READY') resetDraftFlow()
    } catch (failure) {
      if (!current()) return
      const message = failureMessage(failure, '生成状态刷新失败，结果未确认。')
      actionError.value = message
      error.value = `刷新失败：${message}`
    } finally {
      lifecycleControllers.delete(item)
      if (!disposed && currentVersion === version) {
        statusBusy.value = false
        busy.value = false
      }
    }
  }

  /** 仅在状态为 READY 时显式读取草稿步骤；非 READY 不发请求。 */
  const loadDraft = async () => {
    if (disposed || working.value || !receipt.value || receipt.value.state !== 'READY') return
    const expected = receipt.value
    const currentVersion = version
    const current = () => !disposed && currentVersion === version
      && receipt.value?.generationId === expected.generationId
      && receipt.value?.conversationId === expected.conversationId
      && receipt.value?.state === 'READY'
    actionError.value = ''
    draftBusy.value = true
    const { controller: item, options } = lifecycleOptions()
    try {
      const view = await getAssistantGenerationDraft(options, expected.conversationId, expected.generationId)
      if (!current()) return
      if (view.targetRevision !== expected.targetRevision) {
        actionError.value = '草稿目标版本与受理回执不一致，已拒绝。'
        return
      }
      draftEpoch += 1
      draft.value = view
      compiled.value = null
      compiledFor = null
      confirmationChecked.value = false
    } catch (failure) {
      if (!current()) return
      actionError.value = failureMessage(failure, '草稿读取失败，结果未确认。')
    } finally {
      lifecycleControllers.delete(item)
      if (!disposed && currentVersion === version) draftBusy.value = false
    }
  }

  /** 显式人工确认：必须勾选确认且草稿处于 DRAFT，只提交固定 {draftId, revision, specDigest}。 */
  const confirmDraft = async () => {
    if (disposed || working.value) return
    if (!receipt.value || receipt.value.state !== 'READY' || !draft.value) return
    if (!confirmationChecked.value) {
      actionError.value = '请先人工核对并勾选确认草稿步骤。'
      return
    }
    if (draft.value.state !== 'DRAFT') {
      actionError.value = '只有待确认（DRAFT）状态的草稿可以确认。'
      return
    }
    const expectedReceipt = receipt.value
    const identity = identityOf(draft.value)
    const currentVersion = version
    const epoch = draftEpoch
    const current = () => !disposed && currentVersion === version
      && receipt.value?.generationId === expectedReceipt.generationId
      && receipt.value?.conversationId === expectedReceipt.conversationId
      && receipt.value?.state === 'READY'
      && draftEpoch === epoch && draft.value !== null && sameIdentity(identityOf(draft.value), identity)
    actionError.value = ''
    confirmBusy.value = true
    const { controller: item, options } = lifecycleOptions()
    try {
      const view = await confirmAssistantGenerationDraft(options, expectedReceipt.conversationId, expectedReceipt.generationId, identity)
      if (!current()) return
      if (context.user?.id !== view.confirmedBy) {
        actionError.value = '确认回执身份不一致，已拒绝。'
        return
      }
      draft.value = view
      confirmationChecked.value = false
      compiled.value = null
      compiledFor = null
      draftEpoch += 1
    } catch (failure) {
      if (!current()) return
      actionError.value = failureMessage(failure, '草稿确认失败，结果未确认。')
    } finally {
      lifecycleControllers.delete(item)
      if (!disposed && currentVersion === version) confirmBusy.value = false
    }
  }

  /** 仅对已人工确认（CONFIRMED）的固定修订编译 Runner JSON；不触发执行/运行。 */
  const compileDraft = async () => {
    if (disposed || working.value) return
    if (!receipt.value || receipt.value.state !== 'READY' || !draft.value) return
    if (draft.value.state !== 'CONFIRMED') {
      actionError.value = '只有已确认（CONFIRMED）的草稿可以生成 Runner JSON。'
      return
    }
    const expectedReceipt = receipt.value
    const identity = identityOf(draft.value)
    const currentVersion = version
    const epoch = draftEpoch
    const current = () => !disposed && currentVersion === version
      && receipt.value?.generationId === expectedReceipt.generationId
      && receipt.value?.conversationId === expectedReceipt.conversationId
      && receipt.value?.state === 'READY'
      && draftEpoch === epoch && draft.value !== null && sameIdentity(identityOf(draft.value), identity)
      && draft.value.state === 'CONFIRMED'
    actionError.value = ''
    compileBusy.value = true
    const { controller: item, options } = lifecycleOptions()
    try {
      const script = await compileAssistantGenerationDraft(options, expectedReceipt.conversationId, expectedReceipt.generationId, identity)
      if (!current()) return
      compiled.value = script
      compiledFor = identity
    } catch (failure) {
      if (!current()) return
      actionError.value = failureMessage(failure, 'Runner JSON 生成失败，结果未确认。')
    } finally {
      lifecycleControllers.delete(item)
      if (!disposed && currentVersion === version) compileBusy.value = false
    }
  }

  /** 下载当前已确认修订的 Runner JSON 预览；不执行、不调用任何运行端点。 */
  const downloadCompiled = () => {
    if (!compiled.value || !draft.value || !receipt.value || receipt.value.state !== 'READY') return
    if (draft.value.state !== 'CONFIRMED' || !compiledFor || !sameIdentity(identityOf(draft.value), compiledFor)) return
    const safeId = draft.value.spec.id.replace(/[^A-Za-z0-9._-]/g, '_')
    const blob = new Blob([compiled.value.payloadJson], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    try {
      const link = document.createElement('a')
      link.href = url
      link.download = `runner-${safeId}.json`
      link.click()
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  return {
    fields, receipt, busy, error, unknown, complete, contextError, canSubmit, submit, refresh, clearDisplay, resetContext,
    statusBusy, draftBusy, confirmBusy, compileBusy, working, actionError, draft, compiled,
    confirmationChecked, canConfirm, canCompile, refreshStatus, loadDraft, confirmDraft, compileDraft, downloadCompiled
  }
}

export type GenerationRequestForm = ReturnType<typeof useGenerationRequest>
