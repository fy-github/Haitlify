<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowLeft, Braces, Check, ChevronDown, Monitor, Search, Server } from '@lucide/vue'
import type { EnvironmentKind } from '../../ui/appPorts'

const props = defineProps<{
  kind: EnvironmentKind
  environments: readonly { id: string; name: string; baseUrl?: string }[]
  activeEnvironmentId?: string
}>()
const emit = defineEmits<{
  'update:kind': [EnvironmentKind, string?]
  select: [string]
  back: [EnvironmentKind]
}>()
const modes = {
  api: { title: 'API 测试', icon: Braces, preparation: 'API' },
  web: { title: 'Web 测试', icon: Monitor, preparation: 'Web' }
} satisfies Record<EnvironmentKind, { title: string; icon: typeof Braces; preparation: string }>
const current = computed(() => modes[props.kind])
const open = ref(false)
const lastSelection: Partial<Record<EnvironmentKind, string>> = {}
const query = ref('')
const search = ref('')
const picker = ref<HTMLElement>()
const trigger = ref<HTMLButtonElement>()
const filter = ref<HTMLInputElement>()
const choices = computed(() => (Object.keys(modes) as EnvironmentKind[]).filter(key =>
  modes[key].title.toLowerCase().includes(query.value.trim().toLowerCase())))
const filteredEnvironments = computed(() => {
  const term = search.value.trim().toLowerCase()
  return props.environments.filter(item =>
    item.name.toLowerCase().includes(term) || item.baseUrl?.toLowerCase().includes(term))
})
watch(() => props.kind, () => { search.value = '' })
watch(() => props.environments.length, (count, previous) => {
  if (count > previous) search.value = ''
})
watch(() => props.activeEnvironmentId, async () => {
  await nextTick()
  directory.value?.querySelector('[aria-current=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
})
const directory = ref<HTMLElement>()
function closeMenu() {
  open.value = false
  trigger.value?.focus()
}
async function toggleMenu() {
  if (open.value) return closeMenu()
  query.value = ''
  open.value = true
  await nextTick()
  filter.value?.focus()
}
function choose(key?: EnvironmentKind) {
  if (!key) return
  closeMenu()
  if (key === props.kind) return
  lastSelection[props.kind] = props.activeEnvironmentId
  const previous = lastSelection[key]
  if (previous) emit('update:kind', key, previous)
  else emit('update:kind', key)
}
function move(step: number) {
  const buttons = Array.from(picker.value?.querySelectorAll<HTMLButtonElement>('[role=option]') ?? [])
  const index = buttons.findIndex(button => button === document.activeElement)
  const next = index < 0 && step < 0 ? buttons.length - 1 : index + step
  if (buttons[next]) buttons[next].focus()
  else filter.value?.focus()
}
function outside(event: Event) {
  if (!picker.value?.contains(event.target as Node)) open.value = false
}
onMounted(() => document.addEventListener('pointerdown', outside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside))
</script>

<template>
  <section class="environment-page" data-testid="environment-management-page">
    <header class="environment-page__head">
      <h1>环境配置</h1>
      <div ref="picker" data-testid="environment-kind-switch" @focusout="!picker?.contains($event.relatedTarget as Node | null) && (open = false)" @keydown.esc.stop="closeMenu">
        <button ref="trigger" class="mode" :aria-expanded="open" aria-haspopup="listbox" title="切换测试方式" @click="toggleMenu" @keydown.down.prevent="toggleMenu">
          <component :is="current.icon" :size="16" />{{ current.title }}<ChevronDown :size="14" />
        </button>
        <div v-if="open" class="mode-menu" @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)">
          <label class="search"><Search :size="15" /><input ref="filter" v-model="query" placeholder="搜索测试方式" aria-label="搜索测试方式" @keydown.enter.prevent="!$event.isComposing && choose(choices[0])" /></label>
          <div role="listbox" aria-label="测试方式">
            <button v-for="key in choices" :key="key" role="option" :aria-selected="key === kind" @click="choose(key)">
              <component :is="modes[key].icon" :size="17" />{{ modes[key].title }}<Check v-if="key === kind" :size="15" />
            </button>
            <p v-if="!choices.length">没有匹配的测试方式</p>
          </div>
        </div>
      </div>
      <button class="environment-page__back" data-testid="environment-back-to-preparation" @click="emit('back', kind)">
        <ArrowLeft :size="15" />返回 {{ current.preparation }} 执行准备
      </button>
    </header>
    <div class="environment-page__body">
      <aside class="environment-page__directory">
        <div class="directory-head"><strong>环境目录</strong><small>{{ environments.length }}</small><slot name="directory-actions" /></div>
        <label class="search"><Search :size="15" /><input v-model="search" type="search" aria-label="搜索环境" placeholder="搜索环境名称或地址" data-testid="environment-search" /></label>
        <div ref="directory" class="directory-items">
          <button v-for="item in filteredEnvironments" :key="item.id" :aria-current="item.id === activeEnvironmentId"
            data-testid="environment-directory-item" :data-environment-id="item.id" @click="emit('select', item.id)">
            <Server :size="16" />
            <span><strong>{{ item.name }}</strong><small>{{ item.baseUrl || '未配置 Base URL' }}</small></span>
          </button>
          <p v-if="!filteredEnvironments.length" data-testid="environment-directory-empty">没有匹配的环境</p>
        </div>
      </aside>
      <div class="environment-page__editor" data-testid="environment-page-editor"><slot /></div>
    </div>
  </section>
