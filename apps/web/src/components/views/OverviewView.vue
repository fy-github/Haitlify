<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Activity, Bug, ChevronRight, CircleCheck, ClipboardCheck, FolderKanban, Play, RefreshCw, Search, Users } from '@lucide/vue'
import type { HomeNavigateTarget } from '../../domain/homeWorkbench'
import { memberWorkload, overviewWindow, passRate, type Workload, type WorkspaceProject } from '../../domain/projectOverview'
import ExecutionPanel from '../automation/ExecutionPanel.vue'
import OverviewTrend from './OverviewTrend.vue'
import './overview.css'

export type OverviewStatus = 'unavailable' | 'loading' | 'empty' | 'forbidden' | 'error' | 'ready'
export interface OverviewCard {
  id: string
  title: string
  description: string
  dependencies: string[]
  value?: string
}
const props = withDefaults(defineProps<{
  status?: OverviewStatus
  cards?: readonly OverviewCard[]
  projects?: readonly WorkspaceProject[]
  errorMessage?: string
  availabilityChecked?: boolean
}>(), {
  status: 'unavailable', cards: () => [], projects: () => [],
  errorMessage: '概览数据暂时不可用，请稍后重试。', availabilityChecked: false
})
const emit = defineEmits<{ retry: []; navigate: [HomeNavigateTarget] }>()
const period = ref(7)
const project = ref('')
const query = ref('')
const sortOrder = ref<'none' | 'ascending' | 'descending'>('none')
const workload = ref<Workload>('byExecutor')
const drawer = ref<{ type: 'project' | 'member'; name: string }>()
const now = ref(new Date())
let timer: number
onMounted(() => { timer = window.setInterval(() => { now.value = new Date() }, 60_000) })
onBeforeUnmount(() => window.clearInterval(timer))
const local = computed(() => props.status === 'unavailable' && props.availabilityChecked && props.projects.length > 0)
const scope = computed(() => props.projects.filter(p => !project.value || p.name === project.value))
const summary = computed(() => overviewWindow(scope.value, period.value, now.value))
const visible = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  const filtered = summary.value.rows.filter(p => p.name.toLowerCase().includes(keyword))
  if (sortOrder.value === 'none') return filtered
  return filtered.sort((a, b) => (sortOrder.value === 'descending' ? -1 : 1) *
    ((a.total - a.passed) - (b.total - b.passed)))
})
const memberProjects = computed(() => {
  const active = drawer.value
  return active ? scope.value.filter(p => p[workload.value].has(active.name)) : []
})
const members = computed(() => memberWorkload(scope.value, workload.value))
const detail = computed(() => summary.value.rows.find(p => p.name === drawer.value?.name))
const periods = [7, 14, 30]
const retryLabels: Partial<Record<OverviewStatus, string>> = {
  unavailable: '重新检查数据可用性', forbidden: '重新检查权限', error: '重试加载'
}
const titles: Record<OverviewStatus, string> = {
  unavailable: '未接入真实统计数据', loading: '正在检查项目访问权限', empty: '暂无可用概览数据',
  forbidden: '项目访问被拒绝，当前没有权限查看概览', error: '概览数据加载失败', ready: '暂无可用概览数据'
}
const metrics = computed(() => {
  const { cases, total, passed, drafts, days } = summary.value
  return [
    { name: '用例总数', icon: ClipboardCheck, value: cases.toLocaleString(), hint: `${scope.value.length} 个项目` },
    { name: '累计执行', icon: Play, value: total.toLocaleString(), points: days.map(d => d.total) },
    { name: '执行通过率', icon: CircleCheck, value: passRate(passed, total), points: days.map(d => d.total ? d.passed / d.total : null) },
    { name: '缺陷草稿', icon: Bug, value: drafts?.toLocaleString() ?? '—', hint: drafts === null ? '读取失败' : '本地' }
  ]
})
function spark(points: (number | null)[]) {
  const numbers = points.filter((v): v is number => v !== null)
  const low = Math.min(...numbers)
  const range = Math.max(...numbers) - low
  return points.map((v, i) => v === null ? '' :
    `${points[i - 1] == null ? 'M' : 'L'}${100 * i / (points.length - 1)} ${range ? 28 - 23 * (v - low) / range : 16}`).join(' ')
}
watch(project, () => { query.value = ''; drawer.value = undefined })
watch(() => props.projects, projects => {
  if (!projects.some(p => p.name === project.value)) project.value = ''
  drawer.value = undefined
})
watch(local, () => { drawer.value = undefined })
function selectProject(name: string) {
  drawer.value = undefined
  project.value = name
}
function openReport(report: { id: string; project: string }) {
  emit('navigate', { navKey: 'reports', reportId: report.id, project: report.project })
}
</script>

