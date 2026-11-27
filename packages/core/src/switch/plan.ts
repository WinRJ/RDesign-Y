// 端口平面与路由平面 —— 厂商无关的“该生成什么”
//
// 分工：
//  · 本文件只做规划计算（聚合口归一、VLAN 允许清单、OSPF 宣告网段、BGP 邻居分组），不写任何厂商语法；
//  · 命令语法留在各厂商生成器里（Eth-Trunk / Bridge-Aggregation / AggregatePort / smartgroup 差异大）。
//
// 路由模型（按参考规划里的真实配置核对，联试环境甲 / 联试环境乙 均为华为 CE）：
//  · 一对做 M-LAG 的交换机在 peer-link 的互联 VLAN 上跑 OSPF（169.254.255.x/31，network-type p2p），
//    只用来把双方的 loopback 与互联地址传过去；
//  · 再以 loopback 为源建立 iBGP 邻居（同一 AS），横向同步业务路由；
//  · 上行（ASW→PSW、ISW→PSW/OGSW）用直连互联口地址建立 eBGP。
//  因此接入交换机 OSPF 与 BGP 都需要，缺一不可。

import { sameSubnet } from '../ip'
import { describePanel, resolvePanel } from './panel'
import { isValidVlanId, isValidTrunkId, isValidMlagId, isValidBgpAs, isValidOspfProcessId,
  isValidVrrpVrid, isValidVrrpPriority, isValidMacAgingSeconds, isValidMlagDomainId,
  isValidMlagNodeId } from '../limits'
import type { BgpPeer, NetPlane, PortBundle, SwitchIntent } from './types'

// 同网段判定上移到 core/src/ip.ts 与 LLD、YAML 校验共用。
// 这里保留 re-export：switch/index.ts 的公共 API 不变，既有调用方无需改 import。
export { sameSubnet }

export interface PlannedBundle {
  trunkId: number
  description?: string
  memberPorts: string[]
  /** 有值即按 M-LAG 双归生成 */
  mlagId?: number
  mode: 'trunk' | 'access'
  /** 允许通过的 VLAN（已排序）；未显式给出时取本设备 VLAN 清单 */
  allowVlans: number[]
  /** 仅显式给出才生成 pvid；未给出按设备默认 VLAN 1，不替规划做决定 */
  pvid?: number
}

/** 聚合口归一：补 allowVlans 默认值与排序，非法编号过滤掉（绝不出非法命令） */
export function planBundles(intent: SwitchIntent): PlannedBundle[] {
  // 过滤非法 VLAN（负数 / 越界）：脏数据若绕过 intent 校验进到规划层，
  // 这里不能把它写成「trunk permit vlan -1」——非法命令刷进设备直接报错。
  const deviceVlans = (intent.vlans ?? [])
    .map((v) => v.id)
    .filter((v) => isValidVlanId(v))
    .sort((a, b) => a - b)
  // 聚合口编号与 M-LAG 组号同理：负数 / 0 会原样拼进 Eth-Trunk <id> 等命令，
  // 录入侧已拦过，这里再兜底——脏数据若从旧 localStorage 或手写 YAML 绕过进来，绝不输出。
  return (intent.ports?.bundles ?? [])
    .filter((b) => b.trunkId === undefined || isValidTrunkId(b.trunkId))
    .map((b: PortBundle) => {
    const allowVlans = (b.allowVlans?.length ? [...b.allowVlans] : deviceVlans)
      .filter((v) => isValidVlanId(v))
      .sort((x, y) => x - y)
    // mlagId 非法时按「未给出」处理：让规划层只出单机聚合、不出 dfs-group 非法命令
    const validMlagId = b.mlagId !== undefined && isValidMlagId(b.mlagId) ? b.mlagId : undefined
    return {
      trunkId: b.trunkId,
      description: b.description,
      memberPorts: [...(b.memberPorts ?? [])],
      mlagId: validMlagId,
      mode: b.mode ?? 'trunk',
      allowVlans,
      // pvid 非法时按「未给出」处理：不猜，也不输出「trunk pvid vlan -1」
      pvid: b.pvid !== undefined && isValidVlanId(b.pvid) ? b.pvid : undefined,
    }
  })
}

