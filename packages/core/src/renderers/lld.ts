// LLD 渲染器 —— 交付给甲方与施工方的 Excel 规划文档
//
// 列定义来自三份真实 LLD（LLD-C / LLD-A / LLD-B），
// 对齐的是 LLD-C 那份：它最完整、有目录与版本页、有 18 张按角色的设备明细。
//
// 三条硬规矩：
//  1. 列名对齐原表，不自拟。改列名必须在「说明」页登记原因，否则甲方按列取数会错位。
//     唯一例外是「接线表不设 VLAN 列」：原表本身就没有这列，VLAN 写在平面表头里
//     （「管理网 bond（vlan 89,91）」），链路级单值 VLAN 表达不了一条 bond 承载的多 VLAN。
//  2. 缺数据写 <待补充>，并区分三种成因：模型没有该字段 / 配置意图未提供 / 本项目未填。
//     三种成因的处置完全不同（补字段、补意图、补数据），混在一起报等于没报。
//  3. 条目数自检：设备清单条数必须等于 Project.devices，接线表条数必须等于非悬空链路数。
//     LLD 写「48 台」而配置目录只有 46 份，这种错没人会逐个核对，只能靠生成时自检。

import ExcelJS from 'exceljs'
import { findRoleOption, findVendorOption, getCategoryByType, unlistedNoteOf } from '../catalog'
import { DEVICE_TYPE_LABEL, SCHEMA_VERSION } from '../model'
import type { Device, DeviceType, Link, Project } from '../model'
import { cidrOf as computeCidr, sameSubnet } from '../ip'
import { CABLES, resolveLinkCable, type CableSpec, type LinkCable } from '../cables'
import { TODO, collectMissing } from '../switch/presets'
import { vlansFor } from '../switch/best-practice'
import { ASW_KIND_LABEL, NET_PLANE_LABEL, ROLE_LABEL, STRUCTURE_LABEL } from '../switch/types'
import type { NetPlane, SwitchIntent } from '../switch/types'
import { fillRackSheet } from './rack'
import { solidFill, styleHeaderRow, writeSectionRow } from './xlsx-style'
import { roomOf } from '../site'
import { effectiveLinks, UPLINK_LINK_PREFIX } from '../uplink'

// ———————————————— 表名与列定义 ————————————————

export type LldDataSheetKey =
  | 'naming'
  | 'serverWiring'
  | 'switchWiring'
  | 'cableBom'
  | 'servers'
  | 'netDevices'
  | 'interlinks'
  | 'roleDetail'

export type LldSheetKey = LldDataSheetKey | 'notes' | 'rackPlan'

export const LLD_SHEET_NAMES: Record<LldSheetKey, string> = {
  notes: '说明',
  rackPlan: '设备上架规划',
  naming: '设备命名规范',
  serverWiring: '服务器接线表',
  switchWiring: '交换机接线表',
  cableBom: '辅材汇总',
  servers: '服务器信息表',
  netDevices: '网络设备信息表',
  interlinks: '互联地址表',
  roleDetail: '按角色设备明细',
}

/**
 * 各表列定义。键名与 LLD_SHEET_NAMES 一致，顺序即交付阅读顺序。
 * 改动这里等于改甲方拿到的表格结构，测试会拦住列数/列名的意外变化。
 */
export const LLD_COLUMNS: Record<LldDataSheetKey, readonly string[]> = {
  naming: ['序号', '对象', '规则', '示例', '依据'],
  serverWiring: [
    '序号',
    '服务器',
    '角色',
    '服务器端口',
    '对端设备',
    '对端机柜',
    '对端U位',
    '对端端口',
    '线缆类型',
    '长度(m)',
    '备注',
    '标签-服务器侧',
    '标签-交换机侧',
  ],
  switchWiring: [
    '序号',
    '本端设备',
    '本端机柜',
    '本端U位',
    '本端端口',
    '对端设备',
    '对端机柜',
    '对端U位',
    '对端端口',
    '线缆类型',
    '长度(m)',
    '备注',
    '标签本端',
    '标签对端',
  ],
  cableBom: ['序号', '线缆类型', '规格长度(m)', '数量', '说明'],
  servers: [
    '序号',
    '机房',
    '房间号',
    '区域',
    '主机名',
    '机柜',
    'U位',
    'node机型',
    '角色',
    '厂商',
    '型号',
    'CPU',
    '内存',
    '系统盘',
    '数据盘',
    '管理IP/存储管理',
    '业务内网IP/存储业务',
    '存储网IP/存储内部',
    '业务外网IP',
    'SN号',
    'IPMI',
    'IPMI用户',
    'IPMI密码',
    'BIOS密码',
    '备注',
  ],
  netDevices: [
    '序号',
    '机房',
    '房间号',
    '主机名',
    '设备类型',
    '机柜',
    'U位',
    '区域',
    '设备角色',
    '角色说明',
    '厂商',
    '型号',
    'SN号',
    '管理地址',
    'console密码',
    '管理员账号',
    '管理员密码',
    '备注',
  ],
  interlinks: [
    '序号',
    '类别',
    '本端设备',
    '本端接口',
    '本端地址',
    '对端设备',
    '对端地址',
    '网段',
    '所属平面',
    'BGP AS',
  ],
  roleDetail: [
    '序号',
    '设备',
    '角色',
    '角色说明',
    '结构',
    '平面',
    'ASW用途',
    '复用ISW',
    '管理IP',
    '管理网关',
    'Loopback',
    'VLAN',
    'VLAN数',
    '聚合口',
    '三层互联',
    'OSPF',
    'BGP AS',
    '邻居',
    'M-LAG',
    '待补充',
  ],
}

/**
 * 「模型根本没有这个字段」的列。这类缺口不能靠填数据解决，必须扩模型。
 * 测试会断言这些列的每一格都是 <待补充>——防止有人为了表格好看手填值。
 *
 * 2026-11-24 第 2 步已把原 17 列全部接上：
 * 机房/房间号挂 Rack（同机柜设备必然同房间），CPU/内存/盘/SN/BMC 挂 Device，
 * 多平面 IP 走 Device.ips。因此当前无模型缺口。
 * 新增 LLD 列时若模型确实没有对应字段，登记到这里，缺值就会被分类为 model
 * 而不是 project——否则「模型没这字段」会被误报成「规划方没填」，让人去补一张
 * 根本不存在的表。
 */
export const LLD_MODEL_GAPS: Partial<Record<LldDataSheetKey, readonly string[]>> = {}

/** 由配置意图（SwitchIntent）提供的列：缺值说明该设备没有意图，不是模型缺字段 */
export const LLD_INTENT_COLUMNS: Partial<Record<LldDataSheetKey, readonly string[]>> = {
  netDevices: ['console密码', '管理员账号', '管理员密码'],
}

const COL_WIDTH: Record<string, number> = {
  序号: 6,
  机房: 22,
  房间号: 10,
  区域: 14,
  主机名: 30,
  设备类型: 10,
  机柜: 10,
  U位: 6,
  node机型: 22,
  角色: 12,
  角色说明: 22,
  设备角色: 14,
  厂商: 10,
  型号: 24,
  CPU: 14,
  内存: 14,
  系统盘: 16,
  数据盘: 18,
  '管理IP/存储管理': 18,
  '业务内网IP/存储业务': 18,
  '存储网IP/存储内部': 18,
  '业务外网IP': 16,
  SN号: 18,
  IPMI: 16,
  IPMI用户: 12,
  IPMI密码: 14,
  BIOS密码: 14,
  备注: 24,
  管理地址: 18,
  console密码: 16,
  管理员账号: 14,
  管理员密码: 14,
  服务器: 26,
  服务器端口: 14,
  本端设备: 26,
  对端设备: 26,
  本端机柜: 10,
  对端机柜: 10,
  本端U位: 8,
  对端U位: 8,
  本端端口: 16,
  对端端口: 16,
  介质: 12,
  VLAN: 26,
  链路说明: 20,
  线缆类型: 40,
  '规格长度(m)': 12,
  数量: 8,
  说明: 34,
  '标签-服务器侧': 40,
  '标签-交换机侧': 40,
  标签本端: 40,
  标签对端: 40,
  对象: 18,
  规则: 40,
  示例: 36,
  依据: 40,
  类别: 16,
  本端接口: 20,
  本端地址: 18,
  对端地址: 18,
  网段: 20,
  所属平面: 16,
  '长度(m)': 11,
  'BGP AS': 10,
  设备: 26,
  结构: 14,
  平面: 14,
  ASW用途: 16,
  复用ISW: 8,
  管理IP: 18,
  管理网关: 16,
  Loopback: 16,
  VLAN数: 8,
  聚合口: 8,
  三层互联: 8,
  OSPF: 10,
  邻居: 8,
  'M-LAG': 8,
  待补充: 60,
}

