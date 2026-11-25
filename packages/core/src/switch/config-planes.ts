// 配置平面的装配层 —— 决定“这台设备要输出哪几段”，不决定“每段写什么”
//
// 为什么要单独一层：段落以前是生成器里写死的顺序，五厂商各写一遍、只换标题；角色只影响
// VLAN 集合，不影响“有没有这一段”。于是每台设备都会输出全部 11 段，不涉及的段落靠一句
// “本段跳过”的注释占位。角色一旦复用（一台设备既是 ASW 又是存储网关），就没有地方表达
// “这两套平面叠在一起”，只能改生成器。
//
// 现在把平面做成装配单位：
//  · 目录（CONFIG_PLANES）声明段标题、厂商差异、依赖关系；
//  · composePlanes 按“显式指定 → 否则按数据与角色推断”给出一份平面清单；
//  · 写出层（writer.ts）按清单决定 section 是否输出，未列入的段落整段不落地。
//
// 三条纪律：
//  1. 推断只认“已录数据”，不按角色名猜能力——routing 段有没有，看 ospf/bgp 是否 enabled，
//     不看它是 ASW 还是 OASW。猜错的代价是少配一段却不报错。
//  2. 依赖缺失自动补回并写进 notes，不静默接受一个自相矛盾的清单（trunk 引用的 VLAN 必须先创建）。
//  3. 不涉及的平面整段不输出；文件头列明“不含”及其原因，读者不用翻遍全文确认。

import { planGateways } from './gateway'
import { mlagEnabled } from './presets'
import {
  CONFIG_PLANE_IDS,
  CONFIG_PLANE_LABEL,
  SNMP_TEMPLATE_MISSING,
  routingEnabled,
  type ConfigPlaneId,
  type SwitchIntent,
  type VendorId,
} from './types'

export interface ConfigPlaneMeta {
  id: ConfigPlaneId
  /** 段标题；个别厂商有各自的叫法 */
  title: string
  vendorTitle?: Partial<Record<VendorId, string>>
  /** 头部清单用的短名；厂商叫法不同的写在这里（中兴把 M-LAG 叫 MC-LAG） */
  vendorLabel?: Partial<Record<VendorId, string>>
  /** 依赖的平面：依赖缺失时该段无法自洽（如 trunk 允许列表引用的 VLAN 必须先创建） */
  requires?: ConfigPlaneId[]
}

/**
 * 平面目录。数组顺序即输出顺序——调整顺序会让全部 golden 快照变化，
 * 属于“改了就一定要逐份读 diff”的改动。
 */
export const CONFIG_PLANES: readonly ConfigPlaneMeta[] = [
  { id: 'mgmt', title: '管理平面' },
  { id: 'aaa', title: 'AAA 与 SSH' },
  { id: 'service', title: '系统服务' },
  { id: 'snmp', title: 'SNMPv3' },
  { id: 'vlan', title: 'VLAN 平面' },
  { id: 'l2guard', title: '二层防护' },
  // 中兴把 M-LAG 写作 MC-LAG；V-STP 桥 MAC 在同一段，故 M-LAG 依赖二层防护
  { id: 'mlag', title: 'M-LAG', vendorTitle: { zte: 'MC-LAG' }, vendorLabel: { zte: 'MC-LAG' }, requires: ['l2guard'] },
  // 端口平面的 trunk 允许列表引用 VLAN，VLAN 不存在则这段配置自相矛盾
  { id: 'ports', title: '端口平面', requires: ['vlan'] },
  { id: 'routing', title: '路由平面' },
  // VLAN-IF 需要 VLAN 先创建
  {
    id: 'gateway',
    title: 'VLAN-IF 业务网关',
    vendorTitle: { zte: 'VLAN-IF Anycast 业务网关' },
    requires: ['vlan'],
  },
  { id: 'unused', title: '未使用端口（默认 shutdown）' },
]

/** 该厂商下某平面的段标题 */
export function sectionTitleOf(id: ConfigPlaneId, vendor: VendorId): string {
  const meta = CONFIG_PLANES.find((p) => p.id === id)
  if (!meta) return id
  return meta.vendorTitle?.[vendor] ?? meta.title
}

const TITLE_TO_PLANE = new Map<string, ConfigPlaneId>()
for (const meta of CONFIG_PLANES) {
  TITLE_TO_PLANE.set(meta.title, meta.id)
  for (const t of Object.values(meta.vendorTitle ?? {})) {
    if (t) TITLE_TO_PLANE.set(t, meta.id)
  }
}

/** 段标题 → 平面；认不出返回 undefined（生成器新增段落却忘了登记时由测试拦住） */
export function planeOfSectionTitle(title: string): ConfigPlaneId | undefined {
  return TITLE_TO_PLANE.get(title)
}

export interface PlaneSkip {
  id: ConfigPlaneId
  reason: string
}

