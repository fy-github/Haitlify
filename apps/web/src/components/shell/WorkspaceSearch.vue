<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowUpRight, BookOpenCheck, Bug, ChartNoAxesCombined, Check, ChevronDown, ChevronRight,
  Copy, CornerDownLeft, FolderKanban, History, ListChecks, RotateCcw, Search, X } from '@lucide/vue'
import { labels, matches, type SearchKind, type SearchRecord, type SearchSource } from '../../domain/workspaceSearch'
import type { BackendProject } from '../../domain/platformBackendRepository'

const props = defineProps<{ open: boolean; source?: SearchSource; value: string; placeholder: string }>()
const emit = defineEmits<{ close: []; update: [string] }>()
const icons = { case: BookOpenCheck, defect: Bug, task: ListChecks, project: FolderKanban, report: ChartNoAxesCombined }
const dialog = ref<HTMLDialogElement>()
const input = ref<HTMLInputElement>()
const list = ref<HTMLElement>()
const back = ref<HTMLButtonElement>()
const scopeButton = ref<HTMLButtonElement>()
const menu = ref(false)
const projectFilter = ref('')
const projects = shallowRef<BackendProject[]>([])
const scope = ref('')
const kind = ref<SearchKind>('all')
const selected = ref('')
const recent = ref<string[]>([])
const active = ref(0)
const loading = ref(false)
const failed = ref(false)
const copyLabel = ref('复制编号')
const records = computed(() => props.open && !loading.value && !failed.value ? props.source?.records(projects.value) ?? [] : [])
const projectNames = computed(() => records.value.filter(r => r.kind === 'project').map(r => r.project))
const choices = computed(() => projectNames.value.filter(p => p.toLowerCase().includes(projectFilter.value.trim().toLowerCase())))
const found = computed(() => matches(records.value, props.value, scope.value))
const counts = computed(() => {
  const result = new Map<SearchKind, number>()
  for (const r of found.value) result.set(r.kind, (result.get(r.kind) || 0) + 1)
  return result
})
const home = computed(() => !props.value.trim() && !scope.value && kind.value === 'all')
const filtered = computed(() => {
  if (home.value) return recent.value.flatMap(id => records.value.find(r => r.key === id) || [])
  return kind.value === 'all' ? found.value : found.value.filter(r => r.kind === kind.value)
})
const pageSize = 50
const limit = ref(pageSize)
const shown = computed(() => filtered.value.slice(0, limit.value))
const detail = computed(() => records.value.find(r => r.key === selected.value))
watch(detail, (record, previous) => {
  if (!record && previous && props.open && selected.value) {
    selected.value = ''
    void nextTick(focusResult)
  }
})
const related = computed(() => {
  const current = detail.value
  if (!current) return []
  const modules = current.context.split(' / ').filter(Boolean)
  const direct = (r: SearchRecord) => (r.kind === 'case' && r.id === current.sourceCaseId) ||
    (current.kind === 'case' && current.id === r.sourceCaseId)
  return records.value.filter(r => r.project === current.project && r.key !== current.key &&
    (current.kind === 'project' || direct(r) || (r.context && r.context.split(' / ').some(m => modules.includes(m)))))
    .sort((a, b) => Number(direct(b)) - Number(direct(a))).slice(0, 4)
})
const status = computed(() => {
  if (failed.value) return '无法读取项目，请重试'
  if (loading.value || props.source?.status === 'loading') return '正在读取工作区…'
  if (props.source && !['ready', 'empty'].includes(props.source.status)) return '工作区暂不可用'
  if (!projectNames.value.length) return '暂无可搜索的项目'
  if (home.value) return shown.value.length ? '最近访问' : '还没有访问记录'
  return filtered.value.length ? filtered.value.length + ' 条结果' : '没有匹配的结果'
})
const terms = computed(() => props.value.trim().toLowerCase().split(/\s+/).filter(Boolean).sort((a,b) => b.length - a.length))
function parts(text: string) {
  if (!terms.value.length) return [{ text, hit: false }]
  const result: { text: string; hit: boolean }[] = []
  const lower = text.toLowerCase()
  for (let i = 0; i < text.length;) {
    const term = terms.value.find(word => lower.startsWith(word, i))
    const size = term?.length || 1
    if (!term && result[result.length - 1]?.hit === false) result[result.length - 1].text += text[i]
    else result.push({ text: text.slice(i, i + size), hit: !!term })
    i += size
  }
  return result
}
function meta(r: SearchRecord) {
  return [r.id, [r.project, r.context].filter(Boolean).join(' / ')].join('　·　')
}
let request = 0
async function load() {
  const token = ++request
  loading.value = true
  failed.value = false
  try {
    const result = await props.source?.projects()
    if (request === token) {
      projects.value = result || []
      loading.value = false
      if (props.source && ['ready', 'empty'].includes(props.source.status)) {
        const keys = new Set(records.value.map(row => row.key))
        recent.value = recent.value.filter(id => keys.has(id))
      }
    }
  } catch {
    if (request === token) failed.value = true
  } finally {
    if (request === token) loading.value = false
  }
}
function reset() {
  kind.value = 'all'
  scope.value = ''
  menu.value = false
  projectFilter.value = ''
  selected.value = ''
}
watch(() => props.open, async open => {
  reset()
  active.value = 0
  limit.value = pageSize
  if (!open) {
    request++
    projects.value = []
    dialog.value?.close?.()
    return
  }
  void load()
  await nextTick()
  if (props.open) {
    dialog.value?.showModal?.()
    input.value?.focus()
  }
})
watch([() => props.value, scope, kind], () => {
  limit.value = pageSize
  active.value = 0
  if (list.value) list.value.scrollTop = 0
})
watch(shown, rows => { if (active.value >= rows.length) active.value = 0 })
function focusResult() {
  input.value?.focus()
  list.value?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' })
}
async function preview(record?: SearchRecord) {
  if (!record) return
  selected.value = record.key
  copyLabel.value = '复制编号'
  recent.value = [record.key, ...recent.value.filter(k => k !== record.key)].slice(0, 6)
  await nextTick()
  back.value?.focus()
}
async function escape() {
  if (menu.value) {
    menu.value = false
    scopeButton.value?.focus()
  } else if (detail.value) {
    if (home.value) active.value = 0
    selected.value = ''
    await nextTick()
    focusResult()
  } else emit('close')
}
function changeScope(name: string) {
  scope.value = name
  menu.value = false
  input.value?.focus()
}
function keys(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Escape') { e.preventDefault(); void escape(); return }
  if (detail.value) return
  if (e.key === 'Enter' && e.target === input.value && !menu.value) {
    e.preventDefault()
    void preview(shown.value[active.value])
  }
  if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
  e.preventDefault()
  const delta = e.key === 'ArrowDown' ? 1 : -1
  if (menu.value) {
    const options = Array.from(dialog.value?.querySelectorAll<HTMLButtonElement>('.popup button') ?? [])
    const index = options.findIndex(b => b === document.activeElement)
    options[index < 0 ? (delta === 1 ? 0 : options.length - 1) : (index + delta + options.length) % options.length]?.focus()
  } else if (shown.value.length) {
    if (active.value === shown.value.length - 1 && delta > 0 && filtered.value.length > limit.value) limit.value += pageSize
    active.value = (active.value + delta + shown.value.length) % shown.value.length
    void nextTick(focusResult)
  }
}
async function copy(record: SearchRecord) {
  try { await navigator.clipboard.writeText(record.id); copyLabel.value = '已复制' }
  catch { copyLabel.value = '请手动复制' }
}
function navigate() {
  const target = detail.value?.target
  if (!target) return
  emit('close')
  props.source?.navigate(target)
}
function clearQuery() {
  emit('update', '')
  input.value?.focus()
}
function outside(e: Event) {
  if (!(e.target as Element).closest('.scopewrap')) menu.value = false
}
</script>

