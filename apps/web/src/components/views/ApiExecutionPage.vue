<script setup lang="ts">
import '../automation/execution-controls.css'
import { computed, ref, toRefs } from 'vue'
import type { ApiExecutionPageModel } from '../../ui/apiExecutionPageModel'
import { Bug, FileText, Download, Play, Settings, SlidersHorizontal, Trash2, LockKeyhole, ChevronRight, CircleCheck } from '@lucide/vue'
import ApiRunMonitorView from '../../components/automation/ApiRunMonitorView.vue'
import ExecutionPanel from '../automation/ExecutionPanel.vue'
import ApiAutomationCaseTable from '../../components/automation/ApiAutomationCaseTable.vue'
const props = defineProps<{ model: ApiExecutionPageModel }>()
const { automationKind, apiRunMonitor, returnApiRunPreparation, openReportsModule, apiAutomationWorkspaceMode, filteredAutomationCases, canEdit, openEnvironmentManagement, automationConfigVisible, enterApiRunMonitor, apiAutomationRunning, apiRunConfirming, executeAllAutomationCases, apiExecutionScopeLabel, exportAutomationJson, automationCases, automationProjects, automationModules, automationFilter, switchAutomationProject, automationMethods, hasFilteredDesignOriginAutomationCases, webAutomationRunning, transferFilteredDesignAutomationResultsToDefects, failedDesignOriginSummary, designOriginFailureExpanded, exportDesignOriginSummary, activeAutomationRunSummary, deleteAutomationByScope, automationSelection, automationResultMap, defectDraftByReportCaseId, defectStatusLabel, defectStatusTagType, openAutomationCurlPreview, openAutomationLog, transferAutomationResultToDefect, deleteAutomationCase, executionEnvironmentLibrary, selectExecutionEnvironment, openEnvironmentEditor, responseBodyMatchThreshold, automationRunMode, apiRunCountValue, apiRunCountMin, stepApiRunCount, apiRunCountInput, onApiRunCountInput, commitApiRunCount, apiRunCountError } = toRefs(props.model)
const apiRunMonitorRef = ref<InstanceType<typeof ApiRunMonitorView>>()
const apiPreparationElement = ref<HTMLElement>()
const apiMonitorEntry = ref<HTMLElement>()
defineExpose({
  focusHeading: () => apiRunMonitorRef.value?.focusHeading(),
  preparationScroll: () => apiPreparationElement.value?.querySelector<HTMLElement>('.el-scrollbar__wrap'),
  focusMonitorEntry: () => apiMonitorEntry.value?.focus({ preventScroll: true })
})
const resetInvalidCount = () => {
  if (apiRunCountError.value) commitApiRunCount.value(String(apiRunCountValue.value))
}
const countLabel = computed(() => automationRunMode.value === 'concurrent' ? '并发数' : '循环次数')
const activeAddress = computed(() => executionEnvironmentLibrary.value.environments
  .find(env => env.id === executionEnvironmentLibrary.value.activeEnvironmentId)?.baseUrl)
</script>

