import { generateAutomationCasesFromInterfaceCases, type ApiAutomationCaseDraft } from './apiAutomation'
import { generateWebAutomationCasesFromSavedCases, validateWebAutomationConversionCases, type WebAutomationRunCase } from './webAutomation'
import { buildAutomationLibraryId as apiId, listSavedAutomationCases } from './automationRepository'
import { buildAutomationLibraryId as webId, listSavedWebAutomationRunCases } from './webAutomationRepository'
import { listSavedCases, listSavedWebAutomationCases, type SavedInterfaceCase } from './caseRepository'
import type { SavedWebAutomationCase } from './webAutomationCase'
import type { AutomationGenerationCaseKind } from './automationGenerationScope'
import { hasPendingDesignLocators } from './designLocatorStatus'

export type ConversionSource = SavedInterfaceCase | SavedWebAutomationCase
export type ConversionStatus = 'insert' | 'update' | 'blocked'
export interface ConversionRow {
  id: string
  row: { project: string; module: string }
  code: string
  name: string
  priority: string
  type: string
  method: string
  location: string
  status: ConversionStatus
  problems: string[]
  differences: { label: string; before: string; after: string }[]
}
export interface ConversionPlan {
  kind: AutomationGenerationCaseKind
  rows: ConversionRow[]
  checked: string[]
  filtered: string[]
  single: boolean
}
type Generated = ApiAutomationCaseDraft | WebAutomationRunCase
type Stored = Generated & { automationLibraryId: string; savedAt: string }
const fields: Record<string, string> = {
  name: '名称', browser: '浏览器', viewport: '视口', environmentId: '运行环境', authenticationMode: '认证方式',
  steps: '操作步骤', actions: '自动化动作', expectedStatus: '期望状态码', assertions: '断言规则',
  headers: '请求头', pathParams: '路径参数', queryParams: '查询参数', body: '请求体', expectedResponseBody: '预期返回体',
  id: '自动化编号', sourceFile: '来源文件', agentRunId: '智能执行记录', agentSourcePointId: '来源测试点',
  agentEnvironmentId: '智能执行环境', agentBaseUrl: '应用地址', agentAuthenticationMode: '智能认证方式',
  agentEvidenceIds: '执行证据', agentPageKey: '页面标识', agentPageFingerprint: '页面指纹',
  runOrder: '执行顺序', mockOutcome: '模拟结果', exportTarget: '导出目标'
}
function describe(key: string, value: unknown) {
  if (value == null || value === '') return '未设置'
  if (['name', 'browser', 'viewport', 'expectedStatus', 'runOrder', 'authenticationMode', 'mockOutcome', 'exportTarget'].includes(key)) return String(value)
  if (key === 'assertions' && Array.isArray(value)) return value.join('\n') || '未设置'
  if (key === 'steps' && Array.isArray(value)) return value.map((step, index) =>
    `${index + 1}. ${step.action} · ${step.name || '未命名步骤'}`).join('\n') || '未设置'
  if (Array.isArray(value)) return value.length + ' 项'
  if (typeof value === 'object') return Object.keys(value).length + ' 个字段'
  return '已设置'
}
function compare(old: Stored, next: Generated): ConversionRow['differences'] {
  const differences: ConversionRow['differences'] = []
  const keys = new Set([...Object.keys(old), ...Object.keys(next)])
  for (const key of keys) {
    if (['savedAt', 'automationLibraryId'].includes(key)) continue
    const a = Reflect.get(old, key)
    const b = Reflect.get(next, key)
    if (JSON.stringify(a) === JSON.stringify(b)) continue
    const before = describe(key, a)
    const after = describe(key, b)
    differences.push({ label: fields[key] || key, before, after: after === before ? after + '（内容变化）' : after })
  }
  return differences
}

