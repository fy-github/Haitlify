<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, CircleAlert, GitBranch, ListFilter, Monitor, Plus, RefreshCw, Search, X } from '@lucide/vue'
import type { AutomationConversionDialogModel } from '../../ui/automationConversionModel'
import type { ConversionRow, ConversionStatus } from '../../domain/automationConversion'
import { buildAutomationGenerationScope } from '../../domain/automationGenerationScope'

const props = defineProps<{ model: AutomationConversionDialogModel }>()
const plan = computed(() => props.model.conversionPlan)
const web = computed(() => plan.value?.kind === 'web_automation')
const kind = computed(() => web.value ? 'Web' : 'API')
const statusLabels = { all: '全部', insert: '新增', update: '更新', blocked: '待处理' } as const
const statusIcons = { insert: Plus, update: RefreshCw, blocked: CircleAlert }
const dialog = ref<HTMLDialogElement>()
const checked = ref(false)
const project = ref('ALL')
const moduleName = ref('ALL')
const tab = ref<ConversionStatus | 'all'>('all')
const query = ref('')
const selected = ref(new Set<string>())
const stage = ref<'list' | 'detail' | 'review'>('list')
const detail = ref<ConversionRow>()
const submitting = ref(false)
const error = ref('')
const pageSize = 50
const limit = ref(pageSize)
const menu = ref<HTMLElement>()
const picker = ref<'scope' | 'project' | 'module'>()
const menuQuery = ref('')
let trigger: HTMLElement | undefined
let previous: HTMLElement | undefined

const candidates = computed(() => {
  const ids = new Set(checked.value ? plan.value?.checked : plan.value?.filtered)
  return plan.value?.rows.filter(item => ids.has(item.id)) || []
})
const automationGenerationScope = computed(() => buildAutomationGenerationScope(
  plan.value?.kind || 'interface', web.value ? [] : candidates.value, web.value ? candidates.value : [],
  { project: project.value, module: moduleName.value }
))
const cases = computed(() => automationGenerationScope.value.cases)
const chosen = computed(() => cases.value.filter(r => selected.value.has(r.id) && r.status !== 'blocked'))
const updates = computed(() => chosen.value.filter(r => r.status === 'update').length)
const visible = computed(() => {
  const term = query.value.trim().toLowerCase()
  return cases.value.filter(r => (tab.value === 'all' || tab.value === r.status) &&
    [r.name, r.code, r.location, r.method].some(v => v?.toLowerCase().includes(term)))
})
const eligible = computed(() => visible.value.filter(r => r.status !== 'blocked'))
const included = computed(() => eligible.value.filter(r => selected.value.has(r.id)).length)
const hidden = computed(() => chosen.value.length - visible.value.slice(0, limit.value).filter(row => selected.value.has(row.id)).length)
const scopeName = computed(() => plan.value?.single ? '当前用例' : checked.value ? '已勾选' : '当前筛选')
const counts = computed(() => {
  const result = { all: automationGenerationScope.value.cases.length, insert: 0, update: 0, blocked: 0 }
  for (const row of cases.value) result[row.status]++
  return result
})
const controls = computed(() => {
  const projects = automationGenerationScope.value.projects
  const modules = automationGenerationScope.value.modules
  const projectSize = projects.find(p => p.value === project.value)?.count ?? candidates.value.length
  return {
    scope: { label: '用例范围', value: scopeName.value, count: candidates.value.length,
      options: [{ value: '已勾选', count: plan.value?.checked.length || 0 }, { value: '当前筛选', count: plan.value?.filtered.length || 0 }] },
    project: { label: '项目', value: project.value === 'ALL' ? '全部项目' : project.value, count: projectSize,
      options: [{ value: '全部项目', count: candidates.value.length }, ...projects] },
    module: { label: '模块', value: moduleName.value === 'ALL' ? '全部模块' : moduleName.value, count: cases.value.length,
      options: [{ value: '全部模块', count: projectSize }, ...modules] }
  }
})
const options = computed(() => picker.value ? controls.value[picker.value].options
  .map((o, index) => ({ ...o, index })).filter(o => o.value.toLowerCase().includes(menuQuery.value.trim().toLowerCase())) : [])
