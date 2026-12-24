<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronLeft, ChevronRight, Columns3, EyeOff, GripVertical, LockKeyhole, Pin, RotateCcw, Search, Table2, X } from '@lucide/vue'
import { ElMessage } from 'element-plus'
import type { CaseColumns, LibraryColumnKind } from '../../ui/useCaseLibraryColumns'
import type { SavedCaseLibraryItem } from '../../domain/caseLibraryView'
import type { CaseField } from '../../domain/caseTemplates'

const props = defineProps<{ columns: CaseColumns; kind: LibraryColumnKind; rows: SavedCaseLibraryItem[] }>()
const { columns, kind } = props
const dialog = ref<HTMLDialogElement>()
const search = ref<HTMLInputElement>()
const order = ref<HTMLElement>()
const table = ref<HTMLElement>()
const query = ref('')
const onlyHidden = ref(false)
const preview = ref(false)
const sort = ref(false)
const start = ref(true)
const end = ref(true)
const fields = computed(() => columns.selectableFields(kind))
const ordered = computed(() => columns.draftFields(kind))
const keys = computed(() => columns.draftKeys(kind))
const applied = computed(() => columns.appliedKeys(kind))
const required = (key: string) => columns.isRequired(kind, key)
const defaults = computed(() => columns.defaultKeys(kind))
const equal = (a: string[], b: string[]) => a.length === b.length && a.every((value, i) => value === b[i])
const delta = computed(() => {
  const added = keys.value.filter(key => !applied.value.includes(key)).length
  const removed = applied.value.filter(key => !keys.value.includes(key)).length
  const moved = !equal(keys.value.filter(key => applied.value.includes(key)), applied.value.filter(key => keys.value.includes(key)))
  return [added && '新增 ' + added, removed && '隐藏 ' + removed, moved && '顺序已调整'].filter(Boolean).join(' · ')
})

