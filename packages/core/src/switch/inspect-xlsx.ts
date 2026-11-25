// 工作簿结构探测器 —— 只读，回答“这张表里有什么”，不产出导入结果
//
// 为什么先做探测而不是直接导入：导入要落到 Project/Device 模型，需要先定字段口径
// （哪列是主机名、哪列是机柜、U 位怎么表示、合并单元格算谁）。这些口径未定时，
// 写一个“看起来能导”的导入器只会把猜测塞进模型。探测器的产出是可核对的：
// 每列猜成什么、依据是什么、置信度高低，人看一眼就能否定。
//
// 三条硬规则：
//  1. 敏感列（表头含密码/口令/密钥/token）只报列名与非空数，**样例值一律不显示**；
//  2. 不写文件、不改工作簿、不产生导入中间件；
//  3. 取值与猜测都是确定性规则，同一份表跑两次结果一致。

import ExcelJS from 'exceljs'
import { SECRET_HEADER_RE } from './sanitize'
import { cellText } from './sanitize-xlsx'

type LoadArg = Parameters<ExcelJS.Xlsx['load']>[0]

/** 一列被猜成什么 */
export type FieldGuess =
  | '主机名'
  | 'IPv4 地址'
  | '网段 CIDR'
  | '掩码'
  | 'VLAN ID'
  | '机柜'
  | 'U 位'
  | '机房'
  | '站点'
  | '型号'
  | '厂商'
  | '角色'
  | '序列号'
  | '整数'
  | '文本'
  | '空列'

export interface InspectedColumn {
  /** 列序，1 起始（与 Excel 列号一致） */
  column: number
  /** 表头原文；无表头时为空串 */
  header: string
  nonEmpty: number
  unique: number
  /** 表头命中敏感词：样例值不显示 */
  sensitive: boolean
  guess: FieldGuess
  /** high = 表头与取值都支持；low = 只有其中一边支持（猜的，需人确认） */
  confidence: 'high' | 'low'
  /** 猜测依据，写给人看 */
  basis: string
  /** 样例值（最多 3 个，敏感列显示占位） */
  samples: string[]
}

export interface InspectedSheet {
  name: string
  /** 有内容的行数 */
  rowCount: number
  /** 有内容的列数 */
  colCount: number
  /** 猜的表头行号（1 起始）；undefined 表示没找到 */
  headerRow?: number
  mergedCells: number
  columns: InspectedColumn[]
  /** 结构上的注意事项，逐条给人看 */
  notes: string[]
}

const MAX_SAMPLES = 3
const MAX_SAMPLE_LEN = 32

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/
const CIDR = /^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/
const MASK = /^(?:255|254|252|248|240|224|192|128|0)(?:\.(?:255|254|252|248|240|224|192|128|0)){3}$/
const HOSTNAME_LIKE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/
const INT = /^\d+$/

/**
 * 表头关键词 → 字段。按顺序匹配，先命中先用。
 *
 * 顺序是按“特异性”排的，不是随便排的：`MGT(vlan8)地址` 这类表头同时含 vlan 与地址，
 * 若让 vlan 先命中就会把 IP 列猜成 VLAN 列（实测踩过）。带“地址/IP/网关/掩码/网段”的
 * 一律先判为地址类，只有纯 `所属vlan` 这种没有地址字样的才归 VLAN。
 */
const HEADER_HINTS: Array<{ re: RegExp; field: FieldGuess; why: string }> = [
  { re: /c?idr|网段/i, field: '网段 CIDR', why: '表头含网段/CIDR' },
  { re: /掩码|netmask/i, field: '掩码', why: '表头含掩码' },
  { re: /网关|gateway/i, field: 'IPv4 地址', why: '表头含网关' },
  { re: /ip|地址|address/i, field: 'IPv4 地址', why: '表头含 IP/地址' },
  { re: /vlan|虚拟局域网/i, field: 'VLAN ID', why: '表头含 VLAN' },
  { re: /主机名|hostname|设备名|设备名称/i, field: '主机名', why: '表头含主机名/设备名' },
  { re: /机柜|rack/i, field: '机柜', why: '表头含机柜' },
  { re: /u\s*位|起始u/i, field: 'U 位', why: '表头含 U 位' },
  { re: /机房|room|idc/i, field: '机房', why: '表头含机房' },
  { re: /站点|site|region|地域/i, field: '站点', why: '表头含站点/地域' },
  { re: /型号|model|产品/i, field: '型号', why: '表头含型号' },
  { re: /厂商|厂家|品牌|vendor|manufacturer/i, field: '厂商', why: '表头含厂商' },
  { re: /角色|role|功能组件/i, field: '角色', why: '表头含角色' },
  { re: /序列号|sn\b|serial/i, field: '序列号', why: '表头含序列号' },
  { re: /序号|编号/i, field: '整数', why: '表头含序号/编号' },
]

