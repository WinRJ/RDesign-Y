// 规划数值的输入边界：所有「用户能填的数字」的上下限，唯一出处。
//
// 为什么单独成文件（2026-11-26）：上架图按 U 位逐格渲染——网页 SVG 每 U 一个 <g>，
// Excel 每 U 一行，占位判定还要从 U1 扫到柜顶。机柜 U 数此前没有上限，
// 表单里手输一个很大的数字就会生成几十万个 DOM 节点，浏览器直接卡死。
// 校验、录入、渲染三处各写一个 60，迟早三处不一致：界面挡住的 61U，
// 手写 YAML 导进来又能过，导出时再炸一次。
//
// 口径：**clamp 只用于渲染与扫描兜底，绝不写回 Project**。
// 数据非法由 validateProject 报 error、由页面点名，让人回去改数据——
// 悄悄把 999999 改成 60 存起来，等于把「填错了」这件事抹掉，下次导出还是错的。
// 兜底只保证脏数据（老 localStorage / 手写 YAML / 外部导入）不会把页面拖死。

import type { Rack } from './model'

/** 机柜物理上限：真实机柜最大 60U（常见 42U / 47U / 48U）。 */
export const MAX_RACK_UNITS = 60
/** 机柜最小 U 数：1U 机柜虽然少见，但物理上存在，不硬设成 42。 */
export const MIN_RACK_UNITS = 1
/** 新建机柜时的默认 U 数。 */
export const DEFAULT_RACK_UNITS = 42

/** VLAN 编号范围（IEEE 802.1Q）。 */
export const MIN_VLAN_ID = 1
export const MAX_VLAN_ID = 4094
/** 链路长度上限（米）：把毫米当米填会让备料预算翻千倍。 */
export const MAX_CABLE_LENGTH_M = 10_000
/** 单个设备组批量规划上限，与 switch/batch.ts 的校验同源。 */
export const MAX_BATCH_COUNT = 256

/** 合法 U 数：1~60 的整数。校验用，不改数据。 */
export function isValidRackUnits(n: unknown): boolean {
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_RACK_UNITS && n <= MAX_RACK_UNITS
}

/**
 * 渲染 / 扫描兜底：把任意 U 数夹到 [MIN_RACK_UNITS, MAX_RACK_UNITS]。
 * NaN / Infinity / 非数 → 默认 42U；小数向下取整（U 位是整数格）。
 * 只夹显示，不写回数据；越界数据仍由校验报 error 并在页面上点名。
 */
export function clampRackUnits(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return DEFAULT_RACK_UNITS
  const t = Math.trunc(n)
  return Math.min(MAX_RACK_UNITS, Math.max(MIN_RACK_UNITS, t))
}

/** 机柜的有效 U 数：渲染器与占位判定的统一入口，避免各处重复夹取、漏一处。 */
export function rackUnitsOf(rack: Pick<Rack, 'units'> | undefined): number {
  return clampRackUnits(rack?.units)
}

/** 合法 VLAN 号：1~4094 的整数。 */
export function isValidVlanId(n: unknown): boolean {
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_VLAN_ID && n <= MAX_VLAN_ID
}

/** 合法链路长度（米）：有限正数且不超过上限。 */
export function isValidCableLength(n: unknown): boolean {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= MAX_CABLE_LENGTH_M
}

/** 合法批量数量：1~256 的整数。 */
export function isValidBatchCount(n: unknown): boolean {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_BATCH_COUNT
}

/**
 * VLAN-IF 网关 MTU 范围（字节）。
 * 下限 1500：以太网标准 MTU；网关接口不会低于这个值（低于标准值没有部署意义）。
 * 上限 65535：IP 头 Total Length 是 16 位，物理上限。中间的巨帧（9000 / 9216 / 12288）都合法。
 * 为什么单独设：MTU 此前无任何防线，填 0 / 负数 / 999999 会原样进「mtu N」命令刷进设备。
 */
export const MIN_MTU = 1500
export const MAX_MTU = 65_535
/** 合法网关 MTU：1500~65535 的整数。校验 / 生成兜底共用。 */
export function isValidMtu(n: unknown): boolean {
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_MTU && n <= MAX_MTU
}

// ---------------------------------------------------------------------------
// 设备内部编号（REQ-096，2026-11-27）
//
// 这些值是设备内部的「编号 / id / 优先级」，不是地址也不是端口名。共同特点：
//  · 语义上是自然数（0 / 1 起），越界值会原样拼进设备命令（如 `interface Vlanif99999`、
//    `router bgp -5`），设备直接拒绝——和 VLAN/MTU 一类，需要三层防线兜底。
//  · 取值上限一律按「协议 / 厂商物理上限」给，不按「典型项目值」给：上限定太紧
//    （比如 trunkId 只许 1-1024）会把合法的大编号误拦。原则是挡明显非法
//    （负数 / 0 不该出现的地方 / 天文数字），不替规划做精调。
// ---------------------------------------------------------------------------

/** 聚合口编号（Eth-Trunk / Bridge-Aggregation / AggregatePort / smartgroup）。 */
export const MIN_TRUNK_ID = 1
export const MAX_TRUNK_ID = 65_535
export function isValidTrunkId(n: unknown): boolean {
  // null/undefined 表示「未提供」，由缺项收集处理；只有给了数字才需要校验范围
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_TRUNK_ID && n <= MAX_TRUNK_ID
}

