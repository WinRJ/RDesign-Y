// 批量规划只负责把地址池和设备组展开成逐台意图，不包含任何厂商命令。
// 地址池不是“自动填示例值”：CIDR 必须由用户提供，耗尽、重叠和成对参数不完整都会阻断生成。

import { load as yamlLoad } from 'js-yaml'
import { formatIpv4, inCidr, parseIpCidr, parseIpv4 } from '../ip'
import { MAX_BATCH_COUNT, MIN_VLAN_ID, MAX_VLAN_ID, isValidVlanId,
  isValidTrunkId, isValidMlagId, isValidMlagDomainId, isValidMlagNodeId,
  isValidMlagPriority, isValidBgpAs, isValidOspfProcessId, isValidVrrpVrid,
  isValidVrrpPriority, isValidMacAgingSeconds, isValidVtyRange } from '../limits'
import type { ValidationIssue } from '../yaml'
import { generateSwitchDefaults } from './registry'
import { validatePortPlan } from './plan'
import {
  DEFAULT_MLAG_DOMAIN,
  collectMissing,
  createDefaultIntent,
  defaultBgpAs,
  pairedDefaults,
} from './presets'
import {
  ASW_KINDS,
  NETWORK_STRUCTURES,
  NET_PLANES,
  SUPPORTED_VENDORS,
  SWITCH_ROLES,
  type BgpPeer,
  type MgmtConfig,
  type MlagConfig,
  type NetworkStructure,
  type PortsConfig,
  type SwitchIntent,
  type VlanDef,
} from './types'

export interface SwitchBatchPools {
  management: string
  loopback: string
  keepalive?: string
  ospf?: string
}

export interface SwitchBatchVlan extends Omit<VlanDef, 'ip' | 'vrrpPriority'> {
  /** 每台设备一个 VLAN-IF 地址，顺序与组内设备一致 */
  ips?: string[]
  /** 每台设备一个 VRRP 优先级，缺省时双机使用 120/110 */
  vrrpPriorities?: number[]
}

export interface SwitchBatchNode {
  hostname?: string
  mgmt?: MgmtConfig
  loopback?: SwitchIntent['loopback']
  mlag?: Partial<MlagConfig>
  ports?: PortsConfig
  vlans?: VlanDef[]
  /** 实际上下行邻居逐台填写，不把同一个三层地址复制到一对设备 */
  bgpPeers?: BgpPeer[]
}

export interface SwitchBatchGroup {
  name?: string
  vendor: SwitchIntent['vendor']
  role: SwitchIntent['role']
  model?: string
  count: number
  hostnamePrefix: string
  plane?: SwitchIntent['plane']
  aswKind?: SwitchIntent['aswKind']
  collapsed?: boolean
  bgpAs?: number
  mlag?: Partial<MlagConfig>
  ports?: PortsConfig
  vlans?: SwitchBatchVlan[]
  routing?: {
    ospf?: boolean | NonNullable<NonNullable<SwitchIntent['routing']>['ospf']>
    bgp?: boolean
  }
  nodes?: SwitchBatchNode[]
}

export interface SwitchBatchPlan {
  structure: NetworkStructure
  managementGateway?: string
  pools: SwitchBatchPools
  defaults?: Partial<Pick<SwitchIntent, 'aaa' | 'ssh' | 'snmp' | 'l2' | 'mgmt'>>
  groups: SwitchBatchGroup[]
}

export interface SwitchBatchExpansion {
  intents: SwitchIntent[]
  issues: ValidationIssue[]
}

export interface SwitchBatchResult extends SwitchBatchExpansion {
  configs: Array<{ hostname: string; vendor: SwitchIntent['vendor']; config: string; missing: ReturnType<typeof collectMissing> }>
}

function issue(message: string, level: ValidationIssue['level'] = 'error'): ValidationIssue {
  return { level, message }
}

/**
 * 校验一段 M-LAG 配置里的内部编号（REQ-096）。组级 `group.mlag` 与节点级 `node.mlag`
 * 共用同一份结构，抽成助手避免两处各写一遍、改一处漏一处。
 * `at` 是报错定位前缀（如 `groups[0]（计算接入）` / `第 1 台`）。
 */
