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