<template>

        <ApiRunMonitorView
          v-if="automationKind === 'api' && apiRunMonitor"
          v-show="apiAutomationWorkspaceMode === 'monitor'"
          ref="apiRunMonitorRef"
          :monitor="apiRunMonitor"
          @return-preparation="returnApiRunPreparation"
          @open-report="openReportsModule"
        />
        <header v-if="automationKind === 'api'" v-show="apiAutomationWorkspaceMode === 'prepare'" class="topbar automation-topbar">
          <div class="automation-topbar__title">
            <h1>API 自动化</h1>
            <p v-if="automationSelection.length" class="automation-topbar__subtitle">
              已勾选 {{ automationSelection.length }} 条用例
            </p>
          </div>
          <div class="toolbar">
            <el-button :disabled="!canEdit" @click="openEnvironmentManagement('api')">
              <SlidersHorizontal :size="14" />
              环境配置
            </el-button>
            <el-button @click="automationConfigVisible = true">
              <Settings :size="14" />
              运行配置
            </el-button>
            <button v-if="apiRunMonitor" ref="apiMonitorEntry" type="button" class="api-preparation-monitor-entry" data-testid="api-monitor-entry" @click="enterApiRunMonitor">返回运行监控 ↗</button>
            <el-button v-if="automationKind === 'api'" type="primary" :loading="apiAutomationRunning || apiRunConfirming" :disabled="!canEdit || apiAutomationRunning || apiRunConfirming || filteredAutomationCases.length === 0" @click="executeAllAutomationCases">
              <Play :size="14" />
              {{ apiExecutionScopeLabel }}
            </el-button>
            <el-button @click="openReportsModule">
              <FileText :size="14" />
              查看报告
            </el-button>
            <el-button @click="exportAutomationJson">
              <Download :size="14" />
              导出用例
            </el-button>
          </div>
        </header>

        <section
          v-if="automationKind === 'api'"
          v-show="apiAutomationWorkspaceMode === 'prepare'"
          ref="apiPreparationElement"
          class="automation-workspace"
        >
          <div class="library-metrics automation-metrics">
            <div class="metric-card">
              <span>自动化用例数</span>
              <strong>{{ automationCases.length }}</strong>
            </div>
            <div class="metric-card">
              <span>项目数</span>
              <strong>{{ automationProjects.length }}</strong>
            </div>
            <div class="metric-card">
              <span>模块数</span>
              <strong>{{ automationModules.length }}</strong>
            </div>
            <div class="metric-card">
              <span>当前筛选</span>
              <strong>{{ filteredAutomationCases.length }}</strong>
            </div>
          </div>

            <div class="case-panel automation-panel">
              <div class="panel-head stacked automation-panel-head">
                <div class="automation-control-row">
                  <div class="case-filters compact-toolbar automation-filter-row" data-kind="api">
                    <div class="filter-fields">
                      <el-select popper-class="execution-options" v-model="automationFilter.project" placeholder="项目" @change="switchAutomationProject">
                        <el-option label="全部项目" value="ALL" />
                        <el-option v-for="project in automationProjects" :key="project.value" :label="project.value" :value="project.value" />
                      </el-select>
                      <el-select popper-class="execution-options" v-model="automationFilter.module" placeholder="模块">
                        <el-option label="全部模块" value="ALL" />
                        <el-option v-for="module in automationModules" :key="module.value" :label="module.value" :value="module.value" />
                      </el-select>
                      <el-select popper-class="execution-options" v-model="automationFilter.method" placeholder="方法">
                        <el-option label="全部方法" value="ALL" />
                        <el-option v-for="method in automationMethods" :key="method" :label="method" :value="method" />
                      </el-select>
                      <el-input
                        class="web-automation-keyword"
                        v-model="automationFilter.keyword"
                        clearable
                        placeholder="搜索自动化用例 / 期望状态"
                      />
                    </div>
                  </div>
                  <div class="panel-action-bar automation-panel-actions">
                    <div class="panel-action-main">
                    <div
                      v-if="hasFilteredDesignOriginAutomationCases"
                      class="action-cluster action-cluster-accent"
                    >
                      <el-button
                        type="primary"
                        plain
                        :loading="automationKind === 'api' ? apiAutomationRunning : webAutomationRunning"
                        @click="executeAllAutomationCases"
                      >
                        <Play :size="16" />
                        执行设计稿来源
                      </el-button>
                      <el-button
                        type="warning"
                        plain
                        @click="transferFilteredDesignAutomationResultsToDefects"
                      >
                        <Bug :size="16" />
                        失败批量转缺陷
                      </el-button>
                      <button
                        v-if="failedDesignOriginSummary.total > 0"
                        type="button"
                        class="design-origin-failure-summary"
                        @click="designOriginFailureExpanded = !designOriginFailureExpanded"
                      >
                        失败 {{ failedDesignOriginSummary.failed }} · 错误 {{ failedDesignOriginSummary.error }}
                      </button>
                      <el-button
                        plain
                        @click="exportDesignOriginSummary"
                      >
                        <Download :size="16" />
                        导出设计稿报表
                      </el-button>
                    </div>
                    </div>
                    <div v-if="automationKind === 'api'" class="action-cluster action-cluster-danger">
                      <div v-if="activeAutomationRunSummary.total" class="summary-tags summary-tags-inline">
                        <el-tag type="info">总数 {{ activeAutomationRunSummary.total }}</el-tag>
                        <el-tag type="success">通过 {{ activeAutomationRunSummary.passed }}</el-tag>
                        <el-tag type="danger">失败 {{ activeAutomationRunSummary.failed }}</el-tag>
                        <el-tag type="warning">错误 {{ activeAutomationRunSummary.error }}</el-tag>
                      </div>
                      <el-button @click="deleteAutomationByScope({ project: automationFilter.project !== 'ALL' ? automationFilter.project : undefined, module: automationFilter.module !== 'ALL' ? automationFilter.module : undefined })">
                        <Trash2 :size="16" />
                        删除当前范围
                      </el-button>
                    </div>
                  </div>
                </div>
              </div>
            <ApiAutomationCaseTable
              v-if="automationKind === 'api'"
              :cases="filteredAutomationCases"
              :selection="automationSelection"
              :result-map="automationResultMap"
              :defect-draft-by-report-case-id="defectDraftByReportCaseId"
              :defect-status-label="defectStatusLabel"
              :defect-status-tag-type="defectStatusTagType"
              @update:selection="automationSelection = $event"
              @open-curl="openAutomationCurlPreview($event)"
              @open-log="openAutomationLog($event)"
              @transfer-defect="transferAutomationResultToDefect($event)"
              @delete-case="deleteAutomationCase($event)"
            />
          </div>
        </section>
        <el-drawer v-model="automationConfigVisible" class="automation-config-drawer xp-drawer" :with-header="false"
          size="min(524px, 100vw)" title="API 运行配置" append-to-body @close="resetInvalidCount">
          <ExecutionPanel title="API 运行配置" :icon="SlidersHorizontal" @close="automationConfigVisible = false">
            <section class="xp-group">
              <div class="xp-between">
                <h3>运行环境</h3>
                <button type="button" class="xp-link" @click="openEnvironmentEditor(undefined, 'api')">
                  环境配置 <ChevronRight :size="15" />
                </button>
              </div>
              <el-select
                :model-value="executionEnvironmentLibrary.activeEnvironmentId"
                aria-label="API 运行环境"
                popper-class="execution-options"
                @change="(value: string) => selectExecutionEnvironment(value, 'api')"
              >
                <el-option v-for="environment in executionEnvironmentLibrary.environments"
                  :key="environment.id" :label="environment.name" :value="environment.id" />
              </el-select>
              <div class="xp-address"><LockKeyhole :size="13" aria-label="只读" />{{ activeAddress || '未配置环境地址' }}</div>
            </section>
            <section class="xp-group">
              <h3>执行参数</h3>
              <div class="execution-control-group execution-control-group-mode">
                <span>执行方式</span>
                <div class="execution-control-row">
                  <el-segmented
                    v-model="automationRunMode"
                    :options="[
                      { label: '顺序', value: 'sequential' },
                      { label: '并发', value: 'concurrent' },
                      { label: '按模块', value: 'module' }
                    ]"
                  />
                </div>
              </div>
              <div class="execution-control-group execution-control-group-count">
                <span>{{ countLabel }}</span>
                <div class="execution-control-row">
                  <div class="api-run-count-stepper" data-testid="api-run-count-stepper">
                    <button
                      type="button"
                      class="api-run-count-stepper__button"
                      :aria-label="`减少${countLabel}`"
                      :disabled="apiRunCountValue <= apiRunCountMin"
                      @click="stepApiRunCount(-1)"
                    >−</button>
                    <input
                      :value="apiRunCountInput"
                      class="api-run-count-stepper__input"
                      type="text"
                      inputmode="numeric"
                      :aria-label="countLabel"
                      :aria-invalid="!!apiRunCountError"
                      :aria-describedby="apiRunCountError ? 'api-count-error' : undefined"
                      data-testid="api-run-count-input"
                      @input="onApiRunCountInput"
                      @blur="commitApiRunCount()"
                    />
                    <button
                      type="button"
                      class="api-run-count-stepper__button"
                      :aria-label="`增加${countLabel}`"
                      @click="stepApiRunCount(1)"
                    >+</button>
                  </div>
                  <small v-if="apiRunCountError" id="api-count-error" class="api-run-count-error" role="alert">{{ countLabel }}必须是正整数</small>
                </div>
              </div>
            </section>
            <section class="xp-group">
              <div class="xp-between">
                <h3>返回体一致度</h3>
                <output>{{ responseBodyMatchThreshold }}%</output>
              </div>
              <div class="xp-range">
                <span>0%</span>
                <el-slider v-model="responseBodyMatchThreshold" :min="0" :max="100" :step="5"
                  aria-label="返回体一致度" :format-tooltip="(value: number) => `${value}%`" />
                <span>100%</span>
              </div>
            </section>
            <template #footer>
              <span class="xp-hint"><CircleCheck :size="15" />{{ apiRunCountError ? '保留上次有效值' : '修改后立即生效' }}</span>
              <button type="button" class="xp-button primary" @click="automationConfigVisible = false">完成</button>
            </template>
          </ExecutionPanel>
        </el-drawer>