const categories = [
  ['基本信息', 'caseId title project module interfaceName pageName caseType priority'],
  ['请求参数', 'method path headers pathParams queryParams body'],
  ['测试设计', 'precondition naturalSteps naturalExpectedResult steps expectedResult'],
  ['自动化脚本', 'locators assertions testData'],
  ['运行配置', 'startUrl browser viewport waitStrategy screenshotStrategy'],
  ['响应与断言', 'expectedResponseBody actualResponseBody assertions'],
  ['执行记录', 'executionResult executor executedAt defectId'],
  ['其他', 'tags sourceFile remark']
]
const term = computed(() => query.value.trim().toLowerCase())
const groups = computed(() => {
  const remaining = new Map(fields.value.map(f => [f.key, f]))
  const result: { label: string; items: CaseField[]; optional: CaseField[]; all: boolean }[] = []
  function add(label: string, list: CaseField[]) {
    const items = list.filter(f => (!onlyHidden.value || !keys.value.includes(f.key)) &&
      [label, f.label, f.key].some(s => s.toLowerCase().includes(term.value)))
    if (!items.length) return
    const optional = items.filter(f => !required(f.key))
    result.push({ label, items, optional, all: optional.every(f => keys.value.includes(f.key)) })
  }
  for (const [label, names] of categories) {
    if (kind === 'interface' && label === '自动化脚本') continue
    const items: CaseField[] = []
    for (const key of names.split(' ')) {
      const field = remaining.get(key)
      if (field) items.push(field)
      remaining.delete(key)
    }
    add(label, items)
  }
  add('扩展字段', [...remaining.values()])
  return result
})
function parts(text: string) {
  const i = text.toLowerCase().indexOf(term.value)
  if (!term.value || i < 0) return [text]
  const j = i + term.value.length
  return [text.slice(0, i), text.slice(i, j), text.slice(j)]
}
function clearSearch(resetFilter = false) {
  query.value = ''
  if (resetFilter) onlyHidden.value = false
  search.value?.focus()
}
function restore() {
  columns.restoreDefaultDraft()
  clearSearch(true)
}
function apply() {
  if (!columns.applyDraft()) ElMessage.info('已在当前页面应用，未保存到浏览器')
}
function reveal(key: string, focus = false) {
  void nextTick(() => {
    const row = Array.from(order.value?.querySelectorAll<HTMLElement>('[data-key]') ?? []).find(el => el.dataset.key === key)
    row?.scrollIntoView?.({ block: 'nearest' })
    if (focus) row?.querySelector<HTMLElement>('button.grip')?.focus({ preventScroll: true })
  })
}
function toggle(key: string, checked: boolean) {
  columns.toggleDraft(key, checked)
  if (checked) reveal(key)
}
function move(key: string, index: number) {
  columns.moveDraft(key, index)
  reveal(key, true)
}
const dragging = ref('')
const dropAt = ref(-1)
let pointer: number | undefined
function beginDrag(e: PointerEvent, key: string) {
  if (e.button !== 0 || pointer !== undefined) return
  const handle = e.currentTarget as HTMLElement
  handle.setPointerCapture(e.pointerId)
  pointer = e.pointerId
  dragging.value = key
}
let frame = 0
function dragOver(e: PointerEvent) {
  if (pointer !== e.pointerId) return
  cancelAnimationFrame(frame)
  updateDrop(e.clientY)
}
function updateDrop(y: number) {
  const list = order.value
  if (!list || !dragging.value) return
  const box = list.getBoundingClientRect()
  const before = list.scrollTop
  if (y < box.top + 24) list.scrollTop -= 8
  else if (y > box.bottom - 24) list.scrollTop += 8
  if (before !== list.scrollTop) frame = requestAnimationFrame(() => updateDrop(y))
  const items = Array.from(list.querySelectorAll<HTMLElement>('[data-key]'))
  const index = items.findIndex(el => {
    const rect = el.getBoundingClientRect()
    return y < rect.y + rect.height / 2
  })
  dropAt.value = index < 0 ? items.length : Math.max(1, index)
}
function cancelDrag() {
  if (frame) cancelAnimationFrame(frame)
  frame = 0
  pointer = undefined
  dragging.value = ''
  dropAt.value = -1
}
function finish(e: PointerEvent) {
  if (e.pointerId !== pointer) return
  const key = dragging.value
  const index = dropAt.value
  cancelDrag()
  if (index >= 0) move(key, index - Number(index > keys.value.indexOf(key)))
}
function keydown(e: KeyboardEvent) {
  if (e.isComposing) return
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    if (dragging.value) cancelDrag()
    else if (preview.value) preview.value = false
    else if (query.value) clearSearch()
    else columns.cancelDraft()
  } else if (e.key === '/' && !preview.value && e.target !== search.value) {
    e.preventDefault()
    sort.value = false
    void nextTick(() => search.value?.focus())
  }
}
function cell(row: SavedCaseLibraryItem, key: string) {
  const value = Reflect.get(row.row, key)
  if (value == null || value === '') return '—'
  if (key === 'headers') return '••••••'
  return String(value)
}
function syncScroll() {
  const el = table.value
  if (!el) return
  start.value = el.scrollLeft < 1
  end.value = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
}
function pan(direction: number) {
  const el = table.value
  if (el) el.scrollBy({ left: direction * el.clientWidth * .7, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}
watch([preview, keys], syncScroll, { flush: 'post' })
onMounted(() => {
  dialog.value?.showModal?.()
  if (!window.matchMedia?.('(max-width: 700px)').matches) search.value?.focus()
  window.addEventListener('resize', syncScroll)
})
onBeforeUnmount(() => {
  cancelDrag()
  window.removeEventListener('resize', syncScroll)
  dialog.value?.close?.()
})
</script>

<template>
  <dialog ref="dialog" class="case-columns-dialog" aria-label="显示列" @cancel.prevent="columns.cancelDraft"
    @click.self="columns.cancelDraft" @keydown="keydown">
    <section class="enter" :class="{ sort }">
      <header>
        <div class="glyph"><Columns3 /></div><h1>显示列</h1><small>{{ kind === 'interface' ? '接口用例' : 'Web 用例' }}</small>
        <i /><button class="preview" :class="{ active: preview }" @click="preview = !preview">
          <ArrowLeft v-if="preview" /><Table2 v-else />{{ preview ? '返回配置' : '表格预览' }}
        </button>
        <button class="icon" aria-label="关闭显示列" @click="columns.cancelDraft"><X /></button>
      </header>
      <nav v-show="!preview" class="mobile">
        <button :class="{ active: !sort }" @click="sort = false">选择字段</button>
        <button :class="{ active: sort }" @click="sort = true">排列顺序 {{ keys.length }}</button>
      </nav>
      <div v-show="!preview" class="body cv-columns-dialog">
        <div class="left">
          <div class="row">
            <div class="finder"><Search /><input ref="search" v-model="query" placeholder="搜索字段名称" aria-label="搜索字段名称" />
              <button v-if="query" class="icon" aria-label="清空搜索" @click="clearSearch()"><X /></button>
            </div>
            <button class="muted" :class="{ active: onlyHidden }" :aria-pressed="onlyHidden" @click="onlyHidden = !onlyHidden"><EyeOff />仅看隐藏</button>
          </div>
          <div class="fields">
            <template v-for="group in groups" :key="group.label">
              <div class="group"><strong>{{ group.label }}</strong><span>{{ group.items.length }}</span>
                <button v-if="group.optional.length" @click="group.optional.forEach(f => columns.toggleDraft(f.key, !group.all))">{{ group.all ? '取消全选' : '全选' }}</button>
              </div>
              <div class="fieldgrid">
                <label v-for="field in group.items" :key="field.key" class="field" :title="required(field.key) ? '不可隐藏' : field.label">
                  <input type="checkbox" :data-column="field.key" :checked="keys.includes(field.key)" :disabled="required(field.key)"
                    @change="toggle(field.key, ($event.target as HTMLInputElement).checked)" />
                  <span><template v-for="(part, index) in parts(field.label)" :key="index"><mark v-if="index === 1">{{ part }}</mark><template v-else>{{ part }}</template></template></span>
                  <LockKeyhole v-if="required(field.key)" />
                </label>
              </div>
            </template>
            <div v-if="!groups.length" class="empty">
              <Search />{{ onlyHidden && !query ? '没有隐藏的字段' : '没有找到对应字段' }}
              <button @click="clearSearch(true)">查看全部字段</button>
            </div>
          </div>
        </div>
        <div class="right">
          <div class="row"><b>显示顺序</b><small>{{ keys.length }} / {{ fields.length }}</small><i />
            <button class="muted" :disabled="keys.every(required)" @click="keys.forEach(key => columns.toggleDraft(key, false))">仅保留必选</button>
          </div>
          <div ref="order" class="order" :class="{ dragging }">
            <div v-for="(field, index) in ordered" :key="field.key" :data-key="field.key" class="line"
              :class="{ pinned: field.key === 'caseId', drag: dragging === field.key,
                drop: dropAt === index || (index === keys.length - 1 && dropAt === keys.length), after: dropAt === keys.length }">
              <div v-if="field.key === 'caseId'" class="grip" title="固定首列"><Pin /></div>
              <button v-else class="grip" :aria-label="'调整' + field.label + '顺序'" title="拖动或使用方向键排序"
                @pointerdown.prevent="beginDrag($event, field.key)" @pointermove="dragOver" @pointerup="finish"
                @lostpointercapture="cancelDrag" @pointercancel="cancelDrag"
                @keydown.up.prevent="move(field.key, index - 1)" @keydown.down.prevent="move(field.key, index + 1)"><GripVertical /></button>
              <span class="name" :title="field.label">{{ field.label }}</span><i />
              <span v-if="field.key === 'caseId'" class="pin">固定首列</span>
              <div v-else class="actions">
                <button class="icon" :disabled="index <= 1" :aria-label="'上移' + field.label" title="上移" @click="move(field.key, index - 1)"><ArrowUp /></button>
                <button class="icon" :disabled="index === keys.length - 1" :aria-label="'下移' + field.label" title="下移" @click="move(field.key, index + 1)"><ArrowDown /></button>
                <span v-if="required(field.key)" class="lock" title="不可隐藏"><LockKeyhole /></span>
                <button v-else class="icon remove" :aria-label="'隐藏' + field.label" title="隐藏" @click="toggle(field.key, false)"><X /></button>
              </div>
            </div>
          </div>
          <div class="tip"><GripVertical />拖动排序，或使用 ↑ ↓</div>
        </div>
      </div>
      <div v-if="preview" class="tablePane">
        <div class="row"><h2>表格预览</h2><small>{{ keys.length }} 列</small><i />
          <button class="icon" :disabled="start" aria-label="向左滚动" @click="pan(-1)"><ChevronLeft /></button>
          <button class="icon" :disabled="end" aria-label="向右滚动" @click="pan(1)"><ChevronRight /></button>
        </div>
        <div ref="table" class="table" @scroll="syncScroll">
          <table>
            <thead><tr><th v-for="field in ordered" :key="field.key">{{ field.key === 'caseId' ? '用例编号' : field.label }}</th></tr></thead>
            <tbody>
              <tr v-for="item in rows.slice(0, 10)" :key="item.libraryId">
                <td v-for="field in ordered" :key="field.key" :class="{ title: field.key === 'title' }">
                  <span v-if="field.key === 'priority'" class="priority" :class="{ p0: item.row.priority === 'P0' }" />
                  {{ cell(item, field.key) }}
                </td>
              </tr>
              <tr v-if="!rows.length"><td :colspan="keys.length" class="empty">暂无用例</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <div class="bar">
        <button class="muted" data-action="restore" :disabled="equal(keys, defaults)" @click="restore"><RotateCcw />恢复默认</button>
        <i /><span class="change" aria-live="polite">{{ delta }}</span>
        <button class="border" data-action="cancel" @click="columns.cancelDraft">取消</button>
        <button class="primary" data-action="apply" :disabled="!columns.isDraftDirty.value" @click="apply">应用</button>
      </div>
    </section>
  </dialog>
</template>

<style scoped>
* { box-sizing: border-box; }
.case-columns-dialog {
  color: #252e39;
  font: 13px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  --line: #e5ebef;
  --muted: #69798d;
  --green: #08776d;
  -webkit-font-smoothing: antialiased;
}
button,input { background: transparent; color: inherit; font: inherit; outline: 0; border: 0; min-width: 0; }
button,header,.row,.bar,.glyph,.finder,.field,.group,.line,nav,.tip { display: flex; gap: 7px; align-items: center; }
button {
  padding: 0 10px;
  border-radius: 9px;
  min-height: 32px;
  justify-content: center;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color .15s,color .15s,transform .12s;
}
button:hover { background: #eff4f4; color: #126c61; }
button:active { transform: scale(.965); }
button:focus-visible,.field:has(input:focus-visible) { outline: 2px solid #7dbab0; outline-offset: -2px; }
button:disabled { opacity: .36; pointer-events: none; }
svg { flex: none; }
small,.group,.tip { font-size: 12px; color: var(--muted); }
h1,h2,p { margin: 0; }
h1 { font-size: 17px; }
h2 { font-size: 14px; }
h1,h2,b,strong { font-weight: 600; }
i { flex: 1; }
section {
  width: min(804px,calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  height: clamp(550px,74dvh,674px);
  background: white;
  border-radius: 18px;
  box-shadow: 0 22px 60px #15293f23,0 3px 12px #15293f09;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
}
section.enter { animation: enter .18s ease-out; }
header { padding: 0 17px 0 23px; min-height: 65px; border-bottom: 1px solid var(--line); gap: 10px; flex: none; }
.glyph {
  width: 31px;
  height: 31px;
  border-radius: 10px;
  background: #e4f7ef;
  color: var(--green);
  justify-content: center;
}
.glyph svg { width: 17px; height: 17px; }
header small { border-left: 1px solid #dbe3e8; padding-left: 12px; margin-left: 2px; }
.icon { padding: 0; width: 30px; color: #647589; flex: none; }
.preview { color: #425467; font-size: 12px; padding-inline: 11px; }
.preview svg { width: 15px; }
.preview.active { background: #eaf5f2; color: var(--green); }
.body { flex: 1; display: grid; grid-template-columns: minmax(0,1.45fr) minmax(0,1fr); min-height: 0; }
.left,.right { min-width: 0; display: flex; flex-direction: column; min-height: 0; }
.left { padding: 0 10px 0 14px; }
.right { background: #fafbfc; border-left: 1px solid var(--line); padding: 0 13px; }
.left>.row,.right>.row { min-height: 66px; flex: none; gap: 8px; padding: 0 9px; }
.right>.row { padding: 0 10px; }
.right .row b { font-size: 14px; }
.right .row small { font-variant-numeric: tabular-nums; }
.finder {
  height: 35px;
  padding: 0 10px;
  flex: 1;
  min-width: 0;
  color: #718295;
  border-radius: 9px;
  border: 1px solid #dae2e8;
  transition: border-color .16s;
}
.finder:hover { border-color: #bcc9d2; }
.finder:focus-within { border-color: #8da8a8; }
.finder input { width: 100%; height: 100%; color: #253343; font-size: 13px; }
.finder svg { width: 15px; }
.finder button { width: 19px; min-height: 21px; }
::placeholder { color: #91a0ae; }
.count { font-variant-numeric: tabular-nums; }
.muted { color: #617286; font-size: 12px; padding: 0 7px; min-height: 29px; }
.muted svg { width: 14px; }
.muted.active { background: #eef5f3; color: var(--green); }
.fields,.order,.table { overflow: auto; scrollbar-width: thin; scrollbar-color: #d7dfe5 transparent; overscroll-behavior: contain; }
.fields { padding: 0 5px 12px 0; }
.group { height: 28px; padding: 0 7px 0 10px; gap: 8px; margin-bottom: 4px; }
.group strong { font-weight: 500; color: #5e7086; }
.group:after { content: ''; border-bottom: 1px solid #edf1f4; flex: 1; }
.group button { order: 2; min-height: 24px; font-size: 11px; color: #60748a; padding-inline: 5px; }
.group button:hover { color: var(--green); }
.fieldgrid { display: grid; grid-template-columns: 1fr 1fr; gap: 1px 12px; margin-bottom: 15px; }
.field {
  height: 36px;
  gap: 10px;
  padding: 0 10px;
  border-radius: 8px;
  min-width: 0;
  cursor: pointer;
  transition: background .15s;
}
.field:hover { background: #f4f7f9; }
.field:active { background: #edf4f3; }
.field span,.name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.field input {
  appearance: none;
  width: 15px;
  height: 15px;
  margin: 0;
  border-radius: 4px;
  border: 1px solid #cbd5dd;
  display: grid;
  place-items: center;
  flex: none;
  cursor: pointer;
  transition: background .12s,border .12s;
}
.field:hover input { border-color: #61b69f; }
.field input:checked { background: #15947e; border-color: #15947e; }
.field input:checked:after {
  content: '';
  width: 4px;
  height: 8px;
  border: solid #fff;
  border-width: 0 1.6px 1.6px 0;
  transform: translateY(-1px) rotate(45deg);
}
.field input:disabled { background: #a1bdb7; border-color: #a1bdb7; cursor: default; }
.field:has(:disabled) { cursor: default; }
.field svg,.lock svg { width: 13px; height: 13px; color: #8695a6; }
.order { position: relative; padding-bottom: 14px; flex: 1; }
.line {
  height: 41px;
  position: relative;
  gap: 9px;
  padding: 0 7px;
  border-radius: 9px;
  margin-bottom: 2px;
  border: 1px solid transparent;
  transition: background-color .15s,border-color .15s;
}
.line:hover,.line:focus-within { background: #fff; border-color: #e1e8ec; }
.line.pinned { border-bottom: 1px solid var(--line); border-radius: 0; margin-bottom: 7px; }
.grip { width: 24px; flex: none; padding: 0; color: #8494a5; cursor: grab; touch-action: none; min-height: 28px; }
.grip:active { cursor: grabbing; }
.pinned .grip { cursor: default; opacity: .9; }
.grip svg { width: 15px; }
.number { width: 14px; color: #8391a1; text-align: center; font-size: 11px; font-variant-numeric: tabular-nums; }
.line .actions { display: flex; opacity: 0; gap: 1px; }
.line:hover .actions,.line:focus-within .actions { opacity: 1; }
.actions button { width: 24px; min-height: 25px; padding: 0; color: #607284; }
.actions svg { width: 14px; }
.actions .remove:hover { background: #ffefec; color: #b44e41; }
.line .lock { min-width: 24px; display: grid; place-items: center; }
.pin { font-size: 11px; color: #77889a; margin-right: 7px; }
.line.drag { background: #edf6f3; border-color: #8bc8ba; box-shadow: 0 4px 10px #15293f0a; z-index: 2; cursor: grabbing; }
.line.drop:before { content: ''; position: absolute; top: -2px; left: 5px; right: 5px; border-top: 2px solid #40ac94; }
.line.after:before { top: auto; bottom: -2px; }
.order.dragging { user-select: none; }
.tip { padding: 12px 9px; gap: 6px; font-size: 11px; flex: none; }
.tip svg { width: 14px; }
.bar { min-height: 65px; padding: 0 23px; border-top: 1px solid var(--line); gap: 9px; flex: none; }
.bar button { border-radius: 18px; min-height: 34px; padding-inline: 17px; font-size: 12px; }
.bar .muted { padding-inline: 6px; }
.border { border: 1px solid #dce4e9; }
.primary { background: #54d9b5; color: #113c34; font-weight: 550; }
.primary:hover { background: #43caa5; color: #123c35; }
.change { font-size: 12px; color: #317568; }
.change b { font-variant-numeric: tabular-nums; }
.line:has(.grip:focus-visible) { border-color: #90c5bb; }
.empty { text-align: center; color: var(--muted); padding: 58px 12px; }
.empty svg { display: block; margin: 0 auto 12px; width: 24px; height: 24px; }
.empty button { margin: 9px auto; color: var(--green); font-size: 12px; }
mark { color: #08776d; background: transparent; font-weight: 600; }
.tablePane {
  grid-column: 1/-1;
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  padding: 17px 23px 0;
}
.tablePane>.row { margin-bottom: 13px; }
.table { border: 1px solid var(--line); border-radius: 12px; margin-bottom: 17px; }
.table table { border-spacing: 0; font-size: 12px; min-width: 100%; text-align: left; white-space: nowrap; }
td,th {
  padding: 0 13px;
  max-width: 245px;
  overflow: hidden;
  text-overflow: ellipsis;
  height: 46px;
  border-bottom: 1px solid #edf1f4;
}
th { position: sticky; top: 0; z-index: 1; background: #f5f7f9; height: 37px; color: #56677a; font-weight: 500; }
th:first-child,td:first-child { position: sticky; left: 0; background: #fafbfc; border-right: 1px solid var(--line); }
th:first-child { z-index: 2; background: #f5f7f9; }
tr:hover td { background: #f1f6f6; }
tr:last-child td { border-bottom: none; }
td.title { font-weight: 550; color: #273845; }
span.priority { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #d5963d; margin-right: 5px; }
span.priority.p0 { background: #cb5c50; }
.scroll { min-height: 30px; min-width: 30px; }
.mobile { display: none; }
nav button { padding: 0 12px; font-size: 12px; min-height: 28px; border-radius: 16px; color: #536477; }
nav .active { background: #2d2e34; color: white; }
@keyframes enter {
  from { opacity: .3; transform: scale(.99) translateY(6px); }
}
@media (hover:none) {
  .line .actions { opacity: 1; }
}
@media (max-height:770px) {
  .line { height: 37px; }
  .left>.row,.right>.row { min-height: 57px; }
  .field { height: 33px; }
  .bar { min-height: 57px; }
  header { min-height: 57px; }
}
@media (max-width:700px) {
  section { width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; }
  header { padding: 0 13px; min-height: 56px; gap: 8px; }
  .body { display: flex; flex-direction: column; }
  .left,.right { flex: 1; min-height: 0; padding-inline: 10px; }
  .mobile { display: flex; gap: 4px; padding: 12px 16px 0; }
  .left>.row,.right>.row { min-height: 60px; }
  .right { background: white; border: 0; }
  .line .actions { opacity: 1; }
  .fieldgrid { gap: 1px 0; }
  .field { padding: 0 7px; gap: 7px; }
  .bar { padding: 0 13px; min-height: 58px; gap: 4px; }
  .bar button { padding-inline: 12px; }
  .bar .change { font-size: 11px; text-align: right; }
  .tablePane { padding: 15px; flex: 1; }
  .tablePane .table { flex: 1; }
  section:not(.sort) .right,section.sort .left { display: none; }
  h1 { font-size: 16px; }
  .preview { padding: 0 6px; }
}
@media (prefers-reduced-motion:reduce) {
  * { transition: none !important; animation: none !important; }
}
.case-columns-dialog {
  padding: 0;
  border: none;
  max-width: 100vw;
  max-height: 100dvh;
  overflow: visible;
  background: transparent;
  margin: auto;
}
.case-columns-dialog::backdrop { background: #14263932; backdrop-filter: blur(2px); }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
</style>