// ———————————————— 表与清单 ————————————————

export type LldCell = string | number

/**
 * 任何能写进工作簿的表：只有名字、列、行三件事。
 *
 * 单独抽出来是因为「以交换机为单位」的接线表没有固定的 sheet key（一台交换机一块），
 * 但它与 LLD 固定表共用同一个写出函数。为它去放宽 LldTable.key 会把
 * `tableRows: Record<LldDataSheetKey, number>` 的自检索引一起打散，得不偿失。
 */
export interface TableLike {
  name: string
  columns: readonly string[]
  rows: LldCell[][]
}

export interface LldTable extends TableLike {
  key: LldDataSheetKey
}

export interface LldGap {
  sheet: string
  column: string
  /** model＝模型无此字段；intent＝该设备没有配置意图；project＝模型有字段但本项目没填 */
  kind: 'model' | 'intent' | 'project'
  count: number
}

export interface LldManifest {
  project: string
  schemaVersion: number
  generatedAt: string
  counts: {
    devices: number
    netDevices: number
    servers: number
    links: number
    serverLinks: number
    switchLinks: number
    /** 辅材汇总里的线缆根数（含未归类与需定制的行），应等于两张接线表行数之和 */
    cables: number
    intents: number
    matchedIntents: number
  }
  /** 有配置意图，但项目里没有同名设备 */
  unmatchedIntents: string[]
  /** 项目里的交换机没有配置意图（LLD 里它的密码/账号只能是 <待补充>） */
  devicesWithoutIntent: string[]
  /** 链路端点指向不存在的设备 */
  danglingLinks: string[]
  /** 各表实际写出的行数，与 counts 交叉校验 */
  tableRows: Record<LldDataSheetKey, number>
  gaps: LldGap[]
  /** 各交换机意图的缺项字段 */
  missing: Array<{ hostname: string; fields: string[] }>
}

// ———————————————— 索引与小工具 ————————————————

interface DeviceIndex {
  byId: Map<string, Device>
  rackById: Map<string, Project['racks'][number]>
  azById: Map<string, Project['azs'][number]>
  intentByName: Map<string, SwitchIntent>
}

const isServerSide = (t: DeviceType): boolean => t === 'server' || t === 'storage'

/**
 * 接线表只表达施工需要的四件事：**连线关系**（两端设备/机柜/U 位/端口）、**介质**、
 * **长度**、**两端标签**。之前的「VLAN」列已移除，「所属平面」也不设：
 *
 * VLAN 写在甲方原表的平面表头里（「管理网 bond（vlan 89,91）」），一条双上联 bond
 * 同时承载两三个 VLAN —— 链路级单值 VLAN 写不下，填一个就是编，填 — 会被当成缺数据。
 * 平面同理：交换机互连是 trunk，跨平面透传，标成任一个平面都是错的。
 * VLAN 归属并未丢失，仍在「按角色设备明细」的 VLAN / VLAN数 两列与配置意图里。
 *
 * 长度只认真实值（`Link.lengthM`）：U 位只能算直线距离，绕桥架后常差一倍，
 * 估算出来的数既不能下单也不能验收。没勘测就写 <待补充>，由缺口清单点名。
 */

function makeIndex(project: Project, intents: SwitchIntent[]): DeviceIndex {
  return {
    byId: new Map(project.devices.map((d) => [d.id, d])),
    rackById: new Map(project.racks.map((r) => [r.id, r])),
    azById: new Map(project.azs.map((a) => [a.id, a])),
    // 一家一台：同名意图只认第一份，重复的记到 unmatchedIntents 里由清单报出
    intentByName: new Map(intents.map((i) => [i.hostname, i])),
  }
}

function rackNameOf(idx: DeviceIndex, d: Device): string {
  return idx.rackById.get(d.rack)?.name ?? (d.rack || TODO)
}

function zoneOf(idx: DeviceIndex, d: Device): string {
  const rack = idx.rackById.get(d.rack)
  const az = rack ? idx.azById.get(rack.az) : undefined
  return az?.name ?? TODO
}

/** 角色中文说明取自目录；目录未收录的标记出来，不静默留空 */
function roleLabelOf(d: Device): string {
  const cat = getCategoryByType(d.type)
  const opt = findRoleOption(cat, d.role)
  if (opt) return opt.label
  return d.role ? `${d.role}（目录外）` : TODO
}

/** 厂商中文名取自目录；未收录时原值回显，不编造中文名 */
function vendorLabelOf(d: Device): string {
  const cat = getCategoryByType(d.type)
  // model.ts 契约：vendor 缺省即 huawei
  const v = d.vendor ?? 'huawei'
  return findVendorOption(cat, v)?.vendor ?? v
}

/** 施工标签：<机柜>-<U位>U-<设备名>-<端口>（依据多份真实交付 LLD 归纳，标签示例 a01-01U-dc-ISW-1-10GE 1/0/1） */
function portLabel(idx: DeviceIndex, d: Device, port: string): string {
  return `${rackNameOf(idx, d)}-${d.u}U-${d.name}-${port}`
}

/** 管理员账号/口令：取意图里 role=admin 的本地用户；未提供则 <待补充>（生成器会退回参考模板，说明页写明） */
function adminOf(intent?: SwitchIntent): { user: string; pwd: string } {
  const admins = (intent?.aaa?.users ?? []).filter((u) => u.role === 'admin')
  if (admins.length === 0) return { user: TODO, pwd: TODO }
  return {
    user: admins.map((u) => u.name).join('、'),
    pwd: admins.map((u) => u.password ?? TODO).join('、'),
  }
}

/** 解析失败仍写 <待补充>，不留空白格（IP 判定统一走 core/src/ip.ts） */
const cidrOf = (ip: string, prefix: number | undefined): string => computeCidr(ip, prefix) ?? TODO

/** 某项取值在当前行**语义上不适用**（如 OSPF 行没有 BGP AS）：标 — 而不是 <待补充> */
const NA = '—'

/** 某项取值的显示：undefined/空串一律 <待补充>，不留空白格（空白格在 Excel 里看不出是"没填"还是"不需要"） */
const show = (v: string | number | undefined | null): string | number => {
  if (v === undefined || v === null) return TODO
  if (typeof v === 'string' && v.trim() === '') return TODO
  return v
}

const joinOr = (list: Array<string | number> | undefined, sep = '、'): string =>
  list && list.length > 0 ? list.join(sep) : TODO

// ———————————————— 各表构建 ————————————————