</template>

<style scoped>
/* 执行模块统一页头：与 Web / 环境配置共享同一标题、副标题、留白与控件语言（仅本页作用域） */
:global(.workbench__pane--api:has(> .automation-topbar)) {
  background: #f7f8fa;
}

.automation-topbar {
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding: 16px 24px 12px;
  border-bottom: 0;
  background: transparent;
}

.automation-topbar__title {
  display: grid;
  gap: 4px;
  min-width: 0;
  max-width: 660px;
  padding-block: 0;
}

.automation-topbar__title h1 {
  margin: 0;
  color: #222936;
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.6px;
  line-height: 1.35;
}

.automation-topbar__subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: #6c7480;
}

.automation-topbar .toolbar {
  display: flex;
  flex: 0 1 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.automation-topbar .toolbar .el-button {
  margin-left: 0;
}

.automation-topbar .toolbar :deep(.el-button > span) { gap: 5px; }
@media (min-width: 901px) {
  .automation-topbar .toolbar .el-button:not(.is-link):not(.is-text) { font-size: 13px; }
  .automation-topbar .toolbar .el-button--primary { order: 1; }
}

/* 工作区：去掉旧浅绿渐变叠层，统一浅色画布 + 24px 留白 */
.automation-workspace {
  padding: 0 24px 16px;
  gap: 12px;
  background: transparent;
}

/* 指标条合并为单一白色摘要面板，减少卡片叠层 */
.automation-metrics {
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0;
  overflow: hidden;
  border: 1px solid #e2eeea;
  border-radius: 12px;
  background: #fff;
  box-shadow: none;
}

.automation-metrics .metric-card {
  min-height: 0;
  gap: 2px;
  padding: 10px 16px;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.automation-metrics .metric-card + .metric-card {
  border-left: 1px solid #eef3f1;
}

.automation-metrics .metric-card span {
  color: #54636a;
  font-size: 13px;
  line-height: 1.4;
}

.automation-metrics .metric-card strong {
  color: #1c3434;
  font-size: 22px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1.2;
}

.automation-panel {
  border: 1px solid #e2eeea;
  border-radius: 12px;
  background: #fff;
  box-shadow: none;
}

.automation-panel .automation-panel-head {
  gap: 8px;
  padding: 10px 14px;
  background: #fff;
  border-bottom: 1px solid #eef3f1;
}

.automation-panel .automation-control-row {
  gap: 10px 14px;
}

.automation-panel .automation-filter-row .filter-fields {
  gap: 8px;
}

.automation-panel .automation-filter-row .filter-fields :deep(.el-select__wrapper),
.automation-panel .automation-filter-row .filter-fields :deep(.el-input__wrapper) {
  min-height: 34px;
  padding-inline: 10px;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 0 0 1px #e2eeea inset;
}

.automation-panel .automation-filter-row .filter-fields :deep(.el-select__wrapper.is-focused),
.automation-panel .automation-filter-row .filter-fields :deep(.el-input__wrapper.is-focus) {
  box-shadow: 0 0 0 1px #559b88 inset;
}

.automation-panel .automation-filter-row .filter-fields :deep(.el-select__selected-item),
.automation-panel .automation-filter-row .filter-fields :deep(.el-input__inner) {
  font-size: 13px;
  line-height: 1.2;
}

.automation-panel .automation-panel-actions .action-cluster-danger {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.api-run-count-stepper {
  display: inline-flex;
  align-items: stretch;
  min-height: 34px;
  border: 1px solid #e8ebee;
  border-radius: 20px;
  background: #fff;
  overflow: hidden;
}

.api-run-count-stepper__button {
  width: 34px;
  border: 0;
  background: transparent;
  color: #3f5a50;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}

.api-run-count-stepper__button:disabled {
  color: #b7bfc6;
  cursor: not-allowed;
}

.api-run-count-stepper__button:focus-visible {
  background: #edf2f0;
}

.api-run-count-stepper__input {
  width: 56px;
  border: 0;
  border-inline: 1px solid #eef1f4;
  text-align: center;
  font-size: 12px;
  color: #303740;
  background: #fff;
}

.api-run-count-stepper__input:focus {
  outline: 0;
  background: #fafcfb;
}

.api-run-count-error {
  margin-left: 8px;
  font-size: 11px;
  color: var(--color-danger, #b4423f);
}

@media (max-width: 900px) {
  .automation-topbar {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }

  .automation-topbar .toolbar {
    justify-content: flex-start;
  }
}

@media (max-width: 768px) {
  .automation-workspace {
    padding: 0 14px 18px;
    gap: 12px;
  }

  .automation-metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .automation-metrics .metric-card:nth-child(3) {
    border-left: 0;
  }

  .automation-metrics .metric-card:nth-child(n + 3) {
    border-top: 1px solid #eef3f1;
  }

  .automation-panel .automation-panel-head {
    padding: 10px 12px;
  }
}

@media (max-width: 640px) {
  .automation-config-drawer .execution-control-group-count .execution-control-row {
    flex-wrap: wrap;
  }

  .automation-config-drawer .execution-control-group-count .api-run-count-stepper {
    flex: none;
  }

  .automation-config-drawer .execution-control-group-count .api-run-count-error {
    flex-basis: 100%;
    margin-left: 0;
  }
}

@media (max-width: 640px) {
  .automation-topbar {
    padding: 14px 14px 12px;
    gap: 12px;
  }

  .automation-topbar__title h1 {
    font-size: 22px;
  }

  .automation-topbar .toolbar {
    justify-content: flex-start;
  }

  .automation-topbar .toolbar .el-button:not(.is-link):not(.is-text) {
    min-height: 38px;
    padding-inline: 5px;
    font-size: 12px;
  }

  .automation-topbar .toolbar .el-button--primary:not(.is-plain):not(.is-link):not(.is-text) {
    order: 3;
    flex: 1 1 100%;
  }

  .automation-panel .automation-filter-row .filter-fields :deep(.el-select__wrapper),
  .automation-panel .automation-filter-row .filter-fields :deep(.el-input__wrapper) {
    min-height: 38px;
  }

  .automation-panel .automation-control-row { flex-direction: column; gap: 6px; align-items: stretch; }
  .automation-panel .automation-control-row .automation-filter-row { flex: none; width: 100%; min-width: 0; }
  .automation-panel .automation-control-row .automation-panel-actions { flex: none; }
  .automation-panel .automation-control-row .automation-panel-actions .action-cluster-danger { margin-left: auto; }
}
@media (min-width: 375px) and (max-width: 640px) {
  .automation-topbar .toolbar .el-button:not(.el-button--primary) {
    flex: 1 0 calc(25% - 6px);
    min-width: 0;
  }
  .automation-topbar .toolbar .api-preparation-monitor-entry { order: 2; flex-basis: 100%; }
  .automation-panel .automation-control-row .automation-filter-row .filter-fields {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }
  .automation-panel .filter-fields :deep(.el-input) { grid-column: 1 / -1; }
  .automation-panel .filter-fields :deep(.el-select__wrapper) { padding-inline: 7px; min-height: 38px; }
  .automation-panel .filter-fields :deep(.el-select__selected-item) { font-size: 12px; }
}
</style>