function projectCase(source: ConversionSource, existing: Map<string, Stored>) {
  const problems: string[] = []
  let generated: Generated | undefined
  let destination = ''
  if ('pageName' in source.row) {
    const web = source as SavedWebAutomationCase
    if (!Array.isArray(web.metadata?.locators) || !Array.isArray(web.metadata.steps)) {
      problems.push('步骤或定位信息不完整，请在用例库核对后保存。')
    } else {
      if (hasPendingDesignLocators([web])) problems.push('存在未确认的元素定位，请在用例库核对定位候选后再转换。')
      generated = generateWebAutomationCasesFromSavedCases([web])[0]
      destination = webId(generated)
      for (const error of validateWebAutomationConversionCases([generated])) problems.push(error.message + '。请在「编辑用例 → 自动化脚本」中改为可执行步骤。')
    }
  } else {
    generated = generateAutomationCasesFromInterfaceCases([source as SavedInterfaceCase])[0]
    destination = apiId(generated)
  }
  const previous = existing.get(destination)
  const row: ConversionRow = {
    id: source.libraryId, code: source.row.caseId, name: source.row.title,
    row: { project: source.row.project, module: source.row.module },
    priority: source.row.priority, type: source.row.caseType,
    method: generated && 'method' in generated ? generated.method : '',
    location: generated && 'path' in generated ? generated.path : 'pageName' in source.row ? source.row.pageName : '',
    status: problems.length ? 'blocked' : previous ? 'update' : 'insert',
    problems, differences: previous && generated ? compare(previous, generated) : []
  }
  return { row, destination, previous }
}

/** Keep the original snapshots private. The dialog only receives display data and source IDs. */
export function createConversionReview(
  storage: Storage, kind: AutomationGenerationCaseKind,
  filtered: ConversionSource[], checked: ConversionSource[], single = false
) {
  const isWeb = kind === 'web_automation'
  const readTargets = (): Stored[] => isWeb ? listSavedWebAutomationRunCases(storage, true) : listSavedAutomationCases(storage, true)
  const indexTargets = () => {
    const stored = readTargets()
    const map = new Map(stored.map(item => [item.automationLibraryId, item]))
    if (map.size !== stored.length) throw new Error('自动化库存在重复标识，请先核对')
    return map
  }
  const existing = indexTargets()
  const candidates = new Map([...filtered, ...checked].map(item => [item.libraryId, item]))
  if (new Set(filtered.map(item => item.libraryId)).size !== filtered.length ||
      new Set(checked.map(item => item.libraryId)).size !== checked.length) {
    throw new Error('用例库存在重复标识，请先核对')
  }
  const snapshots = new Map<string, string>()
  const rows: ConversionRow[] = []
  const destinations = new Map<string, ConversionRow[]>()
  for (const item of candidates.values()) {
    if (isWeb !== ('pageName' in item.row)) throw new Error('用例类型已变化，请重新选择')
    const { row, destination, previous } = projectCase(item, existing)
    snapshots.set(row.id, JSON.stringify([item, previous]))
    rows.push(row)
    if (!destination) continue
    const group = destinations.get(destination) || []
    group.push(row)
    destinations.set(destination, group)
  }
  for (const group of destinations.values()) {
    if (group.length < 2) continue
    for (const row of group) {
      row.status = 'blocked'
      row.problems.push('多条来源用例对应同一自动化记录，请核对用例编号和所属模块。')
    }
  }
  const plan: ConversionPlan = { kind, rows, checked: checked.map(x => x.libraryId), filtered: filtered.map(x => x.libraryId), single }
  function resolve(ids: string[]) {
    const chosen = new Set(ids)
    if (!chosen.size || chosen.size !== ids.length) throw new Error('请选择有效用例')
    const targets = indexTargets()
    const sources = isWeb ? listSavedWebAutomationCases(storage) : listSavedCases(storage)
    const current = new Map(sources.map(item => [item.libraryId, item]))
    if (current.size !== sources.length) throw new Error('用例库存在重复标识，请先核对')
    const items = rows.filter(row => chosen.has(row.id))
    if (items.length !== chosen.size || items.some(row => row.status === 'blocked')) throw new Error('清单包含不可生成的用例')
    return items.map(row => {
      const item = current.get(row.id)
      if (!item || snapshots.get(row.id) !== JSON.stringify([item, projectCase(item, targets).previous])) {
        throw new Error('来源用例或自动化库已变化，请刷新页面后重新核对')
      }
      return item
    })
  }
  return { plan, resolve }
}
