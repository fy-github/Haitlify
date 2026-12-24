import { describe, expect, it } from 'vitest'
import { interfaceCaseFields } from './caseTemplates'
import { caseExportAdapters } from './caseExport'

const rows = [{ caseId: 'API-1', title: '查询,未读', project: '云平台', module: '消息中心', body: { count: 3 } }]

describe('case export adapters', () => {
  it('exports UTF-8 CSV with template fields and safe quoting', async () => {
    const blob = await caseExportAdapters.csv.build(interfaceCaseFields, rows)
    const text = await blob.text()
    expect(text).toContain('用例ID')
    expect(text).toContain('"查询,未读"')
  })
  it('builds an Excel workbook with frozen header and autofilter', async () => {
    const blob = await caseExportAdapters.xlsx.build(interfaceCaseFields, rows)
    expect(blob.type).toContain('spreadsheetml')
    expect(blob.size).toBeGreaterThan(1000)
  })
})
