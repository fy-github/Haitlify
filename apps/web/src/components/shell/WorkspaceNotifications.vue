<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowUpRight, BellDot, Bug, Check, CheckCheck, ChevronDown, CircleCheck, CirclePause,
  Copy, FileChartColumn, Inbox, RotateCcw, X } from '@lucide/vue'
import type { BackendProject } from '../../domain/platformBackendRepository'
import type { NotificationSource, WorkspaceNotice } from '../../domain/workspaceNotifications'
import { uniqueWorkspaceProjects } from '../../domain/workspaceProjects'

const props = defineProps<{ source?: NotificationSource; open: boolean }>()
const emit = defineEmits<{ close: []; unread: [boolean] }>()
const meta = {
  pause: { icon: CirclePause, label: '执行任务', action: '查看执行工作台' },
  report: { icon: FileChartColumn, label: '执行报告', action: '查看完整报告' },
  success: { icon: CircleCheck, label: '执行报告', action: '查看完整报告' },
  bug: { icon: Bug, label: '缺陷草稿', action: '查看缺陷' }
}
const tabs = ['全部', '未读', '待处理']
const panel = ref<HTMLElement>()
const list = ref<HTMLElement>()
const filter = ref<HTMLButtonElement>()
const backButton = ref<HTMLButtonElement>()
const selected = ref('')
const scope = ref('')
const tab = ref(0)
const menu = ref(false)
const copied = ref('')
const seen = ref(new Set<string>())
const undoKeys = ref<string[]>([])
const verified = shallowRef<BackendProject[]>()
const loading = ref(false)
const error = ref(false)
const projects = computed(() => verified.value ?? props.source?.snapshot ?? [])
const names = computed(() => Array.from(uniqueWorkspaceProjects(projects.value))
  .filter(([, project]) => project)
  .map(([name]) => name))