</template>

<style scoped>
:global(.workspace.is-environment-management) { display: block; overflow: hidden; }
.environment-page {
  --directory-width: 260px;
  --env-line: #e6ebef;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--surface-raised);
  color: var(--text-primary);
  font: 13px/1.55 var(--font-sans);
}
.environment-page * { box-sizing: border-box; }
.directory-items span, .search input, .directory-items { min-width: 0; }
.environment-page__head, .directory-head, .search, button { display: flex; align-items: center; gap: 8px; }
.environment-page__head { position: relative; flex: none; height: 68px; padding: 0 20px; gap: 12px; border-bottom: 1px solid var(--env-line); z-index: 3; }
.environment-page .environment-page__head h1 { margin: 0; font-size: 19px; font-weight: 600; letter-spacing: -.5px; }
button, input { font: inherit; color: inherit; border: 0; background: transparent; }
button { height: 33px; padding: 0 10px; cursor: pointer; white-space: nowrap; border-radius: 9px; }
button:hover { background: #eff3f4; color: var(--brand-primary); }
button:focus-visible { outline: 2px solid var(--border-strong); outline-offset: -2px; }
svg { flex: none; }
.mode { width: 132px; background: #f4f6f8; border: 1px solid #e5eaee; font-weight: 550; }
.mode svg:first-child, [aria-selected=true] svg { color: var(--brand-primary); }
.mode svg:last-child, [role=option] svg:nth-child(2) { margin-left: auto; }
.mode svg:last-child { color: #657584; }
.mode[aria-expanded=true] { background: #edf2f4; }
.mode[aria-expanded=true] svg:last-child { transform: rotate(180deg); }
.mode-menu {
  position: absolute;
  inset: calc(100% - 9px) auto auto 11px;
  width: calc(var(--directory-width) - 22px);
  background: white;
  padding: 7px;
  border: 1px solid #dfe6eb;
  border-radius: 14px;
  box-shadow: 0 12px 35px #12203915, 0 3px 8px #1c2f3e06;
}
[role=listbox] { max-height: min(264px, 50dvh); overflow: auto; }
[role=option] { width: 100%; height: 43px; gap: 10px; margin-top: 2px; color: #455565; }
[role=option][aria-selected=true] { background: #f0f5f4; color: #1f3a36; }
[role=option]:hover { background: #eaf0f2; }
.environment-page__back { margin-left: auto; font-size: 12px; color: #58697b; }
.environment-page__body { display: grid; grid-template-columns: var(--directory-width) minmax(0,1fr); min-height: 0; flex: 1; }
.environment-page__directory { display: flex; flex-direction: column; min-height: 0; background: #fafbfc; border-right: 1px solid var(--env-line); padding: 19px 16px; }
.directory-head { margin: 0 3px 12px; font-size: 14px; }
.directory-head small { margin-right: auto; }
.search { border: 1px solid #dfe5ea; color: #697989; border-radius: 9px; height: 34px; flex: none; margin-bottom: 13px; padding: 0 10px; font-size: 12px; }
.search:focus-within { border-color: #96abae; }
.search input { outline: 0; color: var(--text-primary); flex: 1; }
.mode-menu .search { height: 37px; margin-bottom: 5px; border: none; border-bottom: 1px solid var(--env-line); border-radius: 0; }
.directory-items { overflow: auto; scrollbar-width: thin; }
.directory-items button { width: 100%; height: 62px; text-align: left; padding-inline: 11px; margin-bottom: 3px; gap: 11px; }
.directory-items svg { color: #798995; }
.directory-items strong, small { display: block; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.directory-items strong { font-weight: 550; }
small, p { font-size: 12px; color: #718092; }
p { text-align: center; }
.directory-items [aria-current=true] { background: #ebf3f1; color: #145b54; }
.directory-items [aria-current=true] svg { color: var(--brand-primary); }
.environment-page__editor, .environment-page :deep(.environment-inline-editor-host) { height: 100%; min-height: 0; overflow: hidden; }
@media (prefers-reduced-motion: no-preference) {
  button, .mode svg { transition: background-color .15s, transform .14s, color .15s; }
  button:active { transform: scale(.97); }
  .mode-menu { animation: menu-in .15s ease-out; }
}
@keyframes menu-in { from { opacity: 0; transform: translateY(-4px); } }
@media (max-width: 1080px) {
  .environment-page { --directory-width: 222px; }
  .environment-page__directory { padding: 16px 12px; }
  .mode { width: 108px; padding: 0 6px; gap: 5px; }
  .environment-page__head { padding: 0 14px; }
}
@media (max-width: 760px) {
  .environment-page__head { height: 57px; gap: 8px; }
  .environment-page .environment-page__head h1 { font-size: 16px; }
  .environment-page__back { font-size: 0; gap: 0; }
  .environment-page__body { display: flex; flex-direction: column; }
  .environment-page__directory { display: grid; grid-template-columns: 1fr auto; padding: 9px 14px; gap: 8px; border: none; border-bottom: 1px solid var(--env-line); flex: none; }
  .directory-head { grid-area: 1/2; margin: 0; }
  .directory-head strong, .directory-head small, .directory-items svg, .directory-items small { display: none; }
  .search { margin: 0; }
  .directory-items { grid-column: 1/-1; display: flex; gap: 4px; }
  .directory-items button { width: auto; max-width: 170px; flex: none; height: 30px; margin: 0; }
}
</style>