<template>
  <dialog ref="dialog" class="search-dialog" aria-label="全局搜索" @cancel.prevent="escape" @keydown="keys" @click.self="emit('close')" @pointerdown="outside" @focusin="outside">
    <section v-if="!detail">
      <header>
        <Search />
        <input ref="input" type="search" :placeholder="placeholder" :aria-label="placeholder" :value="value"
          :tabindex="open ? 0 : -1" autocomplete="off" role="combobox" aria-controls="global-results"
          :aria-expanded="!!shown.length" :aria-activedescendant="shown.length ? 'global-result-' + active : undefined"
          @input="emit('update', ($event.target as HTMLInputElement).value)" />
        <button v-if="value" class="clear-query" aria-label="清除关键词" @click="clearQuery"><X /></button>
        <div class="scopewrap">
          <button ref="scopeButton" class="scope" :aria-expanded="menu" @click="projectFilter = ''; menu = !menu">
            <FolderKanban /><span>{{ scope || '全部项目' }}</span><ChevronDown />
          </button>
          <div v-if="menu" class="popup" @keydown.esc.prevent.stop="escape">
            <input v-if="projectNames.length > 6" v-model="projectFilter" placeholder="筛选项目" aria-label="筛选项目" />
            <button :aria-pressed="!scope" @click="changeScope('')">全部项目<i /><Check v-if="!scope" /></button>
            <button v-for="name in choices" :key="name" :aria-pressed="scope === name" :title="name" @click="changeScope(name)">
              <span>{{ name }}</span><i /><Check v-if="scope === name" />
            </button>
          </div>
        </div>
        <button class="icon" aria-label="关闭搜索" @click="emit('close')"><X /></button>
      </header>
      <nav aria-label="记录类型">
        <button v-for="(label, key) in labels" :key="key" :class="{ on: kind === key }" :aria-pressed="kind === key" @click="kind = key; input?.focus()">
          {{ label }}<span v-if="!home && key !== 'all'">{{ counts.get(key) || 0 }}</span>
        </button>
      </nav>
      <article ref="list">
        <div class="top">
          <span role="status" :data-testid="open ? 'global-search-status' : undefined">{{ status }}</span><i />
          <button v-if="home && shown.length" @click="recent = []">清空记录</button>
          <button v-else-if="scope || kind !== 'all'" @click="reset(); input?.focus()">重置筛选</button>
        </div>
        <div id="global-results" role="listbox" aria-label="搜索结果">
          <div v-for="(row, index) in shown" :id="'global-result-' + index" :key="row.key"
            role="option" class="item" :class="{ active: index === active }" :aria-selected="index === active"
            @pointermove="active = index" @click="active = index; preview(row)">
            <div class="glyph" :class="row.kind"><component :is="icons[row.kind]" /></div>
            <div class="copy">
              <strong><span v-for="(part, i) in parts(row.title)" :key="i" :class="{ hit: part.hit }">{{ part.text }}</span></strong>
              <small><span v-for="(part, i) in parts(meta(row))" :key="i" :class="{ hit: part.hit }">{{ part.text }}</span></small>
            </div>
            <span class="kind">{{ labels[row.kind] }}<CornerDownLeft /></span>
          </div>
        </div>
        <button v-if="filtered.length > shown.length" class="more" @click="limit += pageSize">显示更多</button>
        <div v-if="!shown.length" class="empty">
          <div class="glyph"><History v-if="home" /><Search v-else /></div>
          <button v-if="failed" @click="load"><RotateCcw />重试</button>
          <button v-else-if="value" @click="reset(); emit('update', ''); input?.focus()"><RotateCcw />清除条件</button>
        </div>
      </article>
      <div class="foot">
        <small v-if="source?.defectsBlocked">缺陷暂不可用</small><i />
        <span><kbd>↑</kbd><kbd>↓</kbd>选择</span><span><kbd><CornerDownLeft /></kbd>预览</span><span><kbd>Esc</kbd>关闭</span>
      </div>
    </section>
    <section v-else>
      <div class="detail">
        <div class="row"><button ref="back" class="back" @click="escape"><ArrowLeft />返回搜索</button><i /><button class="icon" aria-label="关闭搜索" @click="emit('close')"><X /></button></div>
        <h2>{{ detail.title }}</h2>
        <div class="row"><small>{{ detail.id }} · {{ detail.project }} / {{ labels[detail.kind] }}</small><i /><button class="link" @click="copy(detail)"><Copy />{{ copyLabel }}</button></div>
        <p v-if="detail.sourceCaseId">来源用例 {{ detail.sourceCaseId }}</p>
        <p v-else-if="detail.context && !detail.facts.some(pair => pair[1] === detail?.context)">{{ detail.context }}</p>
        <div class="facts"><div v-for="[label, text] in detail.facts" :key="label"><small>{{ label }}</small>{{ text }}</div></div>
        <template v-if="related.length">
          <div class="top">同项目相关记录</div>
          <button v-for="row in related" :key="row.key" class="related" @click="preview(row)">
            <component :is="icons[row.kind]" />{{ row.title }}<i /><ChevronRight />
          </button>
        </template>
        <button v-if="detail.target" class="link go" @click="navigate">打开{{ labels[detail.kind] }}<ArrowUpRight /></button>
      </div>
    </section>
  </dialog>