const notices = computed(() => props.source?.notices(projects.value) ?? [])
const scoped = computed(() => notices.value.filter(n => !scope.value || n.project === scope.value))
const unread = computed(() => scoped.value.filter(n => !seen.value.has(n.key)))
const pending = computed(() => scoped.value.filter(n => n.pending))
watch(() => [props.source?.status, props.source?.snapshot] as const, ([state], previous) => {
  if (state !== 'ready' && state !== 'empty') {
    loading.value = false
    request++
    verified.value = []
    selected.value = ''
    dismissUndo()
  } else if (props.open) void refresh()
  else if (previous) verified.value = undefined
})
const items = computed(() => [scoped, unread, pending][tab.value].value)
const current = computed(() => notices.value.find(n => n.key === selected.value))
const status = computed(() => {
  if (loading.value || props.source?.status === 'loading') return '正在读取通知…'
  if (error.value) return '无法读取项目，请重试'
  if (props.source && !['ready', 'empty'].includes(props.source.status)) return '工作区暂不可用'
  return ['暂无通知', '没有未读通知', '暂无待处理事项'][tab.value]
})
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const today = ref(new Date())
function dateLabel(timestamp: number) {
  const day = new Date(timestamp)
  const yesterday = new Date(today.value)
  yesterday.setDate(yesterday.getDate() - 1)
  if (day.toDateString() === today.value.toDateString()) return '今天'
  if (day.toDateString() === yesterday.toDateString()) return '昨天'
  return day.toLocaleDateString('zh-CN')
}
const groups = computed(() => {
  const result = new Map<string, WorkspaceNotice[]>()
  for (const n of items.value) {
    const day = dateLabel(n.timestamp)
    if (!result.has(day)) result.set(day, [])
    result.get(day)!.push(n)
  }
  return result
})
let request = 0
let scrollTop = 0
let timer: ReturnType<typeof setTimeout> | undefined
function dismissUndo() {
  clearTimeout(timer)
  undoKeys.value = []
}
function toggleRead(key: string) {
  dismissUndo()
  if (seen.value.has(key)) seen.value.delete(key)
  else seen.value.add(key)
}
function readAll() {
  dismissUndo()
  undoKeys.value = unread.value.map(n => n.key)
  for (const key of undoKeys.value) seen.value.add(key)
  timer = setTimeout(dismissUndo, 5500)
}
function undo() {
  for (const key of undoKeys.value) seen.value.delete(key)
  dismissUndo()
}
async function refresh() {
  const token = ++request
  error.value = false
  loading.value = true
  verified.value = []
  try {
    const result = await props.source?.projects()
    if (token !== request) return
    verified.value = result || []
    if (!names.value.includes(scope.value)) scope.value = ''
  } catch {
    if (token === request) error.value = true
  } finally {
    if (token === request) loading.value = false
  }
}
watch(() => notices.value.some(n => !seen.value.has(n.key)), value => emit('unread', value), { immediate: true })
watch(() => props.open, async open => {
  selected.value = ''
  menu.value = false
  dismissUndo()
  if (!open) { request++; loading.value = false; return }
  tab.value = 0
  scope.value = ''
  today.value = new Date()
  void refresh()
  await nextTick()
  panel.value?.focus()
})
onBeforeUnmount(() => { request++; clearTimeout(timer) })
async function preview(n: WorkspaceNotice) {
  dismissUndo()
  scrollTop = list.value?.scrollTop || 0
  selected.value = n.key
  seen.value.add(n.key)
  copied.value = ''
  await nextTick()
  backButton.value?.focus()
}
async function back() {
  const key = selected.value
  selected.value = ''
  await nextTick()
  if (list.value) list.value.scrollTop = scrollTop
  const index = items.value.findIndex(n => n.key === key)
  const target = list.value?.querySelectorAll<HTMLButtonElement>('.open')[index]
  const destination = target || panel.value
  destination?.focus({ preventScroll: true })
}
function navigate(n: WorkspaceNotice) {
  emit('close')
  props.source?.navigate(n.target)
}
function choose(name: string) {
  dismissUndo()
  scope.value = name
  menu.value = false
  filter.value?.focus()
  if (list.value) list.value.scrollTop = 0
}
function escape() {
  if (menu.value) { menu.value = false; filter.value?.focus() }
  else if (current.value) void back()
  else emit('close')
}
function move(step: number) {
  const nodes = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>(menu.value ? '.menu button' : '.open') ?? [])
  if (!nodes.length) return
  const i = nodes.findIndex(node => node === document.activeElement)
  nodes[i < 0 ? (step === 1 ? 0 : nodes.length - 1) : (i + step + nodes.length) % nodes.length].focus()
}
async function copy(id: string) {
  try { await navigator.clipboard.writeText(id); copied.value = '已复制' }
  catch { copied.value = '请手动复制' }
}
</script>

