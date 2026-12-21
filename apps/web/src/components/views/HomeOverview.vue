<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Bug, ClipboardList } from '@lucide/vue'
import { homeOverview } from '../../domain/homeOverview'
import type { HomeWorkItem } from '../../domain/homeWorkbench'

const props = defineProps<{ items: readonly HomeWorkItem[]; project: string }>()
const now = ref(new Date())
let timer: number
onMounted(() => { timer = window.setInterval(() => { now.value = new Date() }, 60_000) })
onBeforeUnmount(() => window.clearInterval(timer))
// Re-evaluate immediately when a newly finished report arrives.
watch(() => props.items, () => { now.value = new Date() })
const metrics = computed(() => {
  // Refresh at midnight even if the workspace has stayed open.
  const data = homeOverview(props.items, props.project, now.value)
  const rate = data.rates[data.rates.length - 1]
  return [
    { label: '待执行用例', value: data.unexecuted, icon: ClipboardList, hint: '接口与 Web 用例库中标记为未执行的用例' },
    { label: '今日已执行', value: data.counts[data.counts.length - 1], series: data.counts, hint: '按报告结束时间统计近七日执行次数，含重复执行' },
    { label: '今日通过率', value: rate == null ? '—' : rate.toFixed(1) + '%', series: data.rates, hint: '近七日每日通过数占当日执行总数的比例' },
    { label: '待处理缺陷', value: data.defects, icon: Bug, hint: '当前待导出 Jira 的缺陷草稿' }
  ]
})

// Missing rates must break the line rather than imply a failed run.
function trend(values: (number | null)[]) {
  const max = Math.max(1, ...values.map(value => value ?? 0))
  return values.map((value, i) => value == null ? '' :
    `${values[i - 1] == null ? 'M' : 'L'}${i * 96 / (values.length - 1)} ${34 - 30 * value / max} h0.01`).join(' ')
}
</script>

<template>
  <dl class="overview" aria-label="工作概览">
    <div v-for="metric in metrics" :key="metric.label" :title="metric.hint">
      <dt>{{ metric.label }}</dt>
      <dd>{{ metric.value }}</dd>
      <component :is="metric.icon" v-if="metric.icon" aria-hidden="true" :stroke-width="1.5" />
      <svg v-else-if="metric.series && metric.series.some(value => value != null && value > 0)" viewBox="-2 0 100 38" role="img" :aria-label="metric.hint">
        <path :d="trend(metric.series)" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="2" fill="none" />
      </svg>
    </div>
  </dl>
</template>

<style scoped>
.overview {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin: 0 0 22px;
  padding: 16px 0;
  background: linear-gradient(115deg, #f7fcfa, white 60%);
  border: 1px solid #e2e9eb;
  border-radius: 18px;
}
.overview div { position: relative; padding: 0 clamp(12px, 1.6vw, 24px); container-type: inline-size; }
.overview div + div { border-left: 1px solid #e1ebe9; }
dt { color: #54636a; font-size: 13px; }
dd { margin: 6px 0 0; font-size: 28px; line-height: 1.2; font-weight: 600; letter-spacing: -.8px; color: #1c3434; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.overview svg { position: absolute; right: 9%; bottom: 4px; color: #15977b; }
.overview svg[role] { width: 31%; height: 38px; }
.overview div:last-child svg { color: #b87531; }
@container (max-width: 165px) { .overview svg { display: none; } }
@media (max-width: 800px) {
  .overview { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 16px; }
  .overview div:nth-child(3) { border: none; }
  dd { font-size: 23px; }
}
</style>