function namingTable(project: Project, idx: DeviceIndex): LldTable {
  const firstSwitch = project.devices.find((d) => d.type === 'switch')
  const aswSwitch = project.devices.find((d) => d.type === 'switch' && /^ASW/i.test(d.name))
  const firstServer = project.devices.find((d) => d.type === 'server')
  const firstLink = project.links[0]
  const linkA = firstLink ? idx.byId.get(firstLink.a.device) : undefined
  const linkB = firstLink ? idx.byId.get(firstLink.b.device) : undefined

  const rows: LldCell[][] = [
    [1, 'Region', '<城市/区域缩写>，大写', show(project.regions[0]?.name), 'LLD-C 设备命名规范'],
    [2, 'AZ（区域）', '<Region>-AZ<序号>', show(project.azs[0]?.name), 'LLD-C 设备命名规范'],
    // 依据只写「按多份真实交付 LLD 归纳」，不搬源文件里的真实机房/机柜号（脱敏红线 #3）
    [3, '机房', '<机柜编号>，字母+数字', show(project.racks[0]?.name), '按多份真实交付 LLD 归纳（机柜编号示例 a01 / b02）'],
    [
      4,
      '交换机（成对）',
      '<角色>-<序号>；同一项目内 PSW1 与 PSW-1 两种写法并存，规范取带连字符的写法',
      show(firstSwitch?.name),
      'switch/naming.ts；客户甲规划与客户乙整体规划实证',
    ],
    [
      5,
      '交换机（ASW 分组）',
      'ASW[-<用途>]-<组>.<序号>；组号区分不同下挂组，序号 1/2 成对',
      // 项目里没有 ASW 命名的设备时给规则示例（不是编数据，是规则本身的写法）
      aswSwitch?.name ?? 'ASW-1.1',
      '客户甲规划 ASW-1.1 实证',
    ],
    [
      6,
      'ASW 用途标记',
      'StorMgmt（块存储业务接入）/ StorService（块存储内部接入）/ 省略（计算通用）',
      'ASW-StorMgmt-1.1、ASW-1.1',
      '客户甲规划 ASW-StorMgmt-* / ASW-StorService-*',
    ],
    [7, 'OSW 分段', 'OSW-N（网络设备侧）/ OSW-S（服务器侧）', 'OSW-N、OSW-S', '客户甲规划实证'],
    [
      8,
      '服务器',
      '<角色><序号>-<机柜>-<U位>-<机房>-<站点>；必须全小写（大写判 error，不是警告）',
      show(firstServer?.name),
      'LLD-A LLD 主机名列实证 master1-a01-01u-101-xx；hostname.ts',
    ],
    [
      9,
      '端口标签',
      '<机柜>-<U位>U-<设备名>-<端口>',
      linkA && linkB ? portLabel(idx, linkA, firstLink.a.port) : TODO,
      '按多份真实交付 LLD 归纳（标签示例 a01-01U-dc-ISW-1-10GE 1/0/1）；不搬源文件真实机房号（脱敏红线 #3）',
    ],
    [
      10,
      '大小写',
      '交换机名保留大小写（ASW-StorMgmt 的大写有含义）；服务器名一律小写',
      '—',
      'RJ 2026-11-23 定规；hostname.ts 的 serverHostnameIssues 校验收口',
    ],
  ]
  return { key: 'naming', name: LLD_SHEET_NAMES.naming, columns: LLD_COLUMNS.naming, rows }
}

/**
 * 一条链路在接线表里的线缆结论。
 *
 * 两张接线表与「辅材汇总」都从这里取数。辅材统计如果自己再算一遍介质→线缆，
 * 迟早出现「接线表写 LC-LC 跳线、汇总里按 MPO 统计」——这种错要到备料时才暴露，
 * 那时线已经买回来了。
 */
interface WiringEntry {
  lk: Link
  a: Device
  b: Device
  cable: LinkCable
}

function wiringEntries(project: Project, idx: DeviceIndex): WiringEntry[] {
  const out: WiringEntry[] = []
  // 走 `effectiveLinks`：手工链路 + 上联归属派生的链路。接线表是施工照单领料的东西，
  // 只读 project.links 会让「已归属但没手工建线」的设备在表里凭空少一根线，
  // 而项目里没有任何一处报错。去重与派生规则在 uplink.ts，这里不重写。
  for (const lk of effectiveLinks(project)) {
    const a = idx.byId.get(lk.a.device)
    const b = idx.byId.get(lk.b.device)
    // 端点设备不存在的链路（悬空链路）不进表：两端机柜与 U 位至少有一边对不出来，
    // 施工拿着这种行没法布线。条数由 manifest 的 danglingLinks 单独点名，不静默丢。
    if (!a || !b) continue
    out.push({ lk, a, b, cable: resolveLinkCable(project, lk.a, lk.b, lk.media, lk.lengthM) })
  }
  return out
}

/**
 * 长度列取**规格长度**（向上取到有货档），不是实测值。
 *
 * 施工按规格领料（预制成端只有 3/5/10/12… 这些档），验收按实测复核，两个数都留：
 * 规格进这一列，实测差额进备注（`实测 10.3m，按 12m 规格领料`）。
 * 线缆类型未归类时不做取档，直接显示实测值——取档要依据线缆规格，没有规格就取不了。
 */
function cableLengthCell(e: WiringEntry): LldCell {
  if (e.cable.sku.meters !== undefined) return e.cable.sku.meters
  if (e.cable.cable === undefined && e.lk.lengthM !== undefined) return e.lk.lengthM
  return TODO
}

/** 备注：用户写的说明 + 取档说明 + 线缆矛盾，按这个顺序拼；三者都空才报缺 */
function cableNoteCell(e: WiringEntry): LldCell {
  const parts: string[] = []
  if (e.lk.desc) parts.push(e.lk.desc)
  if (e.cable.cable === undefined) parts.push(`介质「${e.lk.media ?? '未填'}」未归入线缆目录`)
  if (e.cable.sku.note) parts.push(e.cable.sku.note)
  if (e.cable.problem) parts.push(e.cable.problem)
  return parts.length > 0 ? parts.join('；') : TODO
}

function serverWiringTable(entries: WiringEntry[], idx: DeviceIndex): LldTable {
  const rows: LldCell[][] = []
  for (const e of entries) {
    const { a, b } = e
    if (!isServerSide(a.type) && !isServerSide(b.type)) continue
    // 服务器始终放左列：施工拿着表从服务器侧找端口，方向反了要来回翻
    const serverFirst = isServerSide(a.type)
    const sv = serverFirst ? a : b
    const peer = serverFirst ? b : a
    const svPort = serverFirst ? e.lk.a.port : e.lk.b.port
    const peerPort = serverFirst ? e.lk.b.port : e.lk.a.port
    rows.push([
      rows.length + 1,
      sv.name,
      roleLabelOf(sv),
      svPort,
      peer.name,
      rackNameOf(idx, peer),
      peer.u,
      peerPort,
      show(e.cable.cable?.name),
      cableLengthCell(e),
      cableNoteCell(e),
      portLabel(idx, sv, svPort),
      portLabel(idx, peer, peerPort),
    ])
  }
  return { key: 'serverWiring', name: LLD_SHEET_NAMES.serverWiring, columns: LLD_COLUMNS.serverWiring, rows }
}

function switchWiringTable(entries: WiringEntry[], idx: DeviceIndex): LldTable {
  const rows: LldCell[][] = []
  for (const e of entries) {
    const { a, b } = e
    // 至少一端是服务器/存储的链路归「服务器接线表」，避免两张表重复统计同一条线
    if (isServerSide(a.type) || isServerSide(b.type)) continue
    rows.push([
      rows.length + 1,
      a.name,
      rackNameOf(idx, a),
      a.u,
      e.lk.a.port,
      b.name,
      rackNameOf(idx, b),
      b.u,
      e.lk.b.port,
      show(e.cable.cable?.name),
      cableLengthCell(e),
      cableNoteCell(e),
      portLabel(idx, a, e.lk.a.port),
      portLabel(idx, b, e.lk.b.port),
    ])
  }
  return { key: 'switchWiring', name: LLD_SHEET_NAMES.switchWiring, columns: LLD_COLUMNS.switchWiring, rows }
}

/**
 * 辅材汇总：按「线缆类型 × 规格长度」统计根数，就是甲方接线表底部的「小计项」。
 *
 * 为什么不照抄甲方的做法（每种线一列数量 + SUMIF 公式）：
 *   · 每列数量在一行里只有一个 1，其余全空，列的多少随该表用到的线缆种类漂移；
 *   · SUMIF 的关键是"长度列既当条件又当连接键"，公式引用改一行就静默算错，
 *     而这种表通常没人复算。
 * 这里由程序统计，行内只写线缆类型，汇总表按类型+长度分组，口径唯一。
 *
 * 未归类介质与需定制的线单独成行并写明原因，**不混进同类型的数量里**——
 * 混进去等于把缺口藏进采购单，买回来的线有一半对不上。
 */
