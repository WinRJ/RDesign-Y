// 规划表导入 —— 把 xlsx 里的设备台账与网段规划读进模型
//
// 为什么先有 `inspect` 才有 import：列口径必须由人指定（哪列是主机名、哪列是 U 位）。
// 猜错一列，48 台设备的型号就会被写进 SN 里，而且看着还挺像。所以本模块
// **不做自动识别**：每列由调用方用 Excel 列号显式给出，导入器只负责取值、拆分、校验。
//
// 三条约定：
//  1. 纵向合并单元格按母格向下填充 —— 规划表里“同一机柜/同一站点”常写成合并格，
//     不填充就会导出一堆空机柜；
//  2. 一个格子里塞多个地址（`cidr=10.x/27 / vrrp=10.x.30`）时只取需要的那个，
//     其余写进 notes 列出来，不静默丢弃；
//  3. 导入只增补，不清空：已有设备按 id 或名字匹配，只覆盖本次有值的字段。

import ExcelJS from 'exceljs'
import { parseIpCidr, parseIpv4, formatIpv4 } from './ip'
import { defaultHeightOf } from './model-specs'
import { NET_PLANES, isNetPlane, type NetPlane } from './plane'
import type { Device, DeviceType, NetworkSegment, Project } from './model'
import { cellText } from './switch/sanitize-xlsx'
import type { ValidationIssue } from './yaml'

type LoadArg = Parameters<ExcelJS.Xlsx['load']>[0]

/** 表格定位与列映射。列号是 Excel 原列号（A=1），不是相对表头的偏移 */
export interface SheetSpec {
  sheet: string
  /** 表头行号（1 起始）；数据从下一行开始 */
  headerRow: number
  /** 目标字段 → 列号 */
  columns: Record<string, number>
}

export interface ImportResult<T> {
  rows: T[]
  issues: ValidationIssue[]
  /** 结构上的处理说明（合并格填充、多值拆分、默认高度等），逐条给人看 */
  notes: string[]
}

const A = 'A'.charCodeAt(0)

function colToNumber(letters: string): number {
  let n = 0
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - A + 1)
  return n
}

/**
 * 合并单元格的从属格 → 母格。
 * exceljs 多数情况下会把母格的值透给从属格，但这条行为不属于公开契约；
 * 这里显式建一张表兜底，保证“纵向合并向下填充”不依赖库的偶然行为。
 */
function mergeMasterMap(ws: ExcelJS.Worksheet): Map<string, { row: number; col: number }> {
  const map = new Map<string, { row: number; col: number }>()
  for (const ref of ws.model?.merges ?? []) {
    const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(String(ref).replace(/\$/g, '').toUpperCase())
    if (!m) continue
    const c1 = colToNumber(m[1])
    const r1 = Number(m[2])
    const c2 = colToNumber(m[3])
    const r2 = Number(m[4])
    for (let r = r1; r <= r2; r++) {
      for (let c = c1; c <= c2; c++) {
        if (r === r1 && c === c1) continue
        map.set(`${r}:${c}`, { row: r1, col: c1 })
      }
    }
  }
  return map
}

interface RawRow {
  row: number
  values: Record<string, string>
}

/** 读工作表（异步入口，内部逻辑见 readRows） */
async function openSheet(
  data: Uint8Array,
  spec: SheetSpec,
): Promise<{ ws?: ExcelJS.Worksheet; wb?: ExcelJS.Workbook; issues: ValidationIssue[] }> {
  const wb = new ExcelJS.Workbook()
  const issues: ValidationIssue[] = []
  try {
    await wb.xlsx.load(data as unknown as LoadArg)
  } catch (error) {
    return { issues: [{ level: 'error', message: `工作簿无法解析：${(error as Error).message}` }] }
  }
  const ws = wb.getWorksheet(spec.sheet) ?? wb.worksheets.find((s) => s.name.trim() === spec.sheet.trim())
  if (!ws) {
    const names = wb.worksheets.map((s) => s.name).join(' / ')
    issues.push({ level: 'error', message: `找不到工作表「${spec.sheet}」，现有：${names}` })
  }
  return { ws, wb, issues }
}

function readRows(ws: ExcelJS.Worksheet, spec: SheetSpec): { rows: RawRow[]; notes: string[] } {
  const masters = mergeMasterMap(ws)
  const rows: RawRow[] = []
  let filled = 0
  for (let r = spec.headerRow + 1; r <= ws.rowCount; r++) {
    const values: Record<string, string> = {}
    let any = false
    for (const [field, col] of Object.entries(spec.columns)) {
      const own = cellText(ws.getRow(r).getCell(col).value).trim()
      const master = masters.get(`${r}:${col}`)
      const text = own || (master ? cellText(ws.getRow(master.row).getCell(master.col).value).trim() : '')
      // 从属格一律算“填充”一次：exceljs 有时会把母格的值透给从属格，
      // 那样 own 非空但语义上仍是合并填充，按 own 判断会漏计。
      if (master && r > master.row) filled++
      values[field] = text
      if (text) any = true
    }
    if (!any) continue
    rows.push({ row: r, values })
  }
  const notes: string[] = []
  if (filled > 0) notes.push(`合并单元格向下填充 ${filled} 格（同一机柜/站点写成合并格的情形）`)
  return { rows, notes }
}

