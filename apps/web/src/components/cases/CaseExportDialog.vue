<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, ChevronDown, Download, FileSpreadsheet, FileText, Search, SlidersHorizontal, X } from '@lucide/vue'
import { caseExportAdapters, downloadCaseExport, type CaseExportFormat } from '../../domain/caseExport'
import type { CaseField } from '../../domain/caseTemplates'

const props = defineProps<{ kind: 'interface' | 'web_automation'; fields: CaseField[]; rows: readonly Record<string, unknown>[]; selectedCount: number }>()
const emit = defineEmits<{ close: [] }>()
const format = ref<CaseExportFormat>('xlsx')
const scope = ref<'selected' | 'filtered'>(props.selectedCount ? 'selected' : 'filtered')
const mode = ref<'visible' | 'template' | 'custom'>('visible')
const custom = ref<string[]>([])
const search = ref('')
const error = ref('')
const busy = ref(false)
const visibleFields = computed(() => props.fields.filter(field => field.visible && field.exportable))
const fields = computed(() => mode.value === 'visible' ? visibleFields.value : mode.value === 'template' ? props.fields.filter(field => field.exportable) : props.fields.filter(field => field.exportable && custom.value.includes(field.key)))
const rows = computed(() => [...props.rows])
const filename = ref('')
const defaultFilename = computed(() => `${props.kind === 'interface' ? '接口' : 'Web'}用例导出`)
const displayCell = (row: Record<string, unknown>, key: string) => {
  const value = row[key]
  if (value == null) return '—'
  if (Array.isArray(value)) return value.join('、')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}
const categories = computed(() => {
  const groups = new Map<string, CaseField[]>()
  for (const field of props.fields.filter(field => field.exportable)) {
    const group = field.key.includes('header') || field.key.includes('path') || field.key.includes('body') || field.key.includes('query') ? '请求参数' : field.key.includes('execution') || field.key.includes('executor') ? '执行记录' : '基本信息'
    groups.set(group, [...(groups.get(group) || []), field])
  }
  return [...groups]
})
const filteredGroups = computed(() => categories.value.map(([title, list]) => [title, list.filter(field => !search.value || `${field.label} ${field.key}`.toLowerCase().includes(search.value.toLowerCase()))] as const).filter(([, list]) => list.length))
function toggleField(key: string, value: boolean) {
  custom.value = value ? [...custom.value, key] : custom.value.filter(item => item !== key)
}
function exportFile() {
  if (!fields.value.length) { error.value = '至少选择一列导出字段'; return }
  if (!filename.value.trim()) { error.value = '请填写文件名'; return }
  error.value = ''
  busy.value = true
  void caseExportAdapters[format.value].build(fields.value, rows.value).then(blob => {
    downloadCaseExport(blob, `${filename.value.trim()}.${caseExportAdapters[format.value].extension}`)
    emit('close')
  }).catch(() => { error.value = '生成文件失败，请重试' }).finally(() => { busy.value = false })
}
</script>

<template>
  <Teleport to="body">
    <dialog class="case-export-dialog" open aria-label="导出用例">
      <section>
        <header><span class="glyph"><Download /></span><h1>导出用例</h1><small>{{ kind === 'interface' ? '接口用例' : 'Web 用例' }}</small><i /><button aria-label="关闭导出" @click="emit('close')"><X /></button></header>
        <article>
          <div class="export-grid">
            <label>导出范围<select v-model="scope"><option value="selected" :disabled="!selectedCount">已勾选（{{ selectedCount }} 条）</option><option value="filtered">当前筛选（{{ rows.length }} 条）</option></select></label>
            <label>文件格式<div class="format-switch"><button :class="{ active: format === 'xlsx' }" @click="format = 'xlsx'"><FileSpreadsheet />Excel (.xlsx)</button><button :class="{ active: format === 'csv' }" @click="format = 'csv'"><FileText />CSV (.csv)</button></div></label>
            <label>导出字段<select v-model="mode"><option value="visible">当前显示列</option><option value="template">模板可导出列</option><option value="custom">自定义字段</option></select></label>
            <label>文件名<input v-model="filename" :placeholder="defaultFilename" maxlength="100" /><small>.{{ caseExportAdapters[format].extension }}</small></label>
          </div>
          <div v-if="mode === 'custom'" class="custom-fields">
            <div class="field-tools"><div class="finder"><Search /><input v-model="search" placeholder="搜索字段名称" aria-label="搜索导出字段" /></div><small>{{ custom.length }} / {{ props.fields.length }}</small></div>
            <div v-for="([title, list]) in filteredGroups" :key="title" class="field-group"><b>{{ title }}</b><label v-for="field in list" :key="field.key"><input type="checkbox" :checked="custom.includes(field.key)" @change="toggleField(field.key, ($event.target as HTMLInputElement).checked)" />{{ field.label }}</label></div>
          </div>
          <div class="preview-head"><h2>导出预览</h2><small>{{ rows.length }} 条 · {{ fields.length }} 列</small><i /><button v-if="mode === 'custom'" class="link" @click="custom = visibleFields.map(field => field.key)"><SlidersHorizontal />按当前显示列</button></div>
          <div class="preview-table"><table><thead><tr><th v-for="field in fields" :key="field.key">{{ field.label }}</th></tr></thead><tbody><tr v-for="(row, index) in rows.slice(0, 10)" :key="index"><td v-for="field in fields" :key="field.key">{{ displayCell(row, field.key) }}</td></tr></tbody></table></div>
          <div class="note"><Check />{{ format === 'xlsx' ? 'Excel 将冻结首行首列并启用表头筛选。' : 'CSV 使用 UTF-8 编码并包含 BOM。' }}</div>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
        </article>
        <footer><small>范围：{{ scope === 'selected' ? '已勾选' : '当前筛选' }}</small><i /><button class="border" @click="emit('close')">取消</button><button class="primary" :disabled="busy" @click="exportFile"><Download />导出 {{ rows.length }} 条</button></footer>
      </section>
    </dialog>
  </Teleport>
