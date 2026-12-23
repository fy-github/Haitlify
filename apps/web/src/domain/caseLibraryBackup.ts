import { interfaceCaseFields, webAutomationCaseFields } from './caseTemplates'
import { CASE_LIBRARY_STORAGE_KEY, WEB_AUTOMATION_CASE_LIBRARY_STORAGE_KEY } from './caseRepository'
import type { SavedCaseLibraryItem } from './caseLibraryView'
import { PROJECT_DATA_KIND } from './projectDataRepository'

export const formats = {
  interface: {
    label: '接口用例', kind: 'haitlify.api-cases', field: 'apiCases', suffix: '.api-cases.json',
    storageKey: CASE_LIBRARY_STORAGE_KEY
  },
  web_automation: {
    label: 'Web 用例', kind: 'haitlify.web-cases', field: 'webCases', suffix: '.web-cases.json',
    storageKey: WEB_AUTOMATION_CASE_LIBRARY_STORAGE_KEY
  }
} as const
export type LibraryKind = keyof typeof formats
export const backupVersion = 1
type RecordValue = Record<string, unknown>
const object = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim()
const stringFields = (value: RecordValue, keys: string[]) => keys.every(key => typeof value[key] === 'string')
const stringMap = (value: unknown) => object(value) && Object.values(value).every(x => typeof x === 'string')
const stringList = (value: unknown) => Array.isArray(value) && value.every(v => typeof v === 'string')
const validDate = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value))

function validRecord(value: unknown, kind: LibraryKind): value is SavedCaseLibraryItem {
  if (!object(value) || !text(value.id) || !text(value.libraryId) || !validDate(value.savedAt)) return false
  const { row, metadata } = value
  if (!object(row) || !object(metadata) || !text(row.caseId) || !text(row.title)) return false
  if (Object.keys(row).some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) return false
  if (!stringFields(row, ['project', 'module', 'caseType', 'tags', 'remark', 'sourceFile', 'steps', 'assertions',
    'precondition', 'priority', 'executionResult', 'executor', 'executedAt', 'defectId']) ||
      !Number.isFinite(metadata.runOrder) || !Array.isArray(metadata.assertions)) return false
  if (kind === 'interface') {
    return !('pageName' in row) && !('steps' in metadata) &&
      stringFields(row, ['interfaceName', 'method', 'path', 'headers', 'pathParams', 'queryParams', 'body']) &&
      stringFields(metadata, ['sourceFile', 'sourceOperationId', 'method', 'path']) &&
      stringMap(metadata.headers) && stringMap(metadata.pathParams) && stringMap(metadata.queryParams) &&
      stringList(metadata.assertions) && stringList(metadata.variableExtractions) && stringList(metadata.dependsOnCaseIds) &&
      stringList(metadata.expectedBodyRules) && Number.isFinite(metadata.expectedStatus)
  }
  return !('method' in row) && !('method' in metadata) &&
    stringFields(row, ['pageName', 'startUrl', 'browser', 'viewport', 'locators', 'waitStrategy', 'screenshotStrategy']) &&
    stringFields(metadata, ['sourceFile', 'pageName', 'startUrl', 'browser', 'viewport']) &&
    Array.isArray(metadata.steps) && metadata.steps.every(step =>
      object(step) && stringFields(step, ['id', 'name', 'action', 'targetType', 'target'])) &&
    Array.isArray(metadata.locators) && metadata.locators.every(locator =>
      object(locator) && stringFields(locator, ['id', 'name', 'locatorType', 'value']) &&
      (locator.confirmed === undefined || typeof locator.confirmed === 'boolean')) &&
    metadata.assertions.every(item => object(item) && stringFields(item, ['id', 'name', 'type', 'target'])) &&
    stringMap(metadata.variables) &&
    (metadata.agentActions === undefined || (Array.isArray(metadata.agentActions) &&
      metadata.agentActions.every(action => object(action) && stringFields(action, ['id', 'type', 'safety']))))
}

function validate(items: unknown, kind: LibraryKind): SavedCaseLibraryItem[] {
  if (!Array.isArray(items)) throw new Error('缺少对应的用例列表')
  const ids = new Set<string>()
  return items.map((item, index) => {
    if (!validRecord(item, kind)) throw new Error(`第 ${index + 1} 条${formats[kind].label}结构不完整或类型不符`)
    if (ids.has(item.libraryId)) throw new Error(`第 ${index + 1} 条用例的库标识重复`)
    ids.add(item.libraryId)
    return item
  })
}

export function buildCaseBackup(kind: LibraryKind, items: SavedCaseLibraryItem[], now = new Date()) {
  const format = formats[kind]
  return { kind: format.kind, version: backupVersion, exportedAt: now.toISOString(), [format.field]: validate(items, kind) }
}