function close() { props.model.automationGenerateVisible = false }
function dismiss() { picker.value = undefined }
function outside(event: Event) {
  if (!(event.target as Element).closest('.menu, .pick')) dismiss()
}
async function showMenu(key: keyof typeof controls.value, event: MouseEvent) {
  if (picker.value === key) return dismiss()
  trigger = event.currentTarget as HTMLElement
  picker.value = key
  menuQuery.value = ''
  await nextTick()
  if (!menu.value || !dialog.value) return
  const rect = trigger.getBoundingClientRect()
  const bounds = dialog.value.getBoundingClientRect()
  const el = menu.value
  el.style.width = Math.max(170, rect.width) + 'px'
  el.style.left = Math.min(bounds.width - el.offsetWidth - 10, rect.left - bounds.left) + 'px'
  el.style.top = Math.max(5, Math.min(rect.bottom - bounds.top + 4, bounds.height - el.offsetHeight - 6)) + 'px'
  el.querySelector<HTMLElement>('input, button.on')?.focus()
}
function choose(index: number, value: string) {
  if (picker.value === 'scope') {
    checked.value = index === 0
    project.value = moduleName.value = 'ALL'
  } else if (picker.value === 'project') {
    project.value = index ? value : 'ALL'
    moduleName.value = 'ALL'
  } else moduleName.value = index ? value : 'ALL'
  clearFilters()
  dismiss()
  trigger?.focus({ preventScroll: true })
}
function move(step: number) {
  const buttons = Array.from(menu.value?.querySelectorAll<HTMLButtonElement>('button:enabled') || [])
  const index = buttons.findIndex(b => b === document.activeElement)
  buttons[index < 0 ? (step > 0 ? 0 : buttons.length - 1) : (index + step + buttons.length) % buttons.length]?.focus()
}
function toggle(row: ConversionRow) {
  if (row.status === 'blocked') return
  if (selected.value.has(row.id)) selected.value.delete(row.id)
  else selected.value.add(row.id)
}
function toggleVisible() {
  const remove = included.value === eligible.value.length
  for (const row of eligible.value) {
    if (remove) selected.value.delete(row.id)
    else selected.value.add(row.id)
  }
}
function clearFilters() {
  tab.value = 'all'
  query.value = ''
}
async function show(row?: ConversionRow) {
  previous = document.activeElement as HTMLElement
  detail.value = row
  stage.value = row ? 'detail' : 'review'
  error.value = ''
  await nextTick()
  dialog.value?.querySelector<HTMLButtonElement>('.back')?.focus({ preventScroll: true })
}
function back() {
  if (picker.value) {
    dismiss()
    trigger?.focus()
  } else if (stage.value === 'list') close()
  else {
    stage.value = 'list'
    void nextTick(() => previous?.focus({ preventScroll: true }))
  }
}
function submit() {
  if (!props.model.canEdit || !chosen.value.length || submitting.value || stage.value !== 'review') return
  submitting.value = true
  try { props.model.confirmGenerateAutomationFromLibrary(chosen.value.map(row => row.id)) }
  catch (e) { error.value = e instanceof Error ? e.message : '保存未完成，请核对自动化库' }
  finally { submitting.value = false }
}
watch(visible, () => {
  limit.value = pageSize
  dialog.value?.querySelector('.table')?.scrollTo?.(0, 0)
})
watch(() => props.model.automationGenerateVisible, async open => {
  dismiss()
  if (!open) {
    dialog.value?.close?.()
    detail.value = undefined
    selected.value.clear()
    return
  }
  checked.value = !!plan.value?.checked.length
  selected.value = new Set(plan.value?.rows.filter(r => r.status === 'insert').map(r => r.id))
  project.value = moduleName.value = 'ALL'
  stage.value = 'list'
  error.value = ''
  clearFilters()
  await nextTick()
  dialog.value?.showModal?.()
  dialog.value?.querySelector<HTMLInputElement>('.toolbar input')?.focus({ preventScroll: true })
}, { immediate: true })
onBeforeUnmount(() => dialog.value?.close?.())
</script>

