<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { AlignLeft, ArrowLeft, Braces, ChevronRight, History, Maximize2, Minimize2, Monitor, RotateCcw, Search, SquarePen, X } from '@lucide/vue'
import type { CaseEditorDrawerModel } from '../../ui/caseEditorModel'
import { apiFields, webFields, type EditorField } from './caseEditorFields'

const props = defineProps<{ model: CaseEditorDrawerModel }>()
const web = computed(() => !!props.model.selectedCase && 'pageName' in props.model.selectedCase.row)
type Draft = Record<string, string | number | undefined>
const draft = computed<Draft>(() => web.value ? props.model.webEditRow : props.model.editRow)
const baseline = shallowRef<Draft>({})
const groups = computed(() => web.value ? webFields(props.model) : apiFields(props.model))
const tab = ref(0)
const fields = computed(() => groups.value[tab.value]?.fields ?? [])
const entries = computed(() => groups.value.flatMap((g, index) => g.fields.map(field => ({ field, group: g.label, index }))))
const changed = (key: string) => String(draft.value[key] ?? '') !== String(baseline.value[key] ?? '')
const changes = computed(() => entries.value.filter(({ field }) => changed(field.key)))
const dirty = computed(() => changes.value.length > 0)
const review = ref(false)
const saving = ref(false)
const message = ref('')
const error = ref('')
const dialog = ref<HTMLDialogElement>()
const prompt = ref<HTMLDialogElement>()
const confirmation = ref<'discard' | 'restore' | 'defaults'>('discard')
const prompts = {
  discard: ['放弃未保存的修改？', '本次编辑的内容将丢失。', '放弃修改'],
  restore: ['还原全部修改？', '恢复到本次打开用例时的内容。', '全部还原'],
  defaults: ['应用运行环境默认值？', '将更新浏览器、视口、等待策略、截图策略和重试次数，保留当前访问地址。', '应用默认值']
}
const body = ref<HTMLElement>()
const finder = ref<HTMLElement>()
const queryInput = ref<HTMLInputElement>()
const finding = ref(false)
const query = ref('')
const cursor = ref(0)
const manual = ref(new Set<string>())
async function switchInput(key: string) {
  if (manual.value.has(key)) manual.value.delete(key)
  else manual.value.add(key)
  await nextTick()
  document.getElementById('case-' + key)?.focus()
}
const wide = ref(false)
const width = ref(0)
const panel = ref<HTMLElement>()
const results = computed(() => {
  const word = query.value.trim().toLowerCase()
  const rank = (text: string) => Number(text.toLowerCase().includes(word))
  return entries.value.filter(({ field, group }) =>
    [field.label, field.key, field.type, group].some(text => rank(text)))
    .sort((a, b) => rank(b.field.label) - rank(a.field.label))
})
const sectionLabels: Record<string, string> = {
  precondition: '测试设计', naturalSteps: '测试设计', headers: '请求参数', browser: '浏览器与等待策略'
}
function matchLabel(label: string) {
  const word = query.value.trim()
  const start = label.toLowerCase().indexOf(word.toLowerCase())
  if (!word || start < 0) return [label]
  return [label.slice(0, start), label.slice(start, start + word.length), label.slice(start + word.length)]
}
const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

