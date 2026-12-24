<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ArrowLeft, ArrowRight, Braces, Check, CircleAlert, CircleCheck, Download, FileClock, FileJson, Layers, ListFilter, LockKeyhole, Monitor, RotateCcw, Search, Settings2, Upload, X } from '@lucide/vue'
import { backupVersion, changeNames, formats, planCaseRestore, readCaseBackup, type Change, type LibraryKind, type openCaseBackup } from '../../domain/caseLibraryBackup'

const props = defineProps<{ kind: LibraryKind; mode: 'backup' | 'restore'; session: ReturnType<typeof openCaseBackup> }>()
const emit = defineEmits<{ close: [] }>()
type Stage = 'backup' | 'format' | 'restore' | 'preview' | 'confirm' | 'success' | 'invalid'
const stage = ref<Stage>(props.mode)
const dialog = ref<HTMLDialogElement>()
const input = ref<HTMLInputElement>()
const name = ref('')
const imported = shallowRef<ReturnType<typeof readCaseBackup>>()
const replace = ref(false)
const ack = ref(false)
const loading = ref(false)
const dragging = ref(false)
const query = ref('')
const filter = ref<Change | 'all'>('all')
const limit = ref(50)
const error = ref('')
const downloaded = ref('')
const web = props.kind === 'web_automation'
const format = formats[props.kind]
const other = web ? formats.interface : formats.web_automation
const items = props.session.items
const exporting = computed(() => stage.value === 'backup' || stage.value === 'format')
const title = computed(() => exporting.value ? '备份' : stage.value === 'confirm' ? '确认恢复' : '恢复')
const parts = web ? [
  { icon: Monitor, name: '页面与用例设计', text: '访问地址、页面名称、自然语言步骤和预期' },
  { icon: Layers, name: '自动化脚本', text: '操作步骤、元素定位、确认状态、断言与变量' },
  { icon: Settings2, name: '运行参数与用例记录', text: '浏览器、视口、等待、截图、重试、环境引用与来源' }
] : [
  { icon: Braces, name: '接口定义', text: '请求方法、路径、请求头、参数和请求体' },
  { icon: ListFilter, name: '断言与依赖', text: '预期状态码、返回体、断言、变量提取和依赖关系' },
  { icon: FileClock, name: '用例记录', text: '编号、项目、模块、执行结果、来源与顺序' }
]
const stats = [
  ['用例', items.length], ['项目', new Set(items.map(r => r.row.project)).size],
  ['模块', new Set(items.map(r => r.row.module)).size], ['优先级 P0', items.filter(r => r.row.priority === 'P0').length]
]
// Show the structure without rendering real request bodies, secrets or test values.
const example = JSON.stringify({
  kind: format.kind, version: backupVersion, exportedAt: new Date().toISOString(),
  [format.field]: [{
    id: '…', libraryId: '…', savedAt: '…',
    row: web ? { caseId: '…', title: '…', pageName: '…', startUrl: '…' } : { caseId: '…', title: '…', method: '…', path: '…' },
    metadata: web ? { steps: [], locators: [], assertions: [], variables: {} } : { headers: {}, pathParams: {}, queryParams: {}, assertions: [] }
  }]
}, null, 2)
const plan = computed(() => imported.value && planCaseRestore(items, imported.value.items, replace.value))
const labels = { all: '全部', ...changeNames }
const results = computed(() => {
  const term = query.value.trim().toLowerCase()
  return plan.value?.changes.filter(change => (filter.value === 'all' || change.type === filter.value) &&
    (!term || [change.original, change.next].some(item => item &&
      [item.row.caseId, item.row.title, item.row.project, item.row.module].some(s => s.toLowerCase().includes(term))))) || []
})
const records = ref<HTMLElement>()
watch([query, filter, replace], () => {
  limit.value = 50
  if (records.value) records.value.scrollTop = 0
})
watch(replace, () => { filter.value = 'all'; ack.value = false })
let request = 0
function close() {
  request++
  emit('close')
}
function go(next: Stage) {
  request++
  loading.value = dragging.value = ack.value = false
  error.value = ''
  stage.value = next
  if (next === 'restore') imported.value = undefined
}
function back() {
  if (stage.value === 'confirm') go('preview')
  else if (stage.value === 'format') go('backup')
  else close()
}
function download() {
  error.value = ''
  try { downloaded.value = props.session.download() }
  catch (e) { error.value = e instanceof Error ? e.message : '无法生成备份，请重新打开' }
}
async function read(file?: File) {
  dragging.value = false
  if (!file) return
  const token = ++request
  loading.value = true
  name.value = file.name
  try {
    const content = await file.text()
    if (token !== request) return
    props.session.verify()
    imported.value = readCaseBackup(props.kind, content)
    replace.value = false
    query.value = ''
    filter.value = 'all'
    go('preview')
  } catch (e) {
    if (token !== request) return
    go('invalid')
    error.value = e instanceof Error ? e.message : '无法读取所选文件'
  }
}
function commit() {
  if (stage.value !== 'confirm' || !ack.value || !plan.value || error.value) return
  ack.value = false
  try {
    props.session.commit(plan.value)
    go('success')
  } catch (e) {
    error.value = e instanceof Error ? e.message : '本地保存失败，请检查可用空间'
  }
}
onMounted(() => dialog.value?.showModal?.())
onBeforeUnmount(() => { request++; dialog.value?.close?.() })
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="case-backup" :aria-label="format.label + title" @click.self="back" @cancel.prevent="back">
      <section class="enter">
        <header>
          <span class="glyph"><Monitor v-if="web" /><Braces v-else /></span>
          <h1>{{ format.label }} · {{ title }}</h1><small class="mobilehide">本地用例库</small>
          <i /><button aria-label="关闭" class="icon" @click="close"><X /></button>
        </header>
        <article v-if="exporting" class="switch">
          <div class="file">
            <span class="glyph"><FileJson /></span>
            <div><b>{{ session.filename }}</b><small>{{ format.kind }}　·　v{{ backupVersion }}</small></div><i />
            <button v-if="stage === 'backup'" class="link" @click="go('format')"><FileJson />查看格式</button>
            <button v-else class="link" @click="go('backup')"><ArrowLeft />返回备份</button>
          </div>
          <template v-if="stage === 'backup'">
            <div class="statrow"><div v-for="[key, value] in stats" :key="key"><small>{{ key }}</small><b>{{ value }}</b></div></div>
            <h2>备份内容</h2>
            <div v-for="part in parts" :key="part.name" class="line">
              <span class="glyph"><component :is="part.icon" /></span>
              <div><b>{{ part.name }}</b><small>{{ part.text }}</small></div>
              <span class="ok"><Check /></span>
            </div>
            <div class="quiet">仅包含当前账号的全部{{ format.label }}。不包含{{ other.label }}、模板、环境库和执行报告。</div>
            <div class="note"><LockKeyhole />{{ web ? '测试数据可能包含敏感信息。恢复后请核对环境引用。' : '请求头和请求体可能包含敏感信息，请妥善保管。' }}</div>
          </template>
          <template v-else>
            <small>结构节选 · 下载文件保留完整用例与元数据</small><pre class="code">{{ example }}</pre>
          </template>
          <div v-if="downloaded" class="note" role="status">已发起下载 · {{ downloaded }}</div>
        </article>
        <article v-else-if="stage === 'restore'" class="switch">
          <div class="drop" :class="{ over: dragging }" @dragover.prevent="dragging = true" @dragleave="dragging = false"
            @drop.prevent="read($event.dataTransfer?.files[0])">
            <input ref="input" type="file" hidden accept=".json,application/json" aria-label="选择用例备份文件"
              @change="read(($event.target as HTMLInputElement).files?.[0])" />
            <span class="glyph"><FileJson /></span><h2>{{ loading ? '正在核对文件…' : '拖入' + format.label + '备份' }}</h2>
            <p>{{ format.suffix }}</p>
            <button class="border" :disabled="loading" @click="input?.click()"><Upload />选择文件</button>
          </div>
          <small>先预览差异，确认后才会写入当前账号的本地{{ format.label }}库。</small>
        </article>
        <article v-else-if="stage === 'invalid'" class="finish">
          <span class="glyph"><CircleAlert /></span><h2>无法恢复到当前用例库</h2><p>{{ error }}</p><small>当前数据未修改。</small>
        </article>
        <article v-else-if="stage === 'preview' && imported && plan" class="switch">
          <div class="file">
            <span class="glyph"><FileJson /></span>
            <div><b :title="name">{{ name }}</b><small>{{ imported.items.length }} 条用例 · {{ new Date(imported.exportedAt).toLocaleString('zh-CN') }}</small></div><i />
            <button class="link" @click="go('restore')"><RotateCcw />更换文件</button>
          </div>
          <div class="row restoreType">
            <b>恢复方式</b>
            <nav class="mini" aria-label="恢复方式">
              <button :class="{ active: !replace }" :aria-pressed="!replace" @click="replace = false">合并</button>
              <button :class="{ active: replace }" :aria-pressed="replace" @click="replace = true">替换</button>
            </nav>
            <small>当前 {{ items.length }} 条 → 恢复后 {{ plan.result.length }} 条</small>
          </div>
          <div class="tools">
            <nav aria-label="变化类型">
              <template v-for="(label, key) in labels" :key="key">
                <button v-if="key === 'all' || plan.counts[key]" :class="{ active: filter === key }" @click="filter = key">
                  {{ label }} {{ key === 'all' ? plan.changes.length : plan.counts[key] }}
                </button>
              </template>
            </nav><i />
            <label class="search"><Search /><input v-model="query" placeholder="搜索用例或编号" aria-label="搜索用例或编号" /></label>
          </div>
          <div ref="records" class="data records">
            <div class="record head"><span>状态</span><span>当前</span><span></span><span>恢复后</span></div>
            <div v-for="change in results.slice(0,limit)" :key="change.key" class="record">
              <b :class="change.type">{{ changeNames[change.type] }}</b>
              <span v-if="change.original">{{ change.original.row.title }}<small>{{ change.original.row.caseId }} · {{ change.original.row.priority }}</small></span><span v-else>—</span>
              <ArrowRight />
              <span v-if="change.next">
                {{ change.next.row.title }}<small>{{ change.next.row.caseId }} · {{ change.next.row.priority }}</small>
                <small v-if="change.fields.length" class="update">涉及 {{ change.fields.join('、') }}</small>
              </span><span v-else>—</span>
            </div>
            <button v-if="results.length > limit" class="more" @click="limit += 50">显示更多（{{ limit }} / {{ results.length }}）</button>
            <div v-if="!results.length" class="empty">没有匹配的用例</div>
          </div>
          <div v-if="plan.counts.remove" class="tip">
            <TriangleAlert />备份中没有的 {{ plan.counts.remove }} 条{{ format.label }}将被移除。
            <button @click="query = ''; filter = 'remove'">查看移除项</button>
          </div>
          <div v-else class="quiet">{{ replace ? '本次没有移除项。' : '按用例库标识匹配。同标识内容更新，本地独有用例保留。' }}</div>
        </article>
        <article v-else-if="stage === 'confirm' && plan" class="switch review">
          <h2>{{ name }}</h2>
          <div class="row"><small>目标</small><b>{{ format.label }}库 · 当前账号全部项目</b></div>
          <div class="row"><small>方式</small><b>{{ replace ? '替换' : '合并' }}</b></div>
          <div v-for="key in (['add','update',replace ? 'remove' : 'keep'] as const)" :key="key" class="row">
            <small>{{ key === 'keep' ? '保留本地独有' : changeNames[key] }}</small><b :class="key">{{ plan.counts[key] }} 条</b>
          </div>
          <div class="quiet" :class="{ warn: plan.counts.remove }">仅改动本地{{ format.label }}库，不会修改{{ other.label }}、模板和运行环境。</div>
          <label class="confirm"><input v-model="ack" type="checkbox" />我已核对本次恢复范围</label>
        </article>
        <article v-else-if="stage === 'success' && plan" class="finish">
          <span class="glyph"><CircleCheck /></span><h2>本地恢复完成</h2><p>{{ format.label }}库共 {{ plan.result.length }} 条</p>
          <small v-if="web">请在运行前核对 Web 环境引用。</small>
        </article>
        <div v-if="error && stage !== 'invalid'" role="alert" class="notice">{{ error }}</div>
        <div class="bar">
          <template v-if="exporting">
            <button class="link" @click="go('restore')"><Upload />恢复用例</button><i />
            <button class="border" @click="close">取消</button>
            <button class="primary" :disabled="!items.length" @click="download"><Download />下载备份</button>
          </template>
          <template v-else-if="stage === 'preview' && plan">
            <button v-if="items.length" class="link" @click="download"><Download />{{ downloaded ? '已发起下载' : '先备份当前用例' }}</button><i />
            <button class="border" @click="close">取消</button>
            <button class="primary" :disabled="!plan.total" @click="go('confirm')">{{ plan.total ? '核对 ' + plan.total + ' 处修改' : '无变化' }}</button>
          </template>
          <template v-else-if="stage === 'confirm'">
            <button class="link" @click="back"><ArrowLeft />返回核对</button><i />
            <button :disabled="!ack || !!error" :class="plan?.counts.remove ? 'danger' : 'primary'" @click="commit">确认恢复</button>
          </template>
          <template v-else-if="stage === 'restore'">
            <button class="link" @click="go('backup')"><Download />备份用例</button><i /><button class="border" @click="close">取消</button>
          </template>
          <template v-else>
            <i /><button v-if="stage === 'invalid'" class="border" @click="go('restore')"><RotateCcw />重新选择</button>
            <button v-else class="primary" @click="close">完成</button>
          </template>
        </div>
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
* { box-sizing: border-box; }
.case-backup {
  color: #252e39;
  font: 13px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  --line: #e6ebef;
  --muted: #6b7b8e;
  --green: #097669;
  -webkit-font-smoothing: antialiased;
}
section {
  width: min(716px,calc(100vw - 32px));
  background: white;
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 32px);
  min-height: 0;
  border-radius: 18px;
  overflow: hidden;
  box-shadow: 0 20px 68px #15293e22,0 4px 13px #15293e06;
  position: relative;
}
.enter { animation: enter .18s ease-out; }
button,input { font: inherit; color: inherit; outline: none; border: none; background: transparent; min-width: 0; }
button,header,nav,.row,.glyph,.file,.bar,.tip,.tools,.search,.record,.confirm,.note { display: flex; align-items: center; gap: 8px; }
button {
  cursor: pointer;
  justify-content: center;
  min-height: 32px;
  border-radius: 9px;
  padding: 0 10px;
  white-space: nowrap;
  transition: background-color .14s,color .14s,transform .12s;
}
button:hover { background: #f0f4f4; color: var(--green); }
button:active { transform: scale(.965); }
button:disabled { opacity: .44; pointer-events: none; }
button:focus-visible { outline: 2px solid #7eb8ac; outline-offset: -2px; }
svg { flex: none; }
i { flex: 1; }
h1,h2,h3,p { margin: 0; }
h1,h2,b,strong { font-weight: 600; }
h1 { font-size: 17px; }
h2 { font-size: 15px; }
small,.muted,.note { font-size: 12px; color: var(--muted); }
.icon { width: 31px; padding: 0; flex: none; color: #617286; }
.glyph {
  width: 31px;
  height: 31px;
  border-radius: 10px;
  background: #e3f6ef;
  color: var(--green);
  justify-content: center;
  flex: none;
}
.glyph svg { width: 17px; height: 17px; }
header { min-height: 64px; padding: 0 16px 0 23px; gap: 10px; border-bottom: 1px solid var(--line); flex: none; }
header small { padding-left: 11px; border-left: 1px solid #dae1e7; margin-left: 2px; }
article {
  padding: 20px 24px 10px;
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
  overscroll-behavior: contain;
}
.switch { animation: slide .15s ease-out; }
.file { gap: 12px; padding-bottom: 18px; }
.file .glyph { width: 39px; height: 41px; background: #f1f5f8; border-radius: 10px; color: #4f6883; }
.file .glyph svg { width: 21px; height: 21px; }
.file b,.file small { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.file small { margin-top: 3px; }
.file>div { min-width: 0; }
.file button { font-size: 12px; color: #516679; }
.file button svg { width: 14px; }
.ok { color: var(--green); }
.ok svg { width: 14px; }
.data { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.plus { color: #08786c; }
.edit { color: #566fa1; }
.minus { color: #b3533d; }
.tip {
  margin-top: 16px;
  padding: 11px 13px;
  border-radius: 10px;
  background: #fff7ec;
  color: #925d27;
  align-items: flex-start;
  font-size: 12px;
  line-height: 20px;
}
.tip svg { margin-top: 2px; }
.tip button {
  font-size: 12px;
  min-height: 21px;
  padding: 0 4px;
  color: #90531a;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.tip button:hover { background: #fcedda; }
.note { padding-top: 13px; line-height: 1.7; }
.bar { margin-top: 9px; padding: 13px 24px; min-height: 63px; border-top: 1px solid var(--line); flex: none; }
.bar button,.primary,.border { font-size: 12px; border-radius: 18px; min-height: 34px; padding: 0 16px; }
.bar .link,.link { color: #506479; padding: 0 6px; font-size: 12px; }
.bar .link:hover,.link:hover { color: #106f62; }
.link svg,.bar svg { width: 15px; }
.primary { background: #54d9b5; color: #133c32; font-weight: 550; }
.primary:hover { background: #44ceaa; color: #113c35; }
.border { border: 1px solid #dce4e9; }
.bar .danger { background: #b84836; color: white; }
.bar .danger:hover { background: #a63d2d; }
nav button { min-height: 28px; border-radius: 16px; font-size: 12px; padding: 0 12px; color: #56687c; gap: 5px; }
nav .active { background: #2d2e34; color: white; }
nav .active:hover { background: #393c42; color: white; }
nav { gap: 2px; }
nav small { font-size: 11px; color: inherit; opacity: .8; }
.tools { margin: 14px 0; gap: 4px; }
.search {
  height: 32px;
  width: 180px;
  border-radius: 16px;
  padding: 0 11px;
  border: 1px solid #dae3e8;
  color: #718395;
  font-size: 12px;
}
.search:focus-within { border-color: #96abae; }
.search svg { width: 14px; }
.search input { width: 100%; height: 100%; color: #253343; }
::placeholder { color: #8996a4; }
.records { height: min(328px,43dvh); overflow: auto; scrollbar-width: thin; }
.record {
  display: grid;
  grid-template-columns: 84px minmax(0,1fr) 18px minmax(0,1fr);
  gap: 10px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--line);
  min-height: 54px;
  overflow-wrap: anywhere;
}
.record:last-child { border: 0; }
.record.head {
  position: sticky;
  top: 0;
  min-height: 35px;
  background: #f6f8fa;
  font-size: 12px;
  color: var(--muted);
  z-index: 1;
}
.record:not(.head):hover { background: #f9fbfc; }
.record svg { width: 13px; color: #92a1b0; }
.record small { display: block; font-size: 11px; }
.record b { font-size: 12px; font-weight: 500; }
.empty,.finish { text-align: center; padding: 35px 5px; color: #627487; }
.finish h2 { color: #263240; font-size: 17px; margin: 10px 0 6px; }
.finish .glyph { margin: auto; width: 45px; height: 45px; border-radius: 50%; }
.finish .glyph svg { width: 23px; height: 23px; }
.finish p { margin: 6px 0 16px; }
.finish button { margin: auto; }
.confirm { font-size: 13px; gap: 9px; cursor: pointer; margin: 17px 0 3px; }
.confirm input { margin: 0; accent-color: #09806c; width: 16px; height: 16px; flex: none; }
.confirm input:focus-visible { outline: 2px solid #81c6b1; }
.review .row { padding: 12px 0; border-bottom: 1px solid var(--line); }
.review .row b { font-weight: 500; overflow-wrap: anywhere; }
.review .row small { min-width: 95px; }
.review .row .minus { margin-left: auto; }
.review h2 { margin-bottom: 8px; }
.tip .row { flex-wrap: wrap; gap: 5px; }
@keyframes enter {
  from { opacity: .35; transform: translateY(6px) scale(.994); }
}
@keyframes slide {
  from { opacity: .5; transform: translateY(5px); }
}
@media (max-width:700px) {
  section { width: 100vw; max-height: 100dvh; height: 100dvh; border-radius: 0; }
  header { padding: 0 12px 0 15px; min-height: 57px; gap: 7px; }
  h1 { font-size: 16px; }
  article { padding: 16px 14px 10px; flex: 1; }
  .bar { margin: 0; padding: 9px 13px; min-height: 58px; gap: 6px; }
  .bar button { padding: 0 12px; }
  .bar .link { padding: 0 4px; }
  .file { gap: 8px; flex-wrap: wrap; }
  .file>div { flex: 1; }
  .file b { font-size: 12px; }
  .file small { font-size: 11px; }
  .file .glyph { width: 31px; height: 34px; }
  .file button { padding: 0 4px; }
  .tip { font-size: 12px; }
  .tools { flex-wrap: wrap; }
  .search { width: 100%; margin-top: 5px; }
  nav { width: 100%; justify-content: space-between; }
  nav button { padding: 0 7px; }
  .record { grid-template-columns: 52px minmax(0,1fr) 13px minmax(0,1fr); padding: 9px; gap: 6px; font-size: 12px; }
  .records { height: auto; max-height: 60dvh; }
  .bar small { font-size: 11px; }
  .review .row small { min-width: 68px; }
  .review .row { flex-wrap: wrap; }
}
@media (prefers-reduced-motion:reduce) {
  * { animation: none !important; transition: none !important; }
}
header .glyph { background: #e5f7f0; }
section { width: min(740px,calc(100vw - 32px)); }
.switch { padding: 20px 24px 8px; }
.switch .file { margin-bottom: 0; padding-bottom: 18px; }

.statrow {
  display: grid;
  grid-template-columns: repeat(4,1fr);
  padding: 12px 0;
  border-block: 1px solid var(--line);
  margin: 3px 0 15px;
}
.statrow>div { padding: 0 16px; border-right: 1px solid var(--line); }
.statrow>div:first-child { padding-left: 4px; }
.statrow>div:last-child { border: none; }
.statrow b { display: block; font-size: 20px; line-height: 1.4; font-variant-numeric: tabular-nums; }
.statrow small { display: block; margin-bottom: 3px; }
.line {
  display: flex;
  align-items: center;
  gap: 13px;
  min-height: 64px;
  border-bottom: 1px solid var(--line);
  padding: 9px 3px;
}
.line:last-child { border: none; }
.line .glyph { background: #f4f7fa; color: #647589; border-radius: 9px; }
.line small { display: block; margin-top: 3px; }
.line .ok { margin-left: auto; }
.muted { color: var(--muted); }
.quiet {
  background: #f5f7f9;
  padding: 10px 13px;
  border-radius: 9px;
  font-size: 12px;
  color: #526377;
  margin-top: 15px;
}
.warn { background: #fff6ec; color: #9e5429; }
.code {
  margin: 10px 0 0;
  border-radius: 10px;
  white-space: pre;
  overflow: auto;
  max-height: 43dvh;
  background: #f6f8fa;
  padding: 14px;
  font: 12px/1.75 ui-monospace,monospace;
}
.mini { padding: 3px; background: #f2f5f7; border-radius: 17px; }
.mini button { padding: 0 13px; }
.mini button.active { color: #243342; background: white; box-shadow: 0 1px 4px #14243919; }
.file small { font-variant-numeric: tabular-nums; }
.drop {
  padding: 16px;
  border: 1px dashed #b8cbd1;
  border-radius: 11px;
  background: #fbfcfd;
  text-align: center;
  margin: 12px 6px;
}
.drop button { margin: auto; }
.drop.over { border-color: #0e9a7d; background: #eef9f5; }
.records { height: auto; max-height: min(32dvh,260px); scrollbar-width: thin; }
.record { min-height: 50px; grid-template-columns: 67px minmax(0,1fr) 16px minmax(0,1fr); padding: 7px 13px; }
.record small { font-variant-numeric: tabular-nums; }
.record .desc { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.finish small { display: block; }
.tools nav button { padding-inline: 10px; }
.tools { margin: 0 0 10px; }
.switch .tip { margin-top: 12px; }
.restoreType { border-top: 1px solid var(--line); padding: 14px 0; gap: 6px; }
.restoreType small { margin-left: auto; }
.file .glyph { flex: none; }
.notice { margin: 10px 0 0; color: #a05325; font-size: 12px; }
@media (max-width:700px) {
  section { width: 100vw; max-height: 100dvh; }
  .switch { padding: 15px 14px; }
  .file { flex-wrap: nowrap; }
  .file>div { min-width: 0; }
  .file .glyph { width: 32px; height: 32px; }
  .file small { white-space: normal; }
  .statrow>div { padding-inline: 8px; }
  .statrow b { font-size: 18px; }
  .restoreType { flex-wrap: wrap; }
  .restoreType small { width: 100%; margin-left: 0; }
  .mobilehide { display: none; }
  .tools nav button { font-size: 11px; padding: 0 6px; }
  .records { max-height: 45dvh; }
  .record { grid-template-columns: 43px minmax(0,1fr) 13px minmax(0,1fr); padding: 7px; gap: 4px; }
  .bar { gap: 5px; }
  .bar .link { font-size: 11px; }
  .bar button { padding: 0 11px; }
  .line { gap: 9px; }
  .switch .tip { margin-bottom: 7px; }
}
@media (max-width:700px) {
  .file>i { display: none; }
  .file b { overflow-wrap: anywhere; white-space: normal; }
  .restoreType .mini { width: auto; margin-left: auto; gap: 2px; }
  .restoreType small { margin-top: 4px; }
  .tools nav { gap: 0; }
  .tools nav button { padding-inline: 5px; }
}
.case-backup {
  max-width: 100vw;
  max-height: 100dvh;
  margin: auto;
  background: transparent;
  padding: 0;
  border: 0;
  overflow: visible;
}
.case-backup::backdrop { background: #14263a33; backdrop-filter: blur(2px); }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
.drop { padding: 32px 15px; margin: 0 0 12px; }
.drop .glyph { margin: 0 auto 12px; width: 40px; height: 40px; }
.drop p { font-size: 12px; color: var(--muted); margin: 6px 0 15px; }
.drop .border { background: white; }
.drop .border:hover { background: #eef5f4; }
.add { color: var(--green); }
.update { color: #566fa1; }
.remove { color: #b3533d; }
.keep, .same { color: var(--muted); }
.review h2,.note { overflow-wrap: anywhere; }
.more { margin: 8px auto; font-size: 12px; color: var(--green); }
.notice { padding: 0 24px; }
button:disabled { opacity: .48; pointer-events: none; }
</style>