/**
 * M-LAG 组号。与聚合口编号共用一个取值空间——生成器把它拼进
 * `dfs-group <域号> m-lag <组号>` 一类命令，越界同样非法。
 */
export const MIN_MLAG_ID = 1
export const MAX_MLAG_ID = 65_535
export function isValidMlagId(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_MLAG_ID && n <= MAX_MLAG_ID
}

/** M-LAG dfs-group 域号。参考模板为 1；批量规划按 pair 依次递增。 */
export const MIN_MLAG_DOMAIN_ID = 1
export const MAX_MLAG_DOMAIN_ID = 65_535
export function isValidMlagDomainId(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_MLAG_DOMAIN_ID && n <= MAX_MLAG_DOMAIN_ID
}

/** M-LAG 节点编号：H3C systemNumber（1/2）、中兴 nodeId（0/1），两台必须不同。 */
export const MIN_MLAG_NODE_ID = 0
export const MAX_MLAG_NODE_ID = 65_535
export function isValidMlagNodeId(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_MLAG_NODE_ID && n <= MAX_MLAG_NODE_ID
}

/**
 * M-LAG / 系统 / 节点优先级。语义随厂商不同（华为越小越优，H3C 越大越优），
 * 但取值都是设备内部的 16 位整数字段，越界非法。参考模板：H3C system-priority 10000、
 * 中兴 sys-priority 100、华为 M-LAG 节点优先级 100/200 或 120/110。
 */
export const MIN_MLAG_PRIORITY = 1
export const MAX_MLAG_PRIORITY = 65_535
export function isValidMlagPriority(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_MLAG_PRIORITY && n <= MAX_MLAG_PRIORITY
}

/**
 * BGP AS 号。
 *  · 16 位传统 ASN：1-65535（0 保留）。
 *  · 4 字节扩展 ASN（RFC 6793）：最高 4294967295，私有 AS 段 4200000000-4294967294。
 * 上限给到 4 字节：私有云项目确实存在 4 字节 ASN，按 16 位上限拦会把合法值误判。
 * 0 与负数无意义，照旧拦掉。
 */
export const MIN_BGP_AS = 1
export const MAX_BGP_AS = 4_294_967_295
export function isValidBgpAs(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_BGP_AS && n <= MAX_BGP_AS
}

/** OSPF 进程号。参考模板为 1；上限 65535 是厂商一致的上限。 */
export const MIN_OSPF_PROCESS_ID = 1
export const MAX_OSPF_PROCESS_ID = 65_535
export function isValidOspfProcessId(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_OSPF_PROCESS_ID && n <= MAX_OSPF_PROCESS_ID
}

/**
 * VRRP 组号（vrid）。RFC 3768 / 5798 定为 1-255，越界设备直接拒绝。
 * 缺省按 VLAN ID 推导（(id-1) % 255 + 1），显式覆盖时仍走这道防线。
 */
export const MIN_VRRP_VRID = 1
export const MAX_VRRP_VRID = 255
export function isValidVrrpVrid(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_VRRP_VRID && n <= MAX_VRRP_VRID
}

/**
 * VRRP 优先级。RFC 定为 1-254（0 = 停止参与，255 保留给 IP 拥有者）。
 * 最佳实践主 120 / 备 110，落在这段里；填 0/255 会被设备当特殊值，拦掉更安全。
 */
export const MIN_VRRP_PRIORITY = 1
export const MAX_VRRP_PRIORITY = 254
export function isValidVrrpPriority(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_VRRP_PRIORITY && n <= MAX_VRRP_PRIORITY
}

/**
 * MAC 老化时间（秒）。参考模板 1800；下限 1 挡 0/负数，上限 65535 是各厂商一致上限。
 */
export const MIN_MAC_AGING_SECONDS = 1
export const MAX_MAC_AGING_SECONDS = 65_535
export function isValidMacAgingSeconds(n: unknown): boolean {
  if (n === null || n === undefined) return true
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_MAC_AGING_SECONDS && n <= MAX_MAC_AGING_SECONDS
}

/**
 * SSH VTY 范围（起始 / 结束行）。VTY 行号 0 起，上限 15 覆盖「0-4」「0-5」等常见写法
 * 与厂商最大 VTY 行数（华为/H3C 缺省 5 行，可扩到更多）。越界会写出 `user-interface vty 99 99`。
 */
export const MIN_VTY_LINE = 0
export const MAX_VTY_LINE = 15
export function isValidVtyRange(range: unknown): boolean {
  if (range === null || range === undefined) return true
  if (!range || typeof range !== 'object') return false
  const { start, end } = range as { start?: unknown; end?: unknown }
  // 任一端为 null/undefined 表示「未提供」，交给缺项收集；给了数字才校验范围
  const okLine = (v: unknown): boolean =>
    v === null || v === undefined ||
    (typeof v === 'number' && Number.isInteger(v) && v >= MIN_VTY_LINE && v <= MAX_VTY_LINE)
  return okLine(start) && okLine(end) && (start === null || start === undefined || end === null || end === undefined || (start as number) <= (end as number))
}