/** 这几种取值格式比表头更可信：表头与取值冲突时按取值判 */
const TRUST_VALUES_OVER_HEADER: FieldGuess[] = ['IPv4 地址', '网段 CIDR', '掩码', '主机名']

/**
 * 粗分“取值家族”：同为整数、同为文本的字段互相之间不算冲突。
 * 不加这一层，`序号` 列会因为“取值全是 1-4094 的整数”被提示“看着像 VLAN，需确认”，
 * 满屏都是无意义告警，真正需要人看的冲突反而被淹掉。
 */
function fieldFamily(f: FieldGuess): 'int' | 'text' | 'addr' | 'none' {
  if (f === '整数' || f === 'VLAN ID' || f === 'U 位') return 'int'
  if (f === 'IPv4 地址' || f === '网段 CIDR' || f === '掩码') return 'addr'
  if (f === '空列') return 'none'
  return 'text'
}

const isIpv4 = (s: string): boolean => {
  if (!IPV4.test(s)) return false
  return s.split('.').every((p) => Number(p) >= 0 && Number(p) <= 255)
}
const isCidr = (s: string): boolean => {
  if (!CIDR.test(s)) return false
  const [ip, p] = s.split('/')
  return isIpv4(ip) && Number(p) >= 0 && Number(p) <= 32
}
const isMask = (s: string): boolean => MASK.test(s)
const isInt = (s: string): boolean => INT.test(s)
const isVlanRange = (s: string): boolean => isInt(s) && Number(s) >= 1 && Number(s) <= 4094
const isHostnameLike = (s: string): boolean => HOSTNAME_LIKE.test(s) && /[a-z]/.test(s) && s.length >= 4

/** 按取值反推字段（只在表头没给线索时用） */
function guessByValues(values: string[]): { field: FieldGuess; basis: string } {
  if (values.length === 0) return { field: '空列', basis: '无数据' }
  const all = (f: (s: string) => boolean): boolean => values.every(f)
  if (all(isCidr)) return { field: '网段 CIDR', basis: '取值全部是 CIDR' }
  if (all(isIpv4)) return { field: 'IPv4 地址', basis: '取值全部是 IPv4' }
  if (all(isMask)) return { field: '掩码', basis: '取值全部是点分掩码' }
  if (all(isVlanRange) && new Set(values).size <= 64) {
    return { field: 'VLAN ID', basis: '取值全部是 1-4094 的整数且不重复太多' }
  }
  if (all(isHostnameLike)) return { field: '主机名', basis: '取值形如小写主机名' }
  if (all(isInt)) return { field: '整数', basis: '取值全部是整数' }
  return { field: '文本', basis: '取值无统一格式' }
}

function truncate(s: string): string {
  const v = s.replace(/\s+/g, ' ').trim()
  return v.length > MAX_SAMPLE_LEN ? `${v.slice(0, MAX_SAMPLE_LEN)}…` : v
}

