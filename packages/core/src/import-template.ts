// 导入模板 —— 给用户下载的 xlsx 模板与工作簿级导入的列定义
//
// 为什么不复用 LLD_COLUMNS 直接当模板列：LLD 是**交付视图**，列里有"备注/角色说明"
// 这类输出字段，也缺导入必需的"类型/高度"。模板是**录入视图**，两者用途不同。
// 但列名尽量与 LLD 一致（机房、主机名、机柜、U位…），让用户填完导入再导出 LLD 时
// 看着是同一套词——同一事实在两处用不同名字，填表人一定会问"这俩是不是一回事"。
//
// 三条纪律：
//  1. 每张 sheet 的列定义只有一份，模板生成与导入解析共用，不各写一遍；
//  2. sheet 名固定，导入按名识别，模板无需预知项目里有哪些交换机组（A 方案）；
//  3. 连线 sheet 每行的"本端设备"决定归哪台交换机，组的概念在渲染时形成，不在模板里预建 sheet。

import ExcelJS from 'exceljs'
import { LLD_COLUMNS } from './renderers/lld'

export const IMPORT_SHEETS = {
  servers: '服务器信息',
  netDevices: '网络设备信息',
  switchWiring: '交换机连线',
  oobWiring: '带外交换机连线',
} as const

export type ImportSheetName = (typeof IMPORT_SHEETS)[keyof typeof IMPORT_SHEETS]

/** 列规格：表头文字 = LLD 同源列名；field = 导入解析用的字段名；required 仅作说明，校验仍走 importDevices */
export interface TemplateColumn {
  header: string
  field: string
  /** 示例值，写进模板第二行给人照着填 */
  sample?: string
  required?: boolean
}

/**
 * 服务器模板列。字段名与 import-xlsx.ts 的 DEVICE_FIELDS 对齐，
 * 多平面 IP 用独立列（LLD 里也是四列），解析时合进 Device.ips。
 */
export const SERVER_TEMPLATE_COLUMNS: TemplateColumn[] = [
  { header: '机房', field: 'datacenter', sample: '中卫 A 楼' },
  { header: '房间号', field: 'room', sample: 'A-201' },
  { header: '主机名', field: 'name', sample: 'master1-a01-01u-101-xx', required: true },
  { header: '类型', field: 'type', sample: '服务器', required: true },
  { header: '角色', field: 'role', sample: 'master' },
  { header: '机柜', field: 'rack', sample: 'R01', required: true },
  { header: 'U位', field: 'u', sample: '1', required: true },
  { header: '高度', field: 'height', sample: '2' },
  { header: '厂商', field: 'vendor', sample: 'huawei' },
  { header: '型号', field: 'model', sample: '2288H V6' },
  { header: 'CPU', field: 'cpu', sample: '2×鲲鹏920' },
  { header: '内存', field: 'memory', sample: '512GB' },
  { header: '系统盘', field: 'systemDisk', sample: '2×960G SSD' },
  { header: '数据盘', field: 'dataDisk', sample: '4×3.84T NVMe' },
  { header: '管理IP', field: 'mgmtIp', sample: '10.10.0.11' },
  { header: '业务内网IP', field: 'ipBizInner', sample: '10.20.0.11' },
  { header: '存储网IP', field: 'ipStorage', sample: '10.30.0.11' },
  { header: '带外IP', field: 'bmcIp', sample: '10.255.0.11' },
  { header: '带外用户', field: 'bmcUser', sample: 'netadmin' },
  { header: 'SN号', field: 'sn', sample: 'SN001' },
]

/**
 * 网络设备模板列（交换机 + 防火墙 + 路由器 + 存储等）。
 * LLD 的"设备角色/角色说明/console密码"是输出字段，模板里只留一个"角色"输入列。
 */
export const NETWORK_TEMPLATE_COLUMNS: TemplateColumn[] = [
  { header: '机房', field: 'datacenter', sample: '中卫 A 楼' },
  { header: '房间号', field: 'room', sample: 'A-201' },
  { header: '主机名', field: 'name', sample: 'dc-ASW-1.1', required: true },
  { header: '类型', field: 'type', sample: '交换机', required: true },
  { header: '角色', field: 'role', sample: 'ASW' },
  { header: '机柜', field: 'rack', sample: 'R01', required: true },
  { header: 'U位', field: 'u', sample: '20', required: true },
  { header: '高度', field: 'height', sample: '1' },
  { header: '厂商', field: 'vendor', sample: 'huawei' },
  { header: '型号', field: 'model', sample: 'CE6885-48YS8CQ' },
  { header: '管理IP', field: 'mgmtIp', sample: '10.10.0.21' },
  { header: 'SN号', field: 'sn', sample: 'SN002' },
]

/** 连线模板列：与 LLD 的 SWITCH_CENTRIC_COLUMNS 同源，去掉只读的标签列与序号 */
export const WIRING_TEMPLATE_COLUMNS: TemplateColumn[] = [
  { header: '本端设备', field: 'a', sample: 'dc-ASW-1.1', required: true },
  { header: '本端端口', field: 'aPort', sample: '25GE1/0/1', required: true },
  { header: '对端设备', field: 'b', sample: 'srv-01', required: true },
  { header: '对端端口', field: 'bPort', sample: 'T1', required: true },
  { header: '介质', field: 'media', sample: 'DAC' },
  { header: '长度(m)', field: 'lengthM', sample: '3' },
  { header: 'VLAN', field: 'vlan', sample: '92' },
  { header: '备注', field: 'desc', sample: '' },
]