function validateMlagRange(at: string, mlag: Partial<MlagConfig> | undefined, issues: ValidationIssue[]): void {
  if (!mlag) return
  if (mlag.domainId !== undefined && !isValidMlagDomainId(mlag.domainId)) {
    issues.push(issue(`${at} mlag.domainId 须为 1-65535 的整数（收到 ${String(mlag.domainId)}）`))
  }
  if (mlag.priority !== undefined && !isValidMlagPriority(mlag.priority)) {
    issues.push(issue(`${at} mlag.priority 须为 1-65535 的整数（收到 ${String(mlag.priority)}）`))
  }
  if (mlag.systemPriority !== undefined && !isValidMlagPriority(mlag.systemPriority)) {
    issues.push(issue(`${at} mlag.systemPriority 须为 1-65535 的整数（收到 ${String(mlag.systemPriority)}）`))
  }
  if (mlag.systemNumber !== undefined && !isValidMlagNodeId(mlag.systemNumber)) {
    issues.push(issue(`${at} mlag.systemNumber 须为 0-65535 的整数（收到 ${String(mlag.systemNumber)}）`))
  }
  if (mlag.nodeId !== undefined && !isValidMlagNodeId(mlag.nodeId)) {
    issues.push(issue(`${at} mlag.nodeId 须为 0-65535 的整数（收到 ${String(mlag.nodeId)}）`))
  }
  if (mlag.peerLinkTrunkId !== undefined && !isValidTrunkId(mlag.peerLinkTrunkId)) {
    issues.push(issue(`${at} mlag.peerLinkTrunkId 须为 1-65535 的整数（收到 ${String(mlag.peerLinkTrunkId)}）`))
  }
}

/**
 * 校验端口平面里的聚合口编号 / M-LAG 组号。组级与节点级 ports 同结构，共用一份。
 */
function validatePortsRange(at: string, ports: PortsConfig | undefined, issues: ValidationIssue[]): void {
  if (!ports) return
  for (const [bi, b] of (ports.bundles ?? []).entries()) {
    if (b?.trunkId !== undefined && !isValidTrunkId(b.trunkId)) {
      issues.push(issue(`${at} ports.bundles[${bi}].trunkId 须为 1-65535 的整数（收到 ${String(b.trunkId)}）`))
    }
    if (b?.mlagId !== undefined && !isValidMlagId(b.mlagId)) {
      issues.push(issue(`${at} ports.bundles[${bi}].mlagId 须为 1-65535 的整数（收到 ${String(b.mlagId)}）`))
    }
  }
}

/**
 * 校验一段 VLAN 定义里的内部编号（id 已由 VLAN 范围单独管，这里管 VRRP 组号/优先级）。
 * 批量 VLAN（SwitchBatchVlan）与节点 VLAN（VlanDef）都带 vrrpVrid，vrrpPriority 由
 * vrrpPriorities 数组或节点 vlans 承载，分别在这两处校验。
 */
function validateVlanRange(at: string, vlan: VlanDef, issues: ValidationIssue[]): void {
  // VLAN ID 越界（REQ-096 三层防线）：1-4094 之外会原样进「interface Vlanif99999」「vlan 0」
  // 刷进设备。录入侧 / 单机意图已拦，批量侧必须补上——planGateways 不过滤 id，防线在这里。
  if (vlan.id !== undefined && !isValidVlanId(vlan.id)) {
    issues.push(issue(`${at} id 须为 1-4094 的整数（收到 ${String(vlan.id)}）`))
  }
  if (vlan.vrrpVrid !== undefined && !isValidVrrpVrid(vlan.vrrpVrid)) {
    issues.push(issue(`${at} vrrpVrid 须为 1-255 的整数（收到 ${String(vlan.vrrpVrid)}）`))
  }
  if (vlan.vrrpPriority !== undefined && !isValidVrrpPriority(vlan.vrrpPriority)) {
    issues.push(issue(`${at} vrrpPriority 须为 1-254 的整数（收到 ${String(vlan.vrrpPriority)}）`))
  }
}

