<script setup lang="ts">
import { RefreshCw, Download, ArrowLeft, Search, ArrowUpRight, Trash2, FileText, Braces, Monitor } from '@lucide/vue'
import { assistantReportKey } from '../../ui/assistantReport'
import { inject, watchEffect, computed, nextTick, onMounted, ref, watch } from 'vue'
import DefectFailureBanner from '../defects/DefectFailureBanner.vue'
import { useReports } from '../../ui/useReports'
import ScreenshotDomCompareDialog from './ScreenshotDomCompareDialog.vue'
import type { AutomationRunResult } from '../../domain/apiAutomation'
import { reportPassRate, filterReportHistory, reportResultKind, type ReportResultFilter, type HistoryKind, type HistoryOutcome } from '../../domain/reportView'

import ExecutionPanel from '../automation/ExecutionPanel.vue'
import ExecutionSections from '../automation/ExecutionSections.vue'
import ReportMeter from './ReportMeter.vue'
import DefectsView from './DefectsView.vue'
import { useDefects } from '../../ui/useDefects'
import './quality.css'

const defects = useDefects()
const reports = useReports()
const {
  refreshAutomationReports,
  reportExportFormat,
  selectedReportProject,
  automationReports,
  switchReportProject,
  filteredAutomationReports: projectReports,
  reportProjects,
  reportEnvironments,
  reportEnvironmentFilter,
  reportKeyword,
  selectedReportId,
  selectedAutomationReport,
  selectedReportSummaryItems,
  reportStatusFilter,
  filteredReportResults: statusResults,
  selectedReportKind,
  reportWebStepFilter,
  reportScreenshotPreviewVisible,
  reportScreenshotPreviewUrl,
  exportAutomationReport,
  exportFilteredAutomationReportsJson,
  removeAutomationReport,
  openReportResultLog,
  transferReportResultToDefect,
  openReportScreenshotPreview,
  closeReportScreenshotPreview,
  openReportScreenshotInNewWindow,
  filteredReportWebStepLogs,
  reportHtmlSnippet,
  reportScreenshotPath,
  reportTotals,
  reportOpenRequest,
  consumeReportOpenRequest
} = reports

const view = ref<'history' | 'report' | 'result'>('history')
const historyPage = ref(1)
const resultPage = ref(1)
const pageSize = 10
const reportType = ref<HistoryKind>('ALL')
const outcome = ref<HistoryOutcome>('ALL')
const resultKeyword = ref('')
const filteredAutomationReports = computed(() => filterReportHistory(projectReports.value, reportType.value, outcome.value))
const filteredReportResults = computed(() => {
  const term = resultKeyword.value.trim().toLowerCase()
  if (!term) return statusResults.value
  return statusResults.value.filter(row =>
    [row.name, row.caseId, row.sourceCaseId, row.module].join(' ').toLowerCase().includes(term))
})
const resetHistory = () => {
  reportType.value = 'ALL'
  outcome.value = 'ALL'
  reportEnvironmentFilter.value = 'ALL'
  reportKeyword.value = ''
}
const resultMetrics = [
  { key: 'total', label: '执行总数', filter: 'ALL' },
  { key: 'passed', label: '通过', filter: 'passed' },
  { key: 'failed', label: '失败', filter: 'failed' },
  { key: 'error', label: '错误', filter: 'error' }
] as const
const resultFilters = [
  { key: 'ALL', label: '全部' }, { key: 'ABNORMAL', label: '异常' },
  { key: 'passed', label: '通过' }, { key: 'failed', label: '失败' }, { key: 'error', label: '错误' }
] as const
const activeSection = ref('')
const resultBody = ref<HTMLElement>()
const resultViewport = ref({ top: 0, left: 0 })
const linkedOpen = ref(false)
const linkedSource = ref<'draft' | 'jira'>('draft')
const openFromResult = ref(false)
const links = computed(() => {
  const found = new Map<string, string>()
  const report = selectedAutomationReport.value
  if (!report || !report.project || defects.defectReadBlocked.value) return found
  // A legacy draft has no report id. Never guess when a case was run more than once.
  const counts = new Map<string, number>()
  for (const saved of automationReports.value) {
    if (saved.project !== report.project) continue
    for (const result of saved.results) counts.set(result.caseId, (counts.get(result.caseId) ?? 0) + 1)
  }
  const byId = new Map(report.results.map(result => [result.caseId, result]))
  for (const draft of defects.defectDrafts.value) {
    const id = draft.sourceReportCaseId
    if (draft.projectName !== report.project || counts.get(id) !== 1 ||
        !draft.sourceCaseId || byId.get(id)?.sourceCaseId !== draft.sourceCaseId) continue
    found.set(id, found.has(id) ? '' : draft.defectId)
  }
  return found
})
const historyScrollTop = ref(0)
const historyScrollLeft = ref(0)
const resultScrollTop = ref(0)
const resultScrollLeft = ref(0)
const detailOpenerId = ref<string>()
const historyOpenerId = ref<string>()
const selectedResult = ref<AutomationRunResult>()
const compareVisible = ref(false)
const compareTitle = ref('')
const compareScreenshot = ref('')
const compareDom = ref('')
const historyScrollEl = ref<HTMLElement>()
const resultsScrollEl = ref<HTMLElement>()

