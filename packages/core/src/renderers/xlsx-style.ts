// xlsx 共享版式 —— 上架图与 LLD 共用，避免两处各写一套样式后漂移
//
// 只放纯样式构造，不放内容逻辑：内容归各自渲染器。

import type ExcelJS from 'exceljs'

/** 细灰边框（单元格网格） */
export function thinBorder(): Partial<ExcelJS.Borders> {
  const side: Partial<ExcelJS.Border> = { style: 'thin', color: { argb: 'FFCBD5E1' } }
  return { top: side, left: side, bottom: side, right: side }
}

/** `#1677FF` + alpha → `FF1677FF` */
export function hexToArgb(hex: string, alpha = 'FF'): string {
  return (alpha + hex.replace('#', '')).toUpperCase()
}

/** 半透明填充：类型着色用 */
export function solidFill(hex: string, alpha = '33'): ExcelJS.Fill {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb: hexToArgb(hex, alpha) } }
}

/** 表头样式：灰底加粗、冻结首行、可选自动筛选 */
export function styleHeaderRow(ws: ExcelJS.Worksheet, opts: { frozen?: boolean; filter?: boolean } = {}): void {
  const { frozen = true, filter = true } = opts
  const row = ws.getRow(1)
  row.font = { bold: true, size: 10 }
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } }
  row.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
  row.height = 26
  if (frozen) ws.views = [{ state: 'frozen', ySplit: 1 }]
  if (filter && ws.columnCount > 0) {
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columnCount } }
  }
}

/**
 * 表内小节标题行：A 列合并到指定列数，加粗灰底。
 * 说明页的分节用它；数据页一律靠「类别」列而不是插行——插行会让自动筛选失效。
 */
export function writeSectionRow(ws: ExcelJS.Worksheet, text: string, columns = 2): ExcelJS.Row {
  const row = ws.addRow([text])
  if (columns > 1) ws.mergeCells(row.number, 1, row.number, columns)
  row.font = { bold: true, size: 11 }
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
  row.alignment = { vertical: 'middle' }
  row.height = 20
  return row
}

