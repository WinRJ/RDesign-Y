import ExcelJS from 'exceljs'
import type { Project } from '../model'
import { SWITCH_CENTRIC_COLUMNS, buildCableBom, buildSwitchWiring, writeLldTable } from './lld'
import type { SwitchWiringView, TableLike } from './lld'

// 渲染器：交换机接线表 → CSV / Markdown / xlsx
//
// 口径：一台交换机一块，对端可能是服务器、存储或另一台交换机（buildSwitchWiring）。
// 不再单独出「服务器接线表」——服务器在连线关系里永远是被动的对端，它接在哪台交换机
// 的哪个口，只有从交换机侧才能确定；单独出表会让同一根线在两处各写一次。
//
// 行内取值与 LLD 的两张接线表同源（wiringEntries / resolveLinkCable），这里只换分组与格式，
// 不重新决定端口、介质、长度、标签。
//
// 「辅材汇总」一起导出：施工队拿这份 Excel 布线的同时要按它报料，
// 分成两个文件传，现场必然出现"表是上周的、料单是这周的"。

/** 交换机没有任何链路时要在导出里点名：按交换机分块后，没线的交换机整台不出现 */
function missingNotes(view: SwitchWiringView): string[] {
  const notes: string[] = []
  if (view.dangling > 0) notes.push(`另有 ${view.dangling} 条链路端点设备不存在，未写入本表`)
  if (view.switchesWithoutLink.length > 0) {
    notes.push(`有 ${view.switchesWithoutLink.length} 台交换机没有任何链路：${view.switchesWithoutLink.join('、')}`)
  }
  return notes
}

const blockTitle = (t: SwitchWiringView['blocks'][number]): string =>
  `${t.name} · ${t.switchRole} · ${t.rack}-${t.u}U · ${t.links} 条`

// 渲染器：交换机接线表 → CSV（带 BOM，Excel 可直接打开）
export function renderLinksCsv(project: Project): string {
  const view = buildSwitchWiring(project)
  const bom = buildCableBom(project)
  const blocks: string[][] = [[`# 交换机接线表（每台交换机一块，共 ${view.blocks.length} 台）`]]
  // 平铺文件里没有块标题：CSV 用 Excel 打开时注释行会丢，只剩一串本端端口，
  // 看不出是哪台交换机的口。所以这里多一列「交换机」，列序与网页块内一致、序号每块重编
  blocks.push(['交换机', ...SWITCH_CENTRIC_COLUMNS])
  for (const t of view.blocks) {
    blocks.push([`# ${blockTitle(t)}`])
    for (const r of t.rows) blocks.push([t.name, ...r.map((c) => String(c))])
  }
  blocks.push([`# ${bom.name}（${bom.rows.length} 种规格）`])
  blocks.push([...bom.columns])
  blocks.push(...bom.rows.map((r) => r.map((c) => String(c))))
  for (const n of missingNotes(view)) blocks.push([`# ${n}`])
  const lines = blocks.map((r) => r.map(csvEscape).join(','))
  return '﻿' + lines.join('\r\n')
}

// 渲染器：交换机接线表 → Markdown
export function renderLinksMarkdown(project: Project): string {
  const view = buildSwitchWiring(project)
  const bom = buildCableBom(project)
  const lines: string[] = [
    `# ${project.name} - 交换机接线表`,
    '',
    '> 一台交换机一块，行内是该交换机的对端。`<待补充>` 表示数据未填，`—` 表示该项在此行不适用。',
    '> 交换机之间的链路在两端各列一次（本端端口不同），所以块内行数合计可能大于链路数。',
    '',
  ]
  for (const t of view.blocks) {
    lines.push(`## ${blockTitle(t)}`, '')
    lines.push(`| ${t.columns.join(' | ')} |`)
    lines.push(`| ${t.columns.map(() => '---').join(' | ')} |`)
    for (const r of t.rows) lines.push(`| ${r.map((c) => String(c)).join(' | ')} |`)
    lines.push('')
  }
  lines.push(`## ${bom.name}（${bom.rows.length} 种规格）`, '')
  lines.push(`| ${bom.columns.join(' | ')} |`)
  lines.push(`| ${bom.columns.map(() => '---').join(' | ')} |`)
  for (const r of bom.rows) lines.push(`| ${r.map((c) => String(c)).join(' | ')} |`)
  lines.push('')
  for (const n of missingNotes(view)) lines.push(`> 注意：${n}。`)
  return lines.join('\n')
}

/**
 * 工作表名：Excel 限制 31 字符、禁用 `: \ / ? * [ ]`，且大小写不敏感去重。
 * 交换机名形如 `dc-ASW-1.1` 一般不触限，但批量导入的名字可能很长，截断后重名会
 * 让 addWorksheet 抛错或两张表混成一张，所以这里自己判重。
 */
function sheetNameOf(raw: string, used: Set<string>): string {
  const base = raw.replace(/[:\\/?*[\]]/g, '-').slice(0, 31) || '交换机'
  let name = base
  let n = 2
  while (used.has(name.toLowerCase())) {
    const suffix = `~${n++}`
    name = base.slice(0, 31 - suffix.length) + suffix
  }
  used.add(name.toLowerCase())
  return name
}

// 渲染器：交换机接线表 → xlsx：一台交换机一张工作表，末表为辅材汇总
export async function renderLinksXlsx(project: Project): Promise<Uint8Array> {
  const view = buildSwitchWiring(project)
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RDesign'
  const used = new Set<string>()
  for (const t of view.blocks) {
    const table: TableLike = { name: sheetNameOf(t.name, used), columns: t.columns, rows: t.rows }
    writeLldTable(wb, table)
  }
  const bom: TableLike = buildCableBom(project)
  writeLldTable(wb, { ...bom, name: sheetNameOf(bom.name, used) })
  // 一台交换机都没有时，只剩辅材汇总一张表——看着像导出失败。
  // 补一张空的接线表，让文件自己说明「没有可展示的交换机」
  if (view.blocks.length === 0) {
    const empty: TableLike = { name: sheetNameOf('交换机接线表', used), columns: SWITCH_CENTRIC_COLUMNS, rows: [] }
    writeLldTable(wb, empty)
  }
  const buf = await wb.xlsx.writeBuffer()
  return new Uint8Array(buf as ArrayBuffer)
}

const csvEscape = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
