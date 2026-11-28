// 工作簿级导入 —— 按 sheet 名识别台账与连线，免用户手写列映射
//
// 与 import-xlsx.ts 的分工：那边是"给定列号解析一张表"，这里负责"认 sheet、认表头、
// 拼成一次导入"。字段校验、默认值、重复名检测全在 importDevices 里，不在这里重写一遍，
// 否则模板导入与 CLI 手写映射导入会出现两套口径。
//
// A 方案：连线模板只有"交换机连线"与"带外交换机连线"两张固定 sheet，
// "每组交换机一个 sheet"的效果在渲染/导出时按本端设备分块形成，模板无需预知组名。

import ExcelJS from 'exceljs'
import { cellText } from './switch/sanitize-xlsx'
import type { Device, Link, Project } from './model'
import { importDevices, mergeIntoProject, type ImportResult, type MergeResult } from './import-xlsx'
import type { ValidationIssue } from './yaml'
import { IMPORT_SHEETS, headerToFields } from './import-template'
import { unlistedDevices } from './catalog'

export interface WorkbookImportResult extends ImportResult<Device> {
  /** 连线解析出来的链路，尚未并进项目 */
  links: Link[]
  /** 读到的 sheet 名，供界面回显"识别了哪几页" */
  sheets: string[]
}

const EXAMPLE_PREFIX = '示例：'

/**
 * 找表头行：按该 sheet 的列名集合匹配整行，不假设表头在 A 列或第一行。
 * 用户调整列序、在表头前插一列说明，都不该让导入失效。
 */
function findHeaderRow(ws: ExcelJS.Worksheet, sheetName: string): { row: number; columns: Record<string, number> } | undefined {
  for (let r = 1; r <= ws.rowCount; r++) {
    const columns: Record<string, number> = {}
    for (let c = 1; c <= ws.columnCount; c++) {
      const h = cellText(ws.getRow(r).getCell(c).value).trim()
      if (!h) continue
      const mapped = headerToFields(sheetName, [h])
      for (const field of Object.keys(mapped)) columns[field] = c
    }
    // 命中"主机名"（台账）或"本端设备"（连线）即认作表头行
    if (columns.name !== undefined || columns.a !== undefined) return { row: r, columns }
  }
  return undefined
}

/**
 * 从工作簿里读一张 sheet 的表头下一行起的数据。
 * 表头按文字定位字段（可换列序），示例行按前缀跳过，避免把模板示例当成规划数据。
 */
function readSheetRows(ws: ExcelJS.Worksheet): Array<{ row: number; values: Record<string, string> }> {
  const out: Array<{ row: number; values: Record<string, string> }> = []
  const found = findHeaderRow(ws, ws.name)
  if (!found) return out
  for (let r = found.row + 1; r <= ws.rowCount; r++) {
    const values: Record<string, string> = {}
    let any = false
    for (const [field, col] of Object.entries(found.columns)) {
      const text = cellText(ws.getRow(r).getCell(col).value).trim()
      values[field] = text
      if (text) any = true
    }
    if (!any) continue
    if (Object.values(values).some((v) => v.startsWith(EXAMPLE_PREFIX))) continue
    out.push({ row: r, values })
  }
  return out
}

/**
 * 把设备台账 sheet 转成 importDevices 能吃的 SheetSpec。
 * 列号按表头文字定位——这就是模板省掉 --columns 的关键。
 */
function deviceSheetSpec(ws: ExcelJS.Worksheet): { sheet: string; headerRow: number; columns: Record<string, number> } | undefined {
  const found = findHeaderRow(ws, ws.name)
  return found ? { sheet: ws.name, headerRow: found.row, columns: found.columns } : undefined
}

function parseWiring(ws: ExcelJS.Worksheet, oob: boolean, issues: ValidationIssue[]): Link[] {
  const out: Link[] = []
  const rows = readSheetRows(ws)
  for (const { row, values } of rows) {
    const where = `${ws.name} 第 ${row} 行`
    const a = values.a?.trim()
    const b = values.b?.trim()
    const aPort = values.aPort?.trim()
    const bPort = values.bPort?.trim()
    if (!a || !b || !aPort || !bPort) {
      issues.push({ level: 'error', message: `${where}：本端设备 / 本端端口 / 对端设备 / 对端端口 必填` })
      continue
    }
    const len = values.lengthM?.trim()
    if (len && (!Number.isFinite(Number(len)) || Number(len) <= 0)) {
      issues.push({ level: 'error', message: `${where}：长度「${len}」不是正数` })
      continue
    }
    const vlan = values.vlan?.trim()
    if (vlan && (!Number.isInteger(Number(vlan)) || Number(vlan) < 1 || Number(vlan) > 4094)) {
      issues.push({ level: 'error', message: `${where}：VLAN「${vlan}」必须是 1-4094` })
      continue
    }
    out.push({
      id: `lk-imp-${a}-${b}-${row}`,
      a: { device: a, port: aPort },
      b: { device: b, port: bPort },
      media: values.media?.trim() || (oob ? 'CAT6' : 'DAC'),
      ...(len ? { lengthM: Number(len) } : {}),
      ...(vlan ? { vlan: Number(vlan) } : {}),
      ...(values.desc?.trim() ? { desc: values.desc.trim() } : {}),
    })
  }
  return out
}