const ADDRESS_TOKEN = /(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?/g

/** 一个单元格里出现几个地址/网段（真实 LLD 常把 cidr / vrrp / ip 三件事塞一格） */
function countAddressTokens(cell: string): number {
  return (cell.match(ADDRESS_TOKEN) ?? []).length
}

/** 合并单元格按方向拆开统计：横向多为大标题/分组表头，纵向多为分组（导入需向下填充） */
function mergeStat(ws: ExcelJS.Worksheet): { total: number; horizontal: number; vertical: number } {
  const merges = ws.model?.merges ?? []
  let horizontal = 0
  let vertical = 0
  for (const r of merges) {
    const m = /^\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$/.exec(String(r).replace(/\s/g, ''))
    if (!m) continue
    if (m[1] === m[3] && m[2] !== m[4]) vertical++
    else if (m[2] === m[4] && m[1] !== m[3]) horizontal++
  }
  return { total: merges.length, horizontal, vertical }
}

/** 探测一个工作簿 */
export async function inspectWorkbook(data: Uint8Array): Promise<InspectedSheet[]> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(data as unknown as LoadArg)

  const sheets: InspectedSheet[] = []
  wb.eachSheet((ws) => {
    // 先摊成矩阵：rowNumber → cells（1 起始下标在 cells[0]）
    // 合并单元格的从属格会返回母格的值（A1:H1 会让 8 列都读到标题），
    // 因此从属格一律当空格处理，否则“标题行”会被误判成 8 列的“表头行”。
    const rows: Array<{ row: number; cells: string[] }> = []
    let colCount = 0
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const cells: string[] = []
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        cells[colNumber - 1] = cell.isMerged ? '' : cellText(cell.value).trim()
      })
      const filled = Array.from(cells, (c) => c ?? '')
      colCount = Math.max(colCount, filled.length)
      rows.push({ row: rowNumber, cells: filled })
    })

    const notes: string[] = []
    const nonEmptyCount = (r: { cells: string[] }): number => r.cells.filter((c) => c !== '').length
    const maxWidth = rows.reduce((m, r) => Math.max(m, nonEmptyCount(r)), 0)

    // 表头行：一般是第一条有两个以上非空单元格的行；
    // 但整张表只有一列时（单列表格），任何一行都只有 1 格，此时取第一条有内容的行。
    const headerIdx =
      maxWidth <= 1 ? rows.findIndex((r) => nonEmptyCount(r) > 0) : rows.findIndex((r) => nonEmptyCount(r) >= 2)
    const headerRow = headerIdx >= 0 ? rows[headerIdx].row : undefined
    if (headerIdx > 0 && maxWidth > 1) {
      notes.push(`第 ${rows[0].row} 行只有 ${nonEmptyCount(rows[0])} 个非空单元格，疑似大标题而非表头（表头取第 ${headerRow} 行）`)
    }
    if (headerIdx < 0) notes.push('没有找到表头行（整表无内容）')

    const merge = mergeStat(ws)
    if (merge.total > 0) {
      const parts: string[] = []
      if (merge.horizontal > 0) parts.push(`横向 ${merge.horizontal} 处（多为大标题/分组表头）`)
      if (merge.vertical > 0) parts.push(`纵向 ${merge.vertical} 处（多为分组，导入时需向下填充）`)
      notes.push(`合并单元格 ${merge.total} 处：${parts.join('；') || '方向无法判定'}`)
    }

    const headerCells = headerIdx >= 0 ? rows[headerIdx].cells : []
    const dataRows = headerIdx >= 0 ? rows.slice(headerIdx + 1) : rows

    // 数据行里比表头更靠右的列，说明表头没覆盖全 → 可能是分块表或多级表头
    const dataWidth = dataRows.reduce((m, r) => Math.max(m, r.cells.filter((c) => c !== '').length), 0)
    if (headerCells.length < dataWidth) {
      notes.push(`数据区比表头宽（表头 ${headerCells.length} 列 / 数据 ${dataWidth} 列），可能是分块表格或多级表头`)
    }

    const columns: InspectedColumn[] = []
    for (let ci = 0; ci < Math.max(headerCells.length, dataWidth); ci++) {
      const header = (headerCells[ci] ?? '').trim()
      const values = dataRows.map((r) => r.cells[ci] ?? '').filter((v) => v !== '')
      const sensitive = header !== '' && SECRET_HEADER_RE.test(header)

      const hint = HEADER_HINTS.find((h) => header !== '' && h.re.test(header))
      let guess: FieldGuess
      let basis: string
      let confidence: 'high' | 'low'

      if (values.length === 0) {
        guess = '空列'
        basis = header ? '表头有名字但没有数据' : '整列为空'
        confidence = header ? 'low' : 'high'
      } else if (hint) {
        const byValue = guessByValues(values)
        if (byValue.field === hint.field) {
          guess = hint.field
          basis = `${hint.why}，且取值也吻合`
          confidence = 'high'
        } else if (fieldFamily(byValue.field) === fieldFamily(hint.field)) {
          // 同一家族（都是整数、都是文本）：表头与取值不矛盾，按表头走，不必告警
          guess = hint.field
          basis = `${hint.why}，取值格式一致`
          confidence = 'high'
        } else if (TRUST_VALUES_OVER_HEADER.includes(byValue.field)) {
          // 取值格式很硬（整列都是 IP/CIDR/掩码/主机名），表头却说是别的 → 信取值
          guess = byValue.field
          basis = `${hint.why}，但取值全部是「${byValue.field}」，按取值判（表头与实际不符，需确认）`
          confidence = 'low'
        } else {
          guess = hint.field
          basis = `${hint.why}；但取值看着像「${byValue.field}」（${byValue.basis}），需确认`
          confidence = 'low'
        }
      } else {
        const byValue = guessByValues(values)
        guess = byValue.field
        if (sensitive) {
          basis = '敏感列：表头含口令/密钥类字段，只报列名与数量'
        } else {
          basis = header ? `表头无线索，${byValue.basis}` : `无表头，${byValue.basis}`
        }
        confidence = 'low'
      }

      const distinct = [...new Set(values)]
      columns.push({
        column: ci + 1,
        header,
        nonEmpty: values.length,
        unique: distinct.length,
        sensitive,
        guess,
        confidence,
        basis,
        samples: sensitive ? ['（敏感列，不显示样例）'] : distinct.slice(0, MAX_SAMPLES).map(truncate),
      })
    }

    if (columns.some((c) => c.sensitive)) {
      notes.push(`含 ${columns.filter((c) => c.sensitive).length} 个敏感列：只报列名，样例值不显示`)
    }
    if (columns.some((c) => c.confidence === 'low')) {
      notes.push(`${columns.filter((c) => c.confidence === 'low').length} 列的字段猜测置信度低，导入前需人工确认`)
    }

    // 一个单元格塞多个值（真实 LLD 很常见：`cidr=10.x.x.0/27 / vrrp=10.x.x.30`），导入时必须拆
    const multiValue = dataRows.reduce(
      (n, r) => n + r.cells.filter((c) => countAddressTokens(c) >= 2).length,
      0,
    )
    if (multiValue > 0) {
      notes.push(`有 ${multiValue} 个单元格塞了 2 个以上地址/网段，导入时需拆分`)
    }

    sheets.push({
      name: ws.name,
      rowCount: rows.length,
      colCount,
      headerRow,
      mergedCells: merge.total,
      columns,
      notes,
    })
  })

  return sheets
}

