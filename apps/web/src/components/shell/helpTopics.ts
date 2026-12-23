import { ListFilter, Bug, FileDown, Monitor, SlidersHorizontal, Bot, Search, Bell, ShieldCheck, BookOpenCheck, ChartNoAxesCombined, ListChecks, Settings2, Layers, ClipboardList, BookOpen } from '@lucide/vue'
import type { NavKey } from '../../domain/appNavigation'

export const targets = { filter: '异常', inspect: '查看详情', log: '日志', defect: '转缺陷', format: '导出格式', export: '导出报告' } as const
export type HelpTarget = keyof typeof targets
export interface Topic {
  id: string
  category: string
  icon: typeof BookOpen
  title: string
  summary: string
  steps: { label: string; text: string; target?: HelpTarget }[]
  note?: string
}

export const topics: Topic[] = [
  {
    id: 'abnormal', category: '执行报告', icon: ListFilter,
    title: '如何只看失败和错误的用例？', summary: '筛选异常、查看请求和执行日志',
    steps: [
      { label: '筛选异常', text: '在「用例结果」旁选择「异常」，同时显示失败和错误。', target: 'filter' },
      { label: '核对期望与实际结果', text: '先对比状态码，再点「查看详情」。API 用例可在「断言结果」查看具体差异。', target: 'inspect' },
      { label: '查找失败原因', text: '在「请求与响应」核对接口返回，或点「日志」查找错误发生的步骤。', target: 'log' }
    ],
    note: '失败和错误都计入异常。若结果少于预期，先检查搜索框里是否还有筛选词。'
  },
  {
    id: 'defect', category: '执行报告', icon: Bug,
    title: '怎样把异常结果转成缺陷？', summary: '从执行记录追溯到缺陷草稿',
    steps: [
      { label: '找到异常用例', text: '筛选失败或错误的记录，先核对异常现象。', target: 'filter' },
      { label: '选择「转缺陷」', text: '在对应行打开缺陷操作。如果显示「查看缺陷」，可直接核对已有记录。', target: 'defect' },
      { label: '核对草稿', text: '检查项目、摘要、优先级和来源用例，再按项目流程处理 Jira 导出。' }
    ],
    note: '创建本地草稿后，还需核对 Jira 导出或创建结果。'
  },
  {
    id: 'export', category: '执行报告', icon: FileDown,
    title: '如何导出这份报告？', summary: '选择格式、区分单份报告和列表',
    steps: [
      { label: '选择文件格式', text: '报告右上角支持 JSON、HTML、Markdown、PDF 和 CSV。', target: 'format' },
      { label: '导出报告', text: '点「导出报告」。若选择 PDF，请在打印窗口中确认保存。', target: 'export' },
      { label: '批量查看记录', text: '回到历史执行报告，用「导出列表 JSON」导出筛选后的列表。' }
    ],
    note: '分享报告前先检查其中是否包含请求参数等敏感信息。'
  },
  {
    id: 'evidence', category: '执行报告', icon: Monitor,
    title: 'Web 用例的截图在哪里？', summary: '查看执行步骤和截图证据',
    steps: [
      { label: '打开 Web 报告', text: '在质量交付里选择 Web 自动化报告。' },
      { label: '查看步骤', text: '点用例的「查看详情」，在「Web 步骤与日志」中定位异常步骤。' },
      { label: '核对证据', text: '切换到「截图 / DOM 证据」。可用内容取决于本次执行采集到的证据。' }
    ]
  },
  {
    id: 'environment', category: '环境配置', icon: SlidersHorizontal,
    title: '如何切换 API 和 Web 环境？', summary: '',
    steps: [
      { label: '选择测试方式', text: '进入测试执行的「环境配置」，点击标题旁的测试方式。' },
      { label: '选择环境', text: '按名称或地址搜索，选择目标环境，核对访问入口。' },
      { label: '返回执行准备', text: '保存配置后回到对应执行准备页，核对实际运行环境。' }
    ],
    note: '查看环境不会直接切换执行默认值。'
  },
  {
    id: 'assistant', category: 'AI 助手', icon: Bot,
    title: '怎样生成 Web 用例草稿？', summary: '',
    steps: [
      { label: '选择项目', text: '打开顶部 AI 助手，选择有权限的项目。' },
      { label: '提交需求', text: '选择「生成 Web 用例」，填写需求引用、原文、目标 URL 和版本。' },
      { label: '核对草稿', text: '请求就绪后查看草稿，人工核对并确认后才可生成 Runner JSON。' }
    ],
    note: '提交需求、生成草稿和实际执行是不同阶段。遇到结果未知时，先回读核对。'
  },
  {
    id: 'search', category: '全局搜索', icon: Search,
    title: '怎样按编号查找记录？', summary: '',
    steps: [
      { label: '打开搜索', text: '点击顶栏的放大镜，或按 ⌘ / Ctrl + K。' },
      { label: '输入编号', text: '输入用例或报告编号，也可组合项目名和模块名。' },
      { label: '预览', text: '用 ↑ ↓ 选择记录，回车预览，Esc 返回搜索结果。' }
    ]
  },
  {
    id: 'notification', category: '通知', icon: Bell,
    title: '为什么已读后仍然待处理？', summary: '',
    steps: [
      { label: '区分状态', text: '已读只表示查看过通知，待处理取决于任务或缺陷的当前状态。' },
      { label: '回到来源', text: '打开通知详情，前往对应任务或缺陷进行处理。' }
    ],
    note: '当前页面会话内保留已读记录。'
  },
  {
    id: 'conflict', category: '工作区', icon: ShieldCheck,
    title: '保存冲突或结果未知怎么办？', summary: '',
    steps: [
      { label: '保留当前内容', text: '先确认正在编辑的项目和记录，避免重复提交。' },
      { label: '核对结果', text: '按页面提供的刷新或回读入口核对最新状态，再决定是否重试。' },
      { label: '权限不足', text: '请管理员核对当前账号的项目访问范围。' }
    ]
  },
  {
    id: 'cases', category: '用例库', icon: BookOpenCheck,
    title: '怎样快速找到一条用例？', summary: '',
    steps: [
      { label: '缩小范围', text: '先选择正确的项目及用例类型。' },
      { label: '查找用例', text: '用名称、编号或模块定位记录，核对项目及版本后再编辑。' }
    ]
  },
  {
    id: 'overview', category: '团队 / 项目概览', icon: ChartNoAxesCombined,
    title: '为什么概览和项目记录数量不同？', summary: '项目范围与可见数据',
    steps: [
      { label: '核对范围', text: '查看「项目范围」当前选中的项目。概览只汇总当前工作区中能够明确归属到可访问项目的记录。' },
      { label: '检查项目权限', text: '点击刷新按钮重新检查项目访问权限。同名项目无法明确归属时，相关记录不会合并统计。' }
    ],
    note: '未接入数据或加载失败时，不能把缺失的统计当作零。'
  },
  {
    id: 'execution', category: '测试执行', icon: ListChecks,
    title: '执行前要核对哪些配置？', summary: '执行范围、环境和运行参数',
    steps: [
      { label: '确认测试方式', text: '在测试执行中选择 API 或 Web 自动化，确认项目和执行范围。' },
      { label: '检查环境', text: '核对执行准备页中选中的环境和运行参数。需要修改时打开「环境配置」。' },
      { label: '查看执行结果', text: '运行后在质量交付中查找对应报告，确认实际执行的用例和结果。' }
    ],
    note: '页面可访问或前端测试通过，不代表真实后端、认证或 Runner 已通过验收。'
  },
  {
    id: 'trace', category: '缺陷管理', icon: Bug,
    title: '如何核对缺陷的来源？', summary: '从草稿找到来源用例和执行记录',
    steps: [
      { label: '查看详情', text: '在质量交付中打开对应缺陷，核对项目和摘要。' },
      { label: '检查来源与追溯', text: '核对来源用例、执行记录、关联 Jira 及导出状态。' }
    ]
  },
  {
    id: 'settings', category: '设置中心', icon: Settings2,
    title: '为什么看不到部分设置？', summary: '账号与项目权限',
    steps: [
      { label: '核对当前账号', text: '从顶栏头像确认当前登录身份。' },
      { label: '检查可用设置', text: '模板、Jira 配置与用户管理按权限开放。缺少权限时，请联系管理员核对。' }
    ]
  },
  {
    id: 'home', category: '我的工作台', icon: Layers,
    title: '如何从工作台继续上次的工作？', summary: '当前项目、任务和报告',
    steps: [
      { label: '确认项目', text: '先核对当前项目，再查看执行任务和待处理记录。' },
      { label: '查找记录', text: '点击对应条目，或使用顶部全局搜索按名称、编号查找。' }
    ]
  },
  {
    id: 'history', category: '执行报告', icon: ClipboardList,
    title: '怎样找到有异常的报告？', summary: '查找历史报告，再查看异常结果',
    steps: [
      { label: '筛选报告', text: '在历史执行报告中将结果条件切换为「有异常」，也可以按项目和环境缩小范围。' },
      { label: '查看异常', text: '点击对应的异常数量，直接查看该报告的异常用例。' }
    ]
  },
  {
    id: 'local', category: '工作区', icon: BookOpen,
    title: '本地使用说明', summary: '导航与数据边界',
    steps: [
      { label: '切换模块', text: '顶部菜单切换模块，左侧进入子功能。窄屏使用顶部导航按钮。' },
      { label: '使用本地帮助', text: '帮助内容随前端提供。查看说明和定位按钮不会提交业务操作。' },
      { label: '核对结果', text: '以对应任务、执行报告和业务回执为准。' }
    ],
    note: '页面可访问或前端测试通过，不代表真实后端、认证或 Runner 已通过验收。'
  },
]

