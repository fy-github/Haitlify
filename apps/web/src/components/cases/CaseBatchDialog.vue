<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowRight, Braces, Check, ChevronDown, ListFilter, RotateCcw, Search, SlidersHorizontal, X } from '@lucide/vue'
import { useCases } from '../../ui/useCases'
import { collectJsonFieldAssignments, previewBatch, type BatchRule, type JsonAssignableField, type PreviewRow } from '../../domain/caseBulkEdit'

const { bulkEditForm: form, fieldAssignmentForm: assignment, fieldAssignmentVisible, interfaceLibrarySelection,
  filteredLibraryCases, bulkEditableFields, batchSaving, closeBatch, commitBatch } = useCases()
const json = ref(fieldAssignmentVisible.value)
const checked = ref(interfaceLibrarySelection.value.length > 0)
const range = computed(() => checked.value ? interfaceLibrarySelection.value : filteredLibraryCases.value)
const scopeLabel = computed(() => (checked.value ? '已勾选 ' : '当前筛选 ') + range.value.length + ' 条')
const context = computed(() => {
  const projects = new Set(range.value.map(x => x.row.project || '默认项目'))
  const modules = new Set(range.value.map(x => x.row.module).filter(Boolean))
  if (!projects.size) return '暂无用例'
  const project = projects.size > 1 ? projects.size + ' 个项目' : [...projects][0]
  return project + (modules.size ? ' / ' + (modules.size > 1 ? modules.size + ' 个模块' : [...modules][0]) : '')
})
const view = ref<'form' | 'review' | 'detail'>('form')
const detail = shallowRef<PreviewRow>()
const snapshot = shallowRef<PreviewRow[]>([])
const dialog = ref<HTMLDialogElement>()
const pop = ref<HTMLElement>()
const list = ref<HTMLElement>()
const filter = ref<HTMLInputElement>()
const error = ref('')
const lastControl = shallowRef<HTMLElement>()
watch(view, async (current, previous) => {
  if (previous === 'form') lastControl.value = document.activeElement as HTMLElement
  await nextTick()
  if (current === 'form') lastControl.value?.focus({ preventScroll: true })
  else dialog.value?.querySelector<HTMLButtonElement>('.bar .undo')?.focus({ preventScroll: true })
})
const only = ref(false)
const all = ref(false)
const clearField = ref(false)
const clearJson = ref(false)
const customValue = ref(false)
const suggestions = computed(() => {
  switch (form.targetField) {
    case 'priority': return ['P0', 'P1', 'P2']
    case 'method': return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
    case 'executionResult': return ['未执行', '通过', '失败', '阻塞']
    default: return []
  }
})
const values = computed(() => [...new Set([
  ...suggestions.value, ...range.value.map(item => item.row[form.targetField]).filter(Boolean)
])])
const excluded = ref(new Set<string>())
const clear = computed(() => json.value ? clearJson.value : clearField.value)
const sources: Record<JsonAssignableField, string> = { pathParams: '路径参数', queryParams: '查询参数', body: '请求体' }
const sourceKeys = computed(() => (Object.keys(sources) as JsonAssignableField[])
  .filter(key => bulkEditableFields.value.some(field => field.key === key)))
const paths = computed(() => collectJsonFieldAssignments(range.value, sourceKeys.value))
const field = computed(() => bulkEditableFields.value.find(f => f.key === form.targetField))
const matchLabel = computed(() => bulkEditableFields.value.find(f => f.key === form.matchField)?.label)
const pathLabel = computed(() => sources[assignment.fieldKey] + ' / ' + (assignment.path || '选择路径'))
const target = computed(() => json.value ? pathLabel.value : field.value?.label)
const matchMode = computed({
  get: () => all.value ? 'all' : form.matchMode,
  set(value: string) {
    all.value = value === 'all'
    if (value === 'equals' || value === 'contains') form.matchMode = value
  }
})
const condition = computed(() => json.value ? '存在指定路径' : all.value ? '不筛选' :
  matchLabel.value + (form.matchMode === 'equals' ? ' 等于 ' : ' 包含 ') + '「' + form.matchValue + '」')
const rule = computed<BatchRule>(() => json.value
  ? { mode: 'json', assignment: { ...assignment }, clear: clear.value }
  : { mode: 'field', fields: { ...form }, all: all.value, clear: clear.value })