export interface PlannedL3Link {
  interface: string
  ip: string
  prefix: number
  peerHostname?: string
  plane?: NetPlane
}

/** 三层互联口：只做前缀校验，不改值 */
export function planL3Links(intent: SwitchIntent): PlannedL3Link[] {
  return (intent.ports?.l3Links ?? []).map((l) => ({
    interface: l.interface,
    ip: l.ip,
    prefix: l.prefix,
    peerHostname: l.peerHostname,
    plane: l.plane,
  }))
}

export interface PlannedNetwork {
  ip: string
  prefix: number
}

/** 前缀长度 → 通配符（/24 → 0.0.0.255，/32 → 0.0.0.0）；越界返回 undefined */
export function prefixToWildcard(prefix: number): string | undefined {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return undefined
  // JS 位移按 32 取模，/32 与 /0 必须单独处理，否则会算成 255.255.255.255
  if (prefix === 0) return '255.255.255.255'
  if (prefix === 32) return '0.0.0.0'
  return [24, 16, 8, 0].map((shift) => ((0xffffffff >>> prefix) >>> shift) & 0xff).join('.')
}

/** CIDR → 网段 + 前缀；格式不合法返回 undefined（不猜） */
export function parseCidr(cidr: string): PlannedNetwork | undefined {
  const m = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr.trim())
  if (!m) return undefined
  const prefix = Number(m[2])
  if (prefix < 0 || prefix > 32) return undefined
  return { ip: m[1], prefix }
}

export interface OspfPlan {
  enabled: boolean
  processId: number
  area: string
  routerId?: string
  interlinkVlan?: number
  interlinkIp?: string
  interlinkPrefix?: number
  /** 需 network 宣告的网段：loopback、互联地址、额外网段 */
  networks: PlannedNetwork[]
}

/**
 * 往网段清单里追加，同 IP + 同前缀只留一份。
 * 为什么需要：loopback 与互联地址是自动纳入的，用户常顺手在 `networks` 里再写一遍；
 * 不去重就会输出两条一模一样的 `network` 行（设备不报错，但看着像生成器出错）。
 */
function pushUnique(list: PlannedNetwork[], n: PlannedNetwork | undefined): void {
  if (!n) return
  if (list.some((x) => x.ip === n.ip && x.prefix === n.prefix)) return
  list.push(n)
}

/**
 * OSPF 规划。只有意图显式 `routing.ospf.enabled: true` 才生成——
 * 是否跑路由是项目决策，不能由结构推导。
 */
export function planOspf(intent: SwitchIntent): OspfPlan {
  const o = intent.routing?.ospf
  const networks: PlannedNetwork[] = []
  const push = (n: PlannedNetwork | undefined): void => pushUnique(networks, n)
  if (intent.loopback?.ip) push({ ip: intent.loopback.ip, prefix: 32 })
  if (o?.interlinkIp && o.interlinkPrefix !== undefined) {
    push({ ip: o.interlinkIp, prefix: o.interlinkPrefix })
  }
  for (const c of o?.networks ?? []) push(parseCidr(c))
  return {
    enabled: o?.enabled === true,
    // processId 非法时回落 1（参考模板基线），绝不出 `router ospf -5`
    processId: o?.processId !== undefined && isValidOspfProcessId(o.processId) ? o.processId : 1,
    area: o?.area ?? '0.0.0.0',
    routerId: o?.routerId ?? intent.loopback?.ip,
    // 互联 VLAN 非法时按「未给出」处理：生成器写 {interlinkVlan} 占位，不出 Vlanif99999
    interlinkVlan: o?.interlinkVlan !== undefined && isValidVlanId(o.interlinkVlan) ? o.interlinkVlan : undefined,
    interlinkIp: o?.interlinkIp,
    interlinkPrefix: o?.interlinkPrefix,
    networks,
  }
}

export interface BgpPlan {
  enabled: boolean
  as?: number
  routerId?: string
  /** 同一 AS、经 loopback 建邻居 */
  ibgp: BgpPeer[]
  /** 上行直连口建邻居 */
  ebgp: BgpPeer[]
  /** 需 network 宣告的网段：VLAN-IF 网段 + loopback + 额外网段 */
  networks: PlannedNetwork[]
}

