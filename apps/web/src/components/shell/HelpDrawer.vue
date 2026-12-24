<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowLeft, BookOpen, ChevronRight, History, Keyboard, RotateCcw, Search, X } from '@lucide/vue'
import type { NavKey } from '../../domain/appNavigation'
import { matchTopic, recommendations, targets, topics, type HelpTarget, type Topic } from './helpTopics'

const props = defineProps<{ modelValue: boolean; nav: NavKey; compact: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>()
const tabs = ['当前页面', '全部文档', '最近查看']
const shortcuts = [
  ['打开全局搜索', '⌘ / Ctrl', 'K'], ['聚焦帮助搜索', '/'], ['选择帮助条目', '↑', '↓'],
  ['打开选中内容', 'Enter'], ['返回上一级或关闭', 'Esc']
]
const panel = ref<HTMLElement>()
const body = ref<HTMLElement>()
const input = ref<HTMLInputElement>()
const backButton = ref<HTMLButtonElement>()
const query = ref('')
const term = computed(() => query.value.trim())
const tab = ref(0)
const selected = ref('')
const recent = ref<string[]>([])
const topic = computed(() => topics.find(t => t.id === selected.value))
const related = computed(() => topics.filter(t => t !== topic.value)
  .sort((a,b) => Number(b.category === topic.value?.category) - Number(a.category === topic.value?.category)).slice(0, 2))
const page = ref<'history' | 'detail'>('history')
const highlighted = ref<HelpTarget>()
const hint = ref('')
let anchor: HTMLElement | undefined
let listScroll = 0
let opener: HTMLElement | null = null
let lastTopic = ''
function byIds(ids: string[]) {
  return ids.flatMap(id => topics.find(t => t.id === id) || [])
}
const groups = computed(() => {
  if (term.value) {
    const hits = topics.filter(t => matchTopic(t, term.value) !== undefined)
    return [{ label: hits.length + ' 条结果', items: hits, compact: false }]
  }
  if (tab.value === 2) return [{ label: '最近查看', items: byIds(recent.value), compact: false }]
  if (tab.value === 1) return [...new Set(topics.map(t => t.category))].map(label => ({
    label, items: topics.filter(t => t.category === label), compact: true
  }))
  const ids = props.nav === 'reports' && page.value === 'history'
    ? ['history', 'abnormal', 'export'] : recommendations[props.nav]
  const items = byIds(ids)
  const common = byIds(['evidence', 'environment', 'search', 'conflict', 'notification', 'local'])
    .filter(t => !items.includes(t)).slice(0, 4)
  return [{ label: items[0]?.category, items, compact: false }, { label: '常见问题', items: common, compact: true }]
})
function highlight(text: string) {
  const start = text.toLowerCase().indexOf(term.value.toLowerCase())
  if (start < 0 || !term.value) return [text, '', '']
  const end = start + term.value.length
  return [text.slice(0, start), text.slice(start, end), text.slice(end)]
}
function summary(t: Topic) {
  return term.value ? matchTopic(t, term.value) || '' : tab.value === 2 ? t.category : t.summary
}
const directory = computed(() => groups.value.map(group => ({
  ...group,
  entries: group.items.map(t => ({ ...t, titleParts: highlight(t.title), snippet: summary(t) }))
})))
function clearTarget() {
  anchor?.classList.remove('help-target')
  anchor = undefined
  highlighted.value = undefined
  hint.value = ''
}
function locate(target: HelpTarget) {
  const previous = highlighted.value
  clearTarget()
  if (previous === target) return
  const el = document.querySelector<HTMLElement>(`.workspace [data-help="${target}"]`)
  if (!el || el.closest('[inert]') || !el.getClientRects().length) {
    hint.value = target === 'defect' ? '当前列表没有可转缺陷的结果，请先筛选异常。' : '当前列表没有对应操作，请检查筛选条件。'
    return
  }
  anchor = el
  highlighted.value = target
  el.classList.add('help-target')
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}
function close() {
  clearTarget()
  emit('update:modelValue', false)
}
async function open(id: string) {
  if (!selected.value) {
    listScroll = body.value?.scrollTop || 0
    lastTopic = id
  }
  clearTarget()
  selected.value = id
  if (id !== 'keys') recent.value = [id, ...recent.value.filter(x => x !== id)]
  await nextTick()
  backButton.value?.focus({ preventScroll: true })
}
async function back(search = false) {
  clearTarget()
  selected.value = ''
  if (search) query.value = ''
  await nextTick()
  if (body.value) body.value.scrollTop = listScroll
  const previous = panel.value?.querySelector<HTMLElement>(`[data-topic="${lastTopic}"]`)
  const focus = search ? input.value : previous || input.value
  focus?.focus({ preventScroll: true })
}
function reset() {
  clearTarget()
  tab.value = 0
  selected.value = query.value = ''
  listScroll = 0
}
function escape() {
  if (selected.value) void back()
  else if (query.value) { query.value = ''; input.value?.focus() }
  else close()
}
function keyboard(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    escape()
  } else if (event.key === '/') {
    if (event.target === input.value) return
    event.preventDefault()
    void back(true)
  } else if (event.key === 'Enter' && event.target === input.value) {
    event.preventDefault()
    const first = groups.value[0]?.items[0]
    if (first) void open(first.id)
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    const nodes = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>('.topic') ?? [])
    if (!nodes.length) return
    event.preventDefault()
    const index = nodes.findIndex(n => n === event.target)
    const step = event.key === 'ArrowDown' ? 1 : -1
    nodes[index < 0 ? (step > 0 ? 0 : nodes.length - 1) : (index + step + nodes.length) % nodes.length].focus()
  }
}
watch([query, tab], () => { if (body.value) body.value.scrollTop = 0 })
watch(() => props.nav, reset)
watch(() => props.modelValue, visible => {
  if (visible) {
    reset()
    opener = document.activeElement as HTMLElement
  } else {
    clearTarget()
    void nextTick(() => {
      const trigger = props.compact ? document.querySelector<HTMLElement>('.studio-global-topbar__mobile-menu') : opener
      if (trigger?.isConnected && !document.querySelector('dialog[open]')) trigger.focus({ preventScroll: true })
    })
  }
})
watch([panel, () => props.nav], ([host], _, cleanup) => {
  if (!host) return
  const canvas = document.querySelector<HTMLElement>('.studio-app-shell__canvas')
  if (!canvas) return
  const align = () => {
    const rect = canvas.getBoundingClientRect()
    host.style.setProperty('--help-top', rect.top + 'px')
    host.style.setProperty('--help-height', rect.height + 'px')
  }
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(align)
  if (props.compact) {
    align()
    resize?.observe(canvas)
    const dialog = host as HTMLDialogElement
    if (!dialog.open) dialog.showModal?.()
  }
  const sync = () => {
    page.value = canvas.querySelector('.report-detail-page') ? 'detail' : 'history'
    if (anchor && !anchor.isConnected) clearTarget()
  }
  sync()
  const observer = new MutationObserver(sync)
  if (props.nav === 'reports') observer.observe(canvas, { childList: true, subtree: true })
  canvas.addEventListener('click', clearTarget)
  canvas.addEventListener('input', clearTarget)
  if (!host.contains(document.activeElement)) host.focus({ preventScroll: true })
  cleanup(() => {
    clearTarget()
    resize?.disconnect()
    observer.disconnect()
    canvas.removeEventListener('click', clearTarget)
    canvas.removeEventListener('input', clearTarget)
  })
}, { flush: 'post' })
onBeforeUnmount(clearTarget)
</script>