function display(field: EditorField, value: string | number | undefined) {
  return field.options?.find(option => option.value === value)?.label || String(value ?? '') || '空'
}
function restore(key: string) {
  if (Object.prototype.hasOwnProperty.call(baseline.value, key)) draft.value[key] = baseline.value[key]
  else delete draft.value[key]
  error.value = message.value = ''
  if (!dirty.value) review.value = false
}
function ask(action: typeof confirmation.value) {
  if (saving.value || prompt.value?.open) return
  confirmation.value = action
  prompt.value?.showModal()
}
function close() {
  if (saving.value) return
  if (dirty.value) ask('discard')
  else props.model.editVisible = false
}
function confirmAction() {
  prompt.value?.close()
  if (confirmation.value === 'defaults') props.model.applySelectedWebEnvironmentToEditRow()
  else if (confirmation.value === 'restore') {
    for (const { field } of changes.value) restore(field.key)
  } else props.model.editVisible = false
}
function changeTab(index: number) {
  tab.value = index
  finding.value = review.value = false
  error.value = message.value = ''
  if (body.value) body.value.scrollTop = 0
}
async function jump(key: string) {
  const entry = entries.value.find(item => item.field.key === key)
  if (!entry) return
  changeTab(entry.index)
  await nextTick()
  panel.value?.querySelector('nav .active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  const control = Array.from(body.value?.querySelectorAll<HTMLElement>('[data-key]') ?? [])
    .find(el => el.dataset.key === key)
  control?.focus({ preventScroll: true })
  control?.scrollIntoView?.({ block: 'nearest' })
}
function format(field: EditorField) {
  const value = String(draft.value[field.key] ?? '')
  if (!value.trim()) { void jump(field.key); return }
  try {
    draft.value[field.key] = JSON.stringify(JSON.parse(value), null, 2)
    error.value = message.value = ''
  } catch {
    error.value = field.key
    message.value = '无法格式化，请检查 JSON 的引号和括号。'
  }
}
async function save() {
  if (saving.value || !dirty.value || prompt.value?.open) return
  finding.value = false
  for (const { field } of changes.value) {
    const value = String(draft.value[field.key] ?? '').trim()
    let issue = ''
    if (field.required && !value) issue = '请填写' + field.label
    if (!web.value && value && ['headers', 'pathParams', 'queryParams'].includes(field.key)) {
      try {
        const parsed = JSON.parse(value)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) issue = '请输入 JSON 对象'
      } catch { issue = 'JSON 格式有误，请检查引号和括号。' }
    }
    if (field.type === 'number' && (!value || !Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 10)) {
      issue = '请输入 0 至 10 的整数'
    }
    if (issue) {
      await jump(field.key)
      error.value = field.key
      message.value = issue
      return
    }
  }
  saving.value = true
  try { await props.model.saveEdit() }
  catch { error.value = ''; message.value = '保存结果未确认，请核对用例库记录后再试。' }
  finally { saving.value = false }
}
function showFinder() {
  finding.value = !finding.value
  if (finding.value) {
    cursor.value = 0
    query.value = ''
    void nextTick(() => queryInput.value?.focus())
  }
}
function move(step: number) {
  const count = results.value.length
  if (!count) return
  cursor.value = (cursor.value + step + count) % count
  finder.value?.querySelectorAll('button')[cursor.value]?.scrollIntoView?.({ block: 'nearest' })
}
function pick() {
  const entry = results.value[cursor.value]
  if (entry) void jump(entry.field.key)
}
function onKey(event: KeyboardEvent) {
  if (prompt.value?.open) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') event.preventDefault()
    return
  }
  if (event.isComposing || event.defaultPrevented) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (finding.value) {
      finding.value = false
      dialog.value?.querySelector<HTMLButtonElement>('.tool')?.focus()
    } else if (review.value) review.value = false
    else close()
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    void save()
  } else if (event.key === '/' && !review.value && !(event.target as Element).matches('input,textarea,select')) {
    event.preventDefault()
    showFinder()
  }
}
function outside(event: Event) {
  if (!(event.target as Element).closest('.pop, .tool')) finding.value = false
}
let drag: { start: number; width: number } | undefined
function resize(value: number) {
  wide.value = false
  width.value = Math.min(window.innerWidth * .9, Math.max(480, Math.round(value)))
}
function start(event: PointerEvent) {
  if (event.button !== 0 || !panel.value) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  drag = { start: event.clientX, width: panel.value.offsetWidth }
}
function resetWidth() {
  wide.value = false
  width.value = 0
}
function protect(event: BeforeUnloadEvent) {
  if (!dirty.value) return
  event.preventDefault()
  event.returnValue = ''
}
watch(() => props.model.editVisible, async (visible, _, onCleanup) => {
  if (!visible) {
    prompt.value?.close()
    dialog.value?.close()
    baseline.value = {}
    return
  }
  baseline.value = { ...draft.value }
  changeTab(0)
  wide.value = false
  manual.value.clear()
  let disposed = false
  let observer: ResizeObserver | undefined
  const align = () => {
    const bounds = document.querySelector('.studio-app-shell__canvas')?.getBoundingClientRect()
    if (!bounds || !dialog.value) return
    dialog.value.style.top = bounds.top + 'px'
    dialog.value.style.height = bounds.height + 'px'
  }
  onCleanup(() => {
    disposed = true
    drag = undefined
    observer?.disconnect()
    window.removeEventListener('resize', align)
    window.removeEventListener('beforeunload', protect)
  })
  await nextTick()
  if (disposed || !dialog.value) return
  align()
  const canvas = document.querySelector('.studio-app-shell__canvas')
  if (canvas && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(align)
    observer.observe(canvas)
  }
  window.addEventListener('resize', align)
  window.addEventListener('beforeunload', protect)
  dialog.value.showModal?.()
  panel.value?.focus({ preventScroll: true })
}, { immediate: true })
onBeforeUnmount(() => dialog.value?.close())
</script>