/** 读一份模板工作簿 → 设备 + 连线 + 问题清单。缺失的 sheet 不报错，只回显识别结果 */
export async function importWorkbook(data: Uint8Array): Promise<WorkbookImportResult> {
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(data as unknown as Parameters<ExcelJS.Workbook['xlsx']['load']>[0])
  } catch (error) {
    return {
      rows: [], issues: [{ level: 'error', message: `工作簿无法解析：${(error as Error).message}` }],
      notes: [], links: [], sheets: [],
    }
  }

  const issues: ValidationIssue[] = []
  const notes: string[] = []
  const devices: Device[] = []
  const links: Link[] = []
  const sheets: string[] = []

  for (const ws of wb.worksheets) sheets.push(ws.name)

  for (const name of [IMPORT_SHEETS.servers, IMPORT_SHEETS.netDevices]) {
    const ws = wb.getWorksheet(name) ?? wb.worksheets.find((s) => s.name.trim() === name)
    if (!ws) continue
    const spec = deviceSheetSpec(ws)
    if (!spec) {
      issues.push({ level: 'error', message: `${name}：找不到"主机名"表头，模板列被改过了吗？` })
      continue
    }
    // 示例前缀行不能被当成规划数据：在复制出来的工作簿里清空这些行再交给 importDevices。
    // 不直接改原工作簿——那是调用方传进来的数据，只读是约定。
    const clean = new ExcelJS.Workbook()
    await clean.xlsx.load((await wb.xlsx.writeBuffer()) as unknown as Parameters<ExcelJS.Workbook['xlsx']['load']>[0])
    const cleanWs = clean.getWorksheet(spec.sheet) ?? clean.worksheets.find((s) => s.name === spec.sheet)
    if (!cleanWs) continue
    const nameCol = spec.columns.name
    let skipped = 0
    for (let r = spec.headerRow + 1; r <= cleanWs.rowCount; r++) {
      const v = cellText(cleanWs.getRow(r).getCell(nameCol).value).trim()
      if (!v.startsWith(EXAMPLE_PREFIX)) continue
      cleanWs.getRow(r).eachCell((cell) => { cell.value = null })
      skipped++
    }
    if (skipped > 0) notes.push(`${name}：跳过 ${skipped} 行示例数据`)
    const file = (await clean.xlsx.writeBuffer()) as unknown as Uint8Array
    const r: ImportResult<Device> = await importDevices(file, spec)
    devices.push(...r.rows)
    issues.push(...r.issues)
    notes.push(...r.notes.map((n) => `${name}：${n}`))
  }

  for (const [name, oob] of [[IMPORT_SHEETS.switchWiring, false], [IMPORT_SHEETS.oobWiring, true]] as const) {
    const ws = wb.getWorksheet(name) ?? wb.worksheets.find((s) => s.name.trim() === name)
    if (!ws) continue
    links.push(...parseWiring(ws, oob, issues))
  }

  // 目录外取值只告警不阻断：采购新型号是常态，硬拒会让整张表导不进来。
  // 但必须点名——否则「参考型号库」会被当成「这型号我们认」的证据带进交付文档。
  const unlisted = unlistedDevices(devices)
  for (const e of unlisted.slice(0, 8)) {
    const who = e.devices.join('、') + (e.count > e.devices.length ? ` 等 ${e.count} 台` : '')
    const what = e.model
      ? `型号「${e.model}」（厂商 ${e.vendor || '未填'}）不在设备目录`
      : `厂商「${e.vendor}」不在设备目录`
    issues.push({ level: 'warn', message: `${what}：${who}。可继续导入，导出 LLD 时备注列会标注「${e.model ? '型号' : '厂商'}未收录」` })
  }
  if (unlisted.length > 8) notes.push(`另有 ${unlisted.length - 8} 种目录外取值未逐条列出`)

  if (devices.length === 0 && links.length === 0) {
    issues.push({ level: 'error', message: `没有识别到设备或连线：需要「${IMPORT_SHEETS.servers}」「${IMPORT_SHEETS.netDevices}」「${IMPORT_SHEETS.switchWiring}」或「${IMPORT_SHEETS.oobWiring}」工作表` })
  }
  notes.push(`识别工作表：${sheets.join(' / ')}`)
  return { rows: devices, issues, notes, links, sheets }
}

/**
 * 工作簿导入结果并进项目：设备走既有 mergeIntoProject（按 id / 名字覆盖同名字段），
 * 连线按 id 去重后追加。mergeIntoProject 不接管 links，这里单独做，避免改它的通用签名。
 *
 * 注：目录外取值 warn 必须保留——这是「四处置留痕」的导入侧一环，
 * 丢弃会让 Web 主流程看不到「导出 LLD 时会标注未收录」的提示。
 */
export function mergeWorkbookIntoProject(project: Project, incoming: WorkbookImportResult): MergeResult {
  const merged = mergeIntoProject(project, { devices: incoming.rows })
  const existing = new Set(merged.project.links.map((l) => l.id))
  const added = incoming.links.filter((l) => l.id && !existing.has(l.id))
  return {
    project: { ...merged.project, links: [...merged.project.links, ...added] },
    issues: [...merged.issues, ...incoming.issues],
    notes: [...merged.notes, ...incoming.notes],
  }
}
