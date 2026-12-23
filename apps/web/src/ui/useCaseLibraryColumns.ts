import { computed, reactive, ref } from 'vue'
import type { CaseField } from '../domain/caseTemplates'

export type LibraryColumnKind = 'interface' | 'web_automation'

/** 版本化的「个人 × 类别」可见列偏好;接口与 Web 各存一份,互不影响。 */
export const CASE_LIBRARY_COLUMN_STORAGE_PREFIX = 'ai-test-platform.case-library.columns.v1'

export interface CaseLibraryColumnsDeps {
  storage: Storage | null
  userId: string
  fieldsFor: (kind: LibraryColumnKind) => CaseField[]
}

/** ID 与标题是识别列,不允许被隐藏;详情里仍可见全部字段。 */
const REQUIRED_COLUMN_KEYS: Record<LibraryColumnKind, string[]> = {
  interface: ['caseId', 'title'],
  web_automation: ['caseId', 'title']
}

/**
 * 默认表格列 = 一屏可读的常用列(与设计稿「显示列 6」一致,接口表 1280px 宽)。
 * 其余可见字段不是被白名单丢弃:都能在「显示列」里按个人偏好补回。
 */
const DEFAULT_COLUMN_KEYS: Record<LibraryColumnKind, string[]> = {
  interface: ['caseId', 'title', 'project', 'module', 'caseType', 'priority', 'executionResult'],
  web_automation: ['caseId', 'title', 'project', 'module', 'pageName', 'caseType', 'startUrl', 'browser', 'viewport']
}

export const requiredLibraryColumnKeys = (kind: LibraryColumnKind): string[] =>
  [...REQUIRED_COLUMN_KEYS[kind]]

const storageKeyFor = (userId: string, kind: LibraryColumnKind): string =>
  `${CASE_LIBRARY_COLUMN_STORAGE_PREFIX}:${encodeURIComponent(userId || 'anonymous')}:${kind}`

// Never infer the signed-in account from other accounts' local storage entries.
export const caseLibraryPreferenceOwner = (id?: number | null) =>
  typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? `user:${id}` : undefined

export function createCaseLibraryColumns(deps: CaseLibraryColumnsDeps) {
  const selectableFields = (kind: LibraryColumnKind) => deps.fieldsFor(kind).filter(f => f.visible)
  const isRequired = (kind: LibraryColumnKind, key: string) => REQUIRED_COLUMN_KEYS[kind].includes(key)
  const normalize = (kind: LibraryColumnKind, keys: string[]) => {
    const known = new Set(selectableFields(kind).map(f => f.key))
    return [...new Set(['caseId', ...keys, ...requiredLibraryColumnKeys(kind)])].filter(key => known.has(key))
  }
  // Preserve the original template order on first use. Stored v1 arrays already
  // contain ordered field names and can be read without a storage migration.
  const defaultKeys = (kind: LibraryColumnKind) => normalize(kind, selectableFields(kind)
    .filter(f => DEFAULT_COLUMN_KEYS[kind].includes(f.key)).map(f => f.key))
  function read(kind: LibraryColumnKind): string[] | null {
    try {
      const raw = deps.storage?.getItem(storageKeyFor(deps.userId, kind))
      if (!raw) return null
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) && parsed.every(v => typeof v === 'string') ? parsed : null
    } catch { return null }
  }
  const preferences = reactive({ interface: read('interface'), web_automation: read('web_automation') })
  const activeKind = ref<LibraryColumnKind>('interface')
  const dialogVisible = ref(false)
  const draft = ref<string[]>([])
  const appliedKeys = (kind: LibraryColumnKind) => normalize(kind, preferences[kind] ?? defaultKeys(kind))
  const draftKeys = (kind: LibraryColumnKind) =>
    dialogVisible.value && activeKind.value === kind ? normalize(kind, draft.value) : appliedKeys(kind)
  const isDraftVisible = (key: string) => draftKeys(activeKind.value).includes(key)
  const isDraftDirty = computed(() => {
    const keys = draftKeys(activeKind.value)
    const base = appliedKeys(activeKind.value)
    return keys.length !== base.length || keys.some((key, index) => key !== base[index])
  })
  function orderedFields(kind: LibraryColumnKind, keys: string[]) {
    const fields = new Map(selectableFields(kind).map(field => [field.key, field]))
    return keys.flatMap(key => fields.get(key) || [])
  }
  const visibleFields = (kind: LibraryColumnKind) => orderedFields(kind, appliedKeys(kind))
  const draftFields = (kind: LibraryColumnKind) => orderedFields(kind, draftKeys(kind))

  function openDialog(kind: LibraryColumnKind) {
    activeKind.value = kind
    draft.value = appliedKeys(kind)
    dialogVisible.value = true
  }
  function cancelDraft() {
    dialogVisible.value = false
    draft.value = []
  }
  function toggleDraft(key: string, visible: boolean) {
    const kind = activeKind.value
    if (isRequired(kind, key)) return
    const keys = new Set(draftKeys(kind))
    if (visible) keys.add(key)
    else keys.delete(key)
    draft.value = normalize(kind, [...keys])
  }
  function moveDraft(key: string, to: number) {
    const keys = draftKeys(activeKind.value)
    const from = keys.indexOf(key)
    if (from < 0 || key === 'caseId' || !Number.isInteger(to)) return
    keys.splice(from, 1)
    keys.splice(Math.max(keys[0] === 'caseId' ? 1 : 0, to), 0, key)
    draft.value = keys
  }
  function restoreDefaultDraft() { draft.value = defaultKeys(activeKind.value) }
  function applyDraft() {
    const kind = activeKind.value
    const keys = draftKeys(kind)
    preferences[kind] = keys
    cancelDraft()
    try {
      if (!deps.storage) return false
      deps.storage.setItem(storageKeyFor(deps.userId, kind), JSON.stringify(keys))
      return true
    } catch { return false }
  }
  return {
    dialogVisible, activeKind, isDraftDirty, openDialog, cancelDraft, toggleDraft, moveDraft,
    restoreDefaultDraft, applyDraft, defaultKeys, draftKeys, appliedKeys, visibleFields,
    draftFields, selectableFields, isRequired, isDraftVisible
  }
}
export type CaseColumns = ReturnType<typeof createCaseLibraryColumns>