const rows = computed(() => previewBatch(range.value, rule.value))
const available = computed(() => rows.value.filter(r => !r.reason))
const included = (r: PreviewRow) => !r.reason && !excluded.value.has(r.item.libraryId)
const selected = computed(() => available.value.filter(included))
const previewSize = 50
const limit = ref(previewSize)
const visible = computed(() => only.value ? selected.value : rows.value)
const shown = computed(() => visible.value.slice(0, limit.value))
function showMore() { limit.value += previewSize }
const matched = computed(() => rows.value.filter(r => !['路径不存在', '未匹配'].includes(r.reason)).length)
const invalid = computed(() => {
  if (!range.value.length) return '范围内没有用例'
  if (json.value) {
    if (!sourceKeys.value.includes(assignment.fieldKey)) return '没有可赋值的字段来源'
    if (!assignment.path.trim()) return '请选择或填写字段名'
    if (!clear.value && !assignment.value) return '请填写新值'
    return ''
  }
  if (!field.value || (!all.value && !matchLabel.value)) return '请选择可用字段'
  if (!all.value && !form.matchValue.trim()) return '请填写匹配值或选择“不筛选”'
  if (field.value.required && clear.value) return '必填字段不能清空'
  if (!clear.value && (!form.targetValue || (field.value.required && !form.targetValue.trim()))) return '请填写新值'
  if (!clear.value && ['headers', 'queryParams', 'pathParams'].includes(form.targetField)) {
    try {
      const value = JSON.parse(form.targetValue)
      if (!value || Array.isArray(value) || typeof value !== 'object') return '请输入 JSON 对象'
    } catch { return '请输入有效的 JSON 对象' }
  }
  return ''
})