function parse(raw: string): unknown {
  try { return JSON.parse(raw.replace(/^\uFEFF/, '')) }
  catch { throw new Error('无法解析 JSON，请检查文件是否完整') }
}

export function readCaseBackup(kind: LibraryKind, raw: string) {
  const data = parse(raw)
  const format = formats[kind]
  const other = formats[kind === 'interface' ? 'web_automation' : 'interface']
  if (!object(data)) throw new Error('无法识别用例备份')
  if (data.kind === PROJECT_DATA_KIND) throw new Error('这是旧版工作区备份，不能作为独立用例包恢复。旧版包不含 Web 用例。')
  if (data.kind === other.kind) throw new Error(`这是${other.label}备份，请切换到对应的用例库。`)
  if (data.kind !== format.kind || other.field in data || 'payload' in data) throw new Error('文件类型与当前用例库不符')
  if (data.version !== backupVersion) throw new Error('不支持此备份版本')
  if (!validDate(data.exportedAt)) throw new Error('缺少有效的备份时间')
  const items = validate(data[format.field], kind)
  if (!items.length) throw new Error('备份中没有用例，不能用于恢复')
  return { items, exportedAt: data.exportedAt }
}

// Object key order is not a change. Array order matters for steps, locators and assertions.
function equivalent(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equivalent(v, b[i]))
  if (!object(a) || !object(b)) return false
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.prototype.hasOwnProperty.call(b, key) && equivalent(a[key], b[key]))
}

export const changeNames = { add: '新增', update: '更新', remove: '移除', keep: '保留', same: '不变' } as const
export type Change = keyof typeof changeNames
const labels = new Map([...interfaceCaseFields, ...webAutomationCaseFields].map(f => [f.key, f.label]))
function changedFields(a: SavedCaseLibraryItem, b: SavedCaseLibraryItem) {
  const keys = new Set([...Object.keys(a.row), ...Object.keys(b.row)])
  const names = [...keys].filter(key => !equivalent(Reflect.get(a.row, key), Reflect.get(b.row, key)))
    .map(key => labels.get(key) || key)
  if (!equivalent(a.metadata, b.metadata)) names.push('元数据')
  if (!names.length) names.push('记录信息')
  return names
}

export function planCaseRestore(current: SavedCaseLibraryItem[], incoming: SavedCaseLibraryItem[], replace: boolean) {
  const before = new Map(current.map(item => [item.libraryId, item]))
  const after = new Map(incoming.map(item => [item.libraryId, item]))
  const keys = new Set([...before.keys(), ...after.keys()])
  const counts: Record<Change, number> = { add: 0, update: 0, remove: 0, keep: 0, same: 0 }
  const changes = Array.from(keys, key => {
    const original = before.get(key)
    const next = after.get(key)
    const type: Change = !original ? 'add' : !next ? (replace ? 'remove' : 'keep') :
      equivalent(original, next) ? 'same' : 'update'
    counts[type]++
    const fields = type === 'update' && original && next ? changedFields(original, next) : []
    return { key, original, next: type === 'keep' ? original : next, type, fields }
  })
  const result = replace ? incoming : [...new Map([...before, ...after]).values()]
  const order = Object.keys(counts)
  changes.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))
  return { changes, counts, result, total: counts.add + counts.update + counts.remove }
}

export interface CaseBackupSession {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  current: () => boolean
  writable: () => boolean
  syncing?: () => boolean
  download: (filename: string, content: string, type: string) => void
  refresh: () => void
}

export function openCaseBackup(kind: LibraryKind, session: CaseBackupSession) {
  const key = formats[kind].storageKey
  if (!session.current()) throw new Error('登录状态已变化，请重新打开')
  const raw = session.storage.getItem(key)
  const items = raw === null ? [] : validate(parse(raw), kind)
  const date = new Date()
  const filename = 'Haitlify-' + date.toISOString().replace(/[:.]/g, '-') + formats[kind].suffix
  function verify() {
    if (!session.current()) throw new Error('登录状态已变化，请重新打开')
    if (session.storage.getItem(key) !== raw) throw new Error('本地用例已变化，请重新打开并核对')
  }
  function download() {
    verify()
    const data = buildCaseBackup(kind, items, date)
    session.download(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8')
    return filename
  }
  function commit(plan: ReturnType<typeof planCaseRestore>) {
    if (session.syncing?.()) throw new Error('请先等待工作区同步完成或处理同步冲突')
    if (!session.writable()) throw new Error('当前账号没有恢复权限')
    if (!plan.total || !plan.result.length) throw new Error('没有可恢复的变化')
    const content = JSON.stringify(validate(plan.result, kind))
    verify()
    session.storage.setItem(key, content)
    session.refresh()
  }
  return { items, filename, download, commit, verify }
}
