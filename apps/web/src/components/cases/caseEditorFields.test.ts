// @vitest-environment jsdom
import { computed, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { InterfaceCaseMetadata } from '../../domain/caseGenerator'
import { interfaceCaseFields } from '../../domain/caseTemplates'
import { defaultWebExecutionEnvironmentLibrary } from '../../domain/executionEnvironmentRepository'
import { createCaseEditor } from '../../ui/useCaseEditor'
import { apiFields, webFields } from './caseEditorFields'

function fixture() {
  const library = defaultWebExecutionEnvironmentLibrary()
  const editor = createCaseEditor({
    webExecutionEnvironmentLibrary: ref(library),
    activeWebExecutionEnvironment: computed(() => library.environments[0]),
    localStorage, refreshSavedCases: vi.fn(), interfaceFields: computed(() => interfaceCaseFields)
  })
  return { library, editor }
}

describe('case editor field coverage', () => {
  it('renders every visible API field exactly once including configured extensions', () => {
    const custom = { ...interfaceCaseFields[0], key: 'externalId', label: '外部编号', type: 'textarea' as const }
    const visible = [...interfaceCaseFields, custom, { ...custom, key: 'hidden', visible: false }]
    const fields = apiFields({
      visibleEditableFields: visible, isMultilineField: type => ['json', 'textarea', 'tags'].includes(type),
      caseTypes: [{ name: '自定义场景', id: 'custom', enabled: true, appliesTo: 'interface' }]
    }).flatMap(g => g.fields)
    expect(fields.map(f => f.key).sort()).toEqual([...interfaceCaseFields.map(f => f.key), custom.key].sort())
    expect(fields.find(f => f.key === custom.key)).toMatchObject({ label: '外部编号', rows: 3 })
    expect(fields.find(f => f.key === 'caseType')?.options?.[0].value).toBe('自定义场景')
  })

  it('never leaks a custom field from a previous draft', () => {
    const { editor } = fixture()
    const row = editor.emptyEditRow()
    const metadata: InterfaceCaseMetadata = {
      sourceSpecId: 'spec', sourceFile: 'example.json', sourceOperationId: 'list', tag: 'example',
      method: 'GET', path: '/list', baseUrlRef: '', environmentId: '', authProfileId: '', contentType: 'application/json',
      headers: {}, pathParams: {}, queryParams: {}, body: undefined, expectedStatus: 200, assertions: [],
      expectedBodyRules: [], variableExtractions: [], dependsOnCaseIds: [], runOrder: 1,
      generationMeta: { granularity: 'basic', strategy: 'example' },
      reviewMeta: { status: '待复核' }, exportMeta: { apifoxReady: false }
    }
    const testCase = { id: 'first', metadata, row: { ...row, labelFromTemplate: 'first only' } }
    editor.openEdit(testCase)
    expect(editor.editRow).toHaveProperty('labelFromTemplate')
    editor.openEdit({ ...testCase, id: 'second', row })
    expect(editor.editRow).not.toHaveProperty('labelFromTemplate')
  })

  it('keeps Web design, script and runtime controls, including all browser and strategy values', () => {
    const { library } = fixture()
    const fields = webFields({ caseTypes: [], webExecutionEnvironmentLibrary: library }).flatMap(group => group.fields)
    expect(fields.map(f => f.key)).toEqual([
      'title', 'project', 'module', 'pageName', 'caseType', 'priority', 'naturalSteps', 'naturalExpectedResult',
      'remark', 'steps', 'locators', 'assertions', 'environmentId', 'startUrl', 'browser', 'viewport',
      'waitStrategy', 'screenshotStrategy', 'retryCount'
    ])
    const values = (key: string) => fields.find(f => f.key === key)?.options?.map(o => o.value)
    expect(values('browser')).toEqual(['chromium', 'chrome', 'msedge', 'firefox', 'webkit'])
    expect(values('waitStrategy')).toEqual(['load', 'domcontentloaded', 'networkidle'])
    expect(values('screenshotStrategy')).toEqual(['none', 'on_failure', 'always'])
    expect(values('priority')).toEqual(['P0', 'P1', 'P2'])
    expect(values('environmentId')).toEqual(library.environments.map(env => env.id))
  })
})