<template>
  <Teleport to="body">
    <dialog v-if="model.automationGenerateVisible && plan" ref="dialog" class="case-conversion-dialog"
      aria-label="转自动化" @cancel.prevent="back" @keydown.esc.prevent.stop="back"
      @pointerdown="outside" @focusin="outside" @click.self="back">
      <section>
        <header>
          <div class="glyph"><GitBranch /></div><h1>转自动化</h1>
          <span class="path">{{ kind }} 用例<ArrowRight />{{ kind }} 自动化库</span><i />
          <button class="icon" aria-label="关闭" @click="close"><X /></button>
        </header>
        <div v-show="stage === 'list'" class="body" @scroll="dismiss">
          <div class="scope">
            <div v-for="(control, key) in controls" :key="key">
              <label :for="'convert-' + key">{{ control.label }}</label>
              <button :id="'convert-' + key" class="pick" :class="{ all: key === 'scope' && !checked }"
                :disabled="key === 'scope' && plan.single" :aria-expanded="picker === key" @click="showMenu(key, $event)">
                <span>{{ control.value }}</span><i /><small>{{ control.count }} 条</small><ChevronDown />
              </button>
            </div>
          </div>
          <div class="row toolbar">
            <nav aria-label="转换状态">
              <button v-for="(label, key) in statusLabels" :key="key" :class="{ active: tab === key }"
                :aria-pressed="tab === key" @click="tab = key">{{ label }}<small>{{ counts[key] }}</small></button>
            </nav>
            <i />
            <label class="find"><Search /><input v-model="query" type="search" aria-label="搜索用例"
              :placeholder="web ? '搜索用例、编号或页面' : '搜索用例、编号或路径'" /></label>
          </div>
          <div class="table">
            <div class="tr head">
              <input type="checkbox" aria-label="全选当前筛选的可生成用例" :checked="!!eligible.length && included === eligible.length"
                :indeterminate="included > 0 && included < eligible.length" :disabled="!eligible.length" @change="toggleVisible" />
              <span>用例</span><span class="path">{{ web ? '页面' : '请求接口' }}</span><span>生成方式</span><span />
            </div>
            <div v-for="row in visible.slice(0, limit)" :key="row.id" class="tr" @click="show(row)">
              <input type="checkbox" :aria-label="'选择 ' + row.code" :checked="selected.has(row.id)"
                :disabled="row.status === 'blocked'" @click.stop @change="toggle(row)" />
              <button class="item" :title="row.name"><span>{{ row.name }}</span><small>{{ row.code }}　·　{{ row.priority }}</small></button>
              <span class="path">
                <template v-if="web"><Monitor /><span class="ell">{{ row.location }}</span></template>
                <template v-else><span class="method" :class="{ post: row.method !== 'GET' }">{{ row.method }}</span>
                  <code class="ell" :title="row.location">{{ row.location }}</code></template>
              </span>
              <span class="status" :class="row.status"><component :is="statusIcons[row.status]" />{{ statusLabels[row.status] }}</span>
              <ChevronRight class="arrow" />
            </div>
            <button v-if="visible.length > limit" class="more" @click="limit += pageSize">显示更多（{{ limit }} / {{ visible.length }}）</button>
            <div v-if="!visible.length" class="empty"><ListFilter />没有匹配的用例
              <button v-if="query || tab !== 'all'" @click="clearFilters">清除筛选</button>
            </div>
          </div>
        </div>
        <div v-if="stage === 'list'" class="bar">
          <small aria-live="polite">已选 <b>{{ chosen.length }}</b> 条　
            <template v-if="hidden">其中 {{ hidden }} 条未显示</template>
            <template v-else>新增 {{ chosen.length - updates }} · 更新 {{ updates }}</template>
          </small><i /><button class="border" @click="close">取消</button>
          <button class="primary" :disabled="!model.canEdit || !chosen.length" @click="show()">核对清单</button>
        </div>
        <template v-if="stage === 'detail' && detail">
          <div class="body detail">
            <div class="row"><small>{{ detail.code }} · {{ detail.row.project }} / {{ detail.row.module }}</small><i />
              <span class="status" :class="detail.status"><component :is="statusIcons[detail.status]" />{{ statusLabels[detail.status] }}</span>
            </div>
            <h2>{{ detail.name }}</h2>
            <div class="summary">
              <div><small>优先级</small><b>{{ detail.priority || '—' }}</b></div>
              <div><small>用例类型</small><b>{{ detail.type || '—' }}</b></div>
              <div><small>目标库</small><b>{{ kind }} 自动化库</b></div>
            </div>
            <div class="path">{{ detail.method }} {{ detail.location }}</div>
            <div v-for="issue in detail.problems" :key="issue" class="problem">{{ issue }}</div>
            <template v-if="detail.status === 'update'">
              <p v-if="!detail.differences.length">当前配置与生成内容一致。</p>
              <div v-for="change in detail.differences" :key="change.label" class="diff">
                <div><small>自动化库 · {{ change.label }}</small>{{ change.before }}</div>
                <ArrowRight /><div><small>本次生成 · {{ change.label }}</small>{{ change.after }}</div>
              </div>
            </template>
          </div>
          <div class="bar">
            <button class="back" @click="back"><ArrowLeft />返回清单</button><i />
            <button v-if="detail.status !== 'blocked'" :class="selected.has(detail.id) ? 'border' : 'primary'" @click="toggle(detail); back()">
              {{ selected.has(detail.id) ? '移出清单' : detail.status === 'update' ? '加入更新' : '加入清单' }}
            </button>
          </div>
        </template>
        <template v-if="stage === 'review'">
          <div class="body check">
            <h2>确认生成 {{ chosen.length }} 条自动化用例？</h2>
            <div class="summary">
              <div><small>范围</small><b>{{ scopeName }}</b></div>
              <div><small>新增</small><b>{{ chosen.length - updates }} 条</b></div>
              <div><small>更新</small><b>{{ updates }} 条</b></div>
            </div>
            <p v-if="updates" class="issue">下列“更新”项会替换自动化库中的已有记录。</p>
            <div v-for="row in chosen" :key="row.id" class="line">
              <small>{{ row.code }}</small><span class="ell" :title="row.name">{{ row.name }}<small class="context">{{ row.row.project }} / {{ row.row.module }}</small></span><i />
              <span class="status" :class="row.status"><component :is="statusIcons[row.status]" />{{ statusLabels[row.status] }}</span>
            </div>

          </div>
          <p v-if="error" role="alert" class="issue alert">{{ error }}</p>
          <div class="bar">
            <button class="back" @click="back"><ArrowLeft />返回清单</button><i />
            <button class="primary" :disabled="!model.canEdit || submitting || !!error" @click="submit">确认生成 {{ chosen.length }} 条</button>
          </div>
        </template>
        <div v-if="picker" ref="menu" class="menu" @keydown.up.prevent="move(-1)" @keydown.down.prevent="move(1)">
          <label v-if="controls[picker].options.length > 6" class="find"><Search />
            <input v-model="menuQuery" placeholder="搜索" aria-label="筛选选项" />
          </label>
          <div class="options">
            <button v-for="o in options" :key="o.index" :class="{ on: controls[picker].value === o.value }"
              :disabled="!o.count" @click="choose(o.index, o.value)">
              <span class="ell">{{ o.value }}</span><i /><small>{{ o.count }} 条</small>
              <Check v-if="controls[picker].value === o.value" />
            </button>
            <small v-if="!options.length">没有匹配项</small>
          </div>
        </div>
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
button,input,select { color: inherit; background: transparent; border: 0; outline: 0; font: inherit; min-width: 0; }
button,nav,header,.row,.glyph,.bar,.find,.status,.title,.line,.path,.options button { display: flex; align-items: center; gap: 7px; }
button {
  justify-content: center;
  cursor: pointer;
  transition: color .14s,background .14s,transform .12s;
  border-radius: 8px;
  padding: 0 10px;
  min-height: 32px;
  white-space: nowrap;
}
button:hover { color: #116960; background: #eff4f4; }
button:active { transform: scale(.97); }
button:focus-visible,input[type=checkbox]:focus-visible { outline: 2px solid #78b6ab; outline-offset: 1px; }
button:disabled { opacity: .46; pointer-events: none; }
svg { flex: none; }
i { flex: 1; }
strong,b,h1,h2 { font-weight: 600; }
h1,h2,p { margin: 0; }
h1 { font-size: 17px; }
h2 { font-size: 15px; }
small,time { font-size: 12px; color: var(--muted); }
section {
  width: min(780px,calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  background: white;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-radius: 18px;
  position: relative;
  box-shadow: 0 24px 60px #13263c20,0 3px 9px #13263c08;
}
section { animation: enter .2s ease-out; }
header { min-height: 66px; flex: none; padding: 0 17px 0 24px; border-bottom: 1px solid var(--line); gap: 10px; }
.glyph {
  width: 31px;
  height: 31px;
  background: #e5f7ef;
  color: var(--green);
  border-radius: 10px;
  justify-content: center;
  flex: none;
}
.glyph svg { width: 17px; height: 17px; }
header .path { gap: 9px; color: #637386; font-size: 12px; margin-left: 4px; }
header .path svg { width: 14px; color: #8a99aa; }
.icon { width: 31px; padding: 0; color: #66788b; flex: none; }
.body { overflow: auto; min-height: 0; scrollbar-width: thin; overscroll-behavior: contain; }
.scope { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 14px; padding: 19px 24px 21px; }
.scope label { display: block; font-size: 12px; color: #5a687b; margin-bottom: 6px; }
.pick {
  width: 100%;
  justify-content: start;
  border: 1px solid #dbe3e9;
  min-height: 36px;
  border-radius: 9px;
  gap: 7px;
  padding-inline: 11px;
}
.pick svg { width: 14px; color: #718195; }
.pick svg:last-child { transition: transform .15s; }
.pick[aria-expanded=true] svg:last-child { transform: rotate(180deg); }
.pick:hover,.find:hover { background: transparent; border-color: #b7c6d0; }
.pick[aria-expanded=true],.find:focus-within { border-color: #93aca8; }
.pick span,.ell { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pick small { font-size: 11px; }
.pick.all { color: #99641d; border-color: #e3cba4; }
.toolbar { margin: 0 24px; padding: 15px 0 12px; border-top: 1px solid var(--line); gap: 8px; }
nav { gap: 3px; }
nav button { border-radius: 16px; font-size: 12px; min-height: 28px; color: #546576; padding: 0 12px; gap: 6px; }
nav button.active.active { color: #fff; background: #2d2e34; }
nav small { color: inherit; font-size: 11px; opacity: .85; font-variant-numeric: tabular-nums; }
.find {
  height: 32px;
  flex: none;
  width: 210px;
  padding: 0 10px;
  border-radius: 16px;
  border: 1px solid #dbe3e9;
  font-size: 12px;
  color: #67788c;
}
.find input { width: 100%; height: 100%; color: #263444; }
.find svg { width: 14px; }
::placeholder { color: #8a98a7; }
.find .icon { width: 19px; min-height: 20px; }
.table {
  margin: 0 24px;
  overflow: auto;
  scrollbar-width: thin;
  max-height: min(389px,46dvh);
  min-height: 174px;
  overscroll-behavior: contain;
  border-bottom: 1px solid var(--line);
}
.tr {
  display: grid;
  grid-template-columns: 32px minmax(0,1.35fr) minmax(0,1fr) 89px 20px;
  gap: 9px;
  align-items: center;
  min-height: 58px;
  border-bottom: 1px solid #ecf0f3;
  padding: 0 11px;
  cursor: pointer;
  transition: background .12s;
}
.tr:last-child { border-bottom: 0; }
.tr:hover,.tr:focus-within { background: #f7fafb; }
.tr.head {
  background: #f5f7f9;
  color: #637285;
  min-height: 35px;
  font-size: 12px;
  position: sticky;
  top: 0;
  z-index: 1;
  cursor: default;
}
.tr input {
  appearance: none;
  width: 15px;
  height: 15px;
  border-radius: 4px;
  border: 1px solid #cbd6dc;
  display: grid;
  place-items: center;
  margin: 0 6px;
  cursor: pointer;
}
.tr input:checked,.tr input:indeterminate { border-color: #18967f; background: #18967f; }
.tr input:checked:after {
  content: '';
  width: 4px;
  height: 8px;
  border: solid white;
  border-width: 0 1.6px 1.6px 0;
  transform: translateY(-1px) rotate(45deg);
}
.tr input:indeterminate:after { content: ''; background: white; width: 8px; height: 2px; }
.tr input:disabled { background: #f4f6f8; border-color: #e1e7eb; cursor: not-allowed; }
.item { display: block; text-align: left; padding: 0; color: #25313f; line-height: 1.6; }
.item:hover { background: transparent; }
.item span { display: block; font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.item small { font-size: 11px; display: block; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; }
.tr .path { min-width: 0; color: #5f7186; font-size: 12px; }
.path code { font: 11.5px ui-monospace,SFMono-Regular,Consolas,monospace; }
.method { color: #13796b; font-weight: 600; font-size: 11px; }
.post { color: #a46c22; }
.status { font-size: 12px; color: var(--green); gap: 6px; }
.status svg { width: 14px; height: 14px; }
.update { color: #4a6da3; }
.blocked,.issue { color: #b57119; }
.tr>.arrow { color: #8b99a7; width: 14px; }
.tr:hover .arrow { color: var(--green); }
.tr:active { background: #eff6f5; }
.bar { flex: none; min-height: 65px; padding: 13px 24px; gap: 9px; }
.bar small { font-variant-numeric: tabular-nums; }
.bar b { font-size: 13px; color: #233340; }
.bar button { min-height: 34px; padding: 0 17px; font-size: 12px; border-radius: 17px; }
.border { border: 1px solid #dce4e9; }
.primary { color: #143f36; background: #54d9b5; font-weight: 550; }
.primary:hover { color: #103d35; background: #42caa6; }
.bar .back { padding: 0 5px; color: #426359; }
.bar .back svg { width: 14px; }
.empty { text-align: center; padding: 35px; color: var(--muted); }
.empty svg { display: block; margin: 0 auto 9px; }
.empty button { margin: 10px auto; color: var(--green); font-size: 12px; }
.menu {
  z-index: 4;
  position: absolute;
  background: #fff;
  border: 1px solid #dfe6ea;
  border-radius: 12px;
  box-shadow: 0 10px 32px #192c4116;
  padding: 6px;
  animation: fade .15s ease-out;
}
.menu button { width: 100%; justify-content: start; min-height: 37px; }
.menu button.on { color: #126b60; background: #eff6f4; }
.menu svg { width: 14px; }
.menu .options { max-height: 195px; overflow: auto; }
.menu .find { border: 0; border-radius: 0; border-bottom: 1px solid var(--line); width: 100%; margin-bottom: 5px; }
.detail,.check { padding: 20px 25px 6px; animation: fade .16s ease-out; }
.detail .row { margin-bottom: 6px; }
.detail h2 { font-size: 17px; }
.summary {
  display: grid;
  grid-template-columns: repeat(3,minmax(0,1fr));
  border-block: 1px solid var(--line);
  margin: 18px 0;
  padding: 15px 0;
  gap: 14px;
}
.summary small { display: block; margin-bottom: 4px; }
.summary b { font-weight: 500; }
.detail p,.check p { color: #65748a; margin: 8px 0 12px; }
.detail .path {
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 11px 13px;
  margin: 10px 0;
  overflow-wrap: anywhere;
}
.line { border-bottom: 1px solid #edf1f4; min-height: 43px; }
.line small { min-width: 80px; }
.diff { display: grid; grid-template-columns: 1fr 22px 1fr; align-items: center; gap: 10px; margin: 10px 0; }
.diff div { background: #f6f8fa; border-radius: 9px; padding: 11px 14px; overflow-wrap: anywhere; }
.diff div:last-child { background: #eff7f4; color: #14675d; }
.diff small { display: block; margin-bottom: 5px; }
.problem { padding: 12px 14px; background: #fff8ee; color: #895818; border-radius: 10px; margin: 14px 0; }
.problem p { margin-bottom: 0; color: #885d29; }
@keyframes enter {
  from { opacity: .3; transform: translateY(7px) scale(.994); }
}
@keyframes fade {
  from { opacity: .25; transform: translateY(4px); }
}
@media (max-width:700px) {
  section { width: 100vw; height: 100dvh; max-height: 100dvh; border-radius: 0; }
  header { min-height: 57px; padding-inline: 14px; gap: 7px; }
  header .path { gap: 5px; margin: 0; font-size: 11px; }
  h1 { font-size: 16px; }
  .scope { grid-template-columns: 1fr 1fr; gap: 8px; padding: 13px; }
  .scope>div:first-child { grid-column: 1/-1; }
  .scope label { margin-bottom: 3px; }
  .toolbar { flex-direction: column; align-items: stretch; margin-inline: 13px; padding: 10px 0; gap: 6px; }
  .toolbar i,.tr>.path { display: none; }
  .toolbar nav { justify-content: space-between; }
  .toolbar button { padding-inline: 8px; }
  .find { width: 100%; border-radius: 9px; }
  .table { margin-inline: 12px; max-height: none; overflow: visible; }
  .tr { grid-template-columns: 24px minmax(0,1fr) 72px 14px; gap: 4px; padding: 0 4px; }
  .tr input { margin: 0; }
  .bar { padding: 9px 13px; gap: 5px; min-height: 57px; border-top: 1px solid var(--line); }
  .bar button { padding-inline: 10px; }
  .bar small { font-size: 11px; }
  .body { flex: 1; }
  .detail,.check { padding: 17px; }
  .summary { grid-template-columns: 1fr 1fr; }
  .diff { grid-template-columns: 1fr; }
  .diff svg { transform: rotate(90deg); }
  .line { gap: 3px; }
  .line small { min-width: 66px; }
}
@media (prefers-reduced-motion:reduce) {
  * { animation: none !important; transition: none !important; }
}
.case-conversion-dialog {
  --line: #e6ebef;
  --muted: #6d7c8d;
  --green: #08776d;
  background: transparent;
  color: #252e39;
  font: 13px/1.55 var(--font-sans);
  border: 0;
  padding: 0;
  overflow: visible;
  max-width: 100vw;
  max-height: 100dvh;
  margin: auto;
}
.case-conversion-dialog::backdrop { background: #14253a31; backdrop-filter: blur(2px); }
.case-conversion-dialog * { box-sizing: border-box; }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
.scope > div { min-width: 0; }
.more { margin: 6px auto; font-size: 12px; color: var(--green); }
.detail, .check { overflow-wrap: anywhere; }
.diff div { white-space: pre-wrap; min-width: 0; }
.alert { padding: 10px 24px 0; }
.line .status { flex: none; }
.line .context { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 11px; }
.line { padding-block: 6px; }
</style>