/** 渲染探测报告（markdown） */
export function renderInspection(sheets: InspectedSheet[], source?: string): string {
  const out: string[] = []
  out.push('# 工作簿结构探测')
  out.push('')
  out.push(
    `来源：${source ?? '（未提供文件名）'}　工作表 ${sheets.length} 个。` +
      '这是只读探测：没有写出任何导入结果，也没有修改原文件。',
  )
  out.push('')
  out.push('字段猜测是按“表头关键词 + 取值格式”两路对照得出的，`置信度` 为 low 的列务必人工确认。')
  out.push('')

  for (const s of sheets) {
    out.push(`## ${s.name}`)
    out.push('')
    out.push(
      `行 ${s.rowCount}　列 ${s.colCount}　表头行 ${s.headerRow ?? '（未识别）'}　合并单元格 ${s.mergedCells} 处`,
    )
    out.push('')
    if (s.notes.length > 0) {
      for (const n of s.notes) out.push(`- ${n}`)
      out.push('')
    }
    out.push('| 列 | 表头 | 有值 | 去重 | 猜测 | 置信度 | 依据 | 样例 |')
    out.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const c of s.columns) {
      const samples = c.samples.length === 0 ? '—' : c.samples.join(' / ')
      out.push(
        `| ${c.column} | ${c.header || '（无）'} | ${c.nonEmpty} | ${c.unique} | ${c.guess} | ${c.confidence} | ${c.basis} | ${samples} |`,
      )
    }
    out.push('')
  }

  return out.join('\n')
}
