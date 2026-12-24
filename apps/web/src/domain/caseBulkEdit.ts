import type { GeneratedInterfaceCase, InterfaceCaseMetadata, InterfaceCaseRow } from './caseGenerator'
import type { SavedInterfaceCase } from './caseRepository'

export type BulkEditableCase = GeneratedInterfaceCase | SavedInterfaceCase
export type MatchMode = 'equals' | 'contains'
export type JsonAssignableField = 'pathParams' | 'queryParams' | 'body'

export interface BulkCaseFieldUpdateOptions {
  matchField: keyof InterfaceCaseRow
  matchMode: MatchMode
  matchValue: string
  targetField: keyof InterfaceCaseRow
  targetValue: string
}

export interface JsonFieldAssignmentOption {
  fieldKey: JsonAssignableField
  path: string
  value: string
}

export interface JsonFieldAssignment {
  fieldKey: JsonAssignableField
  path: string
  value: string
  count: number
}

export function matchesBulkValue(value: string, options: Pick<BulkCaseFieldUpdateOptions, 'matchMode' | 'matchValue'>) {
  return options.matchMode === 'equals' ? value === options.matchValue : value.includes(options.matchValue)
}

export const applyBulkCaseFieldUpdate = <T extends BulkEditableCase>(
  cases: T[],
  options: BulkCaseFieldUpdateOptions
): { cases: T[]; updated: number } => {
  let updated = 0
  const next = cases.map((testCase) => {
    const matchValue = String(testCase.row[options.matchField] ?? '')
    const matched = matchesBulkValue(matchValue, options)
    if (!matched) return testCase

    updated += 1
    return syncMetadataFromRow({
      ...testCase,
      row: {
        ...testCase.row,
        [options.targetField]: options.targetValue
      }
    }) as T
  })

  return { cases: next, updated }
}

export const collectJsonFieldAssignments = (
  cases: BulkEditableCase[],
  fieldKeys: JsonAssignableField[] = ['pathParams', 'queryParams', 'body']
): JsonFieldAssignment[] => {
  const counts = new Map<string, JsonFieldAssignment>()

  for (const testCase of cases) {
    for (const fieldKey of fieldKeys) {
      const value = parseJsonObject(testCase.row[fieldKey])
      for (const path of collectLeafPaths(value)) {
        const key = `${fieldKey}:${path}`
        const existing = counts.get(key)
        if (existing) {
          existing.count += 1
          continue
        }
        counts.set(key, {
          fieldKey,
          path,
          value: String(readPath(value, path) ?? ''),
          count: 1
        })
      }
    }
  }

  return Array.from(counts.values()).sort((left, right) =>
    left.fieldKey === right.fieldKey ? left.path.localeCompare(right.path) : left.fieldKey.localeCompare(right.fieldKey)
  )
}

export const applyJsonFieldAssignment = <T extends BulkEditableCase>(
  cases: T[],
  options: JsonFieldAssignmentOption
): { cases: T[]; updated: number } => {
  let updated = 0
  const next = cases.map((testCase) => {
    const value = parseJsonObject(testCase.row[options.fieldKey])
    if (readPath(value, options.path) === undefined) return testCase

    updated += 1
    const nextValue = setPath(value, options.path, options.value)
    return syncMetadataFromRow({
      ...testCase,
      row: {
        ...testCase.row,
        [options.fieldKey]: JSON.stringify(nextValue, null, 2)
      }
    }) as T
  })

  return { cases: next, updated }
}

export const syncMetadataFromRow = <T extends BulkEditableCase>(testCase: T): T => {
  const metadata: InterfaceCaseMetadata = {
    ...testCase.metadata,
    headers: parseJsonRecord(testCase.row.headers),
    pathParams: parseJsonRecord(testCase.row.pathParams),
    queryParams: parseJsonRecord(testCase.row.queryParams),
    body: parseJsonValue(testCase.row.body),
    assertions: testCase.row.assertions.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
    expectedResponseBody: parseJsonValue(testCase.row.expectedResponseBody || '')
  }
  return {
    ...testCase,
    metadata
  }
}