/**
 * BGP 规划。判定 iBGP 的规则：显式 internal 优先，否则对端 AS 与本机 AS 相同即视为 iBGP。
 * 本机 AS 缺失时一律按 eBGP 处理，并在待补充清单里报 `routing.bgp.as`。
 */
export function planBgp(intent: SwitchIntent): BgpPlan {
  const b = intent.routing?.bgp
  // 本机 AS 非法时按「未给出」处理：返回 undefined 让生成器写 {bgpAs} 占位，
  // 绝不把 -5 / 0 / 天文数字原样拼进 `router bgp <as>` 刷进设备。
  const as = b?.as !== undefined && isValidBgpAs(b.as) ? b.as : undefined
  const peers = b?.peers ?? []
  const ibgp: BgpPeer[] = []
  const ebgp: BgpPeer[] = []
  for (const p of peers) {
    // 邻居对端 AS 非法时置 undefined：生成器会输出 {bgpPeerAs} 占位，不出 `remote-as -5`
    const peerAs = p.as !== undefined && isValidBgpAs(p.as) ? p.as : undefined
    const normalized: BgpPeer = { ...p, as: peerAs }
    const isInternal = p.internal ?? (as !== undefined && peerAs === as)
    if (isInternal) ibgp.push({ ...normalized, internal: true })
    else ebgp.push({ ...normalized, internal: false })
  }

  const networks: PlannedNetwork[] = []
  const pushNet = (n: PlannedNetwork | undefined): void => pushUnique(networks, n)
  for (const v of intent.vlans ?? []) {
    if (!v.cidr) continue
    pushNet(parseCidr(v.cidr))
  }
  if (intent.loopback?.ip) pushNet({ ip: intent.loopback.ip, prefix: 32 })
  for (const c of b?.networks ?? []) pushNet(parseCidr(c))

  return {
    enabled: b?.enabled === true,
    as,
    routerId: b?.routerId ?? intent.loopback?.ip,
    ibgp,
    ebgp,
    networks,
  }
}

export interface UsedPort {
  name: string
  usage: string
}

/** 汇总真实物理口占用，聚合逻辑口不会被误当成面板物理口。 */
export function usedPhysicalPorts(intent: SwitchIntent): UsedPort[] {
  const used: UsedPort[] = []
  for (const port of intent.mlag?.peerLinkPorts ?? []) used.push({ name: port, usage: 'M-LAG peer-link' })
  if (intent.mlag?.keepAliveInterface) used.push({ name: intent.mlag.keepAliveInterface, usage: 'M-LAG 心跳口' })
  for (const bundle of intent.ports?.bundles ?? []) {
    for (const port of bundle.memberPorts ?? []) used.push({ name: port, usage: `聚合口 ${bundle.trunkId}` })
  }
  for (const link of intent.ports?.l3Links ?? []) used.push({ name: link.interface, usage: '三层互联口' })
  return used
}

/** 该意图的面板端口清单：显式 `physicalPorts` 优先，否则按型号查表 */
export function panelPortsOf(intent: SwitchIntent): string[] {
  if (intent.ports?.physicalPorts?.length) return intent.ports.physicalPorts
  const resolved = resolvePanel(intent.vendor, intent.model)
  return resolved.ok ? resolved.panel.ports : []
}

/**
 * 未使用端口 = 面板 − 已占用，再并上显式 unusedPorts。
 *
 * 面板来源有两个：意图显式写的 `physicalPorts`，或型号查表（`panel.ts`）。
 * 显式优先，是为了让人能只声明“这台机器实际装了哪些板卡”的子集；
 * 型号查不到时退化为“只报显式清单”，不前一个型号猜端口名。
 */
export function planUnusedPorts(intent: SwitchIntent): string[] {
  const ports = intent.ports
  if (ports?.shutdownUnused === false) return []
  const used = new Set(usedPhysicalPorts(intent).map((p) => p.name))
  return [...new Set([
    ...panelPortsOf(intent).filter((port) => !used.has(port)),
    ...(ports?.unusedPorts ?? []),
  ])]
}