<template>
  <Teleport to="body">
    <dialog v-if="model.editVisible" ref="dialog" class="case-editor-drawer" aria-label="编辑用例" @cancel.prevent="close"
      @click.self="close" @keydown="onKey" @pointerdown="outside" @focusin="outside">
      <div ref="panel" class="panel" :class="{ wide }" :style="{ '--width': width ? width + 'px' : undefined }" tabindex="-1">
        <div class="grip" tabindex="0" role="separator" aria-label="调整抽屉宽度" aria-orientation="vertical" title="拖动调整宽度，双击还原"
          :aria-valuenow="panel?.offsetWidth" @pointerdown.prevent="start" @pointermove="drag && resize(drag.width + drag.start - $event.clientX)"
          @lostpointercapture="drag = undefined" @dblclick="resetWidth" @keydown.enter.prevent="resetWidth"
          @keydown.left.prevent="resize((panel?.offsetWidth || 0) + 16)" @keydown.right.prevent="resize((panel?.offsetWidth || 0) - 16)" />
        <header>
          <span class="glyph"><Monitor v-if="web" /><Braces v-else /></span>
          <h1>{{ review ? '核对修改' : '编辑用例' }}</h1><small>{{ baseline.caseId }}</small><i />
          <div class="row tools">
            <button v-if="!review" class="tool" aria-label="查找字段" :aria-expanded="finding" @click="showFinder">
              <Search /><span>查找字段</span><kbd>/</kbd>
            </button>
            <button class="icon expand" :title="wide ? '恢复宽度' : '展开'" :aria-label="wide ? '恢复宽度' : '展开'" @click="wide = !wide">
              <Minimize2 v-if="wide" /><Maximize2 v-else />
            </button>
            <button class="icon" aria-label="关闭编辑用例" @click="close"><X /></button>
          </div>
        </header>
        <div v-if="finding" class="pop">
          <label class="find"><Search />
            <input ref="queryInput" v-model="query" aria-label="搜索字段或分组" placeholder="搜索字段或分组" @input="cursor = 0; finder?.scrollTo?.(0,0)"
              @keydown.up.prevent="move(-1)" @keydown.down.prevent="move(1)" @keydown.enter.prevent="!$event.isComposing && pick()" />
            <kbd>Esc</kbd>
          </label>
          <div ref="finder" class="options">
            <button v-for="({ field, group }, index) in results" :key="field.key" :class="{ chosen: cursor === index }"
              @pointermove="cursor = index" @click="jump(field.key)">
              <SquarePen /><span><template v-for="(part, i) in matchLabel(field.label)" :key="i"><mark v-if="i === 1">{{ part }}</mark><template v-else>{{ part }}</template></template></span><i /><small>{{ group }}</small>
            </button>
            <div v-if="!results.length" class="empty">没有匹配的字段</div>
          </div>
        </div>
        <nav v-show="!review" aria-label="用例字段分组">
          <button v-for="(group, index) in groups" :key="group.label" :aria-pressed="tab === index"
            :class="{ active: index === tab, changed: group.fields.some(f => changed(f.key)) }" @click="changeTab(index)">
            {{ group.label }}
          </button>
        </nav>
        <article ref="body" :inert="saving">
          <div v-if="review" class="switch-view">
            <div class="row"><h2>{{ changes.length }} 处修改</h2><i /><button class="tool" @click="ask('restore')"><RotateCcw />全部还原</button></div>
            <div v-for="{ field, group } in changes" :key="field.key" class="review-row">
              <div class="row"><h3>{{ field.label }}</h3><small>{{ group }}</small><i />
                <button @click="restore(field.key)"><RotateCcw />还原</button>
              </div>
              <div class="diff"><span>{{ display(field, baseline[field.key]) }}</span><ChevronRight /><span>{{ display(field, draft[field.key]) }}</span></div>
            </div>
          </div>
          <fieldset v-else :key="tab" class="fields switch-view" :disabled="saving">
            <template v-for="field in fields" :key="field.key">
              <div v-if="sectionLabels[field.key]" class="group"><h3>{{ sectionLabels[field.key] }}</h3></div>
              <div class="field" :class="'s' + field.span">
                <div class="label">
                  <label :for="'case-' + field.key">{{ field.label }}</label><i />
                  <button v-if="changed(field.key)" class="redo" :aria-label="'还原' + field.label" @click="restore(field.key)"><RotateCcw />还原</button>
                  <button v-if="field.options?.length && field.custom" class="manual" @click="switchInput(field.key)">
                    {{ manual.has(field.key) ? '选择' : '手填' }}
                  </button>
                  <button v-if="field.type === 'json'" @click="format(field)"><AlignLeft />格式化</button>
                </div>
                <select v-if="field.options?.length && !manual.has(field.key)" :id="'case-' + field.key" v-model="draft[field.key]" :data-key="field.key">
                  <option v-if="!field.options.some(o => o.value === draft[field.key])" :value="draft[field.key]">{{ draft[field.key] || '请选择' }}</option>
                  <option v-for="o in field.options" :key="o.value" :value="o.value">{{ o.label }}</option>
                </select>
                <textarea v-else-if="field.rows" :id="'case-' + field.key" v-model="draft[field.key]" :data-key="field.key" :rows="field.rows"
                  :class="{ mono: field.type === 'json' || (web && tab === 1) }" :placeholder="field.placeholder || '请输入' + field.label"
                  @input="error = message = ''" />
                <template v-else>
                  <input :id="'case-' + field.key" v-model="draft[field.key]" :data-key="field.key" :class="{ title: field.key === 'title', mono: field.key === 'path' }"
                    :type="field.type === 'number' ? 'number' : 'text'" :min="field.type === 'number' ? 0 : undefined" :max="field.type === 'number' ? 10 : undefined"
                    :placeholder="field.placeholder || '请输入' + field.label" @input="error = message = ''" />
                </template>
                <div v-if="error === field.key" class="error warn" role="alert">{{ message }}</div>
              </div>
              <div v-if="field.key === 'environmentId' && web" class="field s2 apply">
                <button class="line" @click="ask('defaults')"><RotateCcw />应用运行环境默认值</button>
              </div>
            </template>
          </fieldset>
        </article>
        <div class="bar">
          <small v-if="message && !error" class="error" role="alert">{{ message }}</small>
          <button v-else-if="dirty" class="review" @click="review = !review; body?.scrollTo?.(0,0)">
            <ArrowLeft v-if="review" /><History v-else />{{ review ? '返回编辑' : '查看 ' + changes.length + ' 处修改' }}
          </button>
          <small v-else>未修改</small><i />
          <button class="line" :disabled="saving" @click="close">取消</button>
          <button class="primary" :disabled="saving || !dirty" aria-label="保存修改" @click="save">
            {{ saving ? '保存中…' : '保存修改' }}<kbd>{{ mac ? '⌘ S' : 'Ctrl S' }}</kbd>
          </button>
        </div>
      </div>
      <dialog ref="prompt" class="confirm" aria-labelledby="case-confirm-title">
        <h2 id="case-confirm-title">{{ prompts[confirmation][0] }}</h2><p>{{ prompts[confirmation][1] }}</p>
        <div class="row actions">
          <button class="line" @click="prompt?.close()">取消</button>
          <button class="line" :class="{ danger: confirmation !== 'defaults' }" @click="confirmAction">{{ prompts[confirmation][2] }}</button>
        </div>
      </dialog>
    </dialog>
  </Teleport>
