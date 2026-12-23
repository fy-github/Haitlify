import { describe, expect, it } from 'vitest'
import { CASE_LIBRARY_STORAGE_KEY, replaceReviewedCases, type SavedInterfaceCase } from './caseRepository'
import {
  applyBulkCaseFieldUpdate,
  applyJsonFieldAssignment,
  collectJsonFieldAssignments, prepareBatch, previewBatch, type BatchRule
} from './caseBulkEdit'

describe('caseBulkEdit', () => {
  it('updates the target field only when the match field contains the expected value', () => {
    const cases = [makeCase('API-0001', '项目'), makeCase('API-0002', '成员')]

    const result = applyBulkCaseFieldUpdate(cases, {
      matchField: 'module',
      matchMode: 'contains',
      matchValue: '项目',
      targetField: 'priority',
      targetValue: 'P0'
    })

    expect(result.updated).toBe(1)
    expect(result.cases.map((testCase) => testCase.row.priority)).toEqual(['P0', 'P1'])
  })

  it('collects JSON paths from large fields and assigns a new value into rows and metadata', () => {
    const cases = [makeCase('API-0001', '项目')]

    const assignments = collectJsonFieldAssignments(cases)
    expect(assignments.map((item) => `${item.fieldKey}:${item.path}`)).toContain('queryParams:keyword')
    expect(assignments.map((item) => `${item.fieldKey}:${item.path}`)).toContain('body:filter.owner.id')

    const result = applyJsonFieldAssignment(cases, {
      fieldKey: 'body',
      path: 'filter.owner.id',
      value: 'u-2'
    })

    expect(result.updated).toBe(1)
    expect(JSON.parse(result.cases[0].row.body).filter.owner.id).toBe('u-2')
    expect(result.cases[0].metadata.body).toMatchObject({
      filter: {
        owner: {
          id: 'u-2'
        }
      }
    })
  })
})

function makeCase(caseId: string, module: string): SavedInterfaceCase {
  return {
    id: caseId,
    libraryId: `library-${caseId}`,
    savedAt: '2026-06-15T00:00:00.000Z',
    row: {
      caseId,
      project: 'Haitlify',
      module,
      interfaceName: '查询项目',
      method: 'GET',
      path: '/projects',
      title: `${module}-查询项目`,
      caseType: '正向',
      precondition: '',
      headers: '{}',
      pathParams: '{"projectId":"p-1"}',
      queryParams: '{"keyword":"旧项目"}',
      body: '{"filter":{"owner":{"id":"u-1"}}}',
      steps: '',
      expectedResult: '',
      assertions: '',
      expectedResponseBody: '{"code":0}',
      actualResponseBody: '',
      priority: 'P1',
      executionResult: '未执行',
      executor: '',
      executedAt: '',
      defectId: '',
      tags: '',
      sourceFile: 'openapi.json',
      remark: ''
    },
    metadata: {
      sourceSpecId: `openapi.json:${caseId}`,
      sourceFile: 'openapi.json',
      sourceOperationId: caseId,
      tag: module,
      method: 'GET',
      path: '/projects',
      baseUrlRef: '',
      environmentId: '',
      authProfileId: '',
      contentType: 'application/json',
      headers: {},
      pathParams: { projectId: 'p-1' },
      queryParams: { keyword: '旧项目' },
      body: {
        filter: {
          owner: {
            id: 'u-1'
          }
        }
      },
      expectedStatus: 200,
      assertions: ['响应状态码为 200'],
      expectedBodyRules: [],
      expectedResponseBody: { code: 0 },
      variableExtractions: [],
      dependsOnCaseIds: [],
      runOrder: 1,
      generationMeta: {
        granularity: 'risk',
        strategy: 'deterministic-risk-rules'
      },
      reviewMeta: {
        status: '待复核'
      },
      exportMeta: {
        apifoxReady: false
      }
    }
  }
}

