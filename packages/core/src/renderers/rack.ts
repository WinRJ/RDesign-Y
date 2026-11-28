import ExcelJS from 'exceljs'
import type { Project, Rack } from '../model'
import { TYPE_COLORS, DEVICE_TYPE_LABEL } from '../model'
import { clampRackUnits, DEFAULT_RACK_UNITS, MAX_RACK_UNITS } from '../limits'
import { deviceFitsRack } from '../rack-slot'
import { esc } from './topology'
import { hexToArgb, thinBorder } from './xlsx-style'

const U_H = 18
const RACK_W = 320
const PAD_L = 44
const PAD_R = 44
const PAD_T = 34
const PAD_B = 20

/**
 * 渲染兜底：机柜 U 数与设备 U 位都按物理上限夹取后再画。
 *
 * 上架图是逐 U 渲染的（SVG 每 U 一组线 + 两个编号，Excel 每 U 一行），
 * 数据里 units=999999 会产出几十万个节点 / 行，浏览器或 ExcelJS 直接卡死；
 * u / height 越界还会算出负行号与负 y，ExcelJS 的 mergeCells 会抛错。
 * 这里只夹显示、不改数据：越界由 validateProject 报 error、Web 上架图点名，
 * 且在图上写一行说明，避免「设备莫名少了几台」变成静默丢数据。
 */
function drawableUnits(rack: Rack): number {
  return clampRackUnits(rack.units)
}

function outOfRangeNote(rack: Rack, units: number): string {
  return rack.units === units ? '' : `（U 数 ${String(rack.units)} 越界，按 ${units}U 显示，上限 ${MAX_RACK_UNITS}U）`
}

