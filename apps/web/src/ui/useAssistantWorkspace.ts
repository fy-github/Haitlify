import { computed, onScopeDispose, ref, watch } from 'vue'
import type { AuthUser } from '../domain/authRepository'
import { authedFetch, type FetchLike } from '../domain/http'
import { listBackendProjects, type BackendProject } from '../domain/platformBackendRepository'
import { useAssistantConversation } from './useAssistantConversation'
import { useGenerationRequest } from './useGenerationRequest'
import { listConversations, type AssistantConversationSummary } from '../domain/assistantConversationRepository'

export interface AssistantWorkspaceOptions {
  getUser(): AuthUser | null | undefined
  fetchImpl?: FetchLike
}
/**
 * One assistant conversation instance for the whole authenticated session.
 * The right-side panel and the /assistant page both project this same state,
 * so opening, closing or navigating never creates a second conversation.
 */
export function createAssistantWorkspace(options: AssistantWorkspaceOptions) {
  const projects = ref<BackendProject[]>([])
  const selectedProjectId = ref('')
  const projectError = ref('')
  const projectLoading = ref(false)
  const projectReload = ref(0)
  const conversations = ref<AssistantConversationSummary[]>([])
  const selectedConversationId = ref('')
  const conversationError = ref('')
  const conversationLoading = ref(false)
  let controller = new AbortController()
  let conversationController = new AbortController()

  const project = computed(() => projects.value.find(item => String(item.id) === selectedProjectId.value))

  const clearProjects = () => {
    controller.abort()
    controller = new AbortController()
    projects.value = []
    selectedProjectId.value = ''
    projectError.value = ''
    projectLoading.value = false
  }

  const loadProjects = async () => {
    clearProjects()
    if (!options.getUser()?.username?.trim()) return
    // Capture this request's controller: a later identity change replaces the
    // shared reference, but the late response must still see its own abort.
    const request = controller
    projectLoading.value = true
    try {
      const loaded = await listBackendProjects({
        throwOnError: true,
        fetchImpl: (url, init) => (options.fetchImpl ?? authedFetch)(url, { ...init, signal: request.signal })
      })
      if (!request.signal.aborted) {
        projects.value = loaded.filter(item => Number.isSafeInteger(item.id) && item.id > 0)
      }
    } catch {
      if (!request.signal.aborted) projectError.value = '项目列表读取失败，请重新加载。'
    } finally {
      if (!request.signal.aborted) projectLoading.value = false
    }
  }

  const loadConversations = async () => {
    conversationController.abort()
    conversationController = new AbortController()
    conversations.value = []
    selectedConversationId.value = ''
    conversationError.value = ''
    conversationLoading.value = false
    chat.reset()
    chat.historyReady.value = false
    const selected = project.value
    if (!selected || !options.getUser()?.username?.trim()) return
    const request = conversationController
    conversationLoading.value = true
    try {
      const page = await listConversations({
        fetchImpl: (url, init) => (options.fetchImpl ?? authedFetch)(url, { ...init, signal: request.signal })
      }, selected.id)
      if (!request.signal.aborted) {
        conversations.value = page.conversations
        chat.historyReady.value = true
      }
    } catch {
      if (!request.signal.aborted) {
        chat.historyReady.value = false
        conversationError.value = '历史对话读取失败，请重新选择项目或重试。'
      }
    } finally {
      if (!request.signal.aborted) conversationLoading.value = false
    }
  }

  watch(
    () => [options.getUser()?.id, options.getUser()?.username, projectReload.value],
    loadProjects,
    { immediate: true, flush: 'sync' }
  )

  const chat = useAssistantConversation({
    get user() { return options.getUser() },
    get projectId() { return project.value?.id },
    get tenantId() { return project.value?.tenantId },
    fetchImpl: options.fetchImpl
  })

  // Keep generation admission with the shared workspace so the dock and page
  // cannot create separate receipts or lose the request-key fence.
  const generation = useGenerationRequest({
    get user() { return options.getUser() },
    get project() { return project.value },
    get conversationId() { return chat.conversationId.value },
    get blocked() { return chat.busy.value || chat.unresolved.value || !chat.historyReady.value },
    ensureConversation: chat.ensureConversation,
    fetchImpl: options.fetchImpl
  })
  const showGeneration = ref(false)
  const generationLocked = computed(() => generation.working.value || generation.unknown.value)
  const newConversation = () => {
    if (chat.busy.value || chat.unresolved.value || generationLocked.value || conversationLoading.value) return
    selectedConversationId.value = ''
    generation.resetContext()
    showGeneration.value = false
    chat.newConversation()
  }

  watch(() => [project.value?.id, project.value?.tenantId], loadConversations, { flush: 'sync' })
  const selectConversation = async (id: string) => {
    if (chat.busy.value || chat.unresolved.value || generationLocked.value) return false
    if (!id) { newConversation(); return true }
    if (id === chat.conversationId.value) return true
    generation.resetContext()
    showGeneration.value = false
    selectedConversationId.value = id
    return chat.loadConversation(id)
  }

  const reset = () => {
    generation.resetContext()
    showGeneration.value = false
    clearProjects()
    conversationController.abort()
    conversations.value = []
    selectedConversationId.value = ''
    chat.reset()
  }

  onScopeDispose(() => { controller.abort(); conversationController.abort() })

  return {
    projects,
    selectedProjectId,
    projectError,
    projectLoading,
    project,
    reloadProjects: () => { projectReload.value += 1 },
    conversations,
    selectedConversationId,
    conversationError,
    conversationLoading,
    selectConversation,
    newConversation,
    generation, generationLocked, showGeneration,
    chat,
    reset
  }
}

export type AssistantWorkspace = ReturnType<typeof createAssistantWorkspace>