export interface PlaneComposition {
  /** 按输出顺序排列的平面清单 */
  included: ConfigPlaneId[]
  /** 被略过的平面与原因，进文件头“不含”一行 */
  skipped: PlaneSkip[]
  /** 自动补回依赖时的说明，进文件头，避免“我明明只选了 A 段却出现 B 段”的困惑 */
  notes: string[]
}

/**
 * 每个角色都有的基线段。
 * 依据：参考配置里每台交换机都配管理口、AAA/SSH、系统服务、SNMP、VLAN 与 STP 基线，
 * 并以“未使用端口 shutdown”收尾；这些段与角色无关，裁剪没有收益。
 */
const BASE_PLANES: ConfigPlaneId[] = ['mgmt', 'aaa', 'service', 'snmp', 'vlan', 'l2guard', 'ports', 'unused']

/** 自动推断单段是否输出；只认已录数据，不按角色名猜能力 */
function defaultVerdict(intent: SwitchIntent, id: ConfigPlaneId): { include: boolean; reason: string } {
  if (id === 'snmp' && SNMP_TEMPLATE_MISSING.includes(intent.vendor)) {
    return { include: false, reason: '该厂商参考模板未提供 SNMPv3 段，不输出空壳段落' }
  }
  if (BASE_PLANES.includes(id)) return { include: true, reason: '' }
  if (id === 'mlag') {
    return mlagEnabled(intent)
      ? { include: true, reason: '' }
      : { include: false, reason: '未成对、也未显式启用 M-LAG' }
  }
  if (id === 'routing') {
    return routingEnabled(intent)
      ? { include: true, reason: '' }
      : { include: false, reason: '未规划 OSPF / BGP' }
  }
  if (id === 'gateway') {
    const gateways = planGateways(intent)
    return gateways.length > 0
      ? { include: true, reason: '' }
      : { include: false, reason: '本机没有需要终结网关的 VLAN' }
  }
  return { include: true, reason: '' }
}

const orderOf = (id: ConfigPlaneId) => CONFIG_PLANE_IDS.indexOf(id)

/** 按平面目录顺序排序，保证同一份清单无论来源都输出稳定 */
function sortByCatalog(ids: ConfigPlaneId[]): ConfigPlaneId[] {
  return [...ids].sort((a, b) => orderOf(a) - orderOf(b))
}

/**
 * 组合这台设备的平面清单。
 *
 * 优先级：意图里的 `planes` 显式指定 > 按数据推断。
 * 显式指定同样走依赖闭包——你可以只要端口平面，但 VLAN 会被补回来并写明原因。
 */
export function composePlanes(intent: SwitchIntent): PlaneComposition {
  const notes: string[] = []
  const included = new Set<ConfigPlaneId>()
  const skipped: PlaneSkip[] = []
  const explicit = intent.planes && intent.planes.length > 0 ? intent.planes : undefined

  if (explicit) {
    const known = new Set<ConfigPlaneId>()
    for (const id of explicit) {
      if (!CONFIG_PLANE_IDS.includes(id)) {
        notes.push(`planes 里的 ${id} 不是已知平面，已忽略`)
        continue
      }
      known.add(id)
    }
    for (const id of CONFIG_PLANE_IDS) {
      if (known.has(id)) included.add(id)
      else skipped.push({ id, reason: '意图 planes 显式排除' })
    }
  } else {
    for (const meta of CONFIG_PLANES) {
      const verdict = defaultVerdict(intent, meta.id)
      if (verdict.include) included.add(meta.id)
      else skipped.push({ id: meta.id, reason: verdict.reason })
    }
  }

  // 依赖闭包：被依赖段缺失则补回，并说明原因（不静默改用户的选择）
  let changed = true
  while (changed) {
    changed = false
    for (const meta of CONFIG_PLANES) {
      if (!included.has(meta.id)) continue
      for (const req of meta.requires ?? []) {
        if (included.has(req)) continue
        included.add(req)
        const i = skipped.findIndex((s) => s.id === req)
        if (i >= 0) skipped.splice(i, 1)
        notes.push(
          `${CONFIG_PLANE_LABEL[meta.id]}依赖${CONFIG_PLANE_LABEL[req]}，已自动补回${CONFIG_PLANE_LABEL[req]}`,
        )
        changed = true
      }
    }
  }

  return {
    included: sortByCatalog([...included]),
    skipped: skipped.slice().sort((a, b) => orderOf(a.id) - orderOf(b.id)),
    notes,
  }
}

/** 头部清单里的短名：默认取通用短名，厂商有专门叫法时用厂商叫法 */
export function planeLabel(id: ConfigPlaneId, vendor?: VendorId): string {
  const meta = CONFIG_PLANES.find((p) => p.id === id)
  return (vendor ? meta?.vendorLabel?.[vendor] : undefined) ?? CONFIG_PLANE_LABEL[id]
}

/** 文件头“覆盖 / 不含”用的平面名清单 */
export function planesLabel(ids: ConfigPlaneId[], vendor?: VendorId): string {
  return sortByCatalog(ids)
    .map((id) => planeLabel(id, vendor))
    .join(' / ')
}