export const TEMPLATE_SHEETS: Record<string, TemplateColumn[]> = {
  [IMPORT_SHEETS.servers]: SERVER_TEMPLATE_COLUMNS,
  [IMPORT_SHEETS.netDevices]: NETWORK_TEMPLATE_COLUMNS,
  [IMPORT_SHEETS.switchWiring]: WIRING_TEMPLATE_COLUMNS,
  [IMPORT_SHEETS.oobWiring]: WIRING_TEMPLATE_COLUMNS,
}

/** sheet 名 → 列映射（列号从 1 起）。导入时按表头文字定位，不依赖固定列序 */
export function headerToFields(sheetName: string, headers: string[]): Record<string, number> {
  const cols = TEMPLATE_SHEETS[sheetName]
  if (!cols) return {}
  const out: Record<string, number> = {}
  for (const [i, header] of headers.entries()) {
    const col = cols.find((c) => c.header === header.trim())
    if (col) out[col.field] = i + 1
  }
  return out
}

/** 模板表头与 LLD 同源列名对照，供说明页展示，避免两处列名漂移 */
export function sharedHeaders(): string[] {
  const lld = new Set([...LLD_COLUMNS.servers, ...LLD_COLUMNS.netDevices])
  return [...new Set([...SERVER_TEMPLATE_COLUMNS, ...NETWORK_TEMPLATE_COLUMNS].map((c) => c.header))]
    .filter((h) => lld.has(h))
}

/**
 * 生成可下载的 xlsx 模板：每张 sheet 只写表头 + 两行空白，示例值放到"填写说明"页。
 *
 * 为什么不在数据区写示例行：示例与真实数据同在数据区，用户改一半就导入，
 * 半截示例会被当成规划数据进项目（实测踩过：示例主机名变成了真设备）。
 * 想要"照着填"的引导，用表头批注 + 说明页的逐列示例，既不污染数据区，
 * 也不用让导入器猜哪行是示例——这是数据诚实红线在模板上的落点。
 */
export async function renderImportTemplateXlsx(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RDesign'

  for (const [sheetName, cols] of Object.entries(TEMPLATE_SHEETS)) {
    const ws = wb.addWorksheet(sheetName)
    ws.addRow(cols.map((c) => c.header))
    ws.getRow(1).font = { bold: true }
    // 示例写进表头批注：鼠标悬停可见，绝不占用数据行
    for (const [i, c] of cols.entries()) {
      const cell = ws.getRow(1).getCell(i + 1)
      cell.note = [c.required ? '必填' : '选填', c.sample ? `示例：${c.sample}` : '', c.header].filter(Boolean).join('\n')
    }
    ws.addRow(cols.map(() => ''))
    ws.addRow(cols.map(() => ''))
    ws.columns = cols.map((c) => ({ width: Math.max(12, Math.min(26, c.header.length * 2 + 4)) }))
  }

  const note = wb.addWorksheet('填写说明')
  note.columns = [{ width: 22 }, { width: 96 }]
  note.addRow(['RDesign 导入模板填写说明'])
  note.getRow(1).font = { bold: true }
  note.addRow([])
  note.addRow(['sheet', '用途'])
  note.getRow(3).font = { bold: true }
  note.addRow([IMPORT_SHEETS.servers, '服务器台账：一行一台，主机名/类型/机柜/U位必填'])
  note.addRow([IMPORT_SHEETS.netDevices, '网络设备台账（含安全设备）：一行一台，类型填"交换机/防火墙/路由器/存储/其他"'])
  note.addRow([IMPORT_SHEETS.switchWiring, '业务网交换机连线：一行一条连接，本端设备决定归属哪台交换机'])
  note.addRow([IMPORT_SHEETS.oobWiring, '带外交换机连线：IPMI 口连接一行一条'])
  note.addRow([])
  note.addRow(['规则', '说明'])
  note.getRow(9).font = { bold: true }
  note.addRow(['填写位置', '从表头下一行开始逐行录入；数据区没有示例行，示例值见各列表头批注'])
  note.addRow(['高度留空', '按设备型号公开规格自动填；型号查不到则暂按 1U，并在导入说明里单列'])
  note.addRow(['列名', '按表头文字识别，可调整列顺序；不要改列名，改了就识别不到'])
  note.addRow(['U 位冲突', '同机柜 U 位重叠会在导入后由校验报 error，并在上架图点名'])
  note.addRow(['设备侧端口', '服务器侧端口按归属推导（IPMI / T1…），交换机侧端口请按现场实际填写'])
  note.addRow(['与 LLD 同源', `与 LLD 共用的列名：${sharedHeaders().join('、')}`])

  // ExcelJS 的类型声明把 writeBuffer 标成 Promise<Buffer>；它运行时就是 Uint8Array，
  // 这里显式转成 core 的统一字节类型，保持 core 不依赖 Node 的 Buffer 名词。
  return wb.xlsx.writeBuffer() as unknown as Promise<Uint8Array>
}
