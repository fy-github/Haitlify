<script setup lang="ts">
import ExecutionPanel from './ExecutionPanel.vue'
import ExecutionSections from './ExecutionSections.vue'
import { FileText } from '@lucide/vue'
import { computed, toRefs } from 'vue'
import type { ExecutionLogDrawerModel } from '../../ui/executionLogModel'
import WebStepEvidenceCard from './WebStepEvidenceCard.vue'
import ActionIrContent from './ActionIrContent.vue'
import { automationStatusLabel, automationStatusTagType, formatLogValue, reportStepEvidence, reportWebStepLogs } from '../../ui/automationFormat'
const props = defineProps<{ model: ExecutionLogDrawerModel }>()
const { automationLogVisible, selectedAutomationResult, selectedActionIrCase } = toRefs(props.model)

const hasDiagnostics = computed(() => {
  const result = selectedAutomationResult.value
  return result?.consoleErrors?.length || result?.pageErrors?.length || result?.failedRequests?.length || result?.pageHtmlSnippet
})
</script>

<template>
  <el-drawer v-model="automationLogVisible" class="web-automation-drawer web-automation-log-drawer xp-drawer"
    :with-header="false" size="min(650px, 100vw)" title="执行日志">
    <ExecutionPanel title="执行日志" :icon="FileText" @close="automationLogVisible = false">
      <template v-if="automationLogVisible && selectedAutomationResult">
        <div class="xp-meta">
          <strong :data-status="selectedAutomationResult.status">{{ automationStatusLabel(selectedAutomationResult.status) }}</strong>
          <span>{{ selectedAutomationResult.caseId }}</span><span>{{ selectedAutomationResult.module }}</span>
          <span>{{ selectedAutomationResult.durationMs }} ms</span>
        </div>
        <h3 class="xp-name">{{ selectedAutomationResult.name }}</h3>
        <code class="xp-url">{{ selectedAutomationResult.method }} {{ selectedAutomationResult.request.url }}</code>
        <p v-if="selectedAutomationResult.errorMessage" class="xp-issue">{{ selectedAutomationResult.errorMessage }}</p>
        <ExecutionSections v-if="selectedAutomationResult.method === 'WEB'" v-slot="{ active }"
          :key="`web-${selectedAutomationResult.caseId}`" :labels="['步骤日志', '步骤证据', 'Action IR', '页面异常', '执行摘要']">
          <div v-show="active === '步骤日志'">
            <div v-if="reportWebStepLogs(selectedAutomationResult).length" class="report-web-step-items">
              <div
                v-for="step in reportWebStepLogs(selectedAutomationResult)"
                :key="step.stepId"
                class="report-web-step-item expanded"
              >
                <strong>{{ step.name || step.action }}</strong>
                <el-tag :type="automationStatusTagType(step.status)" effect="light">
                  {{ automationStatusLabel(step.status) }}
                </el-tag>
                <span class="xp-duration">{{ step.durationMs }} ms</span>
                <code class="xp-step-target">{{ [step.phase, step.action, step.target].filter(Boolean).join(' · ') }}</code>
                <code v-if="step.pageUrl" class="xp-step-target">{{ step.pageUrl }}</code>
                <pre v-if="step.errorMessage" class="report-html-snippet">{{ step.errorMessage }}</pre>
              </div>
            </div>
            <p v-else class="xp-empty">未记录步骤日志。</p>
          </div>
          <div v-show="active === '步骤证据'">
            <p v-if="!reportStepEvidence(selectedAutomationResult).length && !selectedAutomationResult.screenshotPath" class="xp-empty">未记录步骤证据。</p>
            <a v-if="selectedAutomationResult.screenshotPath" :href="selectedAutomationResult.screenshotPath" target="_blank" rel="noreferrer">
              {{ selectedAutomationResult.screenshotPath }}
            </a>
            <WebStepEvidenceCard v-if="reportStepEvidence(selectedAutomationResult).length" :evidence="reportStepEvidence(selectedAutomationResult)" />
          </div>
          <div v-show="active === 'Action IR'">
            <ActionIrContent v-if="active === 'Action IR'" :actions="selectedActionIrCase?.actions" :steps="selectedActionIrCase?.steps" />
          </div>
          <div v-show="active === '页面异常'">
            <p v-if="!hasDiagnostics" class="xp-empty">本次执行未记录页面异常。</p>
            <div v-if="selectedAutomationResult.pageHtmlSnippet">
              <strong>页面片段</strong>
              <pre>{{ selectedAutomationResult.pageHtmlSnippet }}</pre>
            </div>
            <div v-if="selectedAutomationResult.consoleErrors?.length">
              <strong>控制台异常</strong>
              <pre>{{ formatLogValue(selectedAutomationResult.consoleErrors) }}</pre>
            </div>
            <div v-if="selectedAutomationResult.pageErrors?.length">
              <strong>页面异常</strong>
              <pre>{{ formatLogValue(selectedAutomationResult.pageErrors) }}</pre>
            </div>
            <div v-if="selectedAutomationResult.failedRequests?.length">
              <strong>失败请求</strong>
              <pre>{{ formatLogValue(selectedAutomationResult.failedRequests) }}</pre>
            </div>
          </div>
          <pre v-show="active === '执行摘要'">{{ formatLogValue({
            caseId: selectedAutomationResult.caseId, sourceCaseId: selectedAutomationResult.sourceCaseId,
            module: selectedAutomationResult.module, status: selectedAutomationResult.status,
            durationMs: selectedAutomationResult.durationMs, failedStepId: selectedAutomationResult.failedStepId,
            screenshotPath: selectedAutomationResult.screenshotPath
          }) }}</pre>
        </ExecutionSections>
        <ExecutionSections v-else v-slot="{ active }" :key="selectedAutomationResult.caseId"
          :labels="['执行摘要', '请求头', '请求体', '断言规则', '预期返回体', '实际返回体']">
          <pre v-if="active === '请求头'">{{ formatLogValue(selectedAutomationResult.request.headers) }}</pre>
          <pre v-else-if="active === '请求体'">{{ formatLogValue(selectedAutomationResult.request.body) }}</pre>
          <pre v-else-if="active === '断言规则'">{{ formatLogValue(selectedAutomationResult.request.assertions) }}</pre>
          <pre v-else-if="active === '预期返回体'">{{ formatLogValue(selectedAutomationResult.expectedResponseBody) }}</pre>
          <pre v-else-if="active === '实际返回体'">{{ formatLogValue(selectedAutomationResult.actualResponseBody === undefined ? selectedAutomationResult.responseBody : selectedAutomationResult.actualResponseBody) }}</pre>
          <pre v-else>{{ formatLogValue({
            caseId: selectedAutomationResult.caseId, expectedStatus: selectedAutomationResult.expectedStatus,
            actualStatus: selectedAutomationResult.actualStatus, durationMs: selectedAutomationResult.durationMs,
            responseBodyMatch: selectedAutomationResult.responseBodyMatch
          }) }}</pre>
        </ExecutionSections>
      </template>
      <p v-else class="xp-empty">未记录执行日志。</p>
      <template #footer><button type="button" class="xp-button" @click="automationLogVisible = false">关闭</button></template>
    </ExecutionPanel>
  </el-drawer>
</template>