<template>
  <section v-if="open" id="studio-global-notifications-panel" ref="panel" class="studio-global-topbar__notifications-panel"
    role="dialog" aria-label="通知" tabindex="-1" @keydown.esc.prevent.stop="escape"
    @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)"
    @pointerdown="!($event.target as Element).closest('.filter, .menu') && (menu = false)">
    <header>
      <template v-if="current">
        <button ref="backButton" class="quiet back" @click="back"><ArrowLeft />返回通知</button><i />
        <button class="icon" :aria-label="seen.has(current.key) ? '标为未读' : '标为已读'" :title="seen.has(current.key) ? '标为未读' : '标为已读'" @click="toggleRead(current.key)">
          <BellDot v-if="seen.has(current.key)" /><Check v-else />
        </button>
      </template>
      <template v-else>
        <h1>通知</h1><i />
        <button class="quiet" :disabled="!unread.length" @click="readAll"><CheckCheck />{{ scope ? '本项目已读' : '全部已读' }}</button>
      </template>
      <button class="icon" aria-label="关闭通知面板" @click="emit('close')"><X /></button>
    </header>
    <article v-if="current" class="detail">
      <div class="row">
        <span class="glyph" :class="current.kind"><component :is="meta[current.kind].icon" /></span>
        <small>{{ current.project }} / {{ meta[current.kind].label }}</small><i />
        <time>{{ dateLabel(current.timestamp) }} {{ clock.format(current.timestamp) }}</time>
      </div>
      <h2>{{ current.title }}</h2>
      <small>{{ current.id }}{{ seen.has(current.key) ? '' : ' · 未读' }}</small>
      <p>{{ current.summary }}</p>
      <div class="stats"><div v-for="[name, value] in current.facts" :key="name"><small>{{ name }}</small><b>{{ value }}</b></div></div>
      <div v-for="([name, value], index) in current.rows" :key="index" class="facts">
        {{ name }}<i /><small :class="{ bad: current.kind === 'report' }">{{ value }}</small>
      </div>
      <div class="actions">
        <button class="quiet" @click="copy(current.id)"><Copy />{{ copied || '复制编号' }}</button><i />
        <button class="primary" @click="navigate(current)"><ArrowUpRight />{{ meta[current.kind].action }}</button>
      </div>
    </article>
    <template v-else>
      <nav aria-label="通知分类">
        <button v-for="(name, index) in tabs" :key="name" :aria-pressed="tab === index" :class="{ active: tab === index }"
          @click="tab = index; menu = false; list?.scrollTo?.(0, 0)">
          {{ name }}<span v-if="index" class="count">{{ index === 1 ? unread.length : pending.length }}</span>
        </button>
        <i />
        <button ref="filter" class="filter" :aria-expanded="menu" @click="menu = !menu">
          <span>{{ scope || '全部项目' }}</span><ChevronDown />
        </button>
      </nav>
      <div v-if="menu" class="menu">
        <button v-for="name in ['', ...names]" :key="name" :aria-pressed="name === scope" @click="choose(name)">
          <span>{{ name || '全部项目' }}</span><i /><Check v-if="scope === name" />
        </button>
      </div>
      <article ref="list">
        <small v-if="source?.defectsBlocked" role="status">缺陷通知暂不可用</small>
        <template v-for="[day, rows] in groups" :key="day">
          <div class="group">{{ day }}</div>
          <div v-for="n in rows" :key="n.key" class="notice" :class="{ seen: seen.has(n.key) }">
            <button class="open" :title="n.title" @click="preview(n)">
              <span class="glyph" :class="n.kind"><component :is="meta[n.kind].icon" /></span>
              <span class="body"><strong>{{ n.title }}</strong><span>{{ n.summary }}</span><small>{{ n.project }} · {{ meta[n.kind].label }}</small></span>
            </button>
            <div class="end">
              <time>{{ clock.format(n.timestamp) }}</time>
              <button class="read" :aria-label="seen.has(n.key) ? '标为未读' : '标为已读'"
                :title="seen.has(n.key) ? '标为未读' : '标为已读'" @click="toggleRead(n.key)">
                <span v-if="!seen.has(n.key)" class="dot" /><BellDot v-if="seen.has(n.key)" /><Check v-else />
              </button>
            </div>
          </div>
        </template>
        <div v-if="!items.length" class="empty" role="status">
          <span class="glyph"><Inbox /></span><h2>{{ status }}</h2>
          <button v-if="error" @click="refresh">重试</button>
          <button v-else-if="tab" @click="tab = 0">查看全部通知</button>
        </div>
      </article>
      <div v-if="undoKeys.length" class="row toast" role="status">
        已将 {{ undoKeys.length }} 条通知标为已读<i /><button @click="undo"><RotateCcw />撤销</button>
      </div>
    </template>
  </section>
</template>

