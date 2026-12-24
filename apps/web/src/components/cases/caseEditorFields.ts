import type { CaseEditorDrawerModel } from '../../ui/caseEditorModel'
import type { FieldType } from '../../domain/caseTemplates'

export interface EditorField {
  key: string
  label: string
  type: FieldType | 'number'
  required?: boolean
  options?: { label: string; value: string }[]
  custom?: boolean
  rows?: number
  span: 2 | 3 | 4 | 6
  placeholder?: string
}
export interface EditorGroup { label: string; fields: EditorField[] }
const apiGroups = [
  ['用例设计', ['title', 'project', 'module', 'caseId', 'caseType', 'priority', 'precondition', 'steps', 'expectedResult']],
  ['接口请求', ['interfaceName', 'method', 'path', 'headers', 'pathParams', 'queryParams', 'body']],
  ['响应与断言', ['expectedResponseBody', 'actualResponseBody', 'assertions']],
  ['执行记录', ['executionResult', 'executor', 'executedAt', 'defectId', 'tags', 'sourceFile', 'remark']]
] as const

const options = (values: string[]) => values.map(value => ({ label: value, value }))
const priorities = options(['P0', 'P1', 'P2'])
const suggestions: Record<string, string[]> = {
  method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
  executionResult: ['未执行', '通过', '失败', '阻塞']
}

export function apiFields(model: Pick<CaseEditorDrawerModel, 'visibleEditableFields' | 'isMultilineField' | 'caseTypes'>): EditorGroup[] {
  const fields = new Map<string, EditorField>()
  for (const f of model.visibleEditableFields) {
    if (!f.visible) continue
    const key = f.key
    const multi = model.isMultilineField(f.type)
    const full = ['title', 'interfaceName', 'sourceFile', 'assertions', 'steps', 'precondition', 'expectedResult', 'remark']
    const short = ['project', 'module', 'caseId', 'method', 'executionResult', 'executor', 'executedAt']
    const values = key === 'caseType'
      ? model.caseTypes.filter(t => t.enabled && ['all', 'interface'].includes(t.appliesTo)).map(t => t.name)
      : suggestions[key]
    const choices = key === 'priority' ? priorities : Array.isArray(values) ? options(values) : undefined
    const rows = ['actualResponseBody', 'expectedResponseBody'].includes(key) ? 7 :
      ['precondition', 'expectedResult', 'tags'].includes(key) ? 2 : ['assertions', 'remark'].includes(key) ? 5 : 3
    fields.set(key, {
      ...f, options: multi ? undefined : choices, custom: true,
      span: full.includes(key) ? 6 : key === 'path' ? 4 : short.includes(key) ? 2 : 3,
      rows: multi ? rows : undefined
    })
  }
  const groups: EditorGroup[] = []
  for (const [label, keys] of apiGroups) {
    const items = keys.flatMap(key => fields.get(key) || [])
    for (const key of keys) fields.delete(key)
    if (items.length) groups.push({ label, fields: items })
  }
  if (fields.size) groups.push({ label: '扩展字段', fields: [...fields.values()] })
  return groups
}

export function webFields(model: {
  caseTypes: CaseEditorDrawerModel['caseTypes']
  webExecutionEnvironmentLibrary: { environments: { id: string; name: string }[] }
}): EditorGroup[] {
  const text = (key: keyof CaseEditorDrawerModel['webEditRow'], label: string, span: EditorField['span'] = 3,
    rows?: number, placeholder?: string): EditorField => ({ key, label, type: rows ? 'textarea' : 'text', span, rows, placeholder })
  return [
    { label: '用例设计', fields: [
      text('title', '用例标题', 6), text('project', '项目', 2), text('module', '模块', 2), text('pageName', '页面', 2),
      { ...text('caseType', '用例类型'), custom: true, options: options(model.caseTypes.filter(t => t.enabled && ['all', 'web_automation'].includes(t.appliesTo)).map(t => t.name)) },
      { ...text('priority', '优先级'), options: priorities },
      text('naturalSteps', '自然语言步骤', 6, 4, '按业务动作逐步描述，例如：进入日志管理页面；切换到权限控制；使用普通成员账号查看菜单'),
      text('naturalExpectedResult', '自然语言预期', 6, 3, '描述页面应出现或不应出现的元素、文案、顺序、权限结果'),
      text('remark', '备注', 6, 3)
    ] },
    { label: '自动化脚本', fields: [
      text('steps', '操作步骤', 6, 6), text('locators', '元素定位', 6, 4), text('assertions', '断言规则', 6, 4)
    ] },
    { label: '运行配置', fields: [
      { ...text('environmentId', '运行环境', 4), options: model.webExecutionEnvironmentLibrary.environments.map(e => ({ label: e.name, value: e.id })) },
      text('startUrl', '应用访问地址', 6, undefined, '/login 或完整 URL'),
      { ...text('browser', '浏览器'), options: [
        { label: 'Chromium', value: 'chromium' }, { label: 'Google Chrome', value: 'chrome' },
        { label: 'Microsoft Edge', value: 'msedge' }, { label: 'Firefox', value: 'firefox' }, { label: 'WebKit', value: 'webkit' }
      ] },
      text('viewport', '视口'),
      { ...text('waitStrategy', '等待策略'), options: options(['load', 'domcontentloaded', 'networkidle']) },
      { ...text('screenshotStrategy', '截图策略'), options: [
        { label: '不截图', value: 'none' }, { label: '失败截图', value: 'on_failure' }, { label: '每步截图', value: 'always' }
      ] },
      { ...text('retryCount', '失败重试次数'), type: 'number' }
    ] }
  ]
}