// 渲染器：上架图 → SVG 字符串（页面预览/单图导出用；交付主格式为 xlsx，见 renderRackXlsx）
export function renderRackSvg(project: Project, rack: Rack): string {
  const units = drawableUnits(rack)
  const all = project.devices.filter((d) => d.rack === rack.id)
  const devs = all.filter((d) => deviceFitsRack(d, units)).sort((a, b) => b.u - a.u)
  const skipped = all.length - devs.length
  const h = units * U_H + PAD_T + PAD_B
  const w = RACK_W + PAD_L + PAD_R
  const uToY = (u: number) => PAD_T + (units - u) * U_H
  const parts: string[] = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="ui-monospace,monospace">`)
  parts.push(`<rect width="${w}" height="${h}" fill="#FFFFFF"/>`)
  parts.push(`<text x="${PAD_L + RACK_W / 2}" y="20" text-anchor="middle" fill="#111827" font-size="13" font-weight="600">${esc(rack.name)} 机柜上架图${esc(outOfRangeNote(rack, units))}</text>`)
  parts.push(`<rect x="${PAD_L}" y="${PAD_T}" width="${RACK_W}" height="${units * U_H}" fill="#FFFFFF" stroke="#CBD5E1"/>`)
  for (let i = 0; i < units; i++) {
    const u = units - i
    const y = uToY(u)
    parts.push(`<line x1="${PAD_L}" y1="${y}" x2="${PAD_L + RACK_W}" y2="${y}" stroke="#E2E8F0"/>`)
    parts.push(`<text x="${PAD_L - 8}" y="${y + U_H / 2 + 3.5}" text-anchor="end" fill="#64748B" font-size="9">${u}</text>`)
    parts.push(`<text x="${PAD_L + RACK_W + 8}" y="${y + U_H / 2 + 3.5}" fill="#64748B" font-size="9">${u}</text>`)
  }
  for (const d of devs) {
    const y = uToY(d.u + d.height - 1)
    const bh = d.height * U_H
    const color = TYPE_COLORS[d.type] ?? TYPE_COLORS.other
    parts.push(`<rect x="${PAD_L + 2}" y="${y + 1}" width="${RACK_W - 4}" height="${bh - 2}" rx="2" fill="${color}" fill-opacity="0.10" stroke="${color}"/>`)
    if (bh >= 14) parts.push(`<text x="${PAD_L + RACK_W / 2}" y="${y + bh / 2 + (bh >= 30 ? -2 : 3.5)}" text-anchor="middle" fill="#111827" font-size="11" font-weight="600">${esc(d.name)}</text>`)
    if (bh >= 30) parts.push(`<text x="${PAD_L + RACK_W / 2}" y="${y + bh / 2 + 12}" text-anchor="middle" fill="#64748B" font-size="9.5">${esc(d.model)} · U${d.u}${d.height > 1 ? `~U${d.u + d.height - 1}` : ''}</text>`)
  }
  if (skipped > 0) {
    parts.push(`<text x="${PAD_L}" y="${h - 5}" fill="#DC2626" font-size="9">${esc(`${skipped} 台设备 U 位/高度越界（超过 ${units}U 或非法），未绘制，请按校验清单修正`)}</text>`)
  }
  parts.push(`</svg>`)
  return parts.join('\n')
}

// 渲染器：上架图 → xlsx（交付主格式，v2.5）
// 布局：行 = U 位（大 U 号在上），每个机柜占两列（U 号列 + 内容列）横向并排
// 设备块 = 纵向合并单元格 + 类型填充色
export async function renderRackXlsx(project: Project): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('上架图')
  fillRackSheet(ws, project)
  const buf = await wb.xlsx.writeBuffer()
  return new Uint8Array(buf as ArrayBuffer)
}

/**
 * 把上架规划填进一个已存在的工作表。
 * LLD 的「设备上架规划」页与独立导出的上架图是同一版式，抽出来共用——
 * 两处各写一遍，改一处忘另一处，甲方会拿到两个不同的上架图。
 */
export function fillRackSheet(ws: ExcelJS.Worksheet, project: Project): void {
  // 用 reduce 而不是 Math.max(...arr)：机柜数量多时展开参数会让 JS 栈溢出，
  // 而且夹取后每个值都 ≤ 60，图例行位置恒定，不会随脏数据飘到几十万行外。
  const maxUnits = project.racks.reduce((m, r) => Math.max(m, drawableUnits(r)), DEFAULT_RACK_UNITS)

  project.racks.forEach((rack, ri) => {
    const units = drawableUnits(rack)
    const uCol = ri * 2 + 1
    const cCol = ri * 2 + 2
    ws.getColumn(uCol).width = 6
    ws.getColumn(cCol).width = 44
    // 机柜标题
    const title = ws.getCell(1, cCol)
    title.value = `${rack.name}（${rack.units}U${rack.units === units ? '' : `，越界按 ${units}U 显示`}）`
    title.font = { bold: true, size: 12 }
    title.alignment = { horizontal: 'center' }
    // U 位网格
    for (let u = 1; u <= units; u++) {
      const row = 1 + (units - u) + 1 // 第 1 行标题，大 U 号在上
      ws.getCell(row, uCol).value = u
      ws.getCell(row, uCol).font = { size: 9, color: { argb: 'FF64748B' } }
      ws.getCell(row, uCol).alignment = { horizontal: 'center' }
      ws.getCell(row, cCol).border = thinBorder()
      ws.getRow(row).height = 16
    }
    // 设备块：越界的画不出来（负行号 / 巨量合并），先过滤并在下面点名
    const all = project.devices.filter((x) => x.rack === rack.id)
    const devs = all.filter((d) => deviceFitsRack(d, units))
    for (const d of devs) {
      const topRow = 1 + (units - (d.u + d.height - 1)) + 1
      const bottomRow = 1 + (units - d.u) + 1
      if (d.height > 1) ws.mergeCells(topRow, cCol, bottomRow, cCol)
      const cell = ws.getCell(topRow, cCol)
      cell.value = `${d.name}｜${d.model}${d.height > 1 ? `｜U${d.u}~U${d.u + d.height - 1}` : `｜U${d.u}`}`
      cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
      cell.font = { bold: true, size: 10 }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hexToArgb(TYPE_COLORS[d.type] ?? TYPE_COLORS.other, '1A') } }
      for (let r = topRow; r <= bottomRow; r++) ws.getCell(r, cCol).border = thinBorder()
    }
    // 图例行：按每柜 6 列步进而非机柜的 2 列网格——设备类型共 6 种，
    // 各柜图例块因此互不重叠；图例是独立行，不需要与机柜列对齐。
    const legendRowIdx = maxUnits + 3
    const types = [...new Set(devs.map((x) => x.type))]
    types.forEach((t, i) => {
      const c = ws.getCell(legendRowIdx, ri * 6 + 1 + i)
      c.value = DEVICE_TYPE_LABEL[t]
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hexToArgb(TYPE_COLORS[t], '1A') } }
    })
    const skipped = all.length - devs.length
    if (skipped > 0) {
      const note = ws.getCell(legendRowIdx + 1, cCol)
      note.value = `${skipped} 台设备 U 位/高度越界（超过 ${units}U 或非法），未绘制，请按校验清单修正`
      note.font = { size: 9, color: { argb: 'FFDC2626' } }
    }
  })
}