export const recommendations = {
  home: ['home', 'search', 'notification'],
  reports: ['abnormal', 'defect', 'export'],
  cases: ['cases', 'search', 'execution'],
  webCases: ['cases', 'assistant', 'execution'],
  api: ['cases', 'assistant', 'execution'],
  automation: ['execution', 'environment', 'history'],
  environments: ['environment', 'execution', 'conflict'],
  overview: ['overview', 'history', 'local'],
  defects: ['trace', 'defect', 'notification'],
  settings: ['settings', 'conflict', 'local'],
  caseTypes: ['settings', 'cases', 'conflict'],
  jiraConfig: ['settings', 'trace', 'defect'],
  users: ['settings', 'overview', 'local'],
  assistant: ['assistant', 'conflict', 'execution']
} satisfies Record<NavKey, string[]>

export function matchTopic(topic: Topic, query: string) {
  const fields = [topic.title, topic.summary, topic.category, ...topic.steps.flatMap(s => [s.label, s.text]), topic.note || '']
  const word = query.toLowerCase()
  const field = fields.find(value => value.toLowerCase().includes(word))
  if (!field) return
  if (field === topic.title) return topic.category
  const offset = Math.max(0, field.toLowerCase().indexOf(word) - 9)
  return (offset ? '…' : '') + field.slice(offset)
}