const resultPosition = computed(() => {
  const rows = filteredReportResults.value
  const index = rows.findIndex((row) => row.caseId === selectedResult.value?.caseId)
  return { index, total: rows.length }
})

const changePage = (scope: 'history' | 'results', direction: number) => {
  const target = scope === 'history' ? historyPage : resultPage
  target.value += direction
  const el = scope === 'history' ? historyScrollEl.value : resultsScrollEl.value
  if (el) el.scrollTop = 0
}
const historyPages = computed(() => Math.max(1, Math.ceil(filteredAutomationReports.value.length / pageSize)))
const visibleReports = computed(() => {
  const start = (historyPage.value - 1) * pageSize
  return filteredAutomationReports.value.slice(start, start + pageSize).map(report => ({ report, totals: reportTotals(report) }))
})
const resultPages = computed(() => Math.max(1, Math.ceil(filteredReportResults.value.length / pageSize)))
const visibleResults = computed(() => {
  const start = (resultPage.value - 1) * pageSize
  return filteredReportResults.value.slice(start, start + pageSize)
})
const resultStatusLabel = (status: string): string =>
  status === 'passed' ? '通过' : status === 'failed' ? '失败' : '错误'
const formatTime = (value: string): string => value.slice(0, 16).replace('T', ' ')
const selectedTotals = computed(() => selectedAutomationReport.value ? reportTotals(selectedAutomationReport.value) : { total: 0, passed: 0, failed: 0, error: 0 })
const assistantReport = inject(assistantReportKey, null)
if (assistantReport) watchEffect(onCleanup => {
  const report = selectedAutomationReport.value
  if (!report || view.value === 'history') return
  const { total, passed, failed, error } = selectedTotals.value
  assistantReport.value = {
    project: report.project,
    text: `报告 ${report.reportId}：共 ${total} 条，通过 ${passed}，失败 ${failed}，错误 ${error}。`
  }
  onCleanup(() => { assistantReport.value = null })
})

const resultTitle = computed(() => selectedResult.value?.name || '')
const resultKindLabel = computed(() => selectedReportKind.value === 'web' ? 'Web 自动化' : 'API 自动化')

// 双轴滚动位置在离开页面时直接读取容器实际位置（不只依赖 scroll 事件，
// 否则程序化滚动或快速点击会丢失位置）。
const rememberHistoryScroll = (event?: Event) => {
  const target = (event?.currentTarget as HTMLElement | undefined) ?? historyScrollEl.value
  if (!target) return
  historyScrollTop.value = target.scrollTop
  historyScrollLeft.value = target.scrollLeft
}
const rememberResultScroll = (event?: Event) => {
  const target = (event?.currentTarget as HTMLElement | undefined) ?? resultsScrollEl.value
  if (!target) return
  resultScrollTop.value = target.scrollTop
  resultScrollLeft.value = target.scrollLeft
}
const focusByTestId = async (testId: string | undefined) => {
  if (!testId) return
  await nextTick()
  await nextTick()
  const target = Array.from(document.querySelectorAll<HTMLElement>('[data-testid]'))
    .find((element) => element.dataset.testid === testId)
  target?.focus({ preventScroll: true })
}