</template>

<style scoped>
.search-dialog {
  --line: #e7ebef;
  --muted: #697989;
  --accent: #08776d;
  color: var(--text-primary);
  font: 13px/1.55 var(--font-sans);
  overflow: visible;
  padding: 0;
  border: 0;
  border-radius: 18px;
  position: fixed;
  margin: clamp(24px,12dvh,144px) auto auto;
  width: min(676px, calc(100vw - 24px));
  max-height: 82dvh;
  box-shadow: 0 22px 65px #13263c24, 0 3px 12px #13263c0a;
  text-align: left;
  white-space: normal;
}
.search-dialog::backdrop { background: #17263a2e; backdrop-filter: blur(2px); }
.search-dialog * { box-sizing: border-box; }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
button,input { font: inherit; color: inherit; border: 0; background: transparent; outline: none; }
button,header,nav,.row,.glyph,.foot,.top { display: flex; align-items: center; gap: 7px; }
button {
  justify-content: center;
  cursor: pointer;
  border-radius: 8px;
  white-space: nowrap;
  min-height: 30px;
  padding: 0 10px;
  transition: background .14s,color .14s,transform .12s;
}
button:hover { background: #eff3f4; color: var(--accent); }
button:active { transform: scale(.97); }
button:focus-visible { outline: 2px solid #8bbcb3; outline-offset: -2px; }
svg { flex: none; }
i { flex: 1; }
small,.muted,.foot { font-size: 12px; color: var(--muted); }
@keyframes show {
  from { opacity: .3; transform: translateY(-6px) scale(.992); }
}
section {
  width: 100%;
  border-radius: 18px;
  background: white;
  max-height: inherit;
  display: flex;
  flex-direction: column;
  animation: show .17s ease-out;
}
header { padding: 0 19px; gap: 12px; min-height: 64px; }
header>svg { width: 20px; height: 20px; color: #65788a; }
header input { height: 44px; font-size: 16px; min-width: 0; flex: 1; caret-color: #147b6c; background: transparent; }
::placeholder { color: #8693a2; }
.icon { min-width: 28px; padding: 0; color: var(--muted); }
.scope { font-size: 12px; color: #475869; background: #f4f6f8; padding: 0 9px; gap: 5px; border-radius: 9px; }
.scope svg:last-child { width: 13px; }
.scope[aria-expanded=true] { background: #ecf2f2; }
.scopewrap { position: relative; }
.popup {
  position: absolute;
  top: 38px;
  right: 0;
  z-index: 4;
  width: 210px;
  background: white;
  border: 1px solid #e0e6ea;
  padding: 6px;
  box-shadow: 0 10px 30px #172c4119;
  border-radius: 13px;
  animation: show .15s ease-out;
}
.popup button { width: 100%; height: 36px; justify-content: start; }
.popup svg { color: var(--accent); }
.popup button:first-child { border-bottom: 1px solid var(--line); margin-bottom: 4px; }
.popup button[aria-pressed=true] { background: #f0f5f4; }
nav {
  padding: 0 18px 12px;
  border-bottom: 1px solid var(--line);
  gap: 4px;
  overflow: auto;
  scrollbar-width: none;
  flex: none;
}
nav button { font-size: 12px; padding: 0 12px; border-radius: 15px; min-height: 28px; color: #536475; }
nav .on { background: #2d2e34; color: white; }
nav span { font-size: 11px; opacity: .76; font-variant-numeric: tabular-nums; }
article {
  max-height: min(430px,54vh);
  overflow: auto;
  scrollbar-width: thin;
  padding: 7px 10px 11px;
  overscroll-behavior: contain;
}
.top { height: 32px; margin: 0 11px; font-size: 12px; color: var(--muted); }
.top button { font-size: 12px; padding: 0 6px; }
.item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  min-height: 63px;
  border-radius: 11px;
  cursor: pointer;
  transition: background .12s;
}
.item.active { background: #eff5f4; }
.item:active { background: #e7efee; }
.glyph {
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  flex: none;
  background: #f1f4f7;
  color: #546a80;
}
.glyph svg { width: 17px; height: 17px; }
.glyph.case { background: #e7f6f1; color: #13816d; }
.glyph.report { background: #eef3fc; color: #4668a2; }
.glyph.defect { background: #fff1ee; color: #b75442; }
.glyph.task { background: #f2effa; color: #725a97; }
.item.active .glyph { background: white; }
.copy { min-width: 0; flex: 1; }
.copy strong,.copy small { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.copy strong { font-size: 14px; font-weight: 550; line-height: 22px; }
.copy small { margin-top: 2px; }
.kind { font-size: 12px; color: #697989; display: flex; align-items: center; gap: 7px; }
.kind svg { width: 14px; }
.item:not(.active) .kind svg { opacity: 0; }
.active .kind { color: var(--accent); }
.hit { background: transparent; color: #05766c; font-weight: 650; }
.foot { border-top: 1px solid var(--line); padding: 0 20px; height: 45px; flex: none; gap: 8px; }
.foot span { display: flex; align-items: center; gap: 4px; margin-left: 8px; }
kbd {
  font-family: inherit;
  font-size: 11px;
  border: 1px solid #dde4e9;
  border-radius: 5px;
  background: #fafbfc;
  padding: 0 4px;
  color: #647588;
  display: inline-flex;
  min-width: 19px;
  min-height: 19px;
  align-items: center;
  justify-content: center;
}
kbd svg { height: 13px; width: 13px; }
.empty { padding: 47px 16px; text-align: center; }
.empty .glyph { margin: auto; }
.empty button { margin: 12px auto 0; color: var(--accent); }
h2 { font-size: 17px; margin: 8px 0; font-weight: 600; overflow-wrap: anywhere; }
.detail { padding: 15px 22px 24px; overflow: auto; }
.detail .glyph { width: 38px; height: 38px; }
.detail h2 { margin: 16px 0 6px; }
.detail p { margin: 4px 0 18px; color: #566576; line-height: 1.8; }
.facts {
  margin-top: 16px;
  border-block: 1px solid var(--line);
  display: grid;
  grid-template-columns: repeat(3,1fr);
  gap: 12px;
  padding: 16px 0 18px;
  margin-bottom: 18px;
}
.facts small { display: block; margin-bottom: 5px; }
.back { padding: 0; color: #536475; min-height: 34px; }
.back:hover { background: transparent; }
.link { color: var(--accent); padding: 0 5px; font-size: 12px; }
.link svg { width: 14px; }
@media (max-width:700px) {
  header { padding: 0 12px; gap: 6px; min-height: 55px; }
  header input { font-size: 14px; }
  .scope svg:first-child,.foot span { display: none; }
  .scope { max-width: 108px; }
  nav { padding: 0 10px 10px; gap: 1px; }
  nav button { padding: 0 9px; }
  .item { padding: 9px 7px; gap: 9px; }
  .item .kind svg { display: none; }
  .copy strong { font-size: 13px; }
  .copy small { font-size: 11px; }
  .glyph { width: 30px; height: 30px; }
  .foot { display: none; }
  article { max-height: 64dvh; }
  .facts { grid-template-columns: 1fr 1fr; }
  .detail { padding: 12px 16px 20px; }
}
@media (prefers-reduced-motion:reduce) {
  * { animation: none !important; transition: none !important; }
}
header input::-webkit-search-cancel-button { appearance: none; }
.clear-query {
  min-height: 19px;
  width: 19px;
  flex: none;
  color: var(--muted);
  padding: 0;
  border-radius: 50%;
  background: #f1f4f6;
}
.clear-query svg { width: 12px; height: 12px; }
.scope span, .popup span { max-width: 144px; overflow: hidden; text-overflow: ellipsis; }
.popup { overflow: auto; max-height: 42dvh; }
.popup input { width: 100%; height: 33px; border-bottom: 1px solid var(--line); padding-inline: 10px; }
.detail { overflow-wrap: anywhere; }
.related { width: 100%; justify-content: start; min-height: 40px; white-space: normal; text-align: left; }
.go { margin: 14px 0 0 auto; }
.more { margin: auto; }
@media (max-width:700px) {
  .search-dialog { margin-top: 12px; max-height: 94dvh; }
  .scope span { max-width: 72px; }
}
</style>