</template>

<style scoped>
* { box-sizing: border-box; }
.case-editor-drawer {
  color: #252e39;
  font: 13px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  --line: #e6ebef;
  --muted: #69798c;
  --green: #08776d;
  -webkit-font-smoothing: antialiased;
}
button,input,textarea,select { font: inherit; color: inherit; outline: 0; border: 0; background: transparent; min-width: 0; }
button,header,.row,nav,.glyph,.bar,.group,.find { display: flex; align-items: center; gap: 7px; }
button,select { cursor: pointer; }
button {
  justify-content: center;
  padding: 0 10px;
  min-height: 32px;
  border-radius: 9px;
  white-space: nowrap;
  transition: color .14s,background .14s,transform .12s;
}
button:hover { background: #eff4f4; color: var(--green); }
button:active { transform: scale(.965); }
button:focus-visible,.grip:focus-visible { outline: 2px solid #72ad9f; outline-offset: -2px; }
button:disabled { pointer-events: none; opacity: .42; }
svg { flex: none; }
i { flex: 1; }
small { font-size: 12px; color: var(--muted); }
h1,h2,h3,p { margin: 0; }
h1 { font-weight: 600; font-size: 16px; }
h2 { font-size: 15px; }
h3 { font-size: 13px; font-weight: 550; }
b,strong { font-weight: 550; }
.icon { padding: 0; width: 31px; color: #586a7b; flex: none; }
.glyph {
  width: 31px;
  height: 31px;
  justify-content: center;
  border-radius: 10px;
  background: #e6f6f1;
  color: var(--green);
}
.glyph svg { width: 17px; height: 17px; }
.panel {
  position: relative;
  width: var(--width,clamp(620px,48vw,780px));
  max-width: 100%;
  height: 100%;
  background: white;
  border-top: 1px solid #e9edf2;
  border-left: 1px solid #dce3e9;
  box-shadow: -14px 0 42px #17273a10;
  display: flex;
  flex-direction: column;
  container: drawer / inline-size;
}
.panel { animation: enter .22s cubic-bezier(.2,.75,.25,1); }
.panel.wide { width: min(1020px,90vw); }
.grip { position: absolute; inset: 0 auto 0 0; width: 10px; cursor: col-resize; touch-action: none; z-index: 3; }
.grip:after {
  content: '';
  position: absolute;
  top: calc(50% - 18px);
  left: 2px;
  width: 3px;
  height: 36px;
  background: #d4dee1;
  border-radius: 3px;
}
.grip:hover:after,.grip:focus-visible:after { background: #68b5a5; }
.grip:hover { border-left: 2px solid #93c8bc; }
header { min-height: 66px; padding: 0 18px 0 25px; gap: 8px; flex: none; }
header small {
  padding-left: 12px;
  border-left: 1px solid #dfe5ea;
  margin-left: 4px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  max-width: 35%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tools { gap: 3px; }
.tools .icon svg { width: 17px; height: 17px; }
.tool { font-size: 12px; color: #617386; padding: 0 8px; }
kbd {
  font-family: inherit;
  font-size: 11px;
  color: #718297;
  border: 1px solid #dce4e9;
  padding: 0 5px;
  border-radius: 5px;
  background: #fff;
}
nav {
  flex: none;
  padding: 0 24px 13px;
  gap: 5px;
  border-bottom: 1px solid var(--line);
  overflow: auto;
  scrollbar-width: none;
}
nav button { min-height: 29px; font-size: 12px; color: #536478; border-radius: 16px; padding: 0 14px; }
nav .active { background: #2d2e34; color: #fff; }
.changed:after { content: ''; display: inline-block; width: 5px; height: 5px; background: #26b993; border-radius: 50%; }
article {
  flex: 1;
  min-height: 0;
  padding: 17px 27px 22px;
  overflow: auto;
  scrollbar-width: thin;
  scroll-padding-block: 14px;
}
.fields { display: grid; grid-template-columns: repeat(6,minmax(0,1fr)); gap: 12px 16px; }
.field { display: block; grid-column: span 3; min-width: 0; }
.s2 { grid-column: span 2; }
.s4 { grid-column: span 4; }
.s6 { grid-column: 1/-1; }
.label {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 5px;
  min-height: 19px;
  font-weight: 450;
  color: #556577;
  font-size: 12px;
}
.label .changed { display: flex; }
.label button { font-size: 11px; min-height: 18px; padding: 0 5px; color: #607686; border-radius: 5px; }
.label .redo { opacity: 0; }
.field:hover .redo,.field:focus-within .redo { opacity: 1; }
.label svg { height: 13px; width: 13px; }
input,textarea,select {
  display: block;
  width: 100%;
  border: 1px solid #dbe2e8;
  border-radius: 8px;
  padding: 7px 11px;
  min-height: 35px;
  transition: border-color .15s;
}
input:hover,textarea:hover,select:hover { border-color: #bbc9d3; }
input:focus,textarea:focus,select:focus { border-color: #91aaa9; background: transparent; box-shadow: none; }
input,select { height: 36px; }
textarea { resize: vertical; line-height: 1.75; min-height: 60px; }
::placeholder { color: #94a1ae; }
.title { font-size: 15px; font-weight: 550; height: 41px; }
.mono { font: 12px/1.75 ui-monospace,SFMono-Regular,Consolas,monospace; tab-size: 2; }
select { display: flex; align-items: center; justify-content: space-between; }
@supports (appearance:base-select) {
  select,select::picker(select) { appearance: base-select; }
  select::picker(select) {
    border: 1px solid #e0e6eb;
    background: #fff;
    box-shadow: 0 10px 30px #18293e16;
    border-radius: 12px;
    padding: 5px;
    margin-block: 5px;
  }
  option { padding: 7px 9px; border-radius: 7px; }
  option:hover { background: #f0f5f5; }
  option:checked { background: #eff5f3; color: #0d655d; }
  option::checkmark { order: 1; margin-left: auto; color: var(--green); }
  select::picker-icon { font-size: 10px; color: var(--muted); }
}
.manual { opacity: 0; }
.field:hover .manual, .field:focus-within .manual { opacity: 1; }
@media (hover: none) { .manual { opacity: 1; } }
.group {
  grid-column: 1/-1;
  margin-top: 4px;
  padding-top: 13px;
  border-top: 1px solid var(--line);
  margin-bottom: -1px;
}
.group button { font-size: 12px; color: var(--green); min-height: 24px; }
.fields>.group:first-child { border: 0; margin-top: 0; padding: 0; }
.group small { margin-left: auto; font-size: 11px; }
.group h3 { font-size: 14px; }
.group .tip { color: #08776d; }
.bar { border-top: 1px solid var(--line); min-height: 65px; flex: none; padding: 12px 26px; gap: 9px; }
.bar button,.actions button { font-size: 12px; min-height: 34px; border-radius: 18px; padding: 0 17px; }
.bar .review { padding: 0 6px; color: var(--green); }
.line { border: 1px solid #dce4e9; }
.primary { background: #54d9b5; color: #133e35; font-weight: 550; }
.primary:hover { background: #41c9a5; color: #153d34; }
.bar .saved { color: var(--green); display: flex; align-items: center; gap: 6px; }
.bar .saved svg { width: 14px; }
.bar kbd { background: transparent; border: none; padding: 0; color: #2e6154; }
.pill { background: #f1f5f6; color: #556574; padding: 1px 7px; border-radius: 5px; }
.pop {
  position: absolute;
  right: 22px;
  top: 53px;
  width: min(340px,calc(100% - 44px));
  border: 1px solid #e0e6ea;
  box-shadow: 0 12px 38px #19344b18;
  border-radius: 14px;
  padding: 8px;
  background: white;
  z-index: 4;
  animation: fade .16s ease-out;
}
.find { padding: 0 9px 6px; border-bottom: 1px solid var(--line); color: #68788e; }
.find input { border: none; padding: 0; }
.options { max-height: min(355px,45dvh); overflow: auto; margin-top: 6px; scrollbar-width: thin; }
.options button { width: 100%; justify-content: start; min-height: 36px; }
.options button:hover,.options .chosen { background: #f0f5f4; }
.options small { font-size: 11px; }
.options span { color: #324153; }
.options svg { color: #6a7c8b; width: 14px; }
.empty { padding: 24px; text-align: center; color: #708196; }
mark { color: var(--green); background: transparent; font-weight: 600; }
.review-row { border-bottom: 1px solid var(--line); padding: 15px 0; }
.diff {
  display: grid;
  grid-template-columns: minmax(0,1fr) 22px minmax(0,1fr);
  gap: 8px;
  align-items: center;
  margin-top: 9px;
  color: #65778a;
}
.diff span {
  padding: 8px 10px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: #f6f8fa;
  border-radius: 7px;
}
.diff span:last-child { color: #11665b; background: #edf7f4; }
.review-row button { font-size: 12px; color: var(--muted); min-height: 26px; }
.review-row button svg { width: 14px; }
.diff svg { width: 15px; }
.back { padding: 0 5px; }
.error { color: #bc4538; font-size: 12px; }
.danger { color: #b43534; }
.warn { margin-top: 6px; }
.confirm {
  padding: 22px;
  width: min(390px,93vw);
  border: 0;
  border-radius: 16px;
  box-shadow: 0 16px 54px #152b431f;
  color: inherit;
}
.confirm::backdrop { background: #13263b33; }
.confirm[open] { animation: fade .16s ease-out; }
dialog p { margin: 11px 0 18px; color: #627386; }
.actions { justify-content: end; }
@keyframes enter {
  from { transform: translateX(70px); opacity: .35; }
}
@keyframes fade {
  from { transform: translateY(4px); opacity: .3; }
}
@container drawer (max-width:560px) {
  header { padding: 0 11px 0 16px; min-height: 58px; gap: 6px; }
  nav { padding: 0 14px 12px; gap: 2px; }
  nav button { padding: 0 10px; }
  .fields { gap: 13px; }
  .s2 { grid-column: span 3; }
  .s4 { grid-column: 1/-1; }
  article { padding: 17px; }
  .bar { padding: 10px 14px; min-height: 58px; gap: 6px; }
  .bar button { padding-inline: 13px; }
  .tool span,.tool kbd,.bar kbd { display: none; }
  .tool { padding: 0 7px; }
  .label .redo { opacity: 1; }
  .tools { gap: 1px; }
}
@container drawer (max-width:420px) {
  .field:not(.s2) { grid-column: 1/-1; }
  .field.apply { grid-column: 1/-1; }
  .bar .review { padding: 0 4px; }
  .bar button { padding: 0 12px; }
  .group small { display: none; }
  .field:has(#case-pageName),.field:has(#case-caseId) { grid-column: 1/-1; }
  .fields .field:has(#case-caseType),.fields .field:has(#case-priority) { grid-column: span 3; }
  nav button { padding: 0 8px; }
  .bar small { font-size: 11px; }
  .icon { width: 28px; }
  .label .redo { font-size: 0; gap: 0; }
}
@media (max-width:720px) {
  .panel,.panel.wide { width: 100vw; }
  .grip,.expand { display: none; }
}
@media (prefers-reduced-motion:reduce) {
  * { animation: none !important; transition: none !important; }
}
.case-editor-drawer {
  position: fixed;
  inset: 0 0 auto auto;
  width: fit-content;
  max-width: 100vw;
  max-height: none;
  height: 100dvh;
  border: 0;
  margin: 0;
  padding: 0;
  overflow: visible;
  background: white;
  color: var(--text-primary);
}
.case-editor-drawer::backdrop { background: #14263b24; backdrop-filter: blur(1.5px); }
.panel { outline: none; max-width: 100vw; }
.fields { padding: 0; border: 0; margin: 0; min-inline-size: 0; }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
.apply { align-self: end; }
.apply button { font-size: 12px; min-height: 35px; padding-inline: 7px; }
.label label, .review-row h3 { overflow-wrap: anywhere; }
@media (hover: none) { .label .redo { opacity: 1; } }
</style>