const selectReport = (reportId: string, openerId?: string, filter: ReportResultFilter = 'ALL') => {
  rememberHistoryScroll()
  selectedReportId.value = reportId
  reportStatusFilter.value = filter
  resultKeyword.value = ''
  resultPage.value = 1
  resultScrollTop.value = 0
  resultScrollLeft.value = 0
  view.value = 'report'
  historyOpenerId.value = openerId || `open-report-${reportId}`
}
const openResult = (result: AutomationRunResult, openerId?: string) => {
  rememberResultScroll()
  activeSection.value = ''
  selectedResult.value = result
  reportWebStepFilter.value = 'ALL'
  detailOpenerId.value = openerId || `result-details-${result.caseId}`
  view.value = 'result'
}
const backToHistory = async () => {
  view.value = 'history'
  await nextTick()
  const scroll = historyScrollEl.value
  if (scroll) {
    scroll.scrollTop = historyScrollTop.value
    scroll.scrollLeft = historyScrollLeft.value
  }
  await focusByTestId(historyOpenerId.value)
}
const backToReport = async () => {
  view.value = 'report'
  await nextTick()
  const scroll = resultsScrollEl.value
  if (scroll) {
    scroll.scrollTop = resultScrollTop.value
    scroll.scrollLeft = resultScrollLeft.value
  }
  await focusByTestId(detailOpenerId.value)
}
const showCurrentLog = async () => {
  const result = selectedResult.value
  if (!result) return
  await backToReport()
  openReportResultLog(result.caseId)
}
const stepResult = (delta: number) => {
  const rows = filteredReportResults.value
  const current = rows.findIndex((row) => row.caseId === selectedResult.value?.caseId)
  const next = rows[current + delta]
  if (current < 0 || !next) return
  selectedResult.value = next
  reportWebStepFilter.value = 'ALL'
  const viewport = resultBody.value?.closest('.xp-body')
  if (viewport) viewport.scrollTop = 0
  // 上一条/下一条不改变发起本次进入的按钮：返回时仍聚焦最初点击的那一条操作。
}
const changeResultFilter = (filter: ReportResultFilter) => {
  reportStatusFilter.value = filter
  resultPage.value = 1
  resultScrollTop.value = 0
}
const openCompare = (row: AutomationRunResult) => {
  compareTitle.value = `截图与 DOM 对照 · ${row.name || row.caseId}`
  compareScreenshot.value = reportScreenshotPath(row)
  compareDom.value = reportHtmlSnippet(row)
  compareVisible.value = true
}
const transferDefect = async (row: AutomationRunResult) => {
  const id = links.value.get(row.caseId)
  if (!id) return transferReportResultToDefect(row)
  const record = defects.defectIssueRecords.value.find(item => item.sourceKind === 'draft' && item.draft.defectId === id)
  if (!record || !(await defects.confirmDiscardDefectChanges()) || links.value.get(row.caseId) !== id) return
  openFromResult.value = view.value === 'result'
  const viewport = resultBody.value?.closest('.xp-body')
  resultViewport.value = { top: viewport?.scrollTop ?? 0, left: viewport?.scrollLeft ?? 0 }
  linkedSource.value = defects.defectSource.value
  await defects.switchDefectSource('draft')
  defects.openDefectDetail(record)
  linkedOpen.value = true
}
watch(defects.detailDefect, value => {
  if (!value && linkedOpen.value) {
    linkedOpen.value = false
    if (linkedSource.value === 'jira') void defects.switchDefectSource('jira')
    if (!openFromResult.value) void focusByTestId(detailOpenerId.value)
    else void nextTick(() => {
      const viewport = resultBody.value?.closest('.xp-body')
      if (viewport) Object.assign(viewport, { scrollTop: resultViewport.value.top, scrollLeft: resultViewport.value.left })
    })
  }
})
watch([selectedReportProject, reportType, reportEnvironmentFilter, outcome, reportKeyword], () => {
  historyPage.value = 1
  if (historyScrollEl.value) historyScrollEl.value.scrollTop = 0
})
watch([resultKeyword, reportStatusFilter], () => {
  resultPage.value = 1
  if (resultsScrollEl.value) resultsScrollEl.value.scrollTop = 0
})


