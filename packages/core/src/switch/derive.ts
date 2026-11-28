// 从项目模型派生逐台交换机配置意图。
//
// 为什么需要它：真实项目 48 台设备、20 个网段，逐台手写意图既慢又必然漏。但派生不能靠
// “角色名猜平面”——VLAN 集合由「结构 × 角色 × 平面 × 用途」四元组决定，三网分离下
// 管理网 ASW 只有 89/91，猜成融合就会把存储 VLAN 一起配上去。
//
// 所以本模块只做两件事：**搬运已录入的事实**、**推导唯一解**。四条纪律：
//  · 项目没写 structure 直接判 error —— 结构决定 VLAN 集合，不设默认；
//  · plane / aswKind 缺失时只在结构槽位唯一时推导，多解即报缺，不取第一个槽位兜底；
//  · 地址一律不编：loopback、VLAN-IF 实地址（M-LAG 对）、OSPF 互联地址全部报缺；
//  · 成对关系只按名字的 `<前缀>.<序号>` 判定，名字不合规范就不配对（不按机柜相邻猜）。
//
// 代价：派生产物不能直接上机——它把“结构性内容”填满，把“地址类内容”明确留空。
// 这是刻意的：留空的地址会进 collectMissing 清单被逐个点名，编出来的地址则会静默配错。

import { inCidr, parseIpCidr, sameSubnet } from '../ip'
import type { Device, Link, LinkRole, Project } from '../model'
import { effectiveLinks } from '../uplink'
import { STRUCTURE_LABEL } from '../structure'
import { STRUCTURE_SLOTS, vlansFor, isSlotValid } from './best-practice'
import { resolvePanel } from './panel'
import { PRESET, createDefaultIntent, defaultBgpAs, pairedDefaults } from './presets'
import {
  SUPPORTED_VENDORS,
  SWITCH_ROLES,
  VENDOR_LABEL,
  toVendorId,
  type AswKind,
  type BgpPeer,
  type L3Link,
  type NetPlane,
  type NetworkStructure,
  type PortBundle,
  type SwitchIntent,
  type SwitchRole,
  type VlanDef,
  type VendorId,
} from './types'
import type { ValidationIssue } from '../yaml'

/** 跳过提示里列出的配置厂商范围，从 SUPPORTED_VENDORS 推导，不重复维护 */
const SUPPORTED_VENDOR_HINT = SUPPORTED_VENDORS.map((v) => VENDOR_LABEL[v]).join(' / ')

export interface DeriveOptions {
  /** 各角色 BGP AS 基线覆盖；未覆盖的角色按 `defaultBgpAs` */
  bgpAs?: Partial<Record<SwitchRole, number>>
  /** M-LAG 域号起点，缺省 1，按配对组出现顺序递增 */
  mlagDomainStart?: number
  /** peer-link 聚合口编号，缺省 100 */
  peerLinkTrunkId?: number
  /** OSPF 互联 VLAN；给了才认为成对设备跑 OSPF */
  interlinkVlan?: number
  /**
   * 按主机名给出 OSPF 互联地址。意图校验规定 `ospf.enabled: true` 必须带地址
   * （地址没有默认值），所以拿不到地址时宁可不启用 OSPF，也不产出过不了自身校验的文件。
   */
  interlinkIps?: Record<string, string>
  /** OSPF 互联掩码前缀，缺省 31（点对点互联的既有写法） */
  interlinkPrefix?: number
}

/** 派生缺项：与 `collectMissing` 分工不同——这里只报“派生阶段就推不出”的字段 */
export interface DeriveGap {
  hostname: string
  field: string
  reason: string
}

export interface DerivePair {
  prefix: string
  domainId: number
  members: [string, string]
  /** 每台设备各自的 peer-link 成员口 */
  peerLinkPorts: Record<string, string[]>
}

export interface DeriveResult {
  structure?: NetworkStructure
  intents: SwitchIntent[]
  issues: ValidationIssue[]
  gaps: DeriveGap[]
  pairs: DerivePair[]
  /** 未参与派生的交换机及原因（规划角色、平面多解、名字不合规范等） */
  skipped: Array<{ hostname: string; reason: string }>
  /** 推导说明：哪些字段是按结构唯一槽位推出来的，供报告复核 */
  notes: Array<{ hostname: string; note: string }>
}

