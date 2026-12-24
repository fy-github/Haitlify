<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Braces, ChevronDown, Copy, Eye, EyeOff, Globe, LockKeyhole, Maximize2, Minimize2, Search, ShieldCheck, Terminal, WrapText, X } from '@lucide/vue'
import type { CurlPreviewDrawerModel } from '../../ui/curlPreviewModel'
import { commandTokens, maskedPreview, queryPairs } from '../../domain/curlPreview'

const props = defineProps<{ model: CurlPreviewDrawerModel }>()
const tabs = ['cURL', '请求头', '查询参数', '请求体'] as const
type Tab = typeof tabs[number]
type Action = 'reveal' | 'command' | 'url' | 'body' | 'pairs' | 'value'
const dialog = ref<HTMLDialogElement>()
const panel = ref<HTMLElement>()
const popup = ref<HTMLDialogElement>()
const menuButton = ref<HTMLButtonElement>()
const menu = ref(false)
const active = ref<Tab>('cURL')
const revealed = ref(false)
const query = ref('')
const wrapped = ref(true)
const pretty = ref(true)
const folded = ref(false)
const wide = ref(false)
const width = ref(0)
const measuredWidth = ref(0)
const notice = ref('')
const action = ref<Action>()
const selectedPair = ref(0)
const manual = ref('')
const fallback = ref<HTMLTextAreaElement>()
const context = computed(() => props.model.curlContext)
const original = computed(() => props.model.executableRequest)
const safe = computed(() => original.value && maskedPreview(original.value, context.value))
const request = computed(() => revealed.value ? original.value : safe.value?.request)
const headers = computed(() => Object.entries(request.value?.headers ?? {}))
const params = computed(() => queryPairs(request.value?.url || ''))
const pairs = computed(() => active.value === '请求头' ? headers.value : params.value)
const filtered = computed(() => pairs.value.map(([name, value], index) => ({ name, value, index }))
  .filter(item => item.name.toLowerCase().includes(query.value.trim().toLowerCase())))
const code = computed(() => active.value === 'cURL'
  ? (revealed.value ? props.model.curlText : safe.value?.command)
  : JSON.stringify(request.value?.body, null, pretty.value ? 2 : 0))
const lines = computed(() => (code.value || '').split('\n').map(line =>
  active.value === 'cURL' ? commandTokens(line) : [{ text: line, tone: '' }]))