// App 的「查看报告」入口：一次性把用户带到整份报告层，随后回到常规列表优先。
const openRequestedReport = () => {
  if (!consumeReportOpenRequest()) return
  if (selectedReportId.value) selectReport(selectedReportId.value)
}
onMounted(openRequestedReport)
watch(reportOpenRequest, (request) => {
  if (request) openRequestedReport()
})

watch(filteredAutomationReports, () => {
  if (historyPage.value > historyPages.value) historyPage.value = historyPages.value
})
watch(filteredReportResults, () => {
  if (resultPage.value > resultPages.value) resultPage.value = resultPages.value
})
watch(selectedReportId, (id, previous) => {
  if (!id || (previous && !automationReports.value.some(report => report.reportId === previous))) {
    view.value = 'history'
  }
})
</script>


<template>
  <DefectFailureBanner v-if="!linkedOpen && view !== 'result'" />
  <section v-if="view === 'history'" class="report-page report-history-page quality-list" data-testid="report-history" aria-label="历史执行报告">
    <header class="settings-page-head report-head">
      <h1>执行报告 <small>{{ filteredAutomationReports.length }}</small></h1>
      <div class="toolbar">
        <el-button class="report-action-button report-action-button--secondary" @click="refreshAutomationReports"><RefreshCw :size="14" />刷新</el-button>
        <el-button class="report-action-button report-action-button--primary" data-testid="export-report-list-json"
          :disabled="!filteredAutomationReports.length" @click="exportFilteredAutomationReportsJson(reportType, outcome)">
          <Download :size="14" />导出列表 JSON
        </el-button>
      </div>
    </header>
    <div class="report-filter-panel" aria-label="报告历史筛选">
      <el-select :model-value="selectedReportProject" @change="switchReportProject" class="report-project-select" aria-label="选择项目">
        <el-option v-for="project in reportProjects" :key="project.value" :label="`${project.value}（${project.count}）`" :value="project.value" />
      </el-select>
      <el-select v-model="reportEnvironmentFilter" class="report-env-select" aria-label="选择环境">
        <el-option label="全部环境" value="ALL" />
        <el-option v-for="environment in reportEnvironments" :key="environment" :label="environment" :value="environment" />
      </el-select>
      <el-select v-model="reportType" aria-label="报告类型">
        <el-option label="全部类型" value="ALL" /><el-option label="API 自动化" value="api" /><el-option label="Web 自动化" value="web" />
      </el-select>
      <el-select v-model="outcome" aria-label="执行结果">
        <el-option label="全部结果" value="ALL" /><el-option label="有异常" value="abnormal" /><el-option label="全部通过" value="passed" />
      </el-select>
      <label class="report-search"><el-input v-model="reportKeyword" :prefix-icon="Search" clearable placeholder="搜索报告名称、编号或模块" aria-label="搜索报告名称" /></label>
      <button class="q-reset" @click="resetHistory">重置</button>
    </div>
    <section class="report-table-box report-history-box">
      <h2 class="studio-visually-hidden">历史报告</h2>
      <div ref="historyScrollEl" class="r-scroll" data-testid="history-scroll" tabindex="0" role="region" aria-label="历史报告表，可滚动" @scroll="rememberHistoryScroll">
        <table class="r-table history-table">
          <thead><tr><th>报告名称</th><th>类型</th><th>环境</th><th>通过率</th><th>通过 / 总数</th><th>执行时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="{ report, totals } in visibleReports" :key="report.reportId" class="q-row"
              @click="selectReport(report.reportId)">
              <td>
                <button class="r-name" :title="report.name" :data-testid="`open-report-${report.reportId}`" @click.stop="selectReport(report.reportId)">{{ report.name }}</button>
                <small>{{ report.reportId }}<span class="q-mobile"> · {{ report.environmentName }} · {{ reportResultKind(report) === 'web' ? 'Web' : 'API' }}</span></small>
              </td>
              <td><component :is="reportResultKind(report) === 'web' ? Monitor : Braces" :size="15" /> {{ reportResultKind(report) === 'web' ? 'Web 自动化' : 'API 自动化' }}</td>
              <td :title="report.environmentName">{{ report.environmentName }}</td>
              <td><ReportMeter :totals="totals" /></td>
              <td>
                {{ totals.passed }} / {{ totals.total }}
                <button v-if="totals.failed + totals.error" class="q-abnormal" :data-testid="`abnormal-${report.reportId}`"
                  :title="`失败 ${totals.failed} · 错误 ${totals.error}`"
                  @click.stop="selectReport(report.reportId, `abnormal-${report.reportId}`, 'ABNORMAL')">{{ totals.failed + totals.error }} 项异常</button>
                <span v-else-if="totals.total" class="q-pass">全部通过</span>
                <span v-else>暂无结果</span>
              </td>
              <td :title="formatTime(report.createdAt)">{{ formatTime(report.createdAt) }}</td>
              <td><div class="r-mini-actions">
                <button class="r-link" :data-testid="`open-report-link-${report.reportId}`"
                  @click.stop="selectReport(report.reportId, `open-report-link-${report.reportId}`)">查看报告 <ArrowUpRight :size="14" /></button>
                <button class="q-danger" :aria-label="`删除报告 ${report.name}`" title="删除报告" @click.stop="removeAutomationReport(report.reportId)"><Trash2 :size="14" /></button>
              </div></td>
            </tr>
            <tr v-if="!visibleReports.length"><td colspan="7" class="r-empty"><h3>{{ selectedReportProject ? '没有匹配的执行报告' : '请先选择项目' }}</h3><p>{{ selectedReportProject ? '请调整筛选条件或关键词。' : '选择项目后再查看历史报告与单条结果。' }}</p></td></tr>
          </tbody>
        </table>
      </div>
      <footer class="r-pagination"><span>共 {{ filteredAutomationReports.length }} 份</span><div><button :disabled="historyPage === 1" @click="changePage('history', -1)">上一页</button><span>{{ historyPage }} / {{ historyPages }}</span><button :disabled="historyPage === historyPages" @click="changePage('history', 1)">下一页</button></div></footer>
    </section>
  </section>

  <section v-else class="report-page report-detail-page quality-list" data-testid="report-detail" aria-label="整份报告">
    <header class="settings-page-head report-head">
      <div class="q-heading">
        <button class="r-back report-action-button report-action-button--back" data-testid="back-to-history" aria-label="返回报告列表" title="返回报告列表" @click="backToHistory"><ArrowLeft :size="16" /></button>
        <h1 :title="selectedAutomationReport?.name">{{ selectedAutomationReport?.name }}</h1>
      </div>
      <div class="toolbar"><el-select v-model="reportExportFormat" class="report-format-select" data-help="format"><el-option label="JSON" value="json" /><el-option label="HTML" value="html" /><el-option label="Markdown" value="md" /><el-option label="PDF" value="pdf" /><el-option label="CSV" value="csv" /></el-select><el-button class="report-action-button report-action-button--secondary" data-help="export" :disabled="!selectedAutomationReport" @click="selectedAutomationReport && exportAutomationReport(selectedAutomationReport, reportExportFormat)"><Download :size="14" />导出报告</el-button><el-button class="report-action-button report-action-button--danger" type="danger" plain :disabled="!selectedAutomationReport" @click="selectedAutomationReport && removeAutomationReport(selectedAutomationReport.reportId)">删除</el-button></div>
    </header>
    <div v-if="selectedAutomationReport" class="q-meta">
      <span>{{ selectedAutomationReport.reportId }}</span><span>{{ selectedAutomationReport.project }}</span>
      <span v-for="item in selectedReportSummaryItems" :key="item.label" :title="`${item.label} · ${item.value}`"
        :class="{ 'q-secondary': ['开始时间', '结束时间', '模块范围'].includes(item.label) }">
        {{ ['开始时间', '结束时间'].includes(item.label) ? item.label + ' ' : '' }}{{ item.value }}
      </span>
    </div>
    <div v-if="selectedAutomationReport" class="q-stats" aria-label="整份报告统计">
      <div><span>通过率</span><strong>{{ reportPassRate(selectedTotals) }}</strong></div>
      <button v-for="metric in resultMetrics" :key="metric.key" :class="metric.key" :data-testid="`report-stat-${metric.key}`"
        :aria-pressed="reportStatusFilter === metric.filter" @click="changeResultFilter(metric.filter)">
        <span>{{ metric.label }}</span><strong>{{ selectedTotals[metric.key] }}</strong>
      </button>
    </div>
    <section v-if="selectedAutomationReport" class="report-table-box">
      <header class="r-panel-head">
        <h2>用例结果</h2>
        <label class="report-search"><el-input v-model="resultKeyword" :prefix-icon="Search" clearable placeholder="搜索用例、编号或模块" aria-label="搜索用例结果" /></label>
        <div class="result-filter" role="group" aria-label="结果快捷筛选">
          <button v-for="entry in resultFilters" :key="entry.key" class="report-action-button report-action-button--filter"
            :data-help="entry.key === 'ABNORMAL' ? 'filter' : undefined" :data-testid="`result-filter-${entry.key.toLowerCase()}`" :aria-pressed="reportStatusFilter === entry.key" @click="changeResultFilter(entry.key)">{{ entry.label }}</button>
        </div>
      </header>
      <div ref="resultsScrollEl" class="r-scroll" data-testid="results-scroll" tabindex="0" role="region" aria-label="报告结果表，可滚动" @scroll="rememberResultScroll">
        <table class="r-table result-table">
          <thead><tr><th>用例名称</th><th>模块</th><th>状态</th><th>{{ selectedReportKind === 'api' ? '期望 / 实际' : '页面地址' }}</th><th>耗时</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="row in visibleResults" :key="row.caseId" class="q-row" @click="openResult(row)">
              <td><button class="r-name" :data-testid="`result-details-${row.caseId}`" :title="row.name" @click.stop="openResult(row)">{{ row.name }}</button><small>{{ row.caseId }}</small></td>
              <td :title="row.module">{{ row.module }}</td>
              <td><span class="q-state" :class="row.status">{{ resultStatusLabel(row.status) }}</span></td>
              <td v-if="selectedReportKind === 'api'">{{ row.expectedStatus }} / <span :class="{ 'q-error': row.actualStatus !== row.expectedStatus }">{{ row.actualStatus ?? '—' }}</span></td>
              <td v-else :title="row.path">{{ row.path }}</td>
              <td>{{ row.durationMs }} ms</td>
              <td><div class="r-mini-actions">
                <button class="r-link" data-help="inspect" :data-testid="`result-open-${row.caseId}`" @click.stop="openResult(row, `result-open-${row.caseId}`)">查看详情</button>
                <button class="r-link" data-help="log" :data-testid="`result-log-${row.caseId}`" @click.stop="openReportResultLog(row.caseId)">日志</button>
                <button v-if="row.status !== 'passed'" class="r-link" :data-help="links.get(row.caseId) ? undefined : 'defect'" :data-testid="`defect-${row.caseId}`"
                  @click.stop="detailOpenerId = `defect-${row.caseId}`; transferDefect(row)">{{ links.get(row.caseId) ? '查看缺陷' : '转缺陷' }}</button>
              </div></td>
            </tr>
          <tr v-if="!visibleResults.length"><td colspan="6" class="r-empty"><h3>当前没有此类结果</h3><p>报告总计保持不变，可恢复全部结果查看。</p><button class="r-link" @click="resultKeyword = ''; changeResultFilter('ALL')">查看全部结果</button></td></tr>
        </tbody></table>
      </div>
      <footer class="r-pagination"><span>当前 {{ filteredReportResults.length }} 条结果 · 报告 {{ selectedTotals.total }} 条</span><div><button :disabled="resultPage === 1" @click="changePage('results', -1)">上一页</button><span>{{ resultPage }} / {{ resultPages }}</span><button :disabled="resultPage === resultPages" @click="changePage('results', 1)">下一页</button></div></footer>
    </section>
  </section>

  <el-drawer v-if="view === 'result' && selectedResult && !linkedOpen" :model-value="true"
    class="xp-drawer quality-drawer" title="单条执行结果详情" :with-header="false" size="min(625px, 100vw)" :before-close="backToReport">
    <ExecutionPanel title="单条执行结果详情" :icon="FileText" class="report-result-page" data-testid="report-result-detail" @close="backToReport">
      <DefectFailureBanner />
      <div ref="resultBody" data-testid="result-content" class="q-result">
        <div class="xp-meta"><strong :data-status="selectedResult.status">{{ resultStatusLabel(selectedResult.status) }}</strong>
          <span>{{ selectedResult.caseId }}</span><span>{{ resultKindLabel }}</span><span>{{ selectedResult.durationMs }} ms</span>
        </div>
        <h3 class="xp-name">{{ resultTitle }}</h3>
        <p v-if="selectedResult.sourceCaseId" class="xp-property">来源用例 · {{ selectedResult.sourceCaseId }}</p>
        <div class="q-quick">
          <p class="xp-property">{{ selectedAutomationReport?.project }} / {{ selectedResult.module }} · {{ selectedAutomationReport?.environmentName }}</p>
          <button class="xp-link" @click="showCurrentLog">查看日志</button>
        </div>
        <p v-if="selectedResult.errorMessage" class="xp-issue">{{ selectedResult.errorMessage }}</p>
        <ExecutionSections v-model="activeSection" v-slot="{ active }" :labels="selectedReportKind === 'api' ? ['断言结果', '请求与响应', '执行日志'] : ['Web 步骤与日志', '截图 / DOM 证据']">
          <p class="xp-property">{{ selectedReportKind === 'web' ? '页面' : '接口' }} · {{ selectedResult.path }}</p>
          <section v-if="selectedResult && selectedReportKind === 'api'" v-show="active === '断言结果'" class="r-detail-section"><dl class="report-meta"><div><dt>期望 HTTP 状态</dt><dd>{{ selectedResult.expectedStatus }}</dd></div><div><dt>实际 HTTP 状态</dt><dd>{{ selectedResult.actualStatus ?? '无响应' }}</dd></div><div v-if="selectedResult.responseBodyMatch"><dt>响应体匹配</dt><dd>{{ selectedResult.responseBodyMatch.matched }} / {{ selectedResult.responseBodyMatch.expected }}</dd></div><div v-if="selectedResult.request.assertions.length"><dt>业务断言</dt><dd>{{ selectedResult.request.assertions.join('；') }}</dd></div></dl><p v-if="selectedResult.status === 'error'">执行错误：无有效响应，断言未完成。</p></section>
          <section v-if="selectedResult && selectedReportKind === 'api'" v-show="active === '请求与响应'" class="r-detail-section"><pre class="r-code">{{ JSON.stringify({ request: selectedResult.request, response: selectedResult.actualResponseBody === undefined ? selectedResult.responseBody : selectedResult.actualResponseBody, expectedStatus: selectedResult.expectedStatus, actualStatus: selectedResult.actualStatus }, null, 2) }}</pre></section>
          <section v-if="selectedResult && selectedReportKind === 'api'" v-show="active === '执行日志'" class="r-detail-section"><div v-if="selectedResult.stepLogs?.length" class="report-web-step-items"><div v-for="step in selectedResult.stepLogs" :key="step.stepId" class="report-web-step-item"><span>{{ step.name }}</span><code>{{ step.action }} {{ step.target }}</code><span class="r-tag" :class="step.status">{{ resultStatusLabel(step.status) }}</span><span>{{ step.durationMs }} ms</span></div></div><p v-else>该接口结果未记录步骤日志。</p><p v-if="selectedResult.errorMessage" class="report-web-step-error">{{ selectedResult.errorMessage }}</p></section>
          <section v-if="selectedResult && selectedReportKind === 'web'" v-show="active === 'Web 步骤与日志'" class="r-detail-section"><div class="result-filter" role="group" aria-label="步骤筛选"><button class="report-action-button report-action-button--filter" :aria-pressed="reportWebStepFilter === 'ALL'" @click="reportWebStepFilter = 'ALL'">全部步骤</button><button class="report-action-button report-action-button--filter" :aria-pressed="reportWebStepFilter === 'FAILED'" @click="reportWebStepFilter = 'FAILED'">只看失败步骤</button></div><div v-if="filteredReportWebStepLogs(selectedResult).length" class="report-web-step-items"><div v-for="step in filteredReportWebStepLogs(selectedResult)" :key="step.stepId" class="report-web-step-item"><span>{{ step.name }}</span><code>{{ step.target }}</code><span class="r-tag" :class="step.status">{{ resultStatusLabel(step.status) }}</span><span>{{ step.durationMs }} ms</span></div></div><p v-else>当前筛选下没有步骤日志。</p><p v-if="selectedResult.errorMessage" class="report-web-step-error">{{ selectedResult.errorMessage }}</p><p v-if="selectedResult.failedStepId" class="report-web-step-error">失败步骤：{{ selectedResult.failedStepId }}</p></section>
          <section v-if="selectedResult && selectedReportKind === 'web'" v-show="active === '截图 / DOM 证据'" class="r-detail-section"><div class="r-evidence-grid"><div v-if="reportScreenshotPath(selectedResult)" class="report-web-step-shot"><img :src="reportScreenshotPath(selectedResult)" alt="执行截图" /><button class="r-link" @click="openReportScreenshotPreview(reportScreenshotPath(selectedResult))">放大预览</button></div><pre v-if="reportHtmlSnippet(selectedResult)" class="r-code">{{ reportHtmlSnippet(selectedResult) }}</pre><p v-if="!reportScreenshotPath(selectedResult) && !reportHtmlSnippet(selectedResult)">当前结果没有截图或 DOM 证据。</p></div><button v-if="reportScreenshotPath(selectedResult) || reportHtmlSnippet(selectedResult)" class="r-link" @click="openCompare(selectedResult)">截图 / DOM 对照</button></section>
        </ExecutionSections>
      </div>
      <template #footer>
        <button class="xp-button" data-testid="back-to-report" @click="backToReport">返回整份报告</button>
        <div class="result-neighbors">
          <button data-testid="previous-result" :disabled="resultPosition.index <= 0" @click="stepResult(-1)">上一条</button>
          <span>{{ resultPosition.index + 1 }} / {{ resultPosition.total }}</span>
          <button data-testid="next-result" :disabled="resultPosition.index >= resultPosition.total - 1" @click="stepResult(1)">下一条</button>
        </div>
        <button v-if="selectedResult.status !== 'passed'" class="xp-button primary" @click="transferDefect(selectedResult)">{{ links.get(selectedResult.caseId) ? '查看关联缺陷' : '转缺陷' }}</button>
      </template>
    </ExecutionPanel>
  </el-drawer>
  <DefectsView v-if="linkedOpen" detail-only />
  <el-dialog class="report-detail-dialog" v-model="reportScreenshotPreviewVisible" title="失败截图预览" width="960px" @closed="closeReportScreenshotPreview"><img v-if="reportScreenshotPreviewUrl" class="report-screenshot-dialog-image" :src="reportScreenshotPreviewUrl" alt="失败截图大图" /><template #footer><div class="drawer-actions"><el-button class="report-action-button report-action-button--secondary" @click="closeReportScreenshotPreview">关闭</el-button><el-button class="report-action-button report-action-button--primary" type="primary" @click="openReportScreenshotInNewWindow">新窗口打开</el-button></div></template></el-dialog>
  <ScreenshotDomCompareDialog class="report-detail-compare-dialog" v-model:visible="compareVisible" :title="compareTitle" :screenshot-path="compareScreenshot" :html-snippet="compareDom" />
</template>

<style src="../../styles/report-detail-controls.css"></style>