function issue(level: ValidationIssue['level'], message: string): ValidationIssue {
  return { level, message }
}

/** 名字里的 `<前缀>.<序号>`；没有点分后缀返回 undefined，不按其他线索补 */
function pairKeyOf(name: string): { prefix: string; index: number } | undefined {
  const m = /^(.*)\.(\d+)$/.exec(name)
  if (!m) return undefined
  const index = Number(m[2])
  return Number.isInteger(index) && index > 0 ? { prefix: m[1], index } : undefined
}

const isServerSide = (d: Device): boolean => d.type === 'server' || d.type === 'storage'

/**
 * 链路的有效语义（REQ-109）。显式 `link.role` 优先；缺省时按「对端是不是服务器/存储」二分兜底，
 * 与 REQ-109 之前的行为一致——旧数据（无 role）不丢行为。peer-link 链路在 M-LAG 配对段已按
 * 「两端互为配对设备」单独识别，这里对 peer 不需再判 peer-link。
 */
function effectiveRole(link: Link, peer: Device): LinkRole {
  if (link.role) return link.role
  return isServerSide(peer) ? 'server-access' : 'trunk-uplink'
}

interface SlotResolution {
  plane?: NetPlane
  aswKind?: AswKind
  notes: string[]
}

/**
 * 解析该设备在结构中的部署位置。多解即失败——返回 reason 让调用方记为 skipped，
 * 而不是挑第一个槽位（挑错就配错 VLAN 集合，比报缺更难发现）。
 */
function resolveSlot(structure: NetworkStructure, device: Device, role: SwitchRole): SlotResolution | { reason: string } {
  const notes: string[] = []
  const slots = STRUCTURE_SLOTS[structure].filter((s) => s.role === role)
  if (slots.length === 0) {
    return { reason: `${role} 不在${STRUCTURE_LABEL[structure]}的部署槽位里` }
  }

  let plane = device.plane
  if (plane && !slots.some((s) => s.plane === plane)) {
    const options = [...new Set(slots.map((s) => s.plane))].join(' / ')
    return { reason: `${role} 在${STRUCTURE_LABEL[structure]}下没有 plane=${plane} 的槽位（可选：${options}）` }
  }
  if (!plane) {
    const planes = [...new Set(slots.map((s) => s.plane))]
    if (planes.length !== 1) {
      return { reason: `${role} 在该结构下跨多个平面（${planes.join(' / ')}），需显式填 plane` }
    }
    plane = planes[0]
    notes.push(`plane 按结构唯一槽位推导为 ${plane}`)
  }

  let aswKind = device.aswKind
  if (role === 'ASW') {
    const kinds = [...new Set(slots.filter((s) => s.plane === plane).map((s) => s.aswKind ?? 'compute'))] as AswKind[]
    if (aswKind && !kinds.includes(aswKind)) {
      return { reason: `${plane} 平面的 ASW 没有 ${aswKind} 用途（可选：${kinds.join(' / ')}）` }
    }
    if (!aswKind) {
      if (kinds.length !== 1) {
        return { reason: `${plane} 平面的 ASW 有多个下挂用途（${kinds.join(' / ')}），需显式填 aswKind` }
      }
      aswKind = kinds[0]
      notes.push(`aswKind 按结构唯一槽位推导为 ${aswKind}`)
    }
  } else if (aswKind) {
    return { reason: `aswKind 只对 ASW 有意义，${role} 上填了 ${aswKind}` }
  }

  if (!isSlotValid(structure, role, plane, aswKind)) {
    return { reason: `${role} + ${plane}${aswKind ? ` + ${aswKind}` : ''} 不是${STRUCTURE_LABEL[structure]}的有效组合` }
  }
  return { plane, aswKind, notes }
}

/** 本机端口在链路里的位置；同一条链路两端都是本机时不计（自环不是规划） */
function localEndpoint(
  link: Project['links'][number],
  deviceId: string,
): { port: string; peerId: string; peerPort: string } | undefined {
  if (link.a.device === deviceId && link.b.device !== deviceId) {
    return { port: link.a.port, peerId: link.b.device, peerPort: link.b.port }
  }
  if (link.b.device === deviceId && link.a.device !== deviceId) {
    return { port: link.b.port, peerId: link.a.device, peerPort: link.a.port }
  }
  return undefined
}