<template>
  <Teleport v-if="modelValue" defer :to="compact ? 'body' : '#help-dock'">
    <component :is="compact ? 'dialog' : 'aside'" ref="panel" class="help-panel" tabindex="-1"
      data-testid="local-help-content" aria-label="帮助文档" @keydown="keyboard" @cancel.prevent="escape"
      @click.self="compact && close()">
      <header>
        <template v-if="!selected"><span class="glyph"><BookOpen /></span><h2>帮助文档</h2></template>
        <button v-else ref="backButton" @click="back()"><ArrowLeft />返回帮助</button>
        <i />
        <button v-if="selected" class="icon" title="搜索帮助" aria-label="搜索帮助" @click="back(true)"><Search /></button>
        <button class="icon" aria-label="关闭帮助文档" @click="close"><X /></button>
      </header>
      <template v-if="!selected">
        <div class="find">
          <label class="finder"><Search /><input ref="input" v-model="query" placeholder="搜索操作、功能或问题" aria-label="搜索帮助" />
            <button v-if="query" class="icon" aria-label="清空搜索" @click="query = ''; input?.focus()"><X /></button>
            <kbd v-else>/</kbd>
          </label>
        </div>
        <nav v-if="!term" class="tabs" aria-label="帮助分类">
          <button v-for="(label, i) in tabs" :key="label" :class="{ active: tab === i }" :aria-pressed="tab === i" @click="tab = i">{{ label }}</button>
        </nav>
        <article ref="body">
          <template v-for="group in directory" :key="group.label">
            <div v-if="group.items.length" class="heading">{{ group.label }}</div>
            <button v-for="t in group.entries" :key="t.id" class="topic" :class="{ compact: group.compact }" :data-topic="t.id" @click="open(t.id)">
              <span class="glyph"><component :is="t.icon" /></span>
              <span class="copy">
                <strong><template v-for="(part, j) in t.titleParts" :key="j"><mark v-if="j === 1">{{ part }}</mark><template v-else>{{ part }}</template></template></strong>
                <small v-if="!group.compact && t.snippet"><template v-for="(part, j) in highlight(t.snippet)" :key="j"><mark v-if="j === 1">{{ part }}</mark><template v-else>{{ part }}</template></template></small>
              </span>
              <i /><ChevronRight />
            </button>
          </template>
          <div v-if="!groups[0]?.items.length" class="empty">
            <span class="glyph"><Search v-if="term" /><History v-else /></span>
            <h3>{{ term ? '未找到相关帮助' : '还没有查看记录' }}</h3>
            <button v-if="term" @click="query = ''; input?.focus()"><RotateCcw />清除搜索</button>
            <button v-else @click="tab = 0">浏览推荐帮助</button>
          </div>
          <button v-else-if="tab === 2 && !term" class="muted" @click="recent = []">清空记录</button>
        </article>
        <div class="row bottom"><button data-topic="keys" @click="open('keys')"><Keyboard />快捷键</button><i /><small>本地文档</small></div>
      </template>
      <article v-else-if="topic" :key="topic.id" class="detail">
        <small>{{ topic.category }}</small><h2>{{ topic.title }}</h2>
        <div>
          <div v-for="(step, index) in topic.steps" :key="step.label" class="step">
            <div class="number">{{ index + 1 }}</div>
            <div><h3>{{ step.label }}</h3><p>{{ step.text }}</p>
              <button v-if="step.target && nav === 'reports' && page === 'detail' && !compact" class="locate" :aria-pressed="highlighted === step.target"
                :class="{ active: highlighted === step.target }" @click="locate(step.target)">
                <ArrowLeft />定位「{{ targets[step.target] }}」
              </button>
            </div>
          </div>
        </div>
        <p v-if="hint" class="note" role="status">{{ hint }}</p>
        <div v-if="topic.note" class="note">{{ topic.note }}</div>
        <div class="heading">相关帮助</div>
        <button v-for="t in related" :key="t.id" class="topic compact" @click="open(t.id)">
          <span class="glyph"><component :is="t.icon" /></span><strong>{{ t.title }}</strong><i /><ChevronRight />
        </button>
      </article>
      <article v-else class="detail">
        <h2>快捷键</h2>
        <div v-for="[action, ...keys] in shortcuts" :key="action" class="row keys">
          {{ action }}<i /><kbd v-for="key in keys" :key="key">{{ key }}</kbd>
        </div>
      </article>
    </component>
  </Teleport>