type Picker = 'scope' | 'match' | 'target' | 'path'
const picker = ref<Picker>()
const query = ref('')
const buttons = ref<HTMLElement>()
let trigger: HTMLElement | undefined
const choices = computed(() => {
  if (picker.value === 'scope') return [
    { index: 0, label: '已勾选', count: interfaceLibrarySelection.value.length, active: checked.value },
    { index: 1, label: '当前筛选', count: filteredLibraryCases.value.length, active: !checked.value }
  ]
  const q = query.value.trim().toLowerCase()
  if (picker.value === 'path') return paths.value.map((p, index) => ({
    label: sources[p.fieldKey] + ' / ' + p.path, count: p.count, index,
    active: assignment.fieldKey === p.fieldKey && assignment.path === p.path
  })).filter(x => x.label.toLowerCase().includes(q))
  return bulkEditableFields.value.map((f, index) => ({
    label: f.label, index, count: undefined, active: f.key === (picker.value === 'match' ? form.matchField : form.targetField)
  })).filter(x => x.label.toLowerCase().includes(q))
})
function dismiss(focus = false) {
  picker.value = undefined
  if (focus) trigger?.focus({ preventScroll: true })
}
async function openPicker(key: Picker, event: MouseEvent) {
  if (picker.value === key) return dismiss()
  trigger = event.currentTarget as HTMLElement
  picker.value = key
  query.value = ''
  await nextTick()
  if (!pop.value || !dialog.value) return
  const box = dialog.value.getBoundingClientRect()
  const rect = trigger.getBoundingClientRect()
  pop.value.style.left = Math.min(rect.left - box.left, box.width - pop.value.offsetWidth - 9) + 'px'
  pop.value.style.top = Math.max(8, Math.min(rect.bottom - box.top + 5, box.height - pop.value.offsetHeight - 8)) + 'px'
  if (filter.value) filter.value.focus()
  else pop.value.querySelector<HTMLButtonElement>('.on')?.focus()
}
function choose(index: number) {
  if (picker.value === 'scope') checked.value = index === 0
  else if (picker.value === 'path') {
    const path = paths.value[index]
    Object.assign(assignment, { fieldKey: path.fieldKey, path: path.path, value: '' })
    clearJson.value = false
  } else {
    const key = bulkEditableFields.value[index].key as typeof form.targetField
    if (picker.value === 'match' && key !== form.matchField) {
      form.matchField = key
      form.matchValue = ''
    } else if (picker.value === 'target' && key !== form.targetField) {
      customValue.value = false
      form.targetField = key
      form.targetValue = ''
      clearField.value = false
    }
  }
  dismiss(true)
}
function move(delta: number) {
  const nodes = Array.from(buttons.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
  if (!nodes.length) return
  const index = nodes.findIndex(b => b === document.activeElement)
  nodes[index < 0 ? (delta < 0 ? nodes.length - 1 : 0) : (index + delta + nodes.length) % nodes.length].focus()
}
function toggle(row: PreviewRow) {
  const id = row.item.libraryId
  if (excluded.value.has(id)) excluded.value.delete(id)
  else excluded.value.add(id)
}
function toggleAll() {
  if (selected.value.length === available.value.length) available.value.forEach(r => excluded.value.add(r.item.libraryId))
  else available.value.forEach(r => excluded.value.delete(r.item.libraryId))
}
function reset() {
  all.value = only.value = customValue.value = clearField.value = clearJson.value = false
  excluded.value.clear()
  error.value = ''
  const first = bulkEditableFields.value[0]?.key
  const has = (key: string) => bulkEditableFields.value.some(f => f.key === key)
  Object.assign(form, { matchField: has('module') ? 'module' : first, targetField: has('priority') ? 'priority' : first,
    matchMode: 'contains', matchValue: '', targetValue: '' })
  const path = json.value ? paths.value[0] : undefined
  Object.assign(assignment, { fieldKey: path?.fieldKey ?? sourceKeys.value[0] ?? 'queryParams', path: path?.path || '', value: '' })
}
function outside(event: Event) {
  if (!(event.target as Element).closest('.pop,[data-pick]')) dismiss()
}
function back() {
  if (picker.value) dismiss(true)
  else if (view.value === 'form') closeBatch()
  else view.value = 'form'
}
function review() {
  if (!selected.value.length || invalid.value) return
  snapshot.value = selected.value
  view.value = 'review'
}
async function submit() {
  if (batchSaving.value || view.value !== 'review') return
  if (invalid.value || snapshot.value !== selected.value) {
    error.value = '用例范围已变化，请重新核对'
    view.value = 'form'
    return
  }
  try { await commitBatch(snapshot.value.map(r => r.item), rule.value) }
  catch (e) {
    error.value = e instanceof Error ? e.message : '保存失败，请重新核对'
    view.value = 'form'
  }
}
watch([rule, range], () => {
  only.value = false
  error.value = ''
  limit.value = previewSize
  if (list.value) list.value.scrollTop = 0
})
watch(json, value => {
  if (value && !assignment.path && paths.value.length) {
    const first = paths.value[0]
    assignment.fieldKey = first.fieldKey
    assignment.path = first.path
  }
})
onMounted(() => {
  reset()
  dialog.value?.showModal?.()
  window.addEventListener('resize', resize)
})
function resize() { if (window.innerWidth > 700) dismiss() }
onBeforeUnmount(() => {
  dialog.value?.close?.()
  window.removeEventListener('resize', resize)
})
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="case-batch" aria-label="批量编辑" @cancel.prevent="back" @click.self="back"
      @keydown.esc.prevent.stop="back" @pointerdown="outside" @focusin="outside">
      <section>
        <header>
          <div class="glyph"><Braces v-if="json" /><SlidersHorizontal v-else /></div>
          <h1>批量编辑</h1>
          <template v-if="view === 'form'">
            <span class="sep" />
            <nav aria-label="编辑方式">
              <button :class="{ on: !json }" :aria-pressed="!json" @click="json = false">字段修改</button>
              <button :class="{ on: json }" :aria-pressed="json" @click="json = true">JSON 赋值</button>
            </nav>
          </template>
          <i /><button class="icon" aria-label="关闭" @click="closeBatch"><X /></button>
        </header>

        <article v-show="view === 'form'" @scroll="dismiss()">
          <div class="row scope">
            <b>修改范围</b>
            <button class="scopeBtn" data-pick="scope" aria-label="修改范围" :class="{ warn: !checked }" :aria-expanded="picker === 'scope'" @click="openPicker('scope', $event)">
              {{ scopeLabel }}<ChevronDown />
            </button>
            <div class="line" /><small class="ell">{{ context }}</small><i />
            <button class="muted" title="重置条件" aria-label="重置条件" @click="reset"><RotateCcw />重置条件</button>
          </div>
          <div v-if="json" class="grid json">
            <div class="field full"><span class="label">字段路径</span>
              <button class="control" data-pick="path" aria-label="字段路径" :aria-expanded="picker === 'path'" @click="openPicker('path', $event)">
                <span>{{ pathLabel }}</span><ChevronDown />
              </button>
            </div>
            <label class="field"><span class="label">字段来源</span>
              <select v-model="assignment.fieldKey" @change="assignment.path = ''; assignment.value = ''">
                <option v-for="key in sourceKeys" :key="key" :value="key">{{ sources[key] }}</option>
              </select>
            </label>
            <label class="field"><span class="label">字段名</span>
              <input v-model="assignment.path" placeholder="例如 filter.owner.id" />
            </label>
            <div class="field next">
              <div class="label"><label for="assign-value">赋值为</label><i />
                <button class="mini" @click="clearJson = !clearJson">{{ clearJson ? '输入新值' : '设为空字符串' }}</button>
              </div>
              <textarea id="assign-value" v-if="!clearJson" v-model="assignment.value" rows="1"
                placeholder="新的字段值" />
              <input v-else id="assign-value" disabled placeholder="空字符串" />
            </div>
          </div>
          <template v-else>
            <div class="grid">
              <div class="field"><span class="label">匹配字段</span>
                <button class="control" data-pick="match" aria-label="匹配字段" :aria-expanded="picker === 'match'" @click="openPicker('match', $event)">
                  <span>{{ matchLabel || '请选择' }}</span><ChevronDown />
                </button>
              </div>
              <label class="field"><span class="label">匹配方式</span>
                <select v-model="matchMode"><option value="contains">包含</option><option value="equals">等于</option><option value="all">不筛选</option></select>
              </label>
              <label class="field matchval"><span class="label">匹配值</span>
                <input v-model="form.matchValue" :disabled="all" :placeholder="all ? '范围内全部用例' : '输入匹配内容'" />
              </label>
            </div>
            <div class="grid second">
              <div class="field"><span class="label">修改字段</span>
                <button class="control" data-pick="target" aria-label="修改字段" :aria-expanded="picker === 'target'" @click="openPicker('target', $event)">
                  <span>{{ target || '请选择' }}</span><ChevronDown />
                </button>
              </div>
              <div class="field valueEdit">
                <div class="label">修改为<i />
                  <button v-if="suggestions.length && !clearField" class="mini" @click="customValue = !customValue">
                    {{ customValue ? '选择' : '手填' }}
                  </button>
                </div>
                <div class="mode">
                  <select v-model="clearField" aria-label="修改方式">
                    <option :value="false">替换为</option><option :value="true" :disabled="field?.required">清空字段</option>
                  </select>
                  <small v-if="clearField" class="clear">将清空所选记录的原值</small>
                  <select v-else-if="suggestions.length && !customValue" v-model="form.targetValue" aria-label="新的字段值">
                    <option disabled value="">请选择</option>
                    <option v-for="v in values" :key="v" :value="v">{{ v }}</option>
                    <option v-if="form.targetValue && !values.includes(form.targetValue)" :value="form.targetValue">{{ form.targetValue }}</option>
                  </select>
                  <textarea v-else v-model="form.targetValue" rows="1" aria-label="新的字段值" placeholder="新的字段值" />
                </div>
              </div>
            </div>
          </template>
          <div class="row sub">
            <h2>修改预览</h2><span class="count" aria-live="polite">{{ selected.length }} 条将修改</span><i />
            <button :class="{ active: only }" :aria-pressed="only" @click="only = !only">仅看修改项</button>
          </div>
          <div ref="list" class="table">
            <div class="tr head">
              <input type="checkbox" aria-label="全选可修改记录" :disabled="!available.length" :checked="!!available.length && selected.length === available.length"
                :indeterminate="!!selected.length && selected.length < available.length" @change="toggleAll" />
              <span>用例</span><span>原值</span><span /><span>修改后</span>
            </div>
            <div v-for="row in shown" :key="row.item.libraryId" class="tr" :class="{ skip: !included(row) }">
              <input type="checkbox" :aria-label="'选择 ' + row.item.row.caseId" :checked="included(row)" :disabled="!!row.reason" @change="toggle(row)" />
              <span><span class="name ell" :title="row.item.row.title">{{ row.item.row.title }}</span><small>{{ row.item.row.caseId }}</small></span>
              <button class="value old" @click="detail = row; view = 'detail'"><span class="ell">{{ row.before || '空值' }}</span></button>
              <template v-if="included(row)">
                <ArrowRight class="arrow" /><button class="value new" @click="detail = row; view = 'detail'"><span class="ell">{{ row.after || '空值' }}</span></button>
              </template>
              <template v-else><span /><span class="skipped"><small>{{ row.reason || '已排除' }}</small></span></template>
            </div>
            <button v-if="shown.length < visible.length" class="more" @click="showMore">显示更多（{{ shown.length }} / {{ visible.length }}）</button>
            <div v-if="!shown.length" class="empty"><ListFilter />暂无修改项<button v-if="only" @click="only = false">查看全部</button></div>
          </div>
        </article>
        <div v-if="view === 'form'" class="bar">
          <span v-if="error || invalid" class="note" role="status">{{ error || invalid }}</span>
          <small v-else>匹配 <b>{{ matched }}</b> 条　跳过 {{ rows.length - selected.length }} 条</small>
          <i /><button class="border" @click="closeBatch">取消</button>
          <button class="primary" :disabled="!!invalid || !selected.length" @click="review">核对修改{{ selected.length ? ' · ' + selected.length : '' }}</button>
        </div>

        <template v-if="view === 'detail' && detail">
          <div class="detail scroll">
            <h2>{{ detail.item.row.title }}</h2><small>{{ detail.item.row.caseId }} · {{ target }}</small>
            <p>原值</p><pre>{{ detail.before || '空值' }}</pre>
            <p>修改后</p><pre class="new">{{ included(detail) ? detail.after || '空值' : detail.reason || '已排除' }}</pre>
          </div>
          <div class="bar">
            <button class="undo" @click="back"><ArrowLeft />返回预览</button><i />
            <button v-if="!detail.reason" class="border" @click="toggle(detail); back()">{{ included(detail) ? '排除此条' : '加入修改' }}</button>
          </div>
        </template>
        <template v-if="view === 'review'">
          <div class="scroll confirm">
            <h2>确认修改 {{ snapshot.length }} 条接口用例？</h2>
            <div class="summary">
              <small>项目 / 模块</small><span>{{ context }}</span>
              <small>修改范围</small><span>{{ scopeLabel }}</span>
              <small>匹配条件</small><span>{{ condition }}</span>
              <small>修改字段</small><span>{{ target }}</span>
              <small>新值</small><span>{{ snapshot[0]?.after || (json ? '空字符串' : '清空字段') }}</span>
            </div>
            <div class="row"><h2>涉及用例</h2><i /><small>跳过 {{ rows.length - snapshot.length }} 条</small></div>
            <div v-for="{ item } in snapshot" :key="item.libraryId" class="row confirmed">
              <small>{{ item.row.caseId }}</small><span class="ell">{{ item.row.title }}</span>
            </div>
          </div>
          <div class="bar">
            <button class="undo" @click="back"><ArrowLeft />返回预览</button><i />
            <button class="primary" :disabled="batchSaving" @click="submit">确认修改 {{ snapshot.length }} 条</button>
          </div>
        </template>

        <div v-if="picker" ref="pop" class="pop" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)">
          <label v-if="picker !== 'scope'" class="search">
            <Search /><input ref="filter" v-model="query" placeholder="搜索字段" @keydown.enter.prevent="!$event.isComposing && choices.length && choose(choices[0].index)" />
          </label>
          <div ref="buttons" class="options">
            <button v-for="option in choices" :key="option.index" :class="{ on: option.active }" :disabled="option.count === 0" @click="choose(option.index)">
              <span>{{ option.label }}</span><i />
              <small v-if="option.count != null">{{ option.count }} 条</small><Check v-if="option.active" />
            </button>
            <div v-if="!choices.length" class="empty">没有匹配字段</div>
          </div>
        </div>
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
section {
  width: min(780px,calc(100vw - 36px));
  background: white;
  border-radius: 19px;
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 36px);
  min-height: 0;
  box-shadow: 0 22px 65px #13263c23,0 3px 12px #13263c0c;
  animation: enter .18s ease-out;
  position: relative;
}
button,input,textarea,select { font: inherit; color: inherit; outline: 0; background: transparent; border: 0; min-width: 0; }
button,header,nav,.row,.glyph,.bar,.filter,.option,.cell,.group,.search { display: flex; align-items: center; gap: 7px; }
button,select { cursor: pointer; }
button {
  justify-content: center;
  padding: 0 10px;
  min-height: 32px;
  white-space: nowrap;
  border-radius: 9px;
  transition: background .15s,color .15s,transform .12s;
}
button:hover { background: #eff4f4; color: var(--green); }
button:active { transform: scale(.97); }
button:focus-visible { outline: 2px solid #7ab7ae; outline-offset: -2px; }
button:disabled { opacity: .45; pointer-events: none; }
svg { flex: none; }
h1,h2,p { margin: 0; }
h1 { font-size: 17px; }
h2 { font-size: 14px; }
b,strong,h1,h2 { font-weight: 600; }
small,time { font-size: 12px; color: var(--muted); }
i { flex: 1; }
header { min-height: 65px; padding: 0 19px 0 24px; gap: 10px; border-bottom: 1px solid var(--line); flex: none; }
.glyph {
  height: 30px;
  width: 30px;
  border-radius: 10px;
  justify-content: center;
  color: var(--green);
  background: #e5f7ef;
  flex: none;
}
.glyph svg { width: 17px; height: 17px; }
.icon { min-width: 30px; padding: 0; color: var(--muted); }
.sep { width: 1px; background: var(--line); height: 19px; margin: 0 4px; }
nav { padding: 3px; border-radius: 17px; background: #f3f5f7; gap: 2px; }
nav button { min-height: 28px; font-size: 12px; color: #536477; border-radius: 15px; padding: 0 13px; }
nav .on { background: #2d2e34; color: white; }
article { padding: 18px 24px 0; overflow: auto; scrollbar-width: thin; min-height: 0; }
.scope { font-size: 12px; margin-bottom: 19px; gap: 9px; min-height: 30px; }
.scope .scopeBtn { color: #26655d; min-height: 29px; padding: 0 9px; background: #edf5f3; }
.scopeBtn svg { width: 14px; }
.scope .scopeBtn:hover { background: #e5f0ee; }
.scope .scopeBtn.warn { background: #fff4e4; color: #96641c; }
.scope .line { width: 1px; height: 14px; background: #dce3e8; margin-inline: 2px; }
.row .muted { color: var(--muted); font-size: 12px; padding: 0 6px; }
.muted svg { width: 14px; }
.scope b { font-size: 13px; font-weight: 500; }
.grid { display: grid; grid-template-columns: 1.1fr .82fr 2fr; gap: 14px 12px; align-items: start; }
.grid.second { margin-top: 14px; grid-template-columns: 1.1fr 2.9fr; }
.grid.json { grid-template-columns: 1fr 1.1fr 1.2fr; }
.full { grid-column: 1/-1; }
.field { min-width: 0; display: block; }
.label {
  display: flex;
  align-items: center;
  min-height: 20px;
  font-size: 12px;
  color: #586879;
  margin: 0 0 6px;
  gap: 5px;
}
.control,input:not([type=checkbox]),textarea,select {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border: 1px solid #dbe3e9;
  border-radius: 9px;
  width: 100%;
  min-height: 36px;
  padding: 6px 11px;
  font-size: 13px;
  transition: border-color .14s;
}
.control span,.ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.control svg { color: #728395; width: 14px; }
.control:hover,input:not([type=checkbox]):hover,textarea:hover,select:hover { background: transparent; color: inherit; border-color: #b7c7d0; }
input:not([type=checkbox]):focus,textarea:focus,select:focus,.control[aria-expanded=true] { background: transparent; border-color: #91aaa9; box-shadow: none; }
.control[aria-expanded=true] svg { transform: rotate(180deg); }
::placeholder { color: #93a0ae; }
textarea { resize: vertical; line-height: 1.6; min-height: 36px; max-height: 124px; display: block; }
.mode { display: flex; gap: 6px; align-items: center; }
.mode select:first-child { width: 100px; flex: none; }
.mode textarea, .next textarea { height: 36px; }
.mode select:last-child { flex: 1; }
.mini { color: var(--muted); font-size: 11px; padding: 0 4px; min-height: 18px; }
.mini:hover { color: var(--green); }
.mode .control { flex: 1; }
.clear { color: #ae4e45; }
.sub { border-top: 1px solid var(--line); margin-top: 21px; padding: 15px 0 11px; gap: 9px; }
.sub button { color: #57687a; font-size: 12px; min-height: 28px; }
.sub .active { background: #f0f4f4; color: #145f57; }
.sub .count { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--green); font-weight: 500; }
.sub .zero { color: var(--muted); }
@supports (appearance:base-select) {
  select,select::picker(select) { appearance: base-select; }
  select::picker(select) {
    padding: 5px;
    border: 1px solid #e1e7eb;
    box-shadow: 0 8px 30px #162b4217;
    border-radius: 11px;
    background: white;
    margin-block: 5px;
  }
  option { border-radius: 7px; padding: 7px 9px; }
  option:hover { background: #f0f4f5; }
  option:checked { background: #eef5f3; color: var(--green); }
  option::checkmark { order: 1; margin-left: auto; color: var(--green); }
  select::picker-icon { font-size: 10px; color: var(--muted); }
}
.table {
  height: 254px;
  overflow: auto;
  scrollbar-width: thin;
  border-block: 1px solid #edf1f4;
  overscroll-behavior: contain;
}
.tr {
  display: grid;
  grid-template-columns: 35px minmax(0,1.8fr) minmax(0,1fr) 30px minmax(0,1fr);
  gap: 8px;
  align-items: center;
  padding: 0 10px;
  min-height: 54px;
  border-bottom: 1px solid #edf1f4;
}
.tr:last-child { border: 0; }
.tr.head {
  min-height: 36px;
  position: sticky;
  top: 0;
  z-index: 1;
  background: #f6f8fa;
  color: #617185;
  font-size: 12px;
}
.tr:not(.head):hover { background: #f8fbfb; }
.tr>span { min-width: 0; }
.name { display: block; font-weight: 500; font-size: 13px; }
.tr small { display: block; font-size: 11px; }
.tr input {
  appearance: none;
  width: 15px;
  height: 15px;
  border: 1px solid #cbd5db;
  border-radius: 4px;
  display: grid;
  place-items: center;
  cursor: pointer;
  margin: 0 5px;
}
.tr input:checked,.tr input:indeterminate { background: #17967f; border-color: #17967f; }
.tr input:checked:after {
  content: '';
  width: 4px;
  height: 8px;
  border: solid white;
  border-width: 0 1.6px 1.6px 0;
  transform: translateY(-1px) rotate(45deg);
}
.tr input:indeterminate:after { content: ''; height: 2px; width: 8px; background: white; }
.tr input:focus-visible { outline: 2px solid #90cabe; outline-offset: 2px; }
.tr input:disabled { opacity: .48; cursor: default; }
.tr .arrow { color: #91a1ae; width: 15px; }
.old { color: #647588; }
.new { color: #08776d; font-weight: 550; }
.skipped { color: #82909e; }
.tr.skip .name { color: #728395; }
.skipped small { font-size: 12px; }
.tr .value {
  justify-self: start;
  max-width: 100%;
  text-align: left;
  font-size: 12px;
  min-height: 25px;
  padding: 0 5px;
  margin-left: -5px;
}
.value:hover { text-decoration: underline; }
.table .empty { text-align: center; padding: 54px 8px; color: var(--muted); }
.empty svg { display: block; margin: 0 auto 9px; width: 24px; height: 24px; }
.empty button { margin: auto; color: var(--green); font-size: 12px; }
.bar { padding: 15px 24px; min-height: 65px; flex: none; gap: 9px; }
.bar button { border-radius: 18px; font-size: 12px; padding: 0 17px; min-height: 34px; }
.border { border: 1px solid #dae2e8; }
.primary { background: #54d9b5; color: #133c32; font-weight: 550; }
.primary:hover { background: #45cfaa; color: #113e34; }
.bar small { font-variant-numeric: tabular-nums; }
.bar small b { font-size: 13px; color: #253343; }
.bar .undo { color: var(--green); padding: 0 5px; }
.bar .undo svg { width: 14px; }
.pop {
  position: absolute;
  width: 260px;
  max-width: 94%;
  z-index: 5;
  background: white;
  border: 1px solid #dfe6eb;
  border-radius: 13px;
  box-shadow: 0 11px 36px #172c411a;
  padding: 6px;
  animation: fade .15s ease-out;
}
.search { margin: 0 4px 5px; border-bottom: 1px solid var(--line); color: #748699; padding: 0 5px; }
.search input:not([type=checkbox]) { border: 0; padding: 0; }
.options { overflow: auto; max-height: min(258px,37dvh); scrollbar-width: thin; }
.options button { justify-content: start; text-align: left; width: 100%; min-height: 35px; }
.options button span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.options button.on { background: #f0f6f4; color: #11665c; }
.options button svg { width: 14px; color: #17856e; }
.options button:focus-visible { background: #eff3f5; }
.options .empty { text-align: center; padding: 18px 5px; color: var(--muted); }
.options small { margin-left: auto; }
.options .disabled { color: #97a3ae; }
.confirm { padding: 25px 24px 8px; }
.summary {
  display: grid;
  grid-template-columns: 110px 1fr;
  gap: 13px;
  padding: 16px 0;
  border-block: 1px solid var(--line);
  margin: 17px 0;
}
.summary span { overflow-wrap: anywhere; white-space: pre-wrap; }
.summary small { line-height: 21px; }
.note { color: #995934; font-size: 12px; }
.scroll { overflow: auto; min-height: 0; }
.detail { padding: 20px 24px; }
.detail pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 13px/1.7 ui-monospace,monospace;
  background: #f6f8fa;
  border-radius: 9px;
  padding: 10px;
}
.detail pre.new { background: #edf7f4; }
.detail h2 { margin-bottom: 16px; }
.mono { font-family: ui-monospace,monospace; font-size: 12px; }
@keyframes enter {
  from { opacity: .4; transform: translateY(6px) scale(.992); }
}
@keyframes fade {
  from { opacity: .35; transform: translateY(-4px); }
}
@media (max-height:775px) {
  .table { height: 200px; }
  .scope { margin-bottom: 10px; }
  .grid.second { margin-top: 10px; }
  .sub { margin-top: 15px; padding-top: 10px; }
  .bar { min-height: 56px; padding-block: 10px; }
}
@media (max-width:700px) {

  section { width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; }
  header { min-height: 58px; padding: 0 13px; gap: 6px; }
  h1 { font-size: 15px; }
  .sep,em { display: none; }
  nav { margin-left: auto; }
  nav button { padding: 0 9px; }
  .glyph { width: 26px; height: 26px; }
  article { padding: 14px 14px 0; flex: 1; }
  .scope { gap: 6px; margin-bottom: 11px; }
  .scope .line { display: none; }
  .scope b { font-size: 12px; }
  .scope .muted { font-size: 0; padding: 0; width: 27px; }
  .grid,.grid.second,.grid.json { grid-template-columns: 1fr 1fr; gap: 11px; }
  .grid .matchval,.grid.second .valueEdit { grid-column: 1/-1; }
  .mode select:first-child { width: 110px; }
  .grid.json .next { grid-column: span 2; }
  .sub { gap: 5px; margin-top: 14px; padding-top: 10px; }
  .sub button { padding: 0 6px; }
  .table { height: auto; min-height: 132px; overflow: visible; }
  .tr { grid-template-columns: 24px minmax(0,1.2fr) minmax(0,.72fr) 15px minmax(0,.72fr); gap: 4px; padding: 0 3px; }
  .tr input { margin: 0; }
  .tr.head { top: -14px; }
  .grid.second .field:first-child { grid-column: 1/-1; }
  .bar { padding: 10px 14px; min-height: 58px; border-top: 1px solid var(--line); }
  .bar button { padding: 0 12px; }
  .bar small { font-size: 11px; }
  .bar { gap: 5px; }
  .bar .undo { font-size: 0; gap: 0; }

  .pop { max-width: calc(100% - 20px); }
  .summary { grid-template-columns: 78px 1fr; }
  .confirm { padding: 18px 15px 5px; }
  .detail { padding: 16px; }
  .error { font-size: 11px; }
}
@media (prefers-reduced-motion:reduce) {
  * { animation: none !important; transition: none !important; }
}
.case-batch {
  --line: #e6ebef;
  --muted: #69798c;
  --green: #08776d;
  background: transparent;
  color: #242e39;
  font: 13px/1.55 var(--font-sans);
  border: 0;
  padding: 0;
  overflow: visible;
  max-width: 100vw;
  max-height: 100dvh;
  margin: auto;
}
.case-batch::backdrop { background: #17263a33; backdrop-filter: blur(2px); }
.more { margin: 8px auto; color: var(--green); font-size: 12px; }
.case-batch * { box-sizing: border-box; }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
.confirmed { padding: 9px 0; border-bottom: 1px solid var(--line); }
.scope b, .scope button, .confirmed small { flex: none; }
.bar .note { overflow-wrap: anywhere; }
.grid .mode textarea { min-width: 0; }
</style>