/**
 * 未使用端口的依据，写成一行可贴进配置的注释。
 * 为什么要有：一张 ASW 会输出四五十条 shutdown，现场只看配置无法判断
 * “为什么是 49 条”，写清是按型号面板还是显式清单展开的，才能核对。
 */
export function panelBasis(intent: SwitchIntent): string | undefined {
  if (intent.ports?.physicalPorts?.length) {
    return `面板来源：意图显式 physicalPorts，共 ${intent.ports.physicalPorts.length} 口`
  }
  const resolved = resolvePanel(intent.vendor, intent.model)
  if (!resolved.ok) return undefined
  const panel = resolved.panel
  return `面板来源：型号 ${panel.model}（${describePanel(panel.groups)}，共 ${panel.ports.length} 口）`
}

export function validatePortPlan(intent: SwitchIntent): string[] {
  const problems: string[] = []
  const usages = new Map<string, string>()
  for (const port of usedPhysicalPorts(intent)) {
    // 空成员口单独报（见下面的 bundles 检查）：让它参与重复判断只会得到
    // 「端口  同时用于聚合口 5和聚合口 6」这种看不出问题在哪的消息
    if (!String(port.name ?? '').trim()) continue
    const previous = usages.get(port.name)
    if (previous && previous !== port.usage) problems.push(`端口 ${port.name} 同时用于${previous}和${port.usage}`)
    else usages.set(port.name, port.usage)
  }
  // 聚合口成员列表里混进空串：生成出来是「trunkport 」这种半截命令，
  // 报“端口名重复”会把人引向端口冲突，而不是“这里根本没填”
  for (const b of intent.ports?.bundles ?? []) {
    if ((b.memberPorts ?? []).some((p) => !String(p ?? '').trim())) {
      problems.push(`聚合口 ${b.trunkId} 的成员口为空：补端口名，或把这条聚合口删掉`)
    }
  }
  for (const port of intent.ports?.unusedPorts ?? []) {
    const usage = usages.get(port)
    if (usage) problems.push(`端口 ${port} 已用于${usage}，不能列入 unusedPorts 并 shutdown`)
  }

  // 型号面板已知时校验端口名确实存在：`100GE1/0/47` 写在只有 8 个 100G 口的
  // CE6866 上，生成出来的配置设备直接拒绝，现场才发现。只查物理口（聚合成员与
  // peer-link），不查 l3Links 与心跳口——那两个位置在不同项目里可能填逻辑口。
  const resolved = resolvePanel(intent.vendor, intent.model)
  if (resolved.ok) {
    const known = new Set(resolved.panel.ports)
    const physical = [
      ...(intent.mlag?.peerLinkPorts ?? []).map((name) => ({ name, usage: 'M-LAG peer-link' })),
      ...(intent.ports?.bundles ?? []).flatMap((b) =>
        (b.memberPorts ?? []).map((name) => ({ name, usage: `聚合口 ${b.trunkId}` })),
      ),
    ]
    for (const port of physical) {
      if (!String(port.name ?? '').trim()) continue
      if (!known.has(port.name)) {
        problems.push(`端口 ${port.name}（${port.usage}）不在 ${resolved.panel.model} 的面板上（${resolved.panel.groups.map((g) => `${g.count}×${g.speed}`).join(' + ')}）`)
      }
    }
  }
  return problems
}

/** 该意图是否包含端口/路由平面内容（生成器据此决定是否出这两节） */
export function hasPortPlane(intent: SwitchIntent): boolean {
  return (intent.ports?.bundles?.length ?? 0) > 0 || (intent.ports?.l3Links?.length ?? 0) > 0 || planUnusedPorts(intent).length > 0
}

export function hasRoutingPlane(intent: SwitchIntent): boolean {
  return planOspf(intent).enabled || planBgp(intent).enabled
}


/**
 * 通往某邻居的直连接口。
 * eBGP 邻居必须绑定 `connect-interface`（参考配置逐个邻居指定直连口），
 * 这里只在“同网段三层互联口”里找；找不到就返回 undefined，由生成器输出 <待补充>。
 */
export function interfaceToward(intent: SwitchIntent, peerAddress: string): string | undefined {
  for (const l of intent.ports?.l3Links ?? []) {
    if (sameSubnet(l.ip, peerAddress, l.prefix)) return l.interface
  }
  return undefined
}