export function deriveIntents(project: Project, options: DeriveOptions = {}): DeriveResult {
  const issues: ValidationIssue[] = []
  const gaps: DeriveGap[] = []
  const skipped: Array<{ hostname: string; reason: string }> = []
  const pairs: DerivePair[] = []
  const intents: SwitchIntent[] = []
  const derivedNotes: Array<{ hostname: string; note: string }> = []
  const empty = { intents, issues, gaps, skipped, pairs, notes: derivedNotes }

  if (!project.structure) {
    issues.push(issue('error', '项目未声明网络结构（project.structure）：结构决定每个角色终结哪些 VLAN，不设默认'))
    return empty
  }
  const structure = project.structure
  const segments = project.networks ?? []
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  const switches = project.devices.filter((d) => d.type === 'switch')

  if (switches.length === 0) {
    issues.push(issue('warn', '项目里没有交换机，派生结果为空'))
    return { ...empty, structure }
  }

  // ---------- 第一步：确定哪些设备可派生，以及各自的平面 / 用途 ----------
  const candidates: Array<{ device: Device; role: SwitchRole; plane: NetPlane; aswKind?: AswKind; notes: string[]; vendor: VendorId }> = []
  for (const device of switches) {
    const role = device.role as SwitchRole | undefined
    if (!role || !SWITCH_ROLES.includes(role)) {
      skipped.push({
        hostname: device.name,
        reason: role ? `规划角色 ${role} 不是配置角色（等 role-map 填表后可用）` : '未填设备角色',
      })
      continue
    }
    // 厂商归一：Device.vendor 是自由字符串（英文 id 或中文名双写），配置生成只认 5 家。
    // 不在这里拦，非法 VendorId 要到 getSwitchGenerator 生成配置时才报错，整批一起失败——
    // 派生阶段就点名「仅台账」，让人先把厂商改成配置厂商或改回非配置角色。
    const vendor = toVendorId(device.vendor)
    if (!vendor) {
      skipped.push({
        hostname: device.name,
        reason: device.vendor
          ? `厂商 ${device.vendor} 不在交换机配置厂商范围内（${SUPPORTED_VENDOR_HINT}），仅作台账登记`
          : '未填厂商，且交换机配置需按厂商选模板，仅作台账登记',
      })
      continue
    }
    const slot = resolveSlot(structure, device, role)
    if ('reason' in slot) {
      skipped.push({ hostname: device.name, reason: slot.reason })
      continue
    }
    candidates.push({ device, role, plane: slot.plane!, aswKind: slot.aswKind, notes: slot.notes, vendor })
  }

  // ---------- 第二步：M-LAG 配对（只认名字里的组.序号） ----------
  const pairOf = new Map<string, string>() // hostname → peer hostname
  const pairInfo = new Map<string, { prefix: string; domainId: number }>()
  const peerLinkOf = new Map<string, string[]>() // hostname → 本机 peer-link 成员口
  const byPrefix = new Map<string, typeof candidates>()
  for (const c of candidates) {
    const key = pairKeyOf(c.device.name)
    if (!key) continue
    const list = byPrefix.get(key.prefix) ?? []
    list.push(c)
    byPrefix.set(key.prefix, list)
  }

  let domainId = options.mlagDomainStart ?? 1
  for (const [prefix, list] of byPrefix) {
    list.sort((a, b) => pairKeyOf(a.device.name)!.index - pairKeyOf(b.device.name)!.index)
    const indices = list.map((c) => pairKeyOf(c.device.name)!.index)
    if (indices.length % 2 !== 0) {
      for (const c of list) skipped.push({ hostname: c.device.name, reason: `组 ${prefix} 内 ${indices.length} 台，无法两两配对` })
      continue
    }
    const contiguous = indices.every((v, i) => v === i + 1)
    if (!contiguous) {
      for (const c of list) skipped.push({ hostname: c.device.name, reason: `组 ${prefix} 内序号不连续（${indices.join(',')}），不配对` })
      continue
    }
    for (let i = 0; i < list.length; i += 2) {
      const a = list[i]
      const b = list[i + 1]
      const sameShape =
        a.role === b.role && a.plane === b.plane && a.aswKind === b.aswKind && a.device.model === b.device.model
      if (!sameShape) {
        skipped.push({ hostname: a.device.name, reason: `与 ${b.device.name} 角色/平面/用途/型号不一致，不配对` })
        skipped.push({ hostname: b.device.name, reason: `与 ${a.device.name} 角色/平面/用途/型号不一致，不配对` })
        continue
      }
      const peerLinkPorts: Record<string, string[]> = { [a.device.name]: [], [b.device.name]: [] }
      for (const link of effectiveLinks(project)) {
        const fromA = localEndpoint(link, a.device.id)
        const fromB = localEndpoint(link, b.device.id)
        if (!fromA || !fromB) continue
        // 两端互为配对设备：这条链路就是 peer-link 物理成员
        if (fromA.peerId === b.device.id && fromB.peerId === a.device.id) {
          peerLinkPorts[a.device.name].push(fromA.port)
          peerLinkPorts[b.device.name].push(fromB.port)
        }
      }
      pairOf.set(a.device.name, b.device.name)
      pairOf.set(b.device.name, a.device.name)
      pairInfo.set(a.device.name, { prefix, domainId })
      pairInfo.set(b.device.name, { prefix, domainId })
      peerLinkOf.set(a.device.name, peerLinkPorts[a.device.name])
      peerLinkOf.set(b.device.name, peerLinkPorts[b.device.name])
      pairs.push({ prefix, domainId, members: [a.device.name, b.device.name], peerLinkPorts })
      domainId += 1
    }
  }

  // ---------- 第三步：逐台组装意图 ----------
  for (const { device, role, plane, aswKind, notes, vendor } of candidates) {
    const peerName = pairOf.get(device.name)
    const paired = peerName !== undefined
    const info = pairInfo.get(device.name)

    // ---- VLAN 集合：结构 × 角色 × 平面 × 用途，再按“谁终结这个网段”补地址 ----
    const vlans: VlanDef[] = vlansFor(structure, role, plane, aswKind).map((v) => ({ ...v }))
    for (const vlan of vlans) {
      const hits = segments.filter((s) => s.terminatedBy === device.name && s.vlan === vlan.id)
      if (hits.length > 1) {
        issues.push(issue('warn', `${device.name}：VLAN ${vlan.id} 有 ${hits.length} 条网段记录都由它终结，只取第一条`))
      }
      const seg = hits[0]
      if (!seg) continue
      if (seg.cidr) vlan.cidr = seg.cidr
      if (!seg.gateway) continue
      if (paired) {
        // M-LAG 对里网关是虚地址，本机 VLAN-IF 要各自的实地址——networks 里没有实地址，报缺
        vlan.vrrpVirtualIp = seg.gateway
        gaps.push({
          hostname: device.name,
          field: `vlans[${vlan.id}].ip`,
          reason: `VLAN ${vlan.id} 终结网关 ${seg.gateway} 是 VRRP 虚地址，本机 VLAN-IF 实地址需单独提供`,
        })
      } else {
        // 单机终结时网关就落在这台设备上，本机 VLAN-IF 地址即网关地址（不是推算，是定义）
        vlan.ip = seg.gateway
      }
    }

    // ---- 管理地址：地址落在哪个网段，就用那个网段的前缀与网关 ----
    const mgmtIp = device.mgmtIp ?? device.ips?.mgmt
    const mgmtSeg = mgmtIp ? segments.find((s) => s.cidr && inCidr(mgmtIp, s.cidr)) : undefined
    if (!mgmtIp) gaps.push({ hostname: device.name, field: 'mgmt.ip', reason: '台账未填管理地址' })
    if (mgmtIp && !mgmtSeg) {
      gaps.push({ hostname: device.name, field: 'mgmt.prefix', reason: `管理地址 ${mgmtIp} 不落在任何已录网段内，掩码与网关无法确定` })
    }

    // ---- M-LAG ----
    const peerDevice = peerName ? project.devices.find((d) => d.name === peerName) : undefined
    const peerMgmtIp = peerDevice ? peerDevice.mgmtIp ?? peerDevice.ips?.mgmt : undefined
    const isFirst = (pairKeyOf(device.name)?.index ?? 1) % 2 === 1
    const pairDefaults = pairedDefaults(isFirst, 'derive')
    const peerLinkTrunkId = options.peerLinkTrunkId ?? PRESET.peerLinkTrunkId
    const peerLinkPorts = peerLinkOf.get(device.name) ?? []
    const mlagInput = paired
      ? {
          enabled: true,
          domainId: info!.domainId,
          peerLinkTrunkId,
          peerLinkPorts,
          // 心跳复用管理地址：批量规划同款做法（无独立心跳池时），配置里会显式写出该地址
          keepAliveIp: mgmtIp,
          peerKeepAliveIp: peerMgmtIp,
          priority: pairDefaults.mlagPriority,
          systemNumber: pairDefaults.systemNumber,
          nodeId: pairDefaults.nodeId,
        }
      : { enabled: false }

    if (paired && peerLinkPorts.length === 0) {
      gaps.push({
        hostname: device.name,
        field: 'mlag.peerLinkPorts',
        reason: `与 ${peerName} 配成 M-LAG 对，但两台之间没有直接相连的链路，peer-link 成员口无法确定`,
      })
    }
    if (paired && !mgmtIp) {
      gaps.push({ hostname: device.name, field: 'mlag.keepAliveIp', reason: '心跳地址复用管理地址，管理地址未填' })
    }

    // ---- 端口：链路语义（REQ-109）分流；缺省按对端类型二分兜底，旧数据不丢行为 ----
    const bundles: PortBundle[] = []
    const l3Links: L3Link[] = []
    const bgpPeers: BgpPeer[] = []
    let trunkId = 1
    for (const link of effectiveLinks(project)) {
      const local = localEndpoint(link, device.id)
      if (!local) continue
      const peer = byId.get(local.peerId)
      if (!peer) continue
      if (pairOf.get(device.name) === peer.name) continue // 已计入 peer-link
      // peer-link 聚合口占 100，其余从 1 起递增，避开冲突
      if (trunkId === peerLinkTrunkId) trunkId += 1

      // 改名 linkRole：外层 role 是 SwitchRole（设备角色），此处是链路语义，同名易误读
      const linkRole = effectiveRole(link, peer)
      const isAEnd = link.a.device === device.id

      switch (linkRole) {
        case 'peer-link':
          // 已由 M-LAG 配对段处理，跳过
          break
        case 'l3-interconnect':
        case 'fw-transit': {
          // 三层互联 / 防火墙旁挂（旁挂=串接统一当三层口，RJ 2026-11-28 拍板）
          const localIp = isAEnd ? link.aIp : link.bIp
          const localPrefix = isAEnd ? link.aPrefix : link.bPrefix
          const peerIp = isAEnd ? link.bIp : link.aIp

          // 两端地址成对校验：缺任一端进 gaps，不猜、不编
          if (!localIp || !localPrefix) {
            gaps.push({
              hostname: device.name,
              field: `ports.l3Links[${local.port}]`,
              reason: `到 ${peer.name} 的三层互联链路（${role}），本端地址或掩码前缀未填（两端各写）`,
            })
          } else {
            l3Links.push({
              interface: local.port,
              ip: localIp,
              prefix: localPrefix,
              peerHostname: peer.name,
            })
          }

          // BGP 邻居地址 = 对端三层口地址
          if (peerIp) {
            const peerSwitchRole: SwitchRole | undefined =
              peer.type === 'switch' && SWITCH_ROLES.includes(peer.role as SwitchRole)
                ? peer.role as SwitchRole
                : undefined
            const peerAs = peerSwitchRole ? defaultBgpAs(peerSwitchRole, undefined) : undefined
            bgpPeers.push({
              address: peerIp,
              name: peer.name,
              as: peerAs,
              internal: false,
            })
          } else if (localIp) {
            gaps.push({
              hostname: device.name,
              field: `routing.bgp.peers[${peer.name}]`,
              reason: `到 ${peer.name} 的三层互联链路，对端地址未填，BGP 邻居地址无法确定`,
            })
          }

          // 同网段校验：两端 IP 必须在同一子网
          if (localIp && localPrefix !== undefined && peerIp) {
            if (!sameSubnet(localIp, peerIp, localPrefix)) {
              issues.push(issue('warn',
                `${device.name}：到 ${peer.name} 的三层互联口两端地址不在同一子网（${localIp}/${localPrefix} 与 ${peerIp}），请核对`,
              ))
            }
          }
          break
        }
        case 'server-access': {
          if (link.vlan === undefined) {
            gaps.push({
              hostname: device.name,
              field: `ports.bundles[${trunkId}].pvid`,
              reason: `到 ${peer.name} 的服务器接入链路（role=server-access），未标注 access VLAN，无法确定 pvid`,
            })
          }
          bundles.push({
            trunkId: trunkId++,
            memberPorts: [local.port],
            mode: 'access',
            pvid: link.vlan,
            description: `To-${peer.name}-${local.peerPort}`,
          })
          break
        }
        case 'trunk-uplink':
        default: {
          bundles.push({
            trunkId: trunkId++,
            memberPorts: [local.port],
            mode: 'trunk',
            description: `To-${peer.name}-${local.peerPort}`,
          })
          break
        }
      }
    }

    // ---- 端口与型号面板核对 ----
    // 台账里的端口名常是简写（GE1/0/49），而型号面板登记的是完整写法（100GE1/0/1）。
    // 不在这里拦，错误要等到生成配置时才出现，且整批一起失败——派生物先给出可读告警。
    // vendor 已在第一步用 toVendorId 归一，这里不再强转自由字符串，也不会默认成 huawei。
    const panel = resolvePanel(vendor, device.model || undefined)
    if (panel.ok) {
      const panelSummary = panel.panel.groups.map((g) => `${g.count}×${g.speed}`).join(' + ')
      for (const port of [...peerLinkPorts, ...bundles.flatMap((b) => b.memberPorts)]) {
        if (!panel.panel.ports.includes(port)) {
          issues.push(
            issue('warn', `${device.name}：端口 ${port} 不在 ${device.model} 的面板上（${panelSummary}），生成配置时会被拦截`),
          )
        }
      }
    }

    // ---- 路由：成对才跑 OSPF（M-LAG 横连 + loopback + iBGP 是既有路由模型），AS 取基线 ----
    const as = options.bgpAs?.[role] ?? defaultBgpAs(role, plane)
    if (as === undefined) {
      gaps.push({ hostname: device.name, field: 'routing.bgp.as', reason: `${role} 无最佳实践 AS 基线，需按规划给` })
    }
    if (paired && options.interlinkVlan === undefined) {
      gaps.push({
        hostname: device.name,
        field: 'routing.ospf.interlinkVlan',
        reason: '成对设备跑 OSPF 需要互联 VLAN（参考 4063 / 4094），未指定',
      })
    }
    const interlinkIp = options.interlinkIps?.[device.name]
    if (paired && !interlinkIp) {
      gaps.push({
        hostname: device.name,
        field: 'routing.ospf.interlinkIp',
        reason: 'OSPF 互联地址需按规划成对给出；未提供时 OSPF 段不启用（意图校验要求启用必须带地址）',
      })
    }

    // ---- loopback：台账里没有这个字段，一律报缺 ----
    gaps.push({ hostname: device.name, field: 'loopback.ip', reason: '台账无 loopback 地址字段，需按规划单独给出' })

    const intent = createDefaultIntent({
      hostname: device.name,
      vendor,
      role,
      model: device.model || undefined,
      structure,
      plane,
      aswKind,
      mgmt: {
        ip: mgmtIp,
        prefix: mgmtSeg?.cidr ? parseIpCidr(mgmtSeg.cidr)?.prefix : undefined,
        gateway: mgmtSeg?.gateway,
      },
      vlans,
      mlag: mlagInput,
      ports: bundles.length > 0 || l3Links.length > 0 ? { bundles, l3Links } : undefined,
      routing: {
        ospf:
          paired && interlinkIp
            ? {
                enabled: true,
                interlinkVlan: options.interlinkVlan,
                interlinkIp,
                interlinkPrefix: options.interlinkPrefix ?? 31,
              }
            : { enabled: false },
        bgp: {
          // 有 BGP 邻居（三层互联/防火墙旁挂）时即使 AS 基线缺也置 enabled，
          // 让缺项收集报 routing.bgp.as，而不是整段 BGP 静默消失
          enabled: as !== undefined || bgpPeers.length > 0,
          as,
          ...(bgpPeers.length > 0 ? { peers: bgpPeers } : {}),
        },
      },
    })
    intents.push(intent)
    for (const note of notes) derivedNotes.push({ hostname: device.name, note })
  }

  // ---------- 第四步：跨设备一致性（重复地址会让两份配置互相覆盖） ----------
  const seenIp = new Map<string, string>()
  for (const intent of intents) {
    const addrs = [
      intent.mgmt?.ip,
      intent.loopback?.ip,
      ...(intent.vlans ?? []).flatMap((v) => [v.ip, v.vrrpVirtualIp]),
    ].filter((x): x is string => Boolean(x))
    for (const ip of new Set(addrs)) {
      const previous = seenIp.get(ip)
      if (previous && previous !== intent.hostname) {
        issues.push(issue('error', `地址 ${ip} 同时出现在 ${previous} 与 ${intent.hostname}`))
      } else {
        seenIp.set(ip, intent.hostname)
      }
    }
  }

  if (intents.length === 0 && skipped.length === 0) {
    issues.push(issue('error', '没有任何交换机可派生'))
  }
  return { structure, intents, issues, gaps, pairs, skipped, notes: derivedNotes }
}

