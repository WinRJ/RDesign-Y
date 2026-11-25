import ExcelJS from 'exceljs'
import type { Project } from '../model'
import { effectiveLinks } from '../uplink'
import { buildCableBom, buildWiringTables, writeLldTable } from './lld'
import type { LldTable } from './lld'

// 渲染器：连线表 → CSV / Markdown / xlsx
//
// 列与 LLD 的「服务器接线表」「交换机接线表」完全同源（都取自 buildWiringTables），
// 这里只负责换格式，不重新决定列。施工拿到的 Excel 与网页、与 LLD 必须是同一张表。
//
// 「辅材汇总」一起导出：施工队拿这份 Excel 布线的同时要按它报料，
// 分成两个文件传，现场必然出现"表是上周的、料单是这周的"。

/** 链路端点设备不存在时，两张接线表都会跳过它——必须在导出里点名，不能静默丢行 */
function danglingNote(project: Project, tables: LldTable[]): string | undefined {
  const listed = tables.reduce((n, t) => n + t.rows.length, 0)
  // 总数也要算上联派生的线：只拿手工链路的条数比，会算出「另有 0 条」或负数
  const total = effectiveLinks(project).length
  if (listed >= total) return undefined
  return `另有 ${total - listed} 条链路端点设备不存在，未写入本表`
}

// 渲染器：连线表 → CSV（带 BOM，Excel 可直接打开）
export function renderLinksCsv(project: Project): string {
  const wiring = buildWiringTables(project)
  const tables = [...wiring, buildCableBom(project)]
  const blocks: string[][] = []
  for (const t of tables) {
    blocks.push([`# ${t.name}（${t.rows.length} 条）`])
    blocks.push([...t.columns])
    blocks.push(...t.rows.map((r) => r.map((c) => String(c))))
  }
  const note = danglingNote(project, wiring)
  if (note) blocks.push([`# ${note}`])
  const lines = blocks.map((r) => r.map(csvEscape).join(','))
  return '﻿' + lines.join('\r\n')
}

// 渲染器：连线表 → Markdown
export function renderLinksMarkdown(project: Project): string {
  const wiring = buildWiringTables(project)
  const tables = [...wiring, buildCableBom(project)]
  const lines: string[] = [
    `# ${project.name} - 设备连线表`,
    '',
    '> 一行一链路；列与 LLD 的「服务器接线表」「交换机接线表」一致。`<待补充>` 表示数据未填，`—` 表示该项在此行不适用。',
    '',
  ]
  for (const t of tables) {
    lines.push(`## ${t.name}（${t.rows.length} 条）`, '')
    lines.push(`| ${t.columns.join(' | ')} |`)
    lines.push(`| ${t.columns.map(() => '---').join(' | ')} |`)
    for (const r of t.rows) lines.push(`| ${r.map((c) => String(c)).join(' | ')} |`)
    lines.push('')
  }
  const note = danglingNote(project, wiring)
  if (note) lines.push(`> 注意：${note}。`)
  return lines.join('\n')
}

// 渲染器：连线表 → xlsx（交付主格式）：两张工作表，版式沿用 LLD
export async function renderLinksXlsx(project: Project): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RDesign'
  for (const t of [...buildWiringTables(project), buildCableBom(project)]) writeLldTable(wb, t)
  const buf = await wb.xlsx.writeBuffer()
  return new Uint8Array(buf as ArrayBuffer)
}

const csvEscape = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