// ———————————————— 单元格取值 ————————————————

const ADDRESS_TOKEN = /(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?/g

/** CIDR 单元格 → 规范网段 + 同格其余地址（规划表常把 cidr/vrrp/ip 塞一格） */
export function parseCidrCell(text: string): { cidr?: string; others: string[]; normalizedFrom?: string } {
  const tokens = text.match(ADDRESS_TOKEN) ?? []
  const withPrefix = tokens.find((t) => t.includes('/'))
  const others = tokens.filter((t) => !t.includes('/'))
  if (!withPrefix) return { others }
  const parsed = parseIpCidr(withPrefix)
  if (!parsed) return { others }
  const cidr = `${formatIpv4(parsed.network)}/${parsed.prefix}`
  return { cidr, others, normalizedFrom: cidr === withPrefix ? undefined : withPrefix }
}

/** 带标签的网关（`vrrp=10.0.0.1` / `网关=10.0.0.1` / `gw=10.0.0.1`）才算显式；裸地址不猜 */
export function labeledGateway(text: string): string | undefined {
  const m = /(?:vrrp|网关|gw|gateway)\s*[:=]\s*((?:\d{1,3}\.){3}\d{1,3})/i.exec(text)
  if (m && parseIpv4(m[1]) !== undefined) return m[1]
  return undefined
}

const TYPE_ALIAS: Record<string, DeviceType> = {
  server: 'server', 服务器: 'server',
  switch: 'switch', 交换机: 'switch',
  firewall: 'firewall', 防火墙: 'firewall',
  router: 'router', 路由器: 'router',
  storage: 'storage', 存储: 'storage',
  other: 'other', 其他: 'other',
}

const PLANE_ALIAS: Record<string, NetPlane> = {
  mgmt: 'mgmt', 管理: 'mgmt', 管理网: 'mgmt',
  'biz-inner': 'biz-inner', 业务内网: 'biz-inner',
  storage: 'storage', 存储: 'storage', 存储网: 'storage',
  'biz-outer': 'biz-outer', 业务外网: 'biz-outer',
  oob: 'oob', 带外: 'oob', 带外管理: 'oob',
}

/** 平面取值：先认代码，再认中文别名（含“管理网（…）”这类长标签的前缀匹配） */
export function normalizePlane(text: string): NetPlane | undefined {
  const t = text.trim()
  if (isNetPlane(t)) return t
  const direct = PLANE_ALIAS[t]
  if (direct) return direct
  const hit = (Object.keys(PLANE_ALIAS) as string[]).find((k) => t.startsWith(k))
  return hit ? PLANE_ALIAS[hit] : undefined
}

// ———————————————— 网段导入 ————————————————

export const NETWORK_FIELDS = ['plane', 'vlan', 'cidr', 'gateway', 'usage', 'terminatedBy', 'id'] as const

export async function importNetworks(data: Uint8Array, spec: SheetSpec): Promise<ImportResult<NetworkSegment>> {
  const opened = await openSheet(data, spec)
  if (!opened.ws) return { rows: [], issues: opened.issues, notes: [] }
  const { rows, notes } = readRows(opened.ws, spec)
  const issues = [...opened.issues]
  const out: NetworkSegment[] = []
  const seen = new Set<string>()

  for (const { row, values } of rows) {
    const where = `第 ${row} 行`
    const plane = normalizePlane(values.plane ?? '')
    if (!plane) {
      issues.push({ level: 'error', message: `${where}：平面「${values.plane ?? ''}」不认识，可选 ${NET_PLANES.join(' / ')}` })
      continue
    }
    const parsed = parseCidrCell(values.cidr ?? '')
    if (!parsed.cidr) {
      issues.push({ level: 'error', message: `${where}：网段列没有可识别的 CIDR` })
      continue
    }
    if (parsed.normalizedFrom) notes.push(`${where}：${parsed.normalizedFrom} 按网段规范化为 ${parsed.cidr}`)

    let gateway = values.gateway?.trim() || undefined
    if (!gateway) {
      const labeled = labeledGateway(values.cidr ?? '')
      if (labeled) gateway = labeled
      else if (parsed.others.length > 0) {
        notes.push(`${where}：同格另有地址 ${parsed.others.join(' / ')}，未带 vrrp/网关标签，未作为网关导入`)
      }
    }
    if (gateway && parseIpv4(gateway) === undefined) {
      issues.push({ level: 'error', message: `${where}：网关「${gateway}」不是合法 IPv4` })
      continue
    }

    let vlan: number | undefined
    if (values.vlan) {
      vlan = Number(values.vlan)
      if (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094) {
        issues.push({ level: 'error', message: `${where}：VLAN「${values.vlan}」超出 1-4094` })
        continue
      }
    }

    let id = values.id?.trim() || (vlan !== undefined ? `net-${vlan}` : `net-row${row}`)
    if (seen.has(id)) {
      let n = 2
      while (seen.has(`${id}-${n}`)) n++
      notes.push(`${where}：网段 id「${id}」重复，改为 ${id}-${n}`)
      id = `${id}-${n}`
    }
    seen.add(id)

    out.push({
      id,
      plane,
      vlan,
      cidr: parsed.cidr,
      gateway,
      usage: values.usage?.trim() || undefined,
      terminatedBy: values.terminatedBy?.trim() || undefined,
    })
  }
  return { rows: out, issues, notes }
}

// ———————————————— 设备导入 ————————————————

export const DEVICE_FIELDS = [
  'name', 'type', 'role', 'model', 'rack', 'u', 'height', 'vendor', 'mgmtIp', 'sn',
  'bmcIp', 'bmcUser', 'cpu', 'memory', 'systemDisk', 'dataDisk',
] as const

export async function importDevices(data: Uint8Array, spec: SheetSpec): Promise<ImportResult<Device>> {
  const opened = await openSheet(data, spec)
  if (!opened.ws) return { rows: [], issues: opened.issues, notes: [] }
  const { rows, notes } = readRows(opened.ws, spec)
  const issues = [...opened.issues]
  const out: Device[] = []
  const seen = new Set<string>()
  let heightDefaulted = 0
  let heightFromModel = 0

  for (const { row, values } of rows) {
    const where = `第 ${row} 行`
    const name = values.name?.trim()
    if (!name) {
      issues.push({ level: 'error', message: `${where}：没有设备名` })
      continue
    }
    if (seen.has(name)) {
      issues.push({ level: 'error', message: `${where}：设备名「${name}」在表内重复` })
      continue
    }
    seen.add(name)

    const typeText = values.type?.trim() ?? ''
    const type = TYPE_ALIAS[typeText] ?? TYPE_ALIAS[typeText.toLowerCase()]
    if (!type) {
      issues.push({ level: 'error', message: `${where}：设备类型「${typeText}」不认识（服务器/交换机/防火墙/路由器/存储/其他）` })
      continue
    }

    const u = Number(values.u)
    if (!values.u || !Number.isInteger(u) || u < 1) {
      issues.push({ level: 'error', message: `${where}：起始 U 位「${values.u ?? ''}」必须是 ≥1 的整数` })
      continue
    }
    let height = Number(values.height)
    if (!values.height) {
      // 表里有型号时先查公开规格（纯函数，查不到返回 undefined）；
      // 查不到仍暂填 1U 并在说明里单列，不能把这个暂填值说成已知事实。
      const fromModel = defaultHeightOf(values.vendor, values.model)
      height = fromModel ?? 1
      if (fromModel !== undefined) heightFromModel++
      else heightDefaulted++
    } else if (!Number.isInteger(height) || height < 1) {
      issues.push({ level: 'error', message: `${where}：高度「${values.height}」必须是 ≥1 的整数` })
      continue
    }

    if (values.mgmtIp && parseIpv4(values.mgmtIp) === undefined) {
      issues.push({ level: 'error', message: `${where}：管理 IP「${values.mgmtIp}」不是合法 IPv4` })
      continue
    }
    if (values.bmcIp && parseIpv4(values.bmcIp) === undefined) {
      issues.push({ level: 'error', message: `${where}：BMC IP「${values.bmcIp}」不是合法 IPv4` })
      continue
    }

    const hardware = [values.cpu, values.memory, values.systemDisk, values.dataDisk].some(Boolean)
      ? {
          cpu: values.cpu?.trim() || undefined,
          memory: values.memory?.trim() || undefined,
          systemDisk: values.systemDisk?.trim() || undefined,
          dataDisk: values.dataDisk?.trim() || undefined,
        }
      : undefined
    const bmc = values.bmcIp || values.bmcUser
      ? { ip: values.bmcIp?.trim() || undefined, user: values.bmcUser?.trim() || undefined }
      : undefined

    // 多平面 IP：模板里业务内网/存储网是独立列（LLD 也是四列），合进 Device.ips。
    // 只有合法 IPv4 才接，非法值由 validateProject 点名，不在这层塞进交付物。
    const ips: Partial<Record<NetPlane, string>> = {}
    const ipBizInner = values.ipBizInner?.trim()
    const ipStorage = values.ipStorage?.trim()
    if (ipBizInner && parseIpv4(ipBizInner) !== undefined) ips['biz-inner'] = ipBizInner
    if (ipStorage && parseIpv4(ipStorage) !== undefined) ips.storage = ipStorage
    const hasIps = Object.keys(ips).length > 0

    out.push({
      id: name,
      name,
      type,
      role: values.role?.trim() || undefined,
      model: values.model?.trim() || '',
      rack: values.rack?.trim() || '',
      u,
      height,
      vendor: values.vendor?.trim() || undefined,
      mgmtIp: values.mgmtIp?.trim() || undefined,
      sn: values.sn?.trim() || undefined,
      hardware,
      bmc,
      ...(hasIps ? { ips } : {}),
    })
  }
  if (heightFromModel > 0) notes.push(`${heightFromModel} 行按设备型号的公开规格预填高度（仅补缺失，表内显式值优先），现场核对`)
  if (heightDefaulted > 0) notes.push(`${heightDefaulted} 行没有高度列且型号未收录，按 1U 导入，核对后再用`)
  return { rows: out, issues, notes }
}

// ———————————————— 合并进项目 ————————————————

export interface MergeResult {
  project: Project
  issues: ValidationIssue[]
  notes: string[]
}

/**
 * 把导入结果并进项目。
 *  · 设备按 id 精确匹配、再按 name 精确匹配；匹配上只覆盖本次有值的字段，不清空原值。
 *  · 机柜必须已存在：机柜要带 AZ、总 U 数与机房，导入表里往往没有，凭空造会算错上架图。
 */
export function mergeIntoProject(
  project: Project,
  incoming: { networks?: NetworkSegment[]; devices?: Device[] },
): MergeResult {
  const issues: ValidationIssue[] = []
  const notes: string[] = []
  const next: Project = {
    ...project,
    racks: [...project.racks],
    devices: [...project.devices],
    links: [...project.links],
    networks: [...(project.networks ?? [])],
  }

  if (incoming.networks?.length) {
    const index = new Map(next.networks!.map((n, i) => [n.id, i]))
    let added = 0
    let updated = 0
    for (const seg of incoming.networks) {
      const at = index.get(seg.id)
      if (at === undefined) {
        next.networks!.push(seg)
        index.set(seg.id, next.networks!.length - 1)
        added++
      } else {
        next.networks![at] = seg
        updated++
      }
    }
    notes.push(`网段：新增 ${added} 段，覆盖同 id ${updated} 段`)
  }

  if (incoming.devices?.length) {
    const rackIds = new Set(next.racks.map((r) => r.id))
    const rackNames = new Map(next.racks.map((r) => [r.name, r.id]))
    let added = 0
    let updated = 0
    const missingRack = new Set<string>()
    for (const dev of incoming.devices) {
      const rackId = rackIds.has(dev.rack) ? dev.rack : rackNames.get(dev.rack)
      if (!rackId) {
        missingRack.add(dev.rack || '（空）')
        continue
      }
      const at = next.devices.findIndex((d) => d.id === dev.id || d.name === dev.name)
      const resolved = { ...dev, rack: rackId }
      if (at === -1) {
        next.devices.push(resolved)
        added++
      } else {
        // 只覆盖有值的字段：空串或 undefined 表示“这张表没这列”，不是“清空”
        const merged: Device = { ...next.devices[at] }
        for (const [key, value] of Object.entries(resolved) as Array<[keyof Device, unknown]>) {
          if (value === undefined || value === '') continue
          if (key === 'hardware' || key === 'bmc') {
            const parts = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== '')
            if (parts.length > 0) (merged as unknown as Record<string, unknown>)[key] = { ...(merged[key] as object), ...value }
            continue
          }
          ;(merged as unknown as Record<string, unknown>)[key] = value
        }
        next.devices[at] = merged
        updated++
      }
    }
    if (missingRack.size > 0) {
      issues.push({ level: 'error', message: `机柜不存在：${[...missingRack].join(' / ')}；请先在项目里建好机柜（含 AZ、总 U 数）再导入设备` })
    }
    notes.push(`设备：新增 ${added} 台，更新同 id/同名 ${updated} 台`)
  }

  return { project: next, issues, notes }
}

/** 导入用的列映射模板：字段名 + 建议列号，贴进命令行后按实际表改列号 */
export function mappingTemplate(kind: 'networks' | 'devices'): string {
  const fields = kind === 'networks' ? NETWORK_FIELDS : DEVICE_FIELDS
  const lines = fields.map((f, i) => `  ${f}: ${i + 1}`)
  return [
    `# ${kind === 'networks' ? '网段规划表' : '设备台账表'}列映射：字段 → Excel 列号（A=1）`,
    `kind: ${kind}`,
    'sheet: Sheet1',
    'headerRow: 1',
    'columns:',
    ...lines,
  ].join('\n')
}