<template>
  <section class="ov-page" aria-label="团队 / 项目概览" :data-overview-state="local ? 'workspace' : status">
    <div class="ov-wrap">
      <header class="ov-head">
        <div><h1>团队 / 项目概览</h1><small v-if="local" data-testid="overview-availability-checked">当前工作空间 · 仅统计可访问项目的已保存记录</small></div>
        <div v-if="local" class="ov-tools">
          <el-select v-model="project" aria-label="项目范围" placeholder="全部项目" clearable>
            <el-option label="全部项目" value="" />
            <el-option v-for="p in projects" :key="p.name" :label="p.name" :value="p.name" />
          </el-select>
          <el-select v-model="period" aria-label="执行统计时段">
            <el-option v-for="n in periods" :key="n" :value="n" :label="`近 ${n} 天`" />
          </el-select>
          <button class="ov-refresh" aria-label="重新检查项目访问权限" title="重新检查项目访问权限" data-testid="overview-retry" @click="emit('retry')"><RefreshCw :size="15" /></button>
        </div>
      </header>
      <template v-if="local">
        <dl class="ov-metrics">
          <div v-for="metric in metrics" :key="metric.name">
            <dt><component :is="metric.icon" :size="16" />{{ metric.name }}</dt>
            <dd>{{ metric.value }} <small v-if="metric.hint">{{ metric.hint }}</small></dd>
            <svg v-if="metric.points && metric.points.some(v => v !== null && v > 0)" class="ov-spark" viewBox="-2 0 104 34" aria-hidden="true">
              <path :d="spark(metric.points)" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </div>
        </dl>
        <div class="ov-grid">
          <OverviewTrend :days="summary.days" />
          <section class="ov-card ov-member">
            <div class="ov-cap">
              <h2>团队负载</h2>
              <div class="ov-seg" role="group" aria-label="负载指标">
                <button :aria-pressed="workload === 'byExecutor'" @click="workload = 'byExecutor'">执行人用例</button>
                <button :aria-pressed="workload === 'byAssignee'" @click="workload = 'byAssignee'">经办草稿</button>
              </div>
            </div>
            <div v-if="members.length" class="ov-people">
              <button v-for="member in members" :key="member.name" @click="drawer = { type: 'member', name: member.name }">
                <span class="ov-avatar">{{ member.name.slice(0, 1) }}</span>
                <span class="ov-person" :title="member.name">{{ member.name }}</span>
                <span class="ov-track"><i :style="{ width: member.count / members[0].count * 100 + '%' }" /></span>
                <b>{{ member.count }}</b><ChevronRight :size="14" />
              </button>
            </div>
            <p v-else class="ov-empty">{{ workload === 'byExecutor' ? '暂无标注执行人的用例' : summary.drafts === null ? '草稿读取失败' : '暂无已分配的草稿' }}</p>
          </section>
          <section class="ov-card ov-projects">
            <div class="ov-cap">
              <h2>项目健康度</h2>
              <label class="ov-search"><Search :size="15" /><input v-model="query" aria-label="搜索项目" type="search" placeholder="搜索项目"></label>
            </div>
            <div class="ov-scroll">
              <table>
                <thead><tr><th>项目名称</th><th>用例数</th><th>执行量</th><th>通过率</th><th>草稿</th><th :aria-sort="sortOrder">
                  <button @click="sortOrder = sortOrder === 'descending' ? 'ascending' : 'descending'">
                    未通过 {{ sortOrder === 'none' ? '↕' : sortOrder === 'ascending' ? '↑' : '↓' }}
                  </button>
                </th></tr></thead>
                <tbody>
                  <tr v-for="p in visible" :key="p.name" @click="drawer = { type: 'project', name: p.name }">
                    <td><button :title="p.name">{{ p.name }}</button></td>
                    <td>{{ p.cases }}</td><td>{{ p.total }}</td><td>{{ passRate(p.passed, p.total) }}</td>
                    <td>{{ p.drafts ?? '—' }}</td>
                    <td :class="{ 'ov-warning': p.total > p.passed }">{{ p.total ? p.total - p.passed : '—' }} <ChevronRight :size="14" /></td>
                  </tr>
                  <tr v-if="!visible.length"><td colspan="6">暂无匹配项目</td></tr>
                </tbody>
              </table>
            </div>
          </section>
          <section class="ov-card">
            <div class="ov-cap"><h2>最近执行</h2><small>版本排期未接入</small></div>
            <div v-if="summary.recent.length" class="ov-timeline">
              <button v-for="r in summary.recent.slice(0, 5)" :key="r.id" :aria-label="`${r.project} · ${r.name} · 通过 ${r.passed} / ${r.total}`" @click="openReport(r)">
                <i :class="{ 'ov-warning': r.total > r.passed, 'ov-none': !r.total }" />
                <span :title="`${r.project} · ${r.name} · ${passRate(r.passed, r.total)}`">{{ r.name }}</span>
                <time :title="new Date(r.ended).toLocaleString()">{{ new Date(r.ended).getMonth() + 1 }}/{{ new Date(r.ended).getDate() }}</time>
              </button>
            </div>
            <p v-else class="ov-empty">所选时段暂无执行报告</p>
          </section>
        </div>
      </template>
      <div v-else-if="status === 'ready' && cards.length" class="ov-grid">
        <article v-for="card in cards" :key="card.id" class="ov-card ov-supplied">
          <h2>{{ card.title }}</h2>
          <strong v-if="card.value" data-testid="overview-metric-value">{{ card.value }}</strong>
          <p>{{ card.description }}</p>
        </article>
      </div>
      <div v-else class="ov-state" :data-testid="`overview-${status}`" :role="status === 'error' ? 'alert' : 'status'" :aria-busy="status === 'loading'">
        <Activity :size="26" aria-hidden="true" />
        <h2>{{ titles[status] }}</h2>
        <p v-if="status === 'unavailable' && availabilityChecked" data-testid="overview-availability-checked">项目访问检查完成，团队统计数据源仍未接入。</p>
        <p v-if="status === 'error'">{{ errorMessage }}</p>
        <button v-if="retryLabels[status]" data-testid="overview-retry" class="overview-state-panel__action" @click="emit('retry')">{{ retryLabels[status] }}</button>
      </div>
    </div>
    <el-drawer v-if="drawer && local" :model-value="true" class="xp-drawer" :with-header="false" size="min(500px, 100vw)"
      :title="drawer.name" :before-close="() => drawer = undefined">
      <ExecutionPanel :title="drawer.name" :icon="drawer.type === 'project' ? FolderKanban : Users" @close="drawer = undefined">
        <template v-if="drawer.type === 'project' && detail">
          <dl class="xp-summary">
            <div><dt>用例总数</dt><dd>{{ detail.cases }}</dd></div>
            <div><dt>近 {{ period }} 天通过率</dt><dd>{{ passRate(detail.passed, detail.total) }}</dd></div>
            <div><dt>通过 / 执行总数</dt><dd>{{ detail.passed }} / {{ detail.total }}</dd></div>
            <div><dt>未通过</dt><dd>{{ detail.total ? detail.total - detail.passed : '—' }}</dd></div>
            <div><dt>本地缺陷草稿</dt><dd>{{ detail.drafts ?? '—' }}</dd></div>
          </dl>
        </template>
        <template v-else-if="drawer.type === 'member'">
          <h3 class="xp-name">{{ workload === 'byExecutor' ? '执行人用例' : '经办草稿' }}</h3>
          <button v-for="p in memberProjects" :key="p.name" class="ov-drill" @click="selectProject(p.name)">
            {{ p.name }} <span>{{ p[workload].get(drawer.name) }} <ChevronRight :size="15" /></span>
          </button>
        </template>
        <template #footer>
          <button class="xp-button" @click="drawer = undefined">关闭</button>
          <button v-if="drawer.type === 'project' && project !== drawer.name" class="xp-button primary" @click="selectProject(drawer.name)">只看这个项目</button>
        </template>
      </ExecutionPanel>
    </el-drawer>
  </section>
</template>