function cableBomTable(entries: WiringEntry[]): LldTable {
  interface Bucket {
    order: number
    name: string
    meters?: number
    count: number
    /** 实测超出最大预制档（要定制），与「没勘测、长度未知」是两件事，不合并 */
    custom: boolean
    unmeasured: boolean
    notes: Map<string, number>
  }
  const buckets = new Map<string, Bucket>()
  const orderOf = (c: CableSpec | undefined): number => (c ? CABLES.findIndex((x) => x.id === c.id) : CABLES.length)

  for (const e of entries) {
    const cable = e.cable.cable
    const name = cable?.name ?? `未归类介质：${e.lk.media ?? '未填'}`
    const meters = e.cable.sku.meters
    const custom = e.cable.sku.custom
    const unmeasured = cable !== undefined && meters === undefined && !custom
    const key = `${name}|${meters ?? (custom ? 'custom' : 'unmeasured')}`
    const b = buckets.get(key) ?? { order: orderOf(cable), name, meters, count: 0, custom, unmeasured, notes: new Map() }
    b.count++
    if (e.cable.sku.note) b.notes.set(e.cable.sku.note, (b.notes.get(e.cable.sku.note) ?? 0) + 1)
    buckets.set(key, b)
  }

  const sorted = [...buckets.values()].sort((x, y) =>
    x.order !== y.order ? x.order - y.order : (x.meters ?? Number.MAX_SAFE_INTEGER) - (y.meters ?? Number.MAX_SAFE_INTEGER))

  const rows: LldCell[][] = sorted.map((b, i) => {
    const notes: string[] = []
    if (b.custom) notes.push('超出最大预制规格，需定制')
    // 长度没勘测的行也要留在汇总里：漏掉它，备料数就少了这一根，而且看不出来少了
    if (b.unmeasured) notes.push('长度未勘测，暂按同规格现场领料')
    for (const [note, n] of b.notes) notes.push(n > 1 ? `${note}（${n} 条）` : note)
    if (b.name.startsWith('未归类介质')) notes.push('在链路「介质」里改用线缆目录中的规格名')
    return [
      i + 1,
      b.name,
      b.meters ?? TODO,
      b.count,
      notes.length > 0 ? notes.join('；') : '—',
    ]
  })
  return { key: 'cableBom', name: LLD_SHEET_NAMES.cableBom, columns: LLD_COLUMNS.cableBom, rows }
}

function serverTable(project: Project, idx: DeviceIndex): LldTable {
  const rows: LldCell[][] = project.devices
    .filter((d) => isServerSide(d.type))
    .map((d, i) => [
      i + 1,
      show(idx.rackById.get(d.rack)?.datacenter), // 机房：从机柜推导，不给设备逐台填
      show(roomOf(project, idx.rackById.get(d.rack))), // 房间号：机房级优先（site.ts 唯一入口）
      zoneOf(idx, d),
      d.name,
      rackNameOf(idx, d),
      d.u,
      show(d.model), // node机型：与「型号」同源
      roleLabelOf(d),
      vendorLabelOf(d),
      show(d.model),
      show(d.hardware?.cpu),
      show(d.hardware?.memory),
      show(d.hardware?.systemDisk),
      show(d.hardware?.dataDisk),
      show(d.mgmtIp ?? d.ips?.mgmt), // 管理IP/存储管理：旧字段优先，两者冲突在校验阶段已拦
      show(d.ips?.['biz-inner']),
      show(d.ips?.storage),
      show(d.ips?.['biz-outer']),
      show(d.sn),
      show(d.bmc?.ip),
      show(d.bmc?.user),
      show(d.bmc?.password),
        show(d.bmc?.biosPassword),
        // 备注列本来就是「不属于任何正式列但要告诉甲方的事」的落点。
        // 未收录型号必须写在这里：甲方按型号采购，型号不在目录就意味着
        // U 位/端口是人工填的，评审时要一眼看见，而不是埋在页面角落。
        [DEVICE_TYPE_LABEL[d.type], unlistedNoteOf(d)].filter(Boolean).join('；'),
      ])
  return { key: 'servers', name: LLD_SHEET_NAMES.servers, columns: LLD_COLUMNS.servers, rows }
}

function netDeviceTable(project: Project, idx: DeviceIndex): LldTable {
  const rows: LldCell[][] = project.devices
    .filter((d) => !isServerSide(d.type))
    .map((d, i) => {
      const intent = idx.intentByName.get(d.name)
      const admin = adminOf(intent)
      return [
        i + 1,
        show(idx.rackById.get(d.rack)?.datacenter),
        show(roomOf(project, idx.rackById.get(d.rack))),
        d.name,
        DEVICE_TYPE_LABEL[d.type],
        rackNameOf(idx, d),
        d.u,
        zoneOf(idx, d),
        show(d.role),
        roleLabelOf(d),
        vendorLabelOf(d),
        show(d.model),
        show(d.sn),
        show(d.mgmtIp ?? intent?.mgmt?.ip),
        show(intent?.ssh?.consolePassword),
        admin.user,
        admin.pwd,
        // 只有交换机才有"配置意图"这件事；防火墙/路由器/其他设备尚无配置模型，
        // 对它们标"无配置意图"是误报，会让人去找一份根本不该存在的意图文件。
        [
          d.type === 'switch' && !intent ? '无配置意图' : '',
          unlistedNoteOf(d) ?? '',
        ].filter(Boolean).join('；'),
      ]
    })
  return { key: 'netDevices', name: LLD_SHEET_NAMES.netDevices, columns: LLD_COLUMNS.netDevices, rows }
}

interface InterlinkEntry {
  hostname: string
  iface: string
  ip: string
  /** 掩码前缀。缺失时配对走 peerHostname 优先，网段列回落 <待补充>（地址类不编造 /31） */
  prefix?: number
  plane?: NetPlane
  peerHostname?: string
  /** 来自 routing.ospf 的互联地址（不是 ports.l3Links） */
  fromOspf?: boolean
}

/**
 * 收集所有三层地址，供对端配对。
 *
 * 必须同时收 OSPF 互联地址：它在 `routing.ospf.interlinkIp` 里，不在 `ports.l3Links` 里。
 * 只收 l3Links 的话，两台都写了 interlinkIp 但没写 l3Links 的设备永远配不上对端，
 * 表里就全是 <待补充>——看着像数据缺失，实际是收集漏了。
 */
