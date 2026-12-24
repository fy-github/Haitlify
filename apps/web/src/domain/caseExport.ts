import ExcelJS from 'exceljs'
import type { CaseField } from './caseTemplates'
import { visibleExportFields } from './caseTemplates'

export type CaseExportFormat = 'csv' | 'xlsx'
export interface CaseExportAdapter { format: CaseExportFormat; extension: string; mimeType: string; build(fields: CaseField[], rows: Record<string, unknown>[]): Promise<Blob> }

const cellValue = (value: unknown) => value == null ? '' : Array.isArray(value) || typeof value === 'object' ? JSON.stringify(value) : String(value)
const csvEscape = (value: unknown) => { const text = cellValue(value); return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text }

export const caseExportAdapters: Record<CaseExportFormat, CaseExportAdapter> = {
  csv: {
    format: 'csv', extension: 'csv', mimeType: 'text/csv;charset=utf-8',
    async build(fields, rows) {
      const visible = visibleExportFields(fields)
      const text = '\ufeff' + [visible.map(field => csvEscape(field.label)).join(','), ...rows.map(row => visible.map(field => csvEscape(row[field.key])).join(','))].join('\r\n')
      return new Blob([text], { type: 'text/csv;charset=utf-8' })
    }
  },
  xlsx: {
    format: 'xlsx', extension: 'xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    async build(fields, rows) {
      const visible = visibleExportFields(fields)
      const workbook = new ExcelJS.Workbook()
      const sheet = workbook.addWorksheet('用例')
      sheet.views = [{ state: 'frozen', xSplit: 1, ySplit: 1, showGridLines: false }]
      sheet.addRow(visible.map(field => field.label))
      rows.forEach(row => sheet.addRow(visible.map(field => cellValue(row[field.key]))))
      sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, rows.length + 1), column: visible.length } }
      sheet.columns.forEach((column, index) => {
        const longest = [visible[index]?.label || '', ...rows.map(row => cellValue(row[visible[index]?.key || '']))].reduce((max, value) => Math.max(max, [...value].length), 0)
        column.width = Math.min(50, Math.max(12, longest + 3))
      })
      sheet.eachRow((row, number) => {
        row.height = number === 1 ? 26 : 30
        row.eachCell(cell => {
          cell.font = { name: 'Microsoft YaHei', size: 10, bold: number === 1, color: { argb: number === 1 ? 'FFFFFFFF' : 'FF344354' } }
          cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true }
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: number === 1 ? 'FF25363D' : number % 2 ? 'FFF5F9F8' : 'FFFFFFFF' } }
          cell.border = { bottom: { style: 'thin', color: { argb: 'FFE6EBEF' } } }
        })
      })
      const buffer = await workbook.xlsx.writeBuffer()
      return new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    }
  }
}

export const downloadCaseExport = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}