describe('reviewed batch updates', () => {
  const rule: BatchRule = {
    mode: 'field', all: false, clear: false,
    fields: { matchField: 'module', matchMode: 'contains', matchValue: '消息', targetField: 'priority', targetValue: 'P0' }
  }
  function fixture(cases: SavedInterfaceCase[]) {
    let raw = JSON.stringify(cases)
    let writes = 0
    const storage = {
      getItem: () => raw,
      setItem(key: string, value: string) {
        expect(key).toBe(CASE_LIBRARY_STORAGE_KEY)
        raw = value
        writes++
      }
    }
    return { storage, read: () => JSON.parse(raw) as SavedInterfaceCase[], writes: () => writes }
  }
  it('excludes unchanged, unmatched and deselected rows across pages, and writes once', () => {
    const cases = Array.from({ length: 56 }, (_, i) => makeCase(String(i), i === 1 ? '其他' : '消息中心'))
    cases[3].row.priority = 'P0'
    const scope = [cases[0], cases[1], cases[3], cases[51], cases[55]]
    const preview = previewBatch(scope, rule)
    expect(preview.map(x => x.reason)).toEqual(['', '未匹配', '值相同', '', ''])
    const chosen = preview.filter(r => !r.reason && r.item !== cases[51]).map(r => r.item)
    const store = fixture(cases)
    replaceReviewedCases(store.storage, prepareBatch(chosen, rule))
    expect(store.writes()).toBe(1)
    store.read().forEach((item, i) => {
      if (i !== 0 && i !== 55) expect(item).toEqual(cases[i])
      else {
        expect(item.row.priority).toBe('P0')
        expect(item.metadata).toEqual(cases[i].metadata)
      }
    })
  })
  it('requires explicit all and explicit clear, and keeps equals distinct from contains', () => {
    const cases = [makeCase('1', '消息中心')]
    const empty = { ...rule, fields: { ...rule.fields, matchValue: '', targetValue: '' } }
    expect(previewBatch(cases, empty)[0].reason).toBe('未匹配')
    expect(previewBatch(cases, { ...empty, all: true })[0].reason).toBe('待填写')
    expect(previewBatch(cases, { ...rule, fields: { ...rule.fields, matchMode: 'equals' } })[0].reason).toBe('未匹配')
    expect(prepareBatch(cases, { ...empty, all: true, clear: true })[0].replacement.row.priority).toBe('')
  })
  it('updates only existing nested paths, including metadata, and treats missing and null differently', () => {
    const cases = [makeCase('1', '消息'), makeCase('2', '消息'), makeCase('3', '消息')]
    cases[1].row.body = '{}'
    cases[2].row.body = '{"filter":{"owner":{"id":null}}}'
    const json: BatchRule = { mode: 'json', clear: false, assignment: { fieldKey: 'body', path: 'filter.owner.id', value: 'u-2' } }
    expect(previewBatch(cases, json).map(r => [r.before, r.reason])).toEqual([['u-1', ''], ['', '路径不存在'], ['null', '']])
    expect(prepareBatch([cases[0]], json)[0].replacement.metadata.body).toMatchObject({ filter: { owner: { id: 'u-2' } } })
    expect(previewBatch(cases, { ...json, assignment: { ...json.assignment, path: 'constructor' } }).every(r => !!r.reason)).toBe(true)
  })
  it('rejects stale or conflicting writes before replacing any records', () => {
    const first = makeCase('1', '消息')
    const second = makeCase('2', '消息')
    const old = fixture([first, second])
    const changes = prepareBatch([first], rule)
    changes[0].original.row.title = '已变更'
    expect(() => replaceReviewedCases(old.storage, changes)).toThrow('已变化')
    expect(old.writes()).toBe(0)
    const pathRule: BatchRule = { ...rule, fields: { ...rule.fields, targetField: 'path', targetValue: '/new' } }
    second.libraryId = 'openapi.json:1:/new:正向'
    const collision = fixture([first, second])
    expect(() => replaceReviewedCases(collision.storage, prepareBatch([first], pathRule))).toThrow('标识冲突')
    expect(collision.writes()).toBe(0)
  })
})