</template>

<style scoped>
.case-export-dialog { width: min(900px, calc(100vw - 24px)); max-width: none; height: min(790px, calc(100dvh - 32px)); max-height: none; margin: auto; padding: 0; border: 0; border-radius: 18px; overflow: hidden; color: var(--text-primary); background: white; box-shadow: 0 22px 68px #13263c22; }
.case-export-dialog::backdrop { background: #14263a32; backdrop-filter: blur(2px); }
.case-export-dialog section { display: flex; height: 100%; flex-direction: column; }
.case-export-dialog header, .case-export-dialog footer { display: flex; align-items: center; gap: 10px; padding: 0 20px; min-height: 62px; border-bottom: 1px solid #e6ebef; }
.case-export-dialog footer { border-top: 1px solid #e6ebef; border-bottom: 0; }
.case-export-dialog h1 { font-size: 17px; margin: 0; }.case-export-dialog h2 { font-size: 14px; margin: 0; }.case-export-dialog i { flex: 1; }
.glyph { display: grid; place-items: center; width: 31px; height: 31px; color: #08776d; background: #e5f7f0; border-radius: 10px; }.glyph svg { width: 17px; }
.case-export-dialog header button { width: 30px; height: 30px; border: 0; background: transparent; }.case-export-dialog article { flex: 1; min-height: 0; overflow: auto; padding: 22px 24px; }.export-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 15px 18px; }.export-grid label { display: grid; gap: 6px; color: #566679; font-size: 12px; }.export-grid input, .export-grid select { height: 36px; width: 100%; border: 1px solid #dbe3e8; border-radius: 9px; padding: 0 10px; background: transparent; }.format-switch { display: flex; padding: 3px; background: #f3f5f7; border-radius: 10px; }.format-switch button { flex: 1; min-height: 30px; border-radius: 8px; font-size: 12px; }.format-switch .active { background: white; box-shadow: 0 1px 4px #14243917; color: #126960; }.format-switch svg { width: 15px; }
.custom-fields { margin-top: 17px; padding: 14px; border: 1px solid #e6ebef; border-radius: 11px; }.field-tools { display: flex; align-items: center; gap: 10px; }.finder { display: flex; align-items: center; gap: 7px; flex: 1; height: 34px; padding: 0 10px; border: 1px solid #dbe3e8; border-radius: 9px; }.finder input { width: 100%; border: 0; outline: 0; background: transparent; }.field-group { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 13px; }.field-group b { grid-column: 1/-1; color: #66778b; font-size: 12px; }.field-group label { display: flex; align-items: center; gap: 6px; font-size: 12px; }.field-group input { accent-color: #168e77; }
.preview-head { display: flex; align-items: center; gap: 9px; margin: 20px 0 10px; padding-top: 15px; border-top: 1px solid #e6ebef; }.preview-table { overflow: auto; border: 1px solid #e6ebef; border-radius: 11px; max-height: 260px; }.preview-table table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 12px; white-space: nowrap; }.preview-table th, .preview-table td { height: 40px; padding: 0 12px; border-bottom: 1px solid #edf1f4; max-width: 230px; overflow: hidden; text-overflow: ellipsis; }.preview-table th { position: sticky; top: 0; background: #f5f7f9; color: #5d6d7f; font-weight: 500; }.preview-table td { color: #435366; }.note { display: flex; align-items: center; gap: 6px; margin-top: 11px; color: #6b7b8e; font-size: 12px; }.note svg { width: 14px; color: #08776d; }.error { color: #b74438; font-size: 12px; }.border { border: 1px solid #dce4e9; }.primary { color: #143e35; background: #54d9b5; border: 0; border-radius: 18px; padding: 0 16px; height: 34px; }.link { color: #08776d; font-size: 12px; }
@media(max-width:700px){.case-export-dialog{width:100vw;height:100dvh;border-radius:0}.case-export-dialog header,.case-export-dialog footer{padding-inline:13px;min-height:57px}.case-export-dialog article{padding:15px}.export-grid{grid-template-columns:1fr}.field-group{grid-template-columns:repeat(2,1fr)}.preview-table{max-height:300px}.case-export-dialog footer{gap:5px}.case-export-dialog footer small{font-size:11px}.primary{padding-inline:11px}}
</style>