/** 派生缺项按设备归并，CLI 与 Web 都用这一份口径 */
export function groupGaps(gaps: DeriveGap[]): Array<{ hostname: string; fields: DeriveGap[] }> {
  const map = new Map<string, DeriveGap[]>()
  for (const gap of gaps) {
    const list = map.get(gap.hostname) ?? []
    list.push(gap)
    map.set(gap.hostname, list)
  }
  return [...map].map(([hostname, fields]) => ({ hostname, fields }))
}

/**
 * 派生报告。存在的理由：派生会把“结构性内容”自动填满，人容易误以为整份意图都齐了。
 * 报告把跳过项、缺项、推导说明单列出来，让“哪些是算出来的、哪些还得填”一眼可见。
 */
export function renderDeriveReport(result: DeriveResult, projectName = ''): string {
  const lines: string[] = []
  lines.push('# 交换机意图派生报告', '')
  if (projectName) lines.push(`- 项目：${projectName}`)
  lines.push(`- 网络结构：${result.structure ? STRUCTURE_LABEL[result.structure] : '未声明（无法派生）'}`)
  lines.push(`- 派生意图：${result.intents.length} 台`)
  lines.push(`- M-LAG 配对：${result.pairs.length} 对`)
  lines.push(`- 跳过：${result.skipped.length} 台`)
  lines.push(`- 待补字段：${result.gaps.length} 项`, '')

  if (result.skipped.length > 0) {
    lines.push('## 未参与派生的交换机', '', '| 设备 | 原因 |', '|------|------|')
    for (const s of result.skipped) lines.push(`| ${s.hostname} | ${s.reason} |`)
    lines.push('')
  }

  if (result.pairs.length > 0) {
    lines.push('## M-LAG 配对', '', '| 组 | 域号 | 成员 | peer-link 端口 |', '|----|------|------|----------------|')
    for (const p of result.pairs) {
      const ports = p.members
        .map((m) => `${m}: ${p.peerLinkPorts[m]?.length ? p.peerLinkPorts[m].join('、') : '未找到'}`)
        .join('<br/>')
      lines.push(`| ${p.prefix} | ${p.domainId} | ${p.members.join(' / ')} | ${ports} |`)
    }
    lines.push('')
  }

  const grouped = groupGaps(result.gaps)
  if (grouped.length > 0) {
    lines.push('## 需人工补的字段', '', '> 派生只搬运已录入的事实与唯一解；地址类字段没有默认值，一律列在这里。', '')
    lines.push('| 设备 | 字段 | 原因 |', '|------|------|------|')
    for (const g of grouped) {
      for (const f of g.fields) lines.push(`| ${g.hostname} | \`${f.field}\` | ${f.reason} |`)
    }
    lines.push('')
  }

  if (result.notes.length > 0) {
    lines.push('## 推导说明', '', '> 这些值不是录入的，是按结构唯一槽位推出来的，请复核。', '')
    for (const n of result.notes) lines.push(`- \`${n.hostname}\`：${n.note}`)
    lines.push('')
  }

  const errors = result.issues.filter((i) => i.level === 'error')
  const warns = result.issues.filter((i) => i.level === 'warn')
  if (errors.length > 0 || warns.length > 0) {
    lines.push('## 校验', '')
    for (const e of errors) lines.push(`- **错误**：${e.message}`)
    for (const w of warns) lines.push(`- 警告：${w.message}`)
    lines.push('')
  }

  lines.push('## 下一步', '')
  lines.push('派生产物里 VLAN 集合、端口归属、M-LAG 配对已确定；地址与口令仍需按本项目规划补齐。')
  lines.push('补完后用 `rdesign switch <意图.yaml>` 生成配置，缺项会逐条点名。')
  return lines.join('\n') + '\n'
}