function collectL3(idx: DeviceIndex): InterlinkEntry[] {
  const out: InterlinkEntry[] = []
  const seen = new Set<string>()
  const push = (e: InterlinkEntry): void => {
    const key = `${e.hostname}|${e.ip}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(e)
  }
  for (const intent of idx.intentByName.values()) {
    for (const l of intent.ports?.l3Links ?? []) {
      push({
        hostname: intent.hostname,
        iface: l.interface,
        ip: l.ip,
        prefix: l.prefix,
        plane: l.plane,
        peerHostname: l.peerHostname,
      })
    }
    const o = intent.routing?.ospf
    if (o?.enabled && o.interlinkIp) {
      push({
        hostname: intent.hostname,
        iface: o.interlinkVlan !== undefined ? `Vlanif${o.interlinkVlan}` : TODO,
        ip: o.interlinkIp,
        prefix: o.interlinkPrefix,
        fromOspf: true,
      })
    }
  }
  return out
}

/** 找同网段的另一台：优先信 peerHostname，再退回网段比对。配不上就返回 undefined，由调用方写 <待补充> */
function pairOf(entries: InterlinkEntry[], self: string, e: InterlinkEntry): InterlinkEntry | undefined {
  const named = e.peerHostname
    ? entries.find((o) => o.hostname === e.peerHostname && o.hostname !== self)
    : undefined
  if (named) return named
  // 网段比对：任一端前缀缺失就跳过（sameSubnet 对 undefined 前缀返回 false，会静默配不上）。
  // 前缀缺失的配对只能靠 peerHostname，配不上由调用方写 <待补充>，不编造前缀硬凑。
  if (e.prefix === undefined) return undefined
  return entries.find((o) => o.hostname !== self && o.prefix !== undefined && sameSubnet(o.ip, e.ip, Math.min(o.prefix!, e.prefix!)))
}

/** 邻居地址对应的直连口；找不到说明该邻居不在任何已规划的三层网段里（配置侧会报 connect-interface 缺失） */
function ifaceToward(intent: SwitchIntent, ip: string): string | undefined {
  return (intent.ports?.l3Links ?? []).find((l) => sameSubnet(l.ip, ip, l.prefix))?.interface
}

function interlinkTable(idx: DeviceIndex): LldTable {
  const entries = collectL3(idx)
  const rows: LldCell[][] = []
  const push = (cells: LldCell[]): void => {
    rows.push([rows.length + 1, ...cells])
  }

  // OSPF/M-LAG 横连：接口是 Vlanif，地址是互联地址，不属任何业务平面（p2p 链路）
  for (const intent of idx.intentByName.values()) {
    const ospf = intent.routing?.ospf
    if (ospf?.enabled && ospf.interlinkIp) {
      const self: InterlinkEntry = {
        hostname: intent.hostname,
        iface: ospf.interlinkVlan !== undefined ? `Vlanif${ospf.interlinkVlan}` : TODO,
        ip: ospf.interlinkIp,
        prefix: ospf.interlinkPrefix,
      }
      const peer = pairOf(entries, intent.hostname, self)
      push([
        'OSPF 互联',
        intent.hostname,
        self.iface,
        `${ospf.interlinkIp}/${ospf.interlinkPrefix ?? TODO}`,
        peer?.hostname ?? TODO,
        peer?.ip ?? TODO,
        cidrOf(ospf.interlinkIp, ospf.interlinkPrefix),
        NA,
        NA,
      ])
    }
  }

  for (const intent of idx.intentByName.values()) {
    const ospfIp = intent.routing?.ospf?.enabled ? intent.routing.ospf.interlinkIp : undefined
    for (const l of intent.ports?.l3Links ?? []) {
      // 同地址已在 OSPF 行出现过，不重复列
      if (ospfIp !== undefined && l.ip === ospfIp) continue
      const e: InterlinkEntry = { hostname: intent.hostname, iface: l.interface, ip: l.ip, prefix: l.prefix }
      const peer = pairOf(entries, intent.hostname, { ...e, plane: l.plane, peerHostname: l.peerHostname })
      push([
        '三层互联口',
        intent.hostname,
        l.interface,
        `${l.ip}/${l.prefix}`,
        peer?.hostname ?? TODO,
        peer?.ip ?? TODO,
        cidrOf(l.ip, l.prefix),
        l.plane ? NET_PLANE_LABEL[l.plane] : NA,
        NA,
      ])
    }
  }

  for (const intent of idx.intentByName.values()) {
    const bgp = intent.routing?.bgp
    if (!bgp?.enabled) continue
    for (const p of bgp.peers ?? []) {
      const direct = ifaceToward(intent, p.address)
      const link = (intent.ports?.l3Links ?? []).find((l) => l.interface === direct)
      push([
        p.internal ? 'BGP 邻居（iBGP）' : 'BGP 邻居（eBGP）',
        intent.hostname,
        p.internal ? (p.updateSource ?? 'LoopBack0') : show(direct),
        show(intent.loopback?.ip),
        show(p.name),
        p.address,
        // iBGP 经 loopback 建邻居，没有互联网段；eBGP 找不到直连口是真缺（配置侧会报 connect-interface 缺失）
        p.internal ? NA : direct !== undefined ? cidrOf(p.address, link?.prefix) : TODO,
        p.internal ? NA : link?.plane ? NET_PLANE_LABEL[link.plane] : NA,
        show(p.as),
      ])
    }
  }

  return { key: 'interlinks', name: LLD_SHEET_NAMES.interlinks, columns: LLD_COLUMNS.interlinks, rows }
}

function roleDetailTable(project: Project, idx: DeviceIndex): LldTable {
  const rows: LldCell[][] = []
  const ordered = [...idx.intentByName.values()].sort((a, b) => {
    const ra = a.role.localeCompare(b.role)
    return ra !== 0 ? ra : a.hostname.localeCompare(b.hostname)
  })

  for (const intent of ordered) {
    const missing = collectMissing(intent)
    const missingText =
      missing.length === 0
        ? '无'
        : `${missing.length} 项：${missing
            .slice(0, 3)
            .map((m) => m.field)
            .join('、')}${missing.length > 3 ? ' 等' : ''}`
    // 该角色在该平面按最佳实践本就不终结 VLAN（如三网融合下的 PSW）时标 —，
    // 否则每台汇聚交换机都会被报成"漏填 VLAN"。
    const expectedVlans = vlansFor(intent.structure, intent.role, intent.plane, intent.aswKind, {
      collapsed: intent.collapsed,
    })
    const vlanText = (intent.vlans?.length ?? 0) > 0 ? joinOr(intent.vlans!.map((v) => v.id)) : expectedVlans.length > 0 ? TODO : NA
    rows.push([
      rows.length + 1,
      intent.hostname,
      intent.role,
      ROLE_LABEL[intent.role],
      STRUCTURE_LABEL[intent.structure],
      intent.plane ? NET_PLANE_LABEL[intent.plane] : NA,
      intent.aswKind ? ASW_KIND_LABEL[intent.aswKind] : NA,
      intent.collapsed ? '是' : '否',
      show(intent.mgmt?.ip),
      show(intent.mgmt?.gateway),
      show(intent.loopback?.ip),
      vlanText,
      intent.vlans?.length ?? 0,
      intent.ports?.bundles?.length ?? 0,
      intent.ports?.l3Links?.length ?? 0,
      intent.routing?.ospf?.enabled ? `已启用（进程 ${intent.routing.ospf.processId ?? 1}）` : '未启用',
      intent.routing?.bgp?.enabled ? show(intent.routing.bgp.as) : NA,
      intent.routing?.bgp?.peers?.length ?? 0,
      intent.mlag?.enabled ? `已启用（域 ${show(intent.mlag.domainId)}）` : '未启用',
      missingText,
    ])
  }

  // 项目里有交换机但没给意图：也要出现在表里，否则甲方以为这台不用配。
  // 结构/平面等列标 — 而不是 <待补充>：这台设备不在配置范围内，不是"该填没填"。
  for (const d of project.devices) {
    if (d.type !== 'switch' || idx.intentByName.has(d.name)) continue
    rows.push([
      rows.length + 1,
      d.name,
      show(d.role),
      roleLabelOf(d),
      NA,
      NA,
      NA,
      NA,
      show(d.mgmtIp),
      NA,
      NA,
      joinOr(d.vlans),
      d.vlans?.length ?? 0,
      NA,
      NA,
      NA,
      NA,
      NA,
      NA,
      '未提供配置意图',
    ])
  }

  return { key: 'roleDetail', name: LLD_SHEET_NAMES.roleDetail, columns: LLD_COLUMNS.roleDetail, rows }
}

/**
 * 全部数据表，顺序即交付阅读顺序。
 * 纯函数：同样的输入必然得到同样的表，便于测试逐格断言。
 */
export function buildLldTables(project: Project, intents: SwitchIntent[] = []): LldTable[] {
  const idx = makeIndex(project, intents)
  const entries = wiringEntries(project, idx)
  return [
    namingTable(project, idx),
    serverWiringTable(entries, idx),
    switchWiringTable(entries, idx),
    cableBomTable(entries),
    serverTable(project, idx),
    netDeviceTable(project, idx),
    interlinkTable(idx),
    roleDetailTable(project, idx),
  ]
}

/**
 * 两张接线表（服务器接线 / 交换机接线），口径与 LLD 完全一致。
 *
 * web 的连线表视图、CSV、Markdown、Excel 导出都走这里——列与取值只写一份。
 * 各写一份的后果很具体：网页上有「标签-服务器侧」，交付给甲方的 LLD 里没有，
 * 施工拿着网页表找标签却对不上 LLD；或者列序不同，按列取数的脚本直接错位。
 *
 * 不需要配置意图：接线表只依赖 Project（设备/机柜/链路）。
 */
export function buildWiringTables(project: Project): LldTable[] {
  const idx = makeIndex(project, [])
  const entries = wiringEntries(project, idx)
  return [serverWiringTable(entries, idx), switchWiringTable(entries, idx)]
}

/**
 * 以交换机为主体的接线表列。本端（交换机名 / 角色 / 机柜 / U 位）在块标题里，
 * 行里只留一条线要施工的那几列——每行重复同一个交换机名，和机柜列表里
 * 每行重复同一个房间号是同一个毛病。
 */
export const SWITCH_CENTRIC_COLUMNS = [
  '序号',
  '本端端口',
  '对端设备',
  '对端角色',
  '对端机柜',
  '对端U位',
  '对端端口',
  '线缆类型',
  '长度(m)',
  '备注',
  '标签本端',
  '标签对端',
] as const

export interface SwitchWiringBlock extends TableLike {
  switchId: string
  switchRole: string
  rack: string
  u: number
  /** 交换机之间的链路两端各列一次（各自的本端端口不同），块内行数合计会大于链路数 */
  links: number
}

/**
 * 某台交换机的一块可编辑行的结构化数据。
 *
 * 与 SwitchWiringBlock（只读展示单元格）不同，这一份保留「链路 id + 本端/对端 + 是否归属派生」
 * 的语义信息，供右侧表单按交换机下拉切换后逐条编辑；中间只读接线表与三种导出仍用
 * SwitchWiringBlock。两条路径共用 buildSwitchWiringRows 的行序与方向，避免同一根线
 * 在表单里方向反了、在表里方向正的错位。
 */
export interface SwitchWiringRow {
  linkId: string
  /** 本端端口（交换机侧），对应接线表「本端端口」列 */
  selfPort: string
  /** 本端设备 id（永远是这台交换机） */
  selfId: string
  peerId: string
  peerName: string
  peerRole: string
  peerRack: string
  peerU: number
  /** 对端端口（设备侧），对应接线表「对端端口」列 */
  peerPort: string
  media: string
  lengthM: number | undefined
  vlan: number | undefined
  desc: string
  /** true = 上联归属派生的链路（端口与对端由设备卡决定，只读） */
  derived: boolean
}

export interface SwitchWiringView {
  blocks: SwitchWiringBlock[]
  /** 有效链路总数（手工 + 上联归属派生） */
  total: number
  /** 端点设备不存在的链路：任何一块都不收，必须单独点名 */
  dangling: number
  /** 各块行数合计；交换机之间的链路两端各计一次，所以会大于 total */
  lines: number
  /** 两端都是交换机的链路条数（解释 lines 与 total 的差额，避免被当成重复统计） */
  switchToSwitch: number
  /** 项目里有、但一条线都没接的交换机：去掉服务器表后它们会整台从页面上消失 */
  switchesWithoutLink: string[]
}

/**
 * 抽出行序与方向判定，供 buildSwitchWiring（只读单元格）与 buildSwitchWiringRows（可编辑行）共用。
 *
 * 返回「某台交换机的一块行」。每行带 linkId 与语义字段，右侧表单按它定位并写回
 * project.links；派生的行（linkId 以 lk-up- 开头）没有对应手工链路，标记 derived，
 * 由设备卡「上联交换机」决定，不在此处编辑。
 */
export function buildSwitchWiringRows(project: Project, switchId: string): SwitchWiringRow[] {
  const idx = makeIndex(project, [])
  const self = idx.byId.get(switchId)
  if (!self || self.type !== 'switch') return []

  interface Row {
    rack: string
    u: number
    peer: string
    port: string
    row: SwitchWiringRow
  }
  const rows: Row[] = []
  for (const e of wiringEntries(project, idx)) {
    const sides: Array<[Device, Device, string, string]> = [
      [e.a, e.b, e.lk.a.port, e.lk.b.port],
      [e.b, e.a, e.lk.b.port, e.lk.a.port],
    ]
    for (const [selfDev, peer, selfPort, peerPort] of sides) {
      if (selfDev.id !== switchId) continue
      rows.push({
        rack: rackNameOf(idx, peer),
        u: peer.u,
        peer: peer.name,
        port: selfPort,
        row: {
          linkId: e.lk.id,
          selfPort: selfPort,
          selfId: selfDev.id,
          peerId: peer.id,
          peerName: peer.name,
          peerRole: roleLabelOf(peer),
          peerRack: rackNameOf(idx, peer),
          peerU: peer.u,
          peerPort: peerPort,
          media: e.lk.media,
          lengthM: e.lk.lengthM,
          vlan: e.lk.vlan,
          desc: e.lk.desc ?? '',
          derived: e.lk.id.startsWith(UPLINK_LINK_PREFIX),
        },
      })
    }
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  return rows
    .sort((a, b) => cmp(a.rack, b.rack) || a.u - b.u || cmp(a.peer, b.peer) || cmp(a.port, b.port))
    .map((r) => r.row)
}

/**
 * 一台交换机一块的接线表（页面、CSV/Markdown/Excel 导出共用）。
 *
 * 为什么不再单列「服务器接线表」：服务器在连线关系里永远是被动的对端，
 * 它连哪台交换机、接在交换机哪个口，只有从交换机侧才能确定。单独抽一张服务器表，
 * 同一根线会在两张表里各出现一次，改一处忘一处就变成两份互相矛盾的施工依据；
 * 而按交换机分块之后，服务器并没有丢——它就是交换机块里的「对端设备」。
 *
 * 与 LLD 的关系：LLD 的「服务器接线表 / 交换机接线表」按甲方模板分两张、列名钉死不动；
 * 这里换的是分组与筛选口径，行内取值（端口、介质、长度、标签）与 LLD 同源，
 * 都取自 wiringEntries 与 resolveLinkCable，不重算一遍。
 *
 * 行序按「对端机柜 → 对端 U 位 → 对端设备 → 本端端口」：布线是按柜走的，
 * 到柜前从下往上接，同一根交换机端口序列在柜前没有意义。
 */
export function buildSwitchWiring(project: Project): SwitchWiringView {
  const idx = makeIndex(project, [])
  const entries = wiringEntries(project, idx)
  const total = effectiveLinks(project).length

  interface Row {
    rack: string
    u: number
    peer: string
    port: string
    cells: LldCell[]
  }
  const rowsById = new Map<string, Row[]>()
  let switchToSwitch = 0

  for (const e of entries) {
    // 一条链路从两端各看一次：只有「本端是交换机」的那一侧进块，
    // 交换机 ↔ 交换机因此会在两块里各出现一次，这是有意的（两端都要施工）
    if (e.a.type === 'switch' && e.b.type === 'switch') switchToSwitch++
    const sides: Array<[Device, Device, string, string]> = [
      [e.a, e.b, e.lk.a.port, e.lk.b.port],
      [e.b, e.a, e.lk.b.port, e.lk.a.port],
    ]
    for (const [self, peer, selfPort, peerPort] of sides) {
      if (self.type !== 'switch') continue
      const list = rowsById.get(self.id) ?? []
      list.push({
        rack: rackNameOf(idx, peer),
        u: peer.u,
        peer: peer.name,
        port: selfPort,
        cells: [
          selfPort,
          peer.name,
          roleLabelOf(peer),
          rackNameOf(idx, peer),
          peer.u,
          peerPort,
          show(e.cable.cable?.name),
          cableLengthCell(e),
          cableNoteCell(e),
          portLabel(idx, self, selfPort),
          portLabel(idx, peer, peerPort),
        ],
      })
      rowsById.set(self.id, list)
    }
  }

  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const byWalkOrder = (a: Row, b: Row) =>
    cmp(a.rack, b.rack) || a.u - b.u || cmp(a.peer, b.peer) || cmp(a.port, b.port)

  const switches = project.devices.filter((d) => d.type === 'switch')
  const blocks: SwitchWiringBlock[] = []
  const switchesWithoutLink: string[] = []
  for (const sw of switches.sort((a, b) => a.name.localeCompare(b.name))) {
    const rows = rowsById.get(sw.id)
    if (!rows || rows.length === 0) {
      switchesWithoutLink.push(sw.name)
      continue
    }
    const sorted = [...rows].sort(byWalkOrder)
    blocks.push({
      name: sw.name,
      switchId: sw.id,
      switchRole: roleLabelOf(sw),
      rack: rackNameOf(idx, sw),
      u: sw.u,
      links: sorted.length,
      columns: SWITCH_CENTRIC_COLUMNS,
      rows: sorted.map((r, i) => [i + 1, ...r.cells]),
    })
  }
  // 块序也按机柜走：同一机柜的交换机连着看，翻页次数最少
  blocks.sort((a, b) => cmp(a.rack, b.rack) || a.u - b.u || cmp(a.name, b.name))
  const lines = blocks.reduce((n, b) => n + b.links, 0)

  return { blocks, total, dangling: total - entries.length, lines, switchToSwitch, switchesWithoutLink }
}

/**
 * 辅材汇总表（按线缆类型 × 规格长度统计）。
 *
 * 单独导出而不是塞进 buildWiringTables：调用方算"接线表共几行"时不该把汇总行算进去，
 * 那会让「表里 N 行 vs 实际 N+20 行」这种错算进自检里。两者共用 wiringEntries，口径仍是一份。
 */
export function buildCableBom(project: Project): LldTable {
  const idx = makeIndex(project, [])
  return cableBomTable(wiringEntries(project, idx))
}

// ———————————————— 清单与自检 ————————————————

function countGaps(tables: LldTable[]): LldGap[] {
  const out: LldGap[] = []
  for (const t of tables) {
    const modelGaps = LLD_MODEL_GAPS[t.key] ?? []
    const intentCols = LLD_INTENT_COLUMNS[t.key] ?? []
    t.columns.forEach((col, ci) => {
      let count = 0
      for (const row of t.rows) if (row[ci] === TODO) count++
      if (count === 0) return
      const kind: LldGap['kind'] = modelGaps.includes(col) ? 'model' : intentCols.includes(col) ? 'intent' : 'project'
      out.push({ sheet: t.name, column: col, kind, count })
    })
  }
  return out
}

export function buildLldManifest(
  project: Project,
  intents: SwitchIntent[] = [],
  generatedAt = new Date().toISOString(),
): LldManifest {
  const idx = makeIndex(project, intents)
  const tables = buildLldTables(project, intents)
  const tableRows = Object.fromEntries(tables.map((t) => [t.key, t.rows.length])) as Record<LldDataSheetKey, number>

  const deviceNames = new Set(project.devices.map((d) => d.name))
  const unmatchedIntents = intents.filter((i) => !deviceNames.has(i.hostname)).map((i) => i.hostname)
  const devicesWithoutIntent = project.devices
    .filter((d) => d.type === 'switch' && !idx.intentByName.has(d.name))
    .map((d) => d.name)

  // 接线表按有效链路出（手工 + 上联归属派生）。清单里的链路数必须与表同源，
  // 否则「共 12 条」而表里 13 行，甲方会以为渲染漏了一行
  const links = effectiveLinks(project)
  const danglingLinks = links
    .filter((lk) => !idx.byId.has(lk.a.device) || !idx.byId.has(lk.b.device))
    .map((lk) => lk.id)

  const netDevices = project.devices.filter((d) => !isServerSide(d.type)).length
  const servers = project.devices.filter((d) => isServerSide(d.type)).length

  return {
    project: project.name,
    schemaVersion: project.version ?? SCHEMA_VERSION,
    generatedAt,
    counts: {
      devices: project.devices.length,
      netDevices,
      servers,
      links: links.length,
      serverLinks: tableRows.serverWiring,
      switchLinks: tableRows.switchWiring,
      cables: tables.find((t) => t.key === 'cableBom')?.rows.reduce((n, r) => n + Number(r[3] ?? 0), 0) ?? 0,
      intents: intents.length,
      matchedIntents: intents.length - unmatchedIntents.length,
    },
    unmatchedIntents,
    devicesWithoutIntent,
    danglingLinks,
    tableRows,
    gaps: countGaps(tables),
    missing: intents.map((i) => ({
      hostname: i.hostname,
      fields: collectMissing(i).map((m) => m.field),
    })),
  }
}

/**
 * 条目数自检：不一致直接抛错，不产出文件。
 *
 * 为什么值得抛错：LLD 写「设备 48 台」而配置脚本只有 46 份，这种错没人会逐个核对，
 * 唯一可行的手段是生成时就算清楚并互相印证。
 */
export function assertLldConsistent(project: Project, m: LldManifest): void {
  const expectedServers = project.devices.filter((d) => isServerSide(d.type)).length
  const expectedNet = project.devices.length - expectedServers
  if (m.counts.servers !== expectedServers || m.counts.netDevices !== expectedNet) {
    throw new Error(
      `设备清单条目数与项目不一致：服务器 ${m.counts.servers}/${expectedServers}、` +
        `网络设备 ${m.counts.netDevices}/${expectedNet}`,
    )
  }
  const all = effectiveLinks(project)
  const wired = all.length - m.danglingLinks.length
  if (m.counts.serverLinks + m.counts.switchLinks !== wired) {
    throw new Error(
      `接线表条目数与链路不一致：服务器接线 ${m.counts.serverLinks} + 交换机接线 ${m.counts.switchLinks}` +
        ` ≠ 有效链路 ${wired}（总链路 ${all.length}，悬空 ${m.danglingLinks.length}）`,
    )
  }
  // 辅材汇总必须把每一条有效链路的线都算进去：少算一条，现场就少一根，
  // 而这种差额在 Excel 里看不出来——只能靠生成时对账。
  if (m.counts.cables !== wired) {
    throw new Error(`辅材汇总与链路不一致：汇总 ${m.counts.cables} 根 ≠ 有效链路 ${wired} 条`)
  }
}

// ———————————————— xlsx 写出 ————————————————

const widthOf = (col: string): number => COL_WIDTH[col] ?? 16

/** 把一张 LldTable 写成工作表（列宽、表头样式、缺值底色）。导出给连线表导出复用，见 links.ts */
export function writeLldTable(wb: ExcelJS.Workbook, t: TableLike): void {
  const ws = wb.addWorksheet(t.name)
  ws.columns = t.columns.map((c) => ({ header: c, width: widthOf(c) }))
  styleHeaderRow(ws)
  const todoFill = solidFill('#F59E0B', '26')
  for (const cells of t.rows) {
    const row = ws.addRow(cells)
    row.alignment = { vertical: 'top', wrapText: true }
    cells.forEach((v, i) => {
      if (v === TODO) row.getCell(i + 1).fill = todoFill
      else if (typeof v === 'number') row.getCell(i + 1).alignment = { horizontal: 'center', vertical: 'top' }
    })
  }
}

// ———————————————— 说明页内容（与格式无关） ————————————————

/**
 * 说明页的一个块。抽成块是为了让 xlsx 与 docx 共用同一份文字——
 * 两份各写一遍文案，迟早出现「Excel 说没做机房平面图、Word 却写了」这种自相矛盾。
 */
export type LldNoteBlock =
  | { kind: 'title'; text: string }
  | { kind: 'section'; text: string }
  | { kind: 'kv'; key: string; value: string }
  | { kind: 'table'; head: readonly string[]; rows: string[][] }
  | { kind: 'spacer' }

/** 说明页的正文：口径差异、一致性自检、缺口与「本文件不包含什么」 */
export function buildNotesBlocks(project: Project, m: LldManifest): LldNoteBlock[] {
  const b: LldNoteBlock[] = []
  const kv = (key: string, value: string): void => { b.push({ kind: 'kv', key, value }) }
  const sec = (text: string): void => { b.push({ kind: 'section', text }) }
  const gap = (): void => { b.push({ kind: 'spacer' }) }

  b.push({ kind: 'title', text: 'RDesign 规划文档（LLD）' })
  gap()
  kv('项目', project.name)
  kv('生成时间', m.generatedAt)
  kv('schema 版本', String(m.schemaVersion))
  kv(
    '数据来源',
    'Project（设备/机柜/链路）+ SwitchIntent（交换机配置意图）。LLD 与交换机配置脚本出自同一份数据，' +
      '不是两套独立台账。',
  )
  gap()

  sec('一、输入统计')
  kv('设备总数', String(m.counts.devices))
  kv('　网络设备（交换机/防火墙/其他）', String(m.counts.netDevices))
  kv('　服务器（含存储）', String(m.counts.servers))
  kv('链路总数', String(m.counts.links))
  kv('　服务器接线（至少一端是服务器/存储）', String(m.counts.serverLinks))
  kv('　交换机接线（两端均非服务器）', String(m.counts.switchLinks))
  kv('配置意图', `${m.counts.intents} 份（匹配到设备 ${m.counts.matchedIntents} 份）`)
  gap()

  sec('二、一致性自检')
  kv(
    '结果',
    `设备清单 ${m.counts.netDevices}+${m.counts.servers}=${m.counts.devices} 台，` +
      `接线表 ${m.counts.serverLinks}+${m.counts.switchLinks}=${m.counts.serverLinks + m.counts.switchLinks} 条` +
      `（有效链路 ${m.counts.links - m.danglingLinks.length} 条）。`,
  )
  if (m.danglingLinks.length > 0) {
    kv('⚠ 悬空链路', `${m.danglingLinks.length} 条：${m.danglingLinks.join('、')}（端点设备不存在，未写入接线表）`)
  }
  gap()

  sec('三、列口径（与原 LLD 模板的差异）')
  const diffs: Array<[string, string]> = [
    [
      '网络设备信息表',
      '原表两列同名「设备角色」。本表拆为「设备角色」（ASW/PSW 等标识）与「角色说明」（中文职责），否则按列取数会取错列。',
    ],
    [
      '网络设备信息表',
      '原表「管理员密码-原始」与「管理员密码-修改后」合并为「管理员密码」：原始/修改后是运维过程记录，不是规划数据。',
    ],
    ['网络设备信息表', '新增「设备类型」列：本表混装交换机、防火墙与其他设备，靠类型列区分才不至于误解角色。'],
    [
      '服务器信息表',
      '原表「厂商/设备厂商」「型号/设备型号」两两重复，去掉重复的后两列（node机型 与 型号 同源，保留两列以对齐原表取数习惯）。',
    ],
    [
      '服务器接线表',
      '原表是矩阵形态（按网卡分组横向铺开，列数与网卡数绑定）。本表改为一行一链路：列固定、可筛选、可按标签排序，施工时更好用。',
    ],
    [
      '服务器接线表 / 交换机接线表',
      '原 LLD 按「域 + 设备组」分多张工作表，本文件只出两张：服务器接线 / 交换机接线。原因是本项目模型里没有「业务域」这一层字段，按域拆就要么编一个域出来，要么用设备名猜——两者都会让甲方的设备表与接线表对不上号。分组信息仍在设备名与「按角色设备明细」的平面列里，需要按组打印时用 Excel 筛选即可。',
    ],
    [
      '服务器接线表 / 交换机接线表',
      '按施工布线的四件事列：连线关系（两端设备/机柜/U 位/端口）、线缆类型、长度、两端标签。不设「VLAN」列（原表 VLAN 写在平面表头如「管理网 bond（vlan 89,91）」，一条双上联 bond 承载两三个 VLAN，链路级单值写不下），也不设「所属平面」列（trunk 跨平面透传，标任一平面都错）；VLAN 归属查「按角色设备明细」。线缆列写**规格全称**而不是「光纤/DAC」这类简称，原表每种线占一列数量，这里合并成一列「线缆类型」+「辅材汇总」按类型与长度统计根数——汇总由程序算，不用 SUMIF 公式，避免引用改一行就静默算错。长度写**规格长度**（向上取到有货档），实测差额写备注；未勘测留 <待补充>，不按机柜位置估算。',
    ],
    [
      '辅材汇总',
      '按「线缆类型 × 规格长度」统计根数，供备料与验收，相当于原表每张接线表底部的「小计项」。未归类介质与需定制的线单独成行并写明原因，不并入同类线的数量——并进去等于把缺口藏进采购单。',
    ],
    [
      '设备上架规划',
      '沿用系统现有上架图版式（每个机柜两列、U 位自上而下），与原表 92 列横向排布不同，但 U 位与设备块含义一致。',
    ],
  ]
  b.push({ kind: 'table', head: ['表', '差异与原因'], rows: diffs.map(([s, why]) => [s, why]) })
  gap()

  sec('四、缺口：模型里还没有对应字段（补字段才能填）')
  const modelGapRows = m.gaps.filter((g) => g.kind === 'model')
  if (modelGapRows.length === 0) {
    kv('无', '本次所有列都有数据来源。')
  } else {
    for (const g of modelGapRows) kv(`${g.sheet} · ${g.column}`, `${g.count} 格待补充（模型无此字段，需补台账字段）`)
  }
  gap()

  sec('五、缺口：配置意图未提供或未填')
  const otherGaps = m.gaps.filter((g) => g.kind !== 'model')
  if (otherGaps.length === 0 && m.devicesWithoutIntent.length === 0) {
    kv('无', '所有设备的意图字段均已填写。')
  } else {
    for (const g of otherGaps) {
      const label =
        g.kind === 'intent'
          ? '该交换机没有配置意图；防火墙等其他设备尚无配置模型'
          : '模型有此字段但本次未填'
      kv(`${g.sheet} · ${g.column}`, `${g.count} 格待补充（${label}）`)
    }
    if (m.devicesWithoutIntent.length > 0) {
      kv('未提供配置意图的交换机', m.devicesWithoutIntent.join('、'))
    }
    if (m.unmatchedIntents.length > 0) {
      kv('意图对不上设备的', `${m.unmatchedIntents.join('、')}（项目里没有同名设备，检查主机名拼写）`)
    }
  }
  gap()

  sec('六、各交换机意图的待补充明细')
  if (m.missing.every((x) => x.fields.length === 0)) {
    kv('无', '所有意图均已给齐参数。')
  } else {
    for (const x of m.missing) {
      if (x.fields.length === 0) continue
      kv(x.hostname, `${x.fields.length} 项：${x.fields.join('、')}`)
    }
  }
  gap()

  sec('七、口令与敏感信息')
  kv(
    '产物口令为明文',
    '按 RJ 2026-11-23 定调：规划系统产物是施工用的配置，口令明文写入，不加密、不脱敏。' +
      '访问控制由文件去向解决（发给谁、放在哪里），不由生成器抹内容。',
  )
  kv(
    '原始规划文件不进 git',
    '真实 LLD / IP 规划表内含口令与 token，git 历史删不掉，因此原始文件放仓库外。' +
      '与本文件的明文口径不冲突：本文件是产物，原始表是输入。',
  )
  kv(
    '未填时的默认账号',
    '意图未提供 AAA 用户时，配置生成器退回参考模板的三用户（netadmin / operator / auditadmin），口令留空待现场设定。' +
      '本表「管理员账号/密码」只反映规划中显式提供的值，未提供即为 <待补充>。',
  )
  gap()

  sec('八、本文件不包含的内容')
  kv(
    '机房平面图',
    '需要机房物理坐标系与机柜排布。当前模型只有「机柜属于哪个 AZ」，没有平面坐标；没有坐标硬画就是编造。',
  )
  kv(
    '云平台集群部署规划',
    '属 Y云 云平台域（管控节点、存储池、网络平面绑定等部署参数），不是网络规划数据，' +
      '并入本模型会让网络规划与云平台部署互相污染。',
  )
  kv(
    '版本信息与目录页',
    '本文件由系统生成，项目版本与变更历史应来自项目台账；目录页在 Excel 里无法稳定自动生成，' +
      '需要时由交付方按模板补。',
  )
  return b
}

/** 把说明块写成「说明」工作表：块内容来自 buildNotesBlocks，这里只管版式 */
function notesSheet(ws: ExcelJS.Worksheet, project: Project, m: LldManifest): void {
  ws.columns = [{ width: 26 }, { width: 118 }]
  for (const block of buildNotesBlocks(project, m)) {
    switch (block.kind) {
      case 'title': {
        const row = ws.addRow([block.text])
        ws.mergeCells(row.number, 1, row.number, 2)
        row.font = { bold: true, size: 15 }
        row.height = 26
        break
      }
      case 'section':
        writeSectionRow(ws, block.text)
        break
      case 'kv': {
        const row = ws.addRow([block.key, block.value])
        row.getCell(1).font = { bold: true }
        row.getCell(1).alignment = { vertical: 'top' }
        row.getCell(2).alignment = { wrapText: true, vertical: 'top' }
        break
      }
      case 'table': {
        const head = ws.addRow([...block.head])
        head.font = { bold: true }
        for (const cells of block.rows) {
          const row = ws.addRow(cells)
          row.getCell(1).alignment = { vertical: 'top' }
          row.getCell(2).alignment = { wrapText: true, vertical: 'top' }
        }
        break
      }
      case 'spacer':
        ws.addRow([])
        break
    }
  }
}

/**
 * 生成 LLD xlsx。
 *
 * @param intents 交换机配置意图；按 hostname 与 Project.devices[].name 精确匹配。
 *                大小写不做容错——交换机名的大小写有含义，容错匹配会让 ASW-StorMgmt 与 asw-stormgmt 混为一台。
 */
export async function renderLldXlsx(
  project: Project,
  intents: SwitchIntent[] = [],
  opts: { generatedAt?: string } = {},
): Promise<Uint8Array> {
  const manifest = buildLldManifest(project, intents, opts.generatedAt)
  // 先自检再写文件：宁可报错不给半份对不上的文档
  assertLldConsistent(project, manifest)

  const wb = new ExcelJS.Workbook()
  wb.creator = 'RDesign'
  if (opts.generatedAt) wb.created = new Date(opts.generatedAt)

  notesSheet(wb.addWorksheet(LLD_SHEET_NAMES.notes), project, manifest)
  fillRackSheet(wb.addWorksheet(LLD_SHEET_NAMES.rackPlan), project)
  for (const t of buildLldTables(project, intents)) writeLldTable(wb, t)

  const buf = await wb.xlsx.writeBuffer()
  return new Uint8Array(buf as ArrayBuffer)
}