</template>

<style scoped>
button,input { background: transparent; color: inherit; border: 0; font: inherit; outline: 0; min-width: 0; }
button,nav,header,.row,.glyph,.finder,.topic { display: flex; align-items: center; gap: 7px; }
button { cursor: pointer; }
button {
  justify-content: center;
  white-space: nowrap;
  font-size: 13px;
  padding: 0 10px;
  min-height: 32px;
  border-radius: 9px;
  transition: color .14s,background .14s,transform .12s;
}
button:hover { background: #eff4f4; color: var(--accent); }
button:active { transform: scale(.97); }
button:focus-visible:focus-visible { outline: 2px solid #70b6aa; outline-offset: -2px; }
i { flex: 1; }
svg { flex: none; }
small { font-size: 12px; color: var(--muted); }
h2,h3,p { margin: 0; }
h2 { font-size: 16px; }
h3 { font-size: 14px; }
strong,h2,h3 { font-weight: 600; }
.icon { width: 31px; color: #637487; flex: none; padding: 0; }
.help-panel {
  width: 100%;
  height: 100%;
  font: 13px/1.6 var(--font-sans);
  color: #252e39;
  --muted: #6b7a8e;
  --line: #e6ebef;
  --accent: #08776d;
  outline: none;
  padding: 0;
  margin: 0;
  border: 0;
  flex: none;
  background: white;
  border-left: 1px solid #dce4e9;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-top: 1px solid #e9edf2;
}
.help-panel { animation: open .2s ease-out; }
header { padding: 0 15px 0 21px; min-height: 68px; flex: none; gap: 9px; border-bottom: 1px solid var(--line); }
.glyph {
  width: 30px;
  height: 30px;
  justify-content: center;
  background: #e6f6f1;
  color: var(--accent);
  border-radius: 10px;
  flex: none;
}
.glyph svg { width: 17px; height: 17px; }
.find { padding: 16px 20px 0; }
.finder { height: 37px; border: 1px solid #dae2e6; border-radius: 10px; color: #657587; padding: 0 10px; gap: 9px; }
.finder:focus-within { border-color: #96acae; }
.finder input { flex: 1; height: 100%; color: #232e3b; }
.finder button { min-height: 25px; width: 22px; }
::placeholder { color: #8693a1; }
kbd {
  font-family: inherit;
  font-size: 11px;
  border: 1px solid #e1e7eb;
  min-width: 20px;
  border-radius: 5px;
  text-align: center;
  padding: 0 5px;
  color: #748497;
  line-height: 19px;
}
.tabs { gap: 4px; padding: 13px 20px 0; flex: none; }
.tabs button { border-radius: 16px; min-height: 28px; font-size: 12px; padding: 0 12px; color: #536477; }
.tabs .active { background: #2d2e34; color: white; }
article { padding: 0 20px 22px; overflow: auto; scrollbar-width: thin; flex: 1; overscroll-behavior: contain; }
.heading { margin: 21px 0 8px; font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 10px; }
.heading:after { content: ''; height: 1px; background: #edf1f4; flex: 1; }
.topic {
  justify-content: start;
  width: 100%;
  white-space: normal;
  text-align: left;
  padding: 10px 8px;
  gap: 11px;
  min-height: 50px;
}
.topic .glyph { color: #5c7285; background: #f3f6f8; width: 31px; height: 31px; }
.topic:hover .glyph { background: white; color: var(--accent); }
.topic>svg { width: 14px; color: #8c99a6; }
.topic span { min-width: 0; }
.topic strong { display: block; font-weight: 500; font-size: 14px; }
.topic small { display: block; font-size: 12px; margin-top: 3px; }
.topic:hover,.topic:focus-visible { background: #f0f5f4; }
.topic:active { transform: scale(.99); }
.compact { min-height: 40px; padding-block: 7px; }
.compact strong { font-size: 13px; }
.compact .glyph { width: 22px; height: 22px; background: none; }
.bottom { border-top: 1px solid var(--line); padding: 11px 17px; gap: 3px; flex: none; }
.bottom button { font-size: 12px; color: #596c80; }
.bottom button:hover { color: var(--accent); }
.bottom svg { width: 15px; }
.bottom small { font-size: 11px; }
.detail { padding-top: 22px; animation: open .16s ease-out; line-height: 1.8; }
.detail h2 { font-size: 19px; line-height: 1.5; margin: 6px 0 10px; }
.detail p { color: #586978; }
.step { display: grid; grid-template-columns: 26px 1fr; gap: 12px; margin-top: 23px; position: relative; }
.step .number {
  border-radius: 50%;
  height: 26px;
  text-align: center;
  background: #edf5f3;
  color: #09695e;
  font-weight: 550;
  line-height: 26px;
}
.step h3 { margin-bottom: 4px; }
.step:not(:last-child):after { content: ''; position: absolute; top: 34px; bottom: -16px; left: 12px; border-left: 1px solid #e4eceb; }
.locate { color: #08776d; font-size: 12px; padding: 0 7px; min-height: 27px; margin: 5px 0 0 -6px; }
.locate svg { width: 14px; }
.locate.active { background: #e9f5f2; }
.note { padding: 14px 0 0; margin-top: 20px; border-top: 1px solid var(--line); font-size: 12px; color: #6b7989; }
.note strong { color: #465561; }
.empty { padding: 52px 8px; text-align: center; }
.empty .glyph { margin: 0 auto 12px; }
.empty button { margin: 12px auto; color: var(--accent); }
.keys { padding: 13px 0; border-bottom: 1px solid var(--line); }
mark { background: transparent; color: var(--accent); font-weight: 600; }
@keyframes open {
  from { opacity: .32; transform: translateX(10px); }
}
.help-panel, .help-panel * { box-sizing: border-box; }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
.copy { overflow: hidden; }
.copy small { text-overflow: ellipsis; overflow: hidden; white-space: nowrap; }
dialog.help-panel {
  width: min(480px, 100vw);
  max-width: none;
  max-height: none;
  height: var(--help-height, 100dvh);
  inset: var(--help-top, 0) 0 auto auto;
  box-shadow: -8px 0 30px #23324417;
}
dialog.help-panel::backdrop { background: #14223524; }
@media (max-width: 700px) {
  header { min-height: 57px; }
  .find { padding-top: 12px; }
  .tabs { padding-top: 9px; }
  .topic { padding-block: 8px; }
  .heading { margin-top: 15px; }
  .bottom { padding: 9px 13px; }
}
@media (prefers-reduced-motion: reduce) {
  .help-panel, .help-panel * { animation: none; transition: none; }
}
</style>
<style>
.studio-app-shell.has-inspector .studio-app-shell__workspace:has(#help-dock) {
  grid-template-columns: minmax(0, 1fr) clamp(400px, 33vw, 480px);
}
#help-dock { height: 100%; min-height: 0; }
.studio-app-shell:has(#help-dock) .studio-sidebar__tools button[aria-haspopup="dialog"] {
  background: #e7f4f0;
  color: var(--brand-primary);
}
.studio-app-shell__workspace:has(#help-dock) .quality-list.report-page .result-table {
  min-width: 0;
}
.studio-app-shell__workspace:has(#help-dock) .quality-list.report-page .result-table :is(th, td) {
  padding-inline: 9px;
}
.studio-app-shell__workspace:has(#help-dock) .quality-list.report-page .result-table th:last-child {
  width: 175px;
}
.studio-app-shell__workspace:has(#help-dock) .result-table .r-mini-actions .r-link {
  padding-inline: 4px;
}
@media (max-width: 1350px) {
  .studio-app-shell__workspace:has(#help-dock) .quality-list.report-page .result-table :is(th, td) { padding-inline: 6px; }
  .studio-app-shell__workspace:has(#help-dock) .quality-list.report-page .result-table th:nth-child(3) { width: 62px; }
  .studio-app-shell__workspace:has(#help-dock) .quality-list.report-page .result-table th:nth-child(4) { width: 96px; }
  .studio-app-shell__workspace:has(#help-dock) .quality-list.report-page .result-table th:nth-child(5) { width: 82px; }
}
.workspace [data-help].help-target {
  outline: 2px solid #32aa92;
  outline-offset: 2px;
  scroll-margin: 70px;
  border-radius: 8px;
}
@media (prefers-reduced-motion: no-preference) {
  .workspace [data-help].help-target { animation: help-signal .42s ease-out; }
}
@keyframes help-signal { from { outline-offset: 7px; } }
</style>
