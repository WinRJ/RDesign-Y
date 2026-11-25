// 工作簿敏感值自查 —— 与 sanitize.ts 同一套规则，只是把单元格摊成行再扫
//
// 为什么放在 core：规则判定必须与文本扫描完全一致，两处各写一套必然漂移。
// IO 仍留在壳里（CLI 读文件 → 传 Uint8Array 进来），core 不碰文件系统。

import ExcelJS from 'exceljs'
import { detectSensitiveColumns, scanRows, type ScanSourceResult } from './sanitize'

type LoadArg = Parameters<ExcelJS.Xlsx['load']>[0]

/** 单元格取值转文本：覆盖字符串/数字/富文本/公式结果/超链接/日期 */
export function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    const v = value as unknown as Record<string, unknown>
    if (typeof v.text === 'string') return v.text
    if (Array.isArray(v.richText)) {
      return v.richText.map((r) => String((r as { text?: string }).text ?? '')).join('')
    }
    if (v.result !== undefined && v.result !== null) return String(v.result)
    if (typeof v.hyperlink === 'string' && typeof v.text === 'string') return v.text
  }
  return ''
}

/**
 * 扫描一个 xlsx 工作簿。
 * 返回按工作表分组的结果；没有命中的表不返回（报告不写空表）。
 */
export async function scanWorkbook(data: Uint8Array, customerWords: string[] = []): Promise<ScanSourceResult[]> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(data as unknown as LoadArg)

  const results: ScanSourceResult[] = []
  wb.eachSheet((ws) => {
    const rows: Array<{ row: number; cells: string[] }> = []
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells: string[] = []
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        cells[colNumber - 1] = cellText(cell.value)
      })
      rows.push({ row: rowNumber, cells: Array.from(cells, (c) => c ?? '') })
    })
    const hits = scanRows(rows, customerWords)
    const columns = detectSensitiveColumns(rows)
    if (hits.length > 0 || columns.length > 0) results.push({ source: ws.name, hits, columns })
  })
  return results
}