const parseJsonRecord = (value: string): Record<string, string> =>
  Object.fromEntries(
    Object.entries(parseJsonObject(value)).map(([key, item]) => [key, typeof item === 'string' ? item : JSON.stringify(item)])
  )

const parseJsonValue = (value: string): unknown => {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  try {
    return JSON.parse(trimmed)
  } catch {
    return trimmed
  }
}

const parseJsonObject = (value: string): Record<string, unknown> => {
  const parsed = parseJsonValue(value)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
}

const collectLeafPaths = (value: unknown, prefix = ''): string[] => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return prefix ? [prefix] : []
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    collectLeafPaths(child, prefix ? `${prefix}.${key}` : key)
  )
}

const readPath = (value: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((current, segment) => {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !Object.prototype.hasOwnProperty.call(current, segment)) return undefined
    return (current as Record<string, unknown>)[segment]
  }, value)

const setPath = (value: Record<string, unknown>, path: string, nextValue: string): Record<string, unknown> => {
  const clone = JSON.parse(JSON.stringify(value)) as Record<string, unknown>
  const segments = path.split('.')
  let current: Record<string, unknown> = clone

  for (const segment of segments.slice(0, -1)) {
    const child = current[segment]
    if (!child || typeof child !== 'object' || Array.isArray(child)) current[segment] = {}
    current = current[segment] as Record<string, unknown>
  }

  current[segments[segments.length - 1]] = nextValue
  return clone
}

export type BatchRule =
  | { mode: 'field'; fields: BulkCaseFieldUpdateOptions; all: boolean; clear: boolean }
  | { mode: 'json'; assignment: JsonFieldAssignmentOption; clear: boolean }

export interface PreviewRow {
  item: SavedInterfaceCase
  before: string
  after: string
  reason: '' | '未匹配' | '值相同' | '路径不存在' | '待填写'
}

export function previewBatch(items: SavedInterfaceCase[], rule: BatchRule): PreviewRow[] {
  const after = rule.clear ? '' : rule.mode === 'field' ? rule.fields.targetValue : rule.assignment.value
  return items.map(item => {
    let previous: unknown
    let reason: PreviewRow['reason'] = ''
    if (rule.mode === 'field') {
      const options = rule.fields
      previous = item.row[options.targetField] ?? ''
      if (!rule.all && (!options.matchValue || !matchesBulkValue(String(item.row[options.matchField] ?? ''), options))) reason = '未匹配'
    } else {
      const { fieldKey, path } = rule.assignment
      previous = path ? readPath(parseJsonObject(item.row[fieldKey]), path) : undefined
      if (previous === undefined) reason = '路径不存在'
    }
    if (!reason && !rule.clear && !after) reason = '待填写'
    if (!reason && previous === after) reason = '值相同'
    const before = typeof previous === 'string' ? previous : JSON.stringify(previous) ?? ''
    return { item, before, after, reason }
  })
}

export function prepareBatch(items: SavedInterfaceCase[], rule: BatchRule) {
  const rows = previewBatch(items, rule)
  if (rows.some(row => row.reason)) throw new Error('修改范围已变化，请返回预览')
  const value = rows[0]?.after ?? ''
  const result = rule.mode === 'json'
    ? applyJsonFieldAssignment(items, { ...rule.assignment, value })
    : applyBulkCaseFieldUpdate(items, {
      ...rule.fields, targetValue: value,
      ...(rule.all ? { matchMode: 'contains' as const, matchValue: '' } : {})
    })
  if (result.updated !== items.length) throw new Error('匹配条件已变化，请重新核对')
  // A display-only change must not reparse and overwrite unrelated execution metadata.
  const key = rule.mode === 'json' ? rule.assignment.fieldKey : rule.fields.targetField
  const sync = ['headers', 'pathParams', 'queryParams', 'body', 'assertions', 'expectedResponseBody'].includes(key)
  return result.cases.map((updated, index) => {
    const original = items[index]
    const metadata = sync
      ? { ...original.metadata, [key]: updated.metadata[key as keyof InterfaceCaseMetadata] }
      : original.metadata
    return { original, replacement: { ...updated, metadata } }
  })
}