function enabled(value: boolean | undefined, fallback: boolean): boolean {
  return value ?? fallback
}

class AddressPool {
  private readonly network: number
  private readonly prefix: number
  private next: number
  private readonly end: number
  readonly cidr: string
  private readonly reserved: Set<string>

  constructor(cidr: string, reserved: Set<string>) {
    this.reserved = reserved
    const parsed = parseIpCidr(cidr)
    if (!parsed) throw new Error(`非法 IPv4 地址池：${cidr}`)
    this.cidr = cidr
    this.network = parsed.network
    this.prefix = parsed.prefix
    const size = 2 ** (32 - this.prefix)
    const first = this.prefix <= 30 ? this.network + 1 : this.network
    this.end = this.prefix <= 30 ? this.network + size - 2 : this.network + size - 1
    this.next = first
  }

  take(): string | undefined {
    while (this.next <= this.end) {
      const ip = formatIpv4(this.next++)
      if (!this.reserved.has(ip)) {
        this.reserved.add(ip)
        return ip
      }
    }
    return undefined
  }
}

function validatePlanShape(plan: SwitchBatchPlan): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  if (!NETWORK_STRUCTURES.includes(plan.structure)) issues.push(issue('structure 必须是受支持的网络结构'))
  if (!Array.isArray(plan.groups) || plan.groups.length === 0) issues.push(issue('groups 至少需要一个设备组'))
  for (const key of ['management', 'loopback'] as const) {
    if (!plan.pools?.[key] || !parseIpCidr(plan.pools[key])) issues.push(issue(`pools.${key} 必须是合法 IPv4 CIDR`))
  }
  for (const key of ['keepalive', 'ospf'] as const) {
    if (plan.pools?.[key] && !parseIpCidr(plan.pools[key])) issues.push(issue(`pools.${key} 必须是合法 IPv4 CIDR`))
  }
  if (plan.managementGateway && !inCidr(plan.managementGateway, plan.pools?.management ?? '')) {
    issues.push(issue('managementGateway 必须位于 management 地址池内'))
  }
  for (const [gi, group] of (plan.groups ?? []).entries()) {
    const at = `groups[${gi}]${group.name ? `（${group.name}）` : ''}`
    if (!SUPPORTED_VENDORS.includes(group.vendor)) issues.push(issue(`${at} vendor 不受支持`))
    if (!SWITCH_ROLES.includes(group.role)) issues.push(issue(`${at} role 不受支持`))
    // 上限与 limits.ts 同源：展开阶段按 count 逐台生成意图，先拦住才不会一输大数就跑几十万次循环
    if (!Number.isInteger(group.count) || group.count < 1 || group.count > MAX_BATCH_COUNT) issues.push(issue(`${at} count 必须是 1-${MAX_BATCH_COUNT} 的整数`))
    if (!group.hostnamePrefix?.trim()) issues.push(issue(`${at} 缺少 hostnamePrefix`))
    if (group.plane && !NET_PLANES.includes(group.plane)) issues.push(issue(`${at} plane 不受支持`))
    if (group.aswKind && !ASW_KINDS.includes(group.aswKind)) issues.push(issue(`${at} aswKind 不受支持`))
    if (group.nodes && group.nodes.length !== group.count) issues.push(issue(`${at} nodes 数量必须等于 count`))
    // OSPF 互联 VLAN 是 VLAN 语义（1-4094），但此前没校验范围：填 99999 会一路进生成器拼出
    // 「interface Vlanif99999」非法命令。与 vlans[].id 同一防线，缺省（false）时不校验。
    if (typeof group.routing?.ospf === 'object' && group.routing.ospf.interlinkVlan != null && !isValidVlanId(group.routing.ospf.interlinkVlan)) {
      issues.push(issue(`${at} routing.ospf.interlinkVlan 必须是 ${MIN_VLAN_ID}-${MAX_VLAN_ID} 的整数`))
    }
    // 设备内部编号范围（REQ-096）：路由进程号 / AS 号、M-LAG 与端口编号、MAC 老化时间
    if (typeof group.routing?.ospf === 'object' && group.routing.ospf.processId != null && !isValidOspfProcessId(group.routing.ospf.processId)) {
      issues.push(issue(`${at} routing.ospf.processId 须为 1-65535 的整数（收到 ${String(group.routing.ospf.processId)}）`))
    }
    if (group.bgpAs !== undefined && !isValidBgpAs(group.bgpAs)) {
      issues.push(issue(`${at} bgpAs 须为 1-4294967295 的整数（收到 ${String(group.bgpAs)}）`))
    }
    // 组级默认 SSH VTY 范围（plan.defaults.ssh 由 batch 层透传给逐台意图）
    if (plan.defaults?.ssh?.vtyRange !== undefined && !isValidVtyRange(plan.defaults.ssh.vtyRange)) {
      issues.push(issue('defaults.ssh.vtyRange 非法：start/end 须为 0-15 的整数且 start ≤ end'))
    }
    if (plan.defaults?.l2?.macAgingSeconds !== undefined && !isValidMacAgingSeconds(plan.defaults.l2.macAgingSeconds)) {
      issues.push(issue(`defaults.l2.macAgingSeconds 须为 1-65535 的整数（收到 ${String(plan.defaults.l2.macAgingSeconds)}）`))
    }
    validateMlagRange(at, group.mlag, issues)
    validatePortsRange(at, group.ports, issues)
    // 逐台节点级覆盖：组级给默认、节点级可改，两处都要校验
    ;(group.nodes ?? []).forEach((node, ni) => {
      const nat = `${at} 第 ${ni + 1} 台`
      validateMlagRange(nat, node?.mlag, issues)
      validatePortsRange(nat, node?.ports, issues)
      // 节点级 VLAN 覆盖（含 vrrpVrid / vrrpPriority）
      for (const [vi, vlan] of (node?.vlans ?? []).entries()) validateVlanRange(`${nat} vlans[${vi}]`, vlan, issues)
    })
    for (const [vi, vlan] of (group.vlans ?? []).entries()) {
      if (vlan.ips && vlan.ips.length !== group.count) issues.push(issue(`${at} vlans[${vi}].ips 数量必须等于 count`))
      if (vlan.vrrpPriorities && vlan.vrrpPriorities.length !== group.count) issues.push(issue(`${at} vlans[${vi}].vrrpPriorities 数量必须等于 count`))
      if (vlan.cidr && !parseIpCidr(vlan.cidr)) issues.push(issue(`${at} vlans[${vi}].cidr 非法`))
      for (const ip of [...(vlan.ips ?? []), ...(vlan.vrrpVirtualIp ? [vlan.vrrpVirtualIp] : [])]) {
        if (vlan.cidr && !inCidr(ip, vlan.cidr)) issues.push(issue(`${at} VLAN ${vlan.id} 地址 ${ip} 不在 ${vlan.cidr} 内`))
      }
      // 批量 VLAN 的 vrrpVrid 与逐台 vrrpPriorities 数组：数组元素逐个校验
      validateVlanRange(`${at} vlans[${vi}]`, vlan, issues)
      for (const pri of vlan.vrrpPriorities ?? []) {
        if (!isValidVrrpPriority(pri)) issues.push(issue(`${at} vlans[${vi}].vrrpPriorities 含越界值 ${String(pri)}（须为 1-254 的整数）`))
      }
    }
  }
  return issues
}