<style scoped>
section, section * { box-sizing: border-box; }
svg { width: 16px; height: 16px; flex: none; stroke-width: 1.7; }
.menu { max-height: 42dvh; overflow-y: auto; }
.menu span { text-overflow: ellipsis; overflow: hidden; }
.detail { overflow-wrap: anywhere; }
.detail .row time { white-space: nowrap; }
button {
  font: inherit;
  color: inherit;
  border: 0;
  outline: none;
  background: none;
  border-radius: 8px;
  cursor: pointer;
  padding: 0 9px;
  min-height: 30px;
  white-space: nowrap;
  justify-content: center;
  transition: background-color .15s,color .15s,transform .12s;
}
button,header,nav,.row,.glyph,.actions,.group,.notice { display: flex; align-items: center; gap: 7px; }
button:focus-visible { outline: 2px solid #72ad9f; outline-offset: -2px; }
button:hover { background: #f0f4f5; color: #12685f; }
button:active { transform: scale(.97); }
button:disabled { pointer-events: none; opacity: .43; }
i { flex: 1; }
small,time,.group { font-size: 12px; color: var(--muted); font-weight: 400; }
strong { font-weight: 550; }
h1,h2,p { margin: 0; }
.dot { display: block; width: 6px; height: 6px; background: #13ad89; border-radius: 50%; }
section {
  --line: #e7ebef;
  --muted: #6d7c8e;
  --accent: #08776d;
  font: 13px/1.55 var(--font-sans);
  color: #232d39;
  white-space: normal;
  text-align: left;
  position: absolute;
  right: -6px;
  top: calc(100% + 9px);
  z-index: 50;
  width: 432px;
  max-height: calc(100dvh - 78px);
  border-radius: 17px;
  box-shadow: 0 18px 56px #162b421c,0 3px 12px #1d324a0a;
  background: white;
  border: 1px solid #dfe6ea;
  display: flex;
  flex-direction: column;
  transform-origin: 91% top;
  outline: 0;
}
section { animation: show .18s ease-out; }
section:before {
  content: '';
  width: 10px;
  height: 10px;
  background: white;
  transform: rotate(45deg);
  position: absolute;
  right: 14px;
  top: -6px;
  border: solid #dfe6ea;
  border-width: 1px 0 0 1px;
}
@keyframes show {
  from { opacity: .2; transform: scale(.985) translateY(-5px); }
}
@keyframes slide {
  from { opacity: .4; transform: translateX(9px); }
}
header { flex: none; padding: 13px 13px 9px 20px; gap: 5px; }
h1 { font-size: 17px; font-weight: 600; }
h2 { font-size: 17px; line-height: 1.5; letter-spacing: -.15px; }
header small { margin-left: 4px; }
.icon { width: 30px; padding: 0; color: #647386; }
.quiet { color: #536578; font-size: 12px; gap: 5px; }
.quiet svg { width: 15px; }
nav { padding: 0 17px 12px; gap: 4px; border-bottom: 1px solid var(--line); flex: none; }
nav button { font-size: 12px; min-height: 28px; border-radius: 16px; padding: 0 11px; color: #526273; gap: 5px; }
nav .active { background: #2d2e34; color: white; }
nav .count { font-size: 11px; font-variant-numeric: tabular-nums; opacity: .84; }
.filter { max-width: 133px; padding: 0 7px; border-radius: 8px; gap: 5px; }
.filter span { overflow: hidden; text-overflow: ellipsis; }
.filter svg { width: 13px; transition: transform .16s; }
.filter[aria-expanded=true] { background: #f0f4f5; }
.filter[aria-expanded=true] svg { transform: rotate(180deg); }
.menu {
  position: absolute;
  right: 15px;
  top: 95px;
  z-index: 2;
  width: 200px;
  padding: 6px;
  background: white;
  border: 1px solid #dee5ea;
  box-shadow: 0 10px 32px #1a314519;
  border-radius: 13px;
  animation: show .14s ease-out;
}
.menu button { justify-content: start; width: 100%; height: 36px; gap: 9px; }
.menu button[aria-pressed=true] { background: #f0f5f4; }
.menu svg { color: #08776d; width: 15px; }
article {
  overflow: auto;
  padding: 5px 9px 11px;
  scrollbar-width: thin;
  overscroll-behavior: contain;
  max-height: min(70dvh,630px);
  border-radius: 0 0 17px 17px;
}
.group { margin: 4px 11px 0; height: 28px; gap: 12px; }
.group:after { content: ''; height: 1px; background: #eff2f4; flex: 1; }
.notice { align-items: start; position: relative; border-radius: 11px; gap: 0; }
.notice:hover,.notice:focus-within { background: #f5f8f9; }
.notice+.notice { margin-top: 2px; }
.open {
  padding: 11px 8px 11px 11px;
  align-items: start;
  gap: 11px;
  min-width: 0;
  text-align: left;
  justify-content: start;
  flex: 1;
  white-space: normal;
}
.open:hover,.open:active { background: none; color: inherit; }
.open:active { transform: scale(.99); }
.glyph {
  width: 34px;
  height: 34px;
  justify-content: center;
  border-radius: 10px;
  background: #eef2f6;
  color: #627489;
  flex: none;
  margin-top: 1px;
}
.glyph svg { width: 17px; height: 17px; }
.pause { background: #fff5e6; color: #b7781f; }
.report { background: #eef3fd; color: #4668a2; }
.bug { background: #fff0ec; color: #ba5944; }
.success { background: #e8f6f1; color: #08776d; }
.body { display: grid; min-width: 0; gap: 3px; flex: 1; }
.body strong,.body span,.body small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.body strong { font-size: 14px; line-height: 21px; }
.seen strong { font-weight: 500; color: #485567; }
.body span { font-size: 12px; color: #536477; line-height: 19px; }
.body small { margin-top: 2px; color: #788595; }
.end { display: grid; justify-items: end; gap: 3px; min-width: 53px; padding: 12px 10px 0 0; }
time { font-size: 11px; font-variant-numeric: tabular-nums; }
.read { width: 27px; min-height: 26px; padding: 0; margin-right: -6px; }
.read svg { display: none; width: 15px; }
.notice:hover .read svg,.notice:focus-within .read svg { display: block; }
.notice:hover .dot,.notice:focus-within .dot { display: none; }
.read:hover { background: #e4eeec; }
.detail { padding: 10px 21px 22px; animation: slide .17s ease-out; }
.detail h2 { margin: 15px 0 6px; }
.detail p { line-height: 1.85; color: #566677; margin: 10px 0 15px; }
.detail .glyph { width: 39px; height: 39px; }
.stats {
  display: grid;
  grid-template-columns: repeat(3,1fr);
  gap: 10px;
  padding: 16px 0;
  border-block: 1px solid var(--line);
  margin: 17px 0;
}
.stats small { display: block; margin-bottom: 5px; }
.stats b { font-size: 15px; font-weight: 550; }
.facts { display: flex; align-items: center; gap: 12px; border-bottom: 1px solid #eff2f4; padding: 11px 0; }
.facts small { white-space: nowrap; }
.facts:last-child { border: none; }
.bad { color: #b95442; }
.actions { padding-top: 16px; }
.primary {
  background: #54d9b5;
  color: #123f36;
  min-height: 33px;
  padding: 0 15px;
  border-radius: 18px;
  font-weight: 500;
}
.primary:hover { background: #43ccaa; }
.empty { padding: 50px 12px 56px; text-align: center; }
.empty .glyph { margin: 0 auto 13px; }
.empty h2 { font-size: 15px; }
.empty button { margin: 12px auto 0; font-size: 12px; color: var(--accent); }
.toast {
  margin: 0 14px 12px;
  border-radius: 10px;
  padding: 6px 10px;
  background: #eef6f4;
  color: #23554c;
  font-size: 12px;
}
.toast button { color: #086858; }
.back { padding: 0 3px; font-size: 13px; }
@media (max-width:720px) {
  section { right: -40px; width: min(432px,calc(100vw - 24px)); max-height: calc(100dvh - 78px); }
  section:before { display: none; }
  article { max-height: 76dvh; }
  header { padding-inline: 14px 10px; }
  nav { padding-inline: 10px; gap: 1px; }
  nav button { padding-inline: 8px; }
  .end { min-width: 43px; }
  .open { padding-left: 6px; gap: 8px; }
  .body strong { font-size: 13px; }
  .filter { max-width: 105px; }
  .detail { padding-inline: 15px; }
  .menu { right: 10px; }

}
@media (hover: none) {
  .read svg { display: block; }
  .read .dot + svg { display: none; }
  .notice .read .dot { display: block; }
}
@media (prefers-reduced-motion:reduce) {
  section { animation: none; }
  * { transition: none !important; animation: none !important; }
}
</style>