const sensitive = computed(() => !!original.value && JSON.stringify(original.value) !== JSON.stringify(safe.value?.request))
const source = computed(() => [context.value?.project, context.value?.module].filter(Boolean).join(' / '))
const host = computed(() => request.value?.url.match(/^https?:\/\/[^/?#]+/i)?.[0] || '')
let timer: ReturnType<typeof setTimeout> | undefined
let generation = 0
let drag: { x: number; width: number } | undefined

function clearPrompt() {
  popup.value?.close?.()
  action.value = undefined
  manual.value = ''
}
function mask() {
  generation++
  revealed.value = false
  menu.value = false
  clearPrompt()
  clearTimeout(timer)
  notice.value = ''
}
function close() {
  mask()
  props.model.curlVisible = false
}
function visibility() {
  if (document.hidden) mask()
}
function escape() {
  if (popup.value?.open) clearPrompt()
  else if (menu.value) {
    menu.value = false
    menuButton.value?.focus()
  } else close()
}
function selectTab(tab: Tab) {
  active.value = tab
  query.value = ''
  menu.value = false
}
function tabKey(delta: number) {
  const index = (tabs.indexOf(active.value) + delta + tabs.length) % tabs.length
  selectTab(tabs[index])
  panel.value?.querySelectorAll<HTMLButtonElement>('nav button')[index]?.focus()
}
function menuKey(delta: number) {
  const choices = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>('.menu button') ?? [])
  const index = choices.findIndex(button => document.activeElement === button)
  choices[(index + delta + choices.length) % choices.length]?.focus()
}
async function toggleMenu() {
  menu.value = !menu.value
  await nextTick()
  if (menu.value) panel.value?.querySelector<HTMLButtonElement>('.menu button')?.focus()
}
function outside(event: Event) {
  if (!(event.target as Element).closest('.menu,.split')) menu.value = false
}
async function copy(text: string, label: string) {
  const current = ++generation
  clearTimeout(timer)
  notice.value = ''
  try {
    await props.model.copyCurl(text)
    if (current !== generation) return
    notice.value = '已复制' + label
    timer = setTimeout(() => { notice.value = '' }, 2000)
  } catch {
    if (current !== generation) return
    manual.value = text
    await nextTick()
    if (!manual.value || current !== generation) return
    popup.value?.showModal?.()
    fallback.value?.select()
  }
}
function copySafe() {
  menu.value = false
  if (safe.value) void copy(safe.value.command, '脱敏 cURL')
}
function perform(kind: Action) {
  clearPrompt()
  if (kind === 'reveal') revealed.value = true
  if (kind === 'command') void copy(props.model.curlText, '完整 cURL')
  if (kind === 'url') void copy(request.value?.url || '', ' URL')
  if (kind === 'body') void copy(code.value || '', '请求体')
  if (kind === 'pairs') {
    const text = active.value === '请求头'
      ? JSON.stringify(Object.fromEntries(pairs.value), null, 2)
      : new URLSearchParams(pairs.value).toString()
    void copy(text, active.value)
  }
  if (kind === 'value') {
    const [name, value] = pairs.value[selectedPair.value]
    void copy(value, ' ' + name)
  }
}
function ask(kind: Action, index = 0) {
  menu.value = false
  selectedPair.value = index
  if (kind === 'reveal' && revealed.value) return mask()
  const hidden = safe.value?.request
  const safePairs = active.value === '请求头' ? Object.entries(hidden?.headers || {}) : queryPairs(hidden?.url || '')
  const exposed = kind === 'url' ? request.value?.url !== hidden?.url :
    kind === 'body' ? JSON.stringify(request.value?.body) !== JSON.stringify(hidden?.body) :
    kind === 'value' ? pairs.value[index]?.[1] !== safePairs[index]?.[1] :
    JSON.stringify(pairs.value) !== JSON.stringify(safePairs)
  if (kind === 'reveal' || kind === 'command' || exposed) {
    generation++
    action.value = kind
    void nextTick(() => {
      if (!action.value) return
      popup.value?.showModal?.()
      popup.value?.querySelector<HTMLButtonElement>('.border')?.focus()
    })
  } else perform(kind)
}
function resize(value: number) {
  wide.value = false
  width.value = Math.min(Math.round(window.innerWidth * .9), Math.max(400, Math.round(value)))
}
function start(event: PointerEvent) {
  if (event.button !== 0 || !panel.value) return
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture(event.pointerId)
  drag = { x: event.clientX, width: panel.value.offsetWidth }
}
function resetWidth() {
  width.value = 0
  wide.value = false
}
watch([() => props.model.curlVisible, original], async ([open], _, cleanup) => {
  mask()
  if (!open) return
  selectTab('cURL')
  folded.value = false
  pretty.value = wrapped.value = true
  wide.value = false
  let disposed = false
  let observer: ResizeObserver | undefined
  const canvas = document.querySelector('.studio-app-shell__canvas')
  const align = () => {
    if (panel.value) measuredWidth.value = panel.value.offsetWidth
    if (!canvas || !dialog.value) return
    const rect = canvas.getBoundingClientRect()
    dialog.value.style.top = rect.top + 'px'
    dialog.value.style.height = rect.height + 'px'
  }
  cleanup(() => {
    disposed = true
    drag = undefined
    mask()
    observer?.disconnect()
    document.removeEventListener('visibilitychange', visibility)
    window.removeEventListener('resize', align)
  })
  await nextTick()
  if (disposed || !dialog.value) return
  align()
  if (typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(align)
    if (canvas) observer.observe(canvas)
    if (panel.value) observer.observe(panel.value)
  }
  window.addEventListener('resize', align)
  document.addEventListener('visibilitychange', visibility)
  if (!dialog.value.open) dialog.value.showModal?.()
  align()
  panel.value?.focus({ preventScroll: true })
}, { immediate: true })
</script>

<template>
  <Teleport to="body">
    <dialog v-if="model.curlVisible" ref="dialog" class="curl-preview-drawer" aria-label="请求预览"
      @cancel.prevent="escape" @keydown.esc.prevent.stop="escape" @click.self="close" @pointerdown="outside" @focusin="outside">
      <section ref="panel" :class="{ wide }" :style="{ '--width': width ? width + 'px' : undefined }" tabindex="-1">
        <div class="grip" tabindex="0" role="separator" aria-label="调整请求预览宽度" aria-orientation="vertical"
          :aria-valuenow="measuredWidth" :aria-valuetext="measuredWidth + ' 像素'" title="拖动或按左右键调整宽度，双击还原"
          @pointerdown.prevent="start" @pointermove="drag && resize(drag.width + drag.x - $event.clientX)"
          @lostpointercapture="drag = undefined" @dblclick="resetWidth" @keydown.enter.prevent="resetWidth"
          @keydown.left.prevent="resize((panel?.offsetWidth || 0) + 16)" @keydown.right.prevent="resize((panel?.offsetWidth || 0) - 16)" />
        <header>
          <div class="glyph"><Terminal /></div><h1>请求预览</h1><small v-if="context">{{ context.caseId }}</small><i />
          <button class="icon expand" :aria-label="wide ? '恢复宽度' : '展开'" :title="wide ? '恢复宽度' : '展开'" @click="wide = !wide">
            <Minimize2 v-if="wide" /><Maximize2 v-else />
          </button>
          <button class="icon" aria-label="关闭请求预览" @click="close"><X /></button>
        </header>
        <article v-if="request">
          <h2 v-if="context">{{ context.title }}</h2>
          <div v-if="context" class="source">{{ source }}<span v-if="source">·</span><Globe />{{ context.environment }}</div>
          <div class="endpoint">
            <b class="verb" :class="{ get: request.method === 'GET' }">{{ request.method }}</b>
            <div class="url"><span class="host">{{ host }}</span><wbr />{{ request.url.slice(host.length) }}</div>
            <button class="icon" aria-label="复制 URL" title="复制 URL" @click="ask('url')"><Copy /></button>
          </div>
          <nav class="tabs" aria-label="请求内容" @keydown.left.prevent="tabKey(-1)" @keydown.right.prevent="tabKey(1)">
            <button v-for="tab in tabs" :key="tab" :class="{ active: active === tab }" :aria-pressed="active === tab" @click="selectTab(tab)">
              {{ tab }}<small v-if="tab === '请求头'">{{ headers.length }}</small><small v-else-if="tab === '查询参数'">{{ params.length }}</small>
            </button>
          </nav>
          <div v-if="active === '请求头' || active === '查询参数'" :key="active" class="enter-content">
            <div class="row tools">
              <label class="find"><Search /><input v-model="query" type="search" placeholder="搜索名称" aria-label="搜索名称" @keydown.esc.prevent.stop="query ? query = '' : escape()" /></label>
              <i /><button class="quiet" :disabled="!pairs.length" @click="ask('pairs')"><Copy />复制全部</button>
            </div>
            <div class="pairs">
              <div class="pair head"><span>名称</span><span>值</span></div>
              <div v-for="entry in filtered" :key="entry.index" class="pair">
                <code>{{ entry.name }}</code><code :class="{ secret: entry.value.includes('[REDACTED]') || entry.value.includes('<TOKEN>') }">{{ entry.value }}</code>
                <button class="icon" :title="'复制 ' + entry.name" :aria-label="'复制 ' + entry.name" @click="ask('value', entry.index)"><Copy /></button>
              </div>
              <div v-if="!filtered.length" class="empty">{{ query ? '没有匹配的参数' : '该请求没有' + active }}</div>
            </div>
          </div>
          <div v-else-if="code !== undefined" :key="active" class="code enter-content">
            <div class="toolbar">
              <small>{{ active === 'cURL' ? 'Shell' : 'JSON' }}</small><i />
              <button v-if="active === '请求体'" @click="pretty = !pretty"><Braces />{{ pretty ? '单行' : '格式化' }}</button>
              <button :class="{ on: wrapped }" :aria-pressed="wrapped" @click="wrapped = !wrapped"><WrapText />自动换行</button>
              <template v-if="active === '请求体'"><span class="rule" /><button @click="ask('body')"><Copy />复制</button></template>
            </div>
            <div class="lines" :class="{ wrap: wrapped }">
              <div v-for="(line, index) in lines" :key="index" class="line" :data-n="index + 1">
                <code><span v-for="(token, i) in line" :key="i" :class="token.tone">{{ token.text }}</span></code>
              </div>
            </div>
          </div>
          <div v-else class="empty"><Braces />该请求没有请求体。</div>
          <div class="checks">
            <button :class="{ folded }" :aria-expanded="!folded" @click="folded = !folded"><h3>预期结果</h3><i /><small>HTTP {{ request.expectedStatus }}</small><ChevronDown /></button>
          </div>
          <template v-if="!folded">
            <div class="fact"><small>响应状态码</small><code>{{ request.expectedStatus }}</code></div>
            <div v-for="(rule, index) in request.assertions" :key="index" class="fact"><small>断言规则</small><span>{{ rule }}</span></div>
          </template>
        </article>
        <article v-else class="empty">暂无可执行请求。</article>
        <div class="bar">
          <button v-if="sensitive" class="privacy" :class="{ visible: revealed }" @click="ask('reveal')">
            <EyeOff v-if="revealed" /><Eye v-else />{{ revealed ? '隐藏认证值' : '显示认证值' }}
          </button>
          <i /><button class="border" @click="close">关闭</button>
          <div class="split">
            <button class="primary" :disabled="!safe || !model.curlText" @click="copySafe"><Copy />复制脱敏 cURL</button>
            <button ref="menuButton" class="primary" :disabled="!request" aria-label="更多复制方式" :aria-expanded="menu" @click="toggleMenu"><ChevronDown /></button>
          </div>
          <div v-if="menu" class="menu" @keydown.down.prevent="menuKey(1)" @keydown.up.prevent="menuKey(-1)">
            <button @click="copySafe"><ShieldCheck />复制脱敏 cURL</button>
            <button :disabled="!model.curlText" @click="ask('command')"><LockKeyhole />复制完整 cURL</button>
            <button @click="ask('url')"><Globe />复制 URL</button>
          </div>
        </div>
        <div v-if="notice" class="notice" role="status">{{ notice }}</div>
      </section>
      <dialog ref="popup" class="confirm" aria-labelledby="curl-confirm-heading" @cancel.prevent="clearPrompt">
        <h2 id="curl-confirm-heading">{{ manual ? '请手动复制' : action === 'reveal' ? '显示认证值？' : '复制完整内容？' }}</h2>
        <template v-if="manual">
          <p>浏览器未允许写入剪贴板，请选择下方内容复制。</p>
          <textarea ref="fallback" :value="manual" class="fallback" readonly aria-label="待复制内容" />
        </template>
        <p v-else>{{ action === 'reveal' ? '认证信息将在当前抽屉显示，关闭或切换页面后自动隐藏。' : '原始内容可能包含认证信息，请仅粘贴至可信位置。' }}</p>
        <div class="row actions">
          <button v-if="action" class="border" @click="clearPrompt">取消</button>
          <button class="primary" @click="action ? perform(action) : clearPrompt()">{{ manual ? '完成' : action === 'reveal' ? '显示' : '确认复制' }}</button>
        </div>
      </dialog>
    </dialog>
  </Teleport>
</template>
<style scoped>
* { box-sizing: border-box; }
.curl-preview-drawer {
  color: #252e39;
  font: 13px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
  --line: #e6ebef;
  --muted: #6b7a8c;
  --green: #08776d;
  --code: ui-monospace,SFMono-Regular,Consolas,monospace;
  -webkit-font-smoothing: antialiased;
}
button,input { color: inherit; background: transparent; font: inherit; border: 0; outline: 0; min-width: 0; }
button,header,nav,.row,.glyph,.bar,.endpoint,.find,.line,.pair,.checks,.source,.toolbar { display: flex; align-items: center; gap: 7px; }
button {
  justify-content: center;
  cursor: pointer;
  border-radius: 8px;
  min-height: 32px;
  padding: 0 10px;
  white-space: nowrap;
  transition: color .14s,background .14s,transform .12s;
}
button:hover { background: #eff4f4; color: var(--green); }
button:active { transform: scale(.96); }
button:focus-visible,.grip:focus-visible { outline: 2px solid #7bb6ac; outline-offset: -2px; }
i { flex: 1; }
svg { flex: none; }
small,time { font-size: 12px; color: var(--muted); }
h1,h2,h3,p { margin: 0; }
h1 { font-size: 16px; }
h2 { font-size: 18px; letter-spacing: -.3px; }
h3 { font-size: 13px; }
h1,h2,h3,b,strong { font-weight: 600; }
section {
  width: var(--width,clamp(620px,48vw,780px));
  max-width: 100%;
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: white;
  border: 1px solid #dfe5ea;
  border-width: 1px 0 0 1px;
  box-shadow: -12px 0 34px #1a2c420e;
  container: panel / inline-size;
}
section { animation: enter .22s ease-out; }
section.wide { width: min(1000px,90vw); }
.grip { position: absolute; inset: 0 auto 0 0; width: 10px; cursor: col-resize; touch-action: none; z-index: 3; }
.grip:after {
  content: '';
  position: absolute;
  top: calc(50% - 18px);
  left: 2px;
  width: 3px;
  height: 36px;
  background: #cbd7dc;
  border-radius: 4px;
}
.grip:hover:after,.grip:focus-visible:after { background: #4bbfa4; }
.grip:hover { border-left: 2px solid #98c8bd; }
header { min-height: 64px; flex: none; padding: 0 17px 0 24px; gap: 8px; border-bottom: 1px solid var(--line); }
.glyph {
  width: 30px;
  height: 30px;
  justify-content: center;
  background: #e4f6f0;
  color: var(--green);
  border-radius: 10px;
}
.glyph svg { width: 18px; height: 18px; }
.icon { padding: 0; width: 31px; min-width: 30px; color: #607285; }
header small { border-left: 1px solid #dbe2e7; margin-left: 4px; padding-left: 11px; }
header .icon { margin-left: -4px; }
article {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
  overscroll-behavior: contain;
  padding: 22px 26px 26px;
}
.source { margin: 6px 0 17px; gap: 9px; font-size: 12px; color: var(--muted); }
.source span { color: #c5cfd7; }
.source svg { width: 14px; }
.endpoint { padding: 9px 8px 9px 12px; gap: 12px; border: 1px solid #dce4ea; border-radius: 10px; min-height: 51px; }
.verb {
  font-size: 12px;
  color: #a05c12;
  background: #fff4e4;
  border-radius: 6px;
  padding: 3px 8px;
  line-height: 19px;
}
.get { background: #e6f6ef; color: #116b57; }
.url {
  word-break: normal;
  font: 12px/1.75 var(--code);
  overflow-wrap: anywhere;
  flex: 1;
  min-width: 0;
  color: #334152;
}
.host { color: #73849a; }
.tabs { gap: 4px; margin: 20px 0 13px; overflow-x: auto; scrollbar-width: none; }
.tabs button { min-height: 29px; border-radius: 16px; font-size: 12px; padding: 0 13px; color: #536477; gap: 5px; }
.tabs .active { background: #2d2e34; color: white; }
.tabs small { color: inherit; font-size: 11px; opacity: .85; }
.toolbar { min-height: 40px; gap: 3px; padding: 0 9px 0 14px; border-bottom: 1px solid #e5ebef; }
.toolbar button { font-size: 12px; min-height: 27px; color: #63768a; padding: 0 8px; }
.toolbar button:hover,.toolbar .on { background: #edf3f3; color: #166e66; }
.toolbar svg { width: 14px; }
.toolbar .rule { height: 14px; border-left: 1px solid #d9e2e7; margin: 0 3px; }
.code { background: #f8fafc; border: 1px solid #e5ebef; border-radius: 12px; overflow: hidden; }
.lines { padding: 14px 15px 15px; overflow: auto; max-height: 44dvh; scrollbar-width: thin; tab-size: 2; }
.line {
  align-items: baseline;
  font: 12.5px/2 var(--code);
  gap: 14px;
  white-space: pre;
  color: #334359;
  min-width: max-content;
}
.line code { font: inherit; }
.wrap .line code { word-break: normal; }
.wrap .str { overflow-wrap: anywhere; }
.line:before {
  content: attr(data-n);
  font-size: 11px;
  color: #94a3b3;
  width: 15px;
  text-align: right;
  flex: none;
  user-select: none;
}
.wrap .line { white-space: pre-wrap; min-width: 0; overflow-wrap: anywhere; }
.wrap .line code { min-width: 0; }
.cmd { color: #8752a3; font-weight: 550; }
.flag { color: #3767a2; }
.str { color: #146b5e; }
.secret { color: #96651c; }
.slash { color: #8797aa; }
.checks { margin-top: 22px; padding: 0 0 11px; border-bottom: 1px solid var(--line); }
.checks button { justify-content: start; padding: 0 4px; gap: 8px; width: 100%; min-height: 28px; }
.checks button:hover { background: none; }
.checks small { font-weight: 400; }
.checks svg { color: #748697; width: 15px; }
.folded svg { transform: rotate(-90deg); }
.fact {
  display: grid;
  grid-template-columns: 122px 1fr;
  align-items: baseline;
  padding: 12px 4px;
  border-bottom: 1px solid #edf1f4;
  color: #405164;
  gap: 9px;
}
.fact span { overflow-wrap: anywhere; }
.fact code { font: 12px var(--code); }
.fact:last-child { border: 0; }
.find { border: 1px solid #dbe2e9; border-radius: 17px; height: 33px; width: 220px; padding: 0 10px; color: #718195; }
.find input { width: 100%; font-size: 12px; color: #283746; }
.find:focus-within { border-color: #97acae; }
::placeholder { color: #93a0ae; }
.find svg { width: 14px; }
.pairs { margin-top: 12px; border: 1px solid var(--line); border-radius: 11px; overflow: hidden; }
.pair {
  min-height: 47px;
  padding: 6px 10px 6px 14px;
  border-bottom: 1px solid #e9edf1;
  display: grid;
  grid-template-columns: minmax(115px,1fr) minmax(0,1.45fr) 30px;
  gap: 10px;
}
.pair.head { background: #f6f8fa; min-height: 34px; color: #637589; font-size: 12px; }
.pair:last-child { border: 0; }
.pair:not(.head):hover { background: #fafbfc; }
.pair code { font: 12px/1.6 var(--code); overflow-wrap: anywhere; }
.pair .icon { opacity: 0; }
.pair:hover .icon,.pair:focus-within .icon { opacity: 1; }
.tools .quiet { font-size: 12px; color: #597084; }
.quiet svg { width: 14px; }
.empty {
  text-align: center;
  padding: 42px 12px;
  color: #748497;
  font-size: 13px;
  border: 1px solid var(--line);
  border-radius: 12px;
}
.empty svg { display: block; margin: 0 auto 11px; width: 24px; height: 24px; color: #8196a7; }
.bar {
  border-top: 1px solid var(--line);
  padding: 13px 24px;
  min-height: 64px;
  flex: none;
  gap: 8px;
  position: relative;
}
.privacy { font-size: 12px; color: #526977; padding: 0 7px; }
.privacy svg { color: var(--green); width: 15px; }
.privacy.visible,.privacy.visible svg { color: #a15b19; }
.border { border: 1px solid #dce4ea; }
.bar>.border,.actions button { border-radius: 18px; padding-inline: 16px; font-size: 12px; min-height: 34px; }
.primary { background: #54d9b5; color: #103e35; font-weight: 550; }
.primary:hover { background: #43cdaa; color: #103e35; }
.split { display: flex; border-radius: 17px; overflow: hidden; }
.split button { border-radius: 0; font-size: 12px; min-height: 34px; gap: 6px; padding-inline: 15px; }
.split button+button { padding: 0 9px 0 7px; position: relative; }
.split button+button:before { content: ''; height: 15px; border-left: 1px solid #196e5b40; position: absolute; left: 0; }
.split svg { width: 15px; }
.split button[aria-expanded=true] svg { transform: rotate(180deg); }
.menu {
  position: absolute;
  bottom: 56px;
  right: 23px;
  width: 222px;
  background: #fff;
  border: 1px solid #dfe6ea;
  box-shadow: 0 10px 30px #152b4019;
  padding: 6px;
  border-radius: 13px;
  z-index: 4;
  animation: fade .14s ease-out;
}
.menu button { width: 100%; height: 38px; justify-content: start; font-size: 13px; }
.menu svg { color: #657889; }
.menu button:first-child svg { color: var(--green); }
.notice {
  position: absolute;
  bottom: 68px;
  left: 50%;
  transform: translateX(-50%);
  background: #2d3138;
  color: white;
  border-radius: 10px;
  font-size: 12px;
  padding: 8px 14px;
  box-shadow: 0 6px 14px #19283419;
  white-space: nowrap;
}
.enter-content { animation: fade .14s ease-out; }
.confirm {
  width: min(415px,94vw);
  padding: 22px;
  border-radius: 16px;
  border: 1px solid #e5eaee;
  background: #fff;
  color: inherit;
  box-shadow: 0 18px 58px #13273a24;
}
.confirm[open] { animation: fade .18s ease-out; }
.confirm::backdrop { background: #17263b40; }
.confirm h2 { font-size: 16px; }
.confirm p { margin: 12px 0 18px; color: #5d6c7b; }
.confirm .actions { justify-content: end; }
.fallback { width: 100%; height: 130px; border: 1px solid #dbe3e8; border-radius: 9px; padding: 10px; resize: none; }
@keyframes enter {
  from { opacity: .45; transform: translateX(62px); }
}
@keyframes fade {
  from { opacity: .4; transform: translateY(4px); }
}
@container panel (max-width:550px) {
  header { min-height: 56px; padding-inline: 14px; gap: 6px; }
  article { padding: 17px 16px; }
  .bar { padding: 10px 13px; min-height: 57px; gap: 5px; }
  .bar>.border { display: none; }
  .tabs { gap: 1px; }
  .tabs button { padding-inline: 10px; }
  .source { font-size: 11px; gap: 6px; }
  .line { font-size: 12px; gap: 8px; }
  .lines { padding: 11px 9px; }
  .toolbar { padding-inline: 9px; }
  .toolbar button { padding: 0 6px; }
  .fact { grid-template-columns: 90px 1fr; }
  .privacy { padding-inline: 3px; }
  .menu { right: 14px; }
  .pair .icon { opacity: 1; }
  .endpoint { gap: 7px; padding: 8px; }
  .url { font-size: 11px; }
  .host { display: block; }
  .verb { font-size: 11px; padding-inline: 6px; }
  .pair { padding-inline: 9px; gap: 6px; grid-template-columns: minmax(105px,1fr) minmax(0,1.2fr) 27px; }
  .find { width: min(180px,55%); }
}
@media (max-width:720px) {
  section,section.wide { width: 100vw; }
  .grip,.expand { display: none; }
}
@media (prefers-reduced-motion:reduce) {
  * { transition: none !important; animation: none !important; }
}
.curl-preview-drawer {
  position: fixed;
  inset: 0 0 auto auto;
  width: fit-content;
  max-width: 100vw;
  height: 100dvh;
  max-height: none;
  background: white;
  border: none;
  padding: 0;
  margin: 0;
  overflow: visible;
}
.curl-preview-drawer::backdrop { background: #18283823; backdrop-filter: blur(1.6px); }
section { max-width: 100vw; outline: 0; }
h2, .source, header small { overflow-wrap: anywhere; }
header small { max-width: 35%; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
svg { width: 16px; height: 16px; stroke-width: 1.7; }
@media (hover: none) { .pair .icon { opacity: 1; } }
</style>