function mergePorts(base?: PortsConfig, override?: PortsConfig): PortsConfig | undefined {
  if (!base && !override) return undefined
  return { ...base, ...override }
}

/** 将设备组展开成逐台配置意图；任何 error 都意味着不能生成正式配置。 */
export function expandSwitchBatchPlan(plan: SwitchBatchPlan): SwitchBatchExpansion {
  const issues = validatePlanShape(plan)
  if (issues.some((x) => x.level === 'error')) return { intents: [], issues }

  const reserved = new Set<string>()
  if (plan.managementGateway) reserved.add(plan.managementGateway)
  let pools: Record<'management' | 'loopback' | 'keepalive' | 'ospf', AddressPool | undefined>
  try {
    pools = {
      management: new AddressPool(plan.pools.management, reserved),
      loopback: new AddressPool(plan.pools.loopback, reserved),
      keepalive: plan.pools.keepalive ? new AddressPool(plan.pools.keepalive, reserved) : undefined,
      ospf: plan.pools.ospf ? new AddressPool(plan.pools.ospf, reserved) : undefined,
    }
  } catch (error) {
    return { intents: [], issues: [...issues, issue((error as Error).message)] }
  }

  const intents: SwitchIntent[] = []
  const hostnames = new Set<string>()
  for (const [gi, group] of groupEntries(plan)) {
    const at = `groups[${gi}]${group.name ? `（${group.name}）` : ''}`
    const management: string[] = []
    const loopbacks: string[] = []
    const keepalives: string[] = []
    const ospfAddresses: string[] = []
    for (let i = 0; i < group.count; i += 1) {
      const explicitMgmt = group.nodes?.[i]?.mgmt?.ip
      const explicitLoopback = group.nodes?.[i]?.loopback?.ip
      if (explicitMgmt && !inCidr(explicitMgmt, plan.pools.management)) issues.push(issue(`${at} 第 ${i + 1} 台管理 IP 不在管理地址池内`))
      if (explicitLoopback && !inCidr(explicitLoopback, plan.pools.loopback)) issues.push(issue(`${at} 第 ${i + 1} 台 Loopback IP 不在地址池内`))
      if (explicitMgmt) reserved.add(explicitMgmt)
      if (explicitLoopback) reserved.add(explicitLoopback)
      const mgmtIp = explicitMgmt ?? pools.management!.take()
      const loopbackIp = explicitLoopback ?? pools.loopback!.take()
      if (!mgmtIp) issues.push(issue(`${at} 管理地址池容量不足，第 ${i + 1} 台无法分配`))
      if (!loopbackIp) issues.push(issue(`${at} Loopback 地址池容量不足，第 ${i + 1} 台无法分配`))
      management.push(mgmtIp ?? '')
      loopbacks.push(loopbackIp ?? '')
    }

    const pairCount = Math.floor(group.count / 2)
    const mlagRequested = group.mlag?.enabled !== false && pairCount > 0
    if (mlagRequested && pools.keepalive) {
      for (let i = 0; i < pairCount * 2; i += 1) {
        const explicit = group.nodes?.[i]?.mlag?.keepAliveIp
        if (explicit && !inCidr(explicit, plan.pools.keepalive!)) issues.push(issue(`${at} 第 ${i + 1} 台心跳 IP 不在心跳地址池内`))
        if (explicit) reserved.add(explicit)
        const ip = explicit ?? pools.keepalive.take()
        if (!ip) issues.push(issue(`${at} 心跳地址池容量不足，第 ${i + 1} 台无法分配`))
        keepalives.push(ip ?? '')
      }
    }
    const ospfRequested = typeof group.routing?.ospf === 'object'
      ? group.routing.ospf.enabled !== false
      : group.routing?.ospf === true
    if (ospfRequested && pairCount > 0) {
      for (let i = 0; i < pairCount * 2; i += 1) {
        const ip = pools.ospf?.take()
        if (!ip) issues.push(issue(`${at} OSPF 地址池容量不足，第 ${i + 1} 台无法分配`))
        ospfAddresses.push(ip ?? '')
      }
    }

    for (let i = 0; i < group.count; i += 1) {
      const node = group.nodes?.[i]
      const pair = Math.floor(i / 2)
      const peerIndex = i % 2 === 0 ? i + 1 : i - 1
      const paired = mlagRequested && peerIndex < group.count
      const hostname = node?.hostname ?? `${group.hostnamePrefix}${i + 1}`
      if (hostnames.has(hostname)) issues.push(issue(`设备名重复：${hostname}`))
      hostnames.add(hostname)
      const peerHostname = paired
        ? group.nodes?.[peerIndex]?.hostname ?? `${group.hostnamePrefix}${peerIndex + 1}`
        : undefined
      const pairDefaults = pairedDefaults(i % 2 === 0, 'batch')
      const keepAliveIp = node?.mlag?.keepAliveIp ?? (pools.keepalive ? keepalives[i] : management[i])
      const peerKeepAliveIp = paired
        ? group.nodes?.[peerIndex]?.mlag?.keepAliveIp ?? (pools.keepalive ? keepalives[peerIndex] : management[peerIndex])
        : undefined
      const baseAs = group.bgpAs ?? defaultBgpAs(group.role, group.plane)
      const ospfGroup = typeof group.routing?.ospf === 'object' ? group.routing.ospf : undefined
      const bgpEnabled = enabled(group.routing?.bgp, false)
      const bgpPeers = [...(node?.bgpPeers ?? [])]
      if (paired && bgpEnabled && loopbacks[peerIndex]) {
        bgpPeers.push({ address: loopbacks[peerIndex], as: baseAs, name: peerHostname, internal: true })
      }
      const vlans = node?.vlans ?? (group.vlans ?? []).map((vlan) => ({
        ...vlan,
        ip: vlan.ips?.[i],
        vrrpPriority: vlan.vrrpPriorities?.[i] ?? (paired ? pairDefaults.vrrpPriority : undefined),
        vrrpVrid: vlan.vrrpVrid ?? ((vlan.id - 1) % 255) + 1,
        ips: undefined,
        vrrpPriorities: undefined,
      }))
      const intent = createDefaultIntent({
        hostname,
        vendor: group.vendor,
        role: group.role,
        model: group.model,
        structure: plan.structure,
        plane: group.plane,
        aswKind: group.aswKind,
        collapsed: group.collapsed,
        mgmt: {
          ...plan.defaults?.mgmt,
          gateway: plan.defaults?.mgmt?.gateway ?? plan.managementGateway,
          ...node?.mgmt,
          ip: management[i],
          prefix: node?.mgmt?.prefix ?? plan.defaults?.mgmt?.prefix ?? parseIpCidr(plan.pools.management)?.prefix,
        },
        aaa: plan.defaults?.aaa,
        ssh: plan.defaults?.ssh,
        snmp: plan.defaults?.snmp,
        l2: plan.defaults?.l2,
        loopback: { ip: loopbacks[i] },
        mlag: paired
          ? {
              ...group.mlag,
              ...node?.mlag,
              enabled: true,
              domainId: (group.mlag?.domainId ?? DEFAULT_MLAG_DOMAIN) + pair,
              keepAliveIp,
              peerKeepAliveIp,
              keepAlivePrefix: pools.keepalive ? parseIpCidr(plan.pools.keepalive!)?.prefix : undefined,
              priority: node?.mlag?.priority ?? group.mlag?.priority ?? pairDefaults.mlagPriority,
              systemNumber: node?.mlag?.systemNumber ?? pairDefaults.systemNumber,
              nodeId: node?.mlag?.nodeId ?? pairDefaults.nodeId,
            }
          : { enabled: false },
        ports: mergePorts(group.ports, node?.ports),
        vlans,
        routing: {
          ospf: paired && ospfRequested
            ? {
                ...ospfGroup,
                enabled: true,
                interlinkIp: ospfAddresses[i],
                interlinkPrefix: parseIpCidr(plan.pools.ospf ?? '')?.prefix,
              }
            : { enabled: false },
          bgp: { enabled: bgpEnabled, as: baseAs, peers: bgpPeers },
        },
      })
      for (const problem of validatePortPlan(intent)) issues.push(issue(`${hostname}：${problem}`))
      intents.push(intent)
    }
  }

  const seenIps = new Map<string, string>()
  for (const intent of intents) {
    const addresses = [
      intent.mgmt?.ip,
      intent.loopback?.ip,
      intent.mlag?.keepAliveIp,
      intent.routing?.ospf?.interlinkIp,
      ...(intent.vlans ?? []).map((vlan) => vlan.ip),
      ...(intent.ports?.l3Links ?? []).map((link) => link.ip),
    ].filter((x): x is string => Boolean(x))
    for (const ip of new Set(addresses)) {
      if (!parseIpv4(ip)) issues.push(issue(`${intent.hostname}：非法 IPv4 地址 ${ip}`))
      const previous = seenIps.get(ip)
      if (previous && previous !== intent.hostname) issues.push(issue(`IP ${ip} 同时分配给 ${previous} 与 ${intent.hostname}`))
      else seenIps.set(ip, intent.hostname)
    }
    for (const vlan of intent.vlans ?? []) {
      if (vlan.ip && vlan.cidr && !inCidr(vlan.ip, vlan.cidr)) issues.push(issue(`${intent.hostname}：VLAN ${vlan.id} 地址不在所属网段`))
    }
  }
  return { intents: issues.some((x) => x.level === 'error') ? [] : intents, issues }
}

function groupEntries(plan: SwitchBatchPlan): Array<[number, SwitchBatchGroup]> {
  return (plan.groups ?? []).map((group, index) => [index, group])
}

export function parseSwitchBatchPlan(text: string): { plan?: SwitchBatchPlan; issues: ValidationIssue[] } {
  let raw: unknown
  try {
    raw = yamlLoad(text)
  } catch (error) {
    return { issues: [issue(`YAML 语法错误：${(error as Error).message}`)] }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { issues: [issue('批量规划必须是 YAML 对象')] }
  const plan = raw as SwitchBatchPlan
  const issues = validatePlanShape(plan)
  return issues.some((x) => x.level === 'error') ? { issues } : { plan, issues }
}

export function generateSwitchBatch(plan: SwitchBatchPlan): SwitchBatchResult {
  const expanded = expandSwitchBatchPlan(plan)
  if (expanded.issues.some((x) => x.level === 'error') || expanded.intents.length === 0) {
    return { ...expanded, configs: [] }
  }
  return {
    ...expanded,
    configs: expanded.intents.map((intent) => ({
      hostname: intent.hostname,
      vendor: intent.vendor,
      config: generateSwitchDefaults(intent),
      missing: collectMissing(intent),
    })),
  }
}

export function switchBatchPlanTemplate(): string {
  return `# RDesign 交换机批量规划：地址池 + 设备组 + 数量
structure: triple-fused
managementGateway: 192.168.10.1
pools:
  management: 192.168.10.0/24
  loopback: 10.255.255.0/24
  keepalive: 169.254.100.0/24
  ospf: 169.254.255.0/24

groups:
  - name: 计算接入
    vendor: huawei
    model: CE6866-48S8CQ-P
    role: ASW
    plane: mgmt
    aswKind: compute
    hostnamePrefix: dc-ASW-1.
    count: 2
    # bgpAs: 65100          # 缺省按最佳实践预填，可修改
    mlag:
      enabled: true
      # domainId: 1         # 缺省从 1 开始，多对依次递增
      peerLinkTrunkId: 100
      peerLinkPorts: [100GE1/0/7, 100GE1/0/8]
      keepAliveInterface: 100GE1/0/6
    routing:
      ospf: true           # 缺省 VLAN 4094；对象写法可覆盖 interlinkVlan
      bgp: true
    ports:
      # physicalPorts 可省略：型号在面板表里（panel.ts）就按型号展开全部端口，
      # 未使用口自动逐口 shutdown；只有型号未收录时才需要在这里列全
      # physicalPorts: [25GE1/0/1, 25GE1/0/2, 25GE1/0/3, 100GE1/0/6, 100GE1/0/7, 100GE1/0/8]
      shutdownUnused: true
      bundles:
        - trunkId: 1
          memberPorts: [25GE1/0/1]
          mlagId: 1
          allowVlans: [89, 91, 92, 951]
    vlans:
      - id: 92
        name: Cloud-Ovn
        cidr: 10.10.92.0/26
        ips: [10.10.92.2, 10.10.92.3]
        vrrpVirtualIp: 10.10.92.1
        dhcpServers: [10.10.91.10]
    # 实际上下行、不同面板端口逐台覆盖：
    # nodes:
    #   - bgpPeers: [{ address: 10.255.64.1, as: 65200, name: PSW-1.1 }]
    #   - bgpPeers: [{ address: 10.255.64.3, as: 65200, name: PSW-1.2 }]
`
}
