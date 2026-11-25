// 交换机配置域 —— Y云 基础网络最佳实践的数据化
//
// 数据来源（逐条可核对，不臆造）：
//  · Y云 5.3 三网融合基础网络最佳实践 01.docx —— 设备缩写表、VLAN 信息表（含“仅某角色配置某 VLAN”）
//  · Y云 5.3 三网分离基础网络最佳实践 01.PDF —— 各平面独立 PSW/ASW 的定义
//  · Y云 5.3 两网分离基础网络最佳实践 01.PDF —— 管理网含存储、业务内网独立
//  · 客户甲 IP 规划表 v5 —— 真实设备清单（角色/机柜/U/MGT/loopback/AS/mlag domain）
//
// 本文件只描述“结构与归属”：哪个角色在哪种结构下终结哪些 VLAN。
// 地址一律不在这里给值——取值来自本项目 IP 规划，缺失即 <待补充>。

import type {
  AswKind,
  NetPlane,
  NetworkStructure,
  SwitchRole,
  VlanDef,
  VlanPlane,
} from './types'

/** 一条“VLAN 终结归属”规则 */
export interface VlanTermination {
  structure: NetworkStructure
  role: SwitchRole
  plane: NetPlane
  /** 仅 ASW 需要；缺省表示不区分 */
  aswKind?: AswKind
  /** 仅在“ASW 与 ISW 复用”时才成立（当前只有 VLAN 92 用到） */
  collapsedOnly?: boolean
}

export interface VlanSpec {
  id: number
  /** 参照最佳实践的中文/英文简名，仅作 description，不作为业务判断 */
  name: string
  plane: VlanPlane
  /** 最佳实践原文要点 */
  desc: string
  /** 地址规划建议原文要点（不含任何具体地址） */
  addrHint: string
  /** vlanif 需配置 DHCP relay */
  dhcpRelay?: boolean
  terminates: VlanTermination[]
}

const ALL_STRUCTURES: NetworkStructure[] = ['triple-fused', 'dual-separated', 'triple-separated']

/** ASW 在三种结构下的所在平面：融合/两网分离都挂在管理网设备上，三网分离的存储组独立成面 */
function aswRules(kind: AswKind): VlanTermination[] {
  return [
    { structure: 'triple-fused', role: 'ASW', plane: 'mgmt', aswKind: kind },
    { structure: 'dual-separated', role: 'ASW', plane: 'mgmt', aswKind: kind },
    {
      structure: 'triple-separated',
      role: 'ASW',
      plane: kind === 'compute' ? 'mgmt' : 'storage',
      aswKind: kind,
    },
  ]
}

/** 业务内网 ASW：融合结构下由融合 ASW 承担，分离结构下独立 */
function bizInnerAswRules(): VlanTermination[] {
  return [
    { structure: 'triple-fused', role: 'ASW', plane: 'mgmt', aswKind: 'compute' },
    { structure: 'dual-separated', role: 'ASW', plane: 'biz-inner' },
    { structure: 'triple-separated', role: 'ASW', plane: 'biz-inner' },
  ]
}

function iswRules(): VlanTermination[] {
  return ALL_STRUCTURES.map((structure) => ({ structure, role: 'ISW' as SwitchRole, plane: 'biz-outer' as NetPlane }))
}

/**
 * ISW 侧只有当 ASW 与 ISW 复用（同机双角色）时才终结 VLAN 92。
 * 依据：Y云 最佳实践原文是“仅业务内网 ASW 和业务外网出口 ISW 配置 vlan92”，
 * 但实际规划里 ISW 与 ASW 是两台独立设备，ISW 只终结 99/100/909（联试环境甲与联试环境乙一致）；
 * 因此默认不配，仅在同机复用时按规则补上。
 */
function iswCollapsedRules(): VlanTermination[] {
  return ALL_STRUCTURES.map((structure) => ({
    structure,
    role: 'ISW' as SwitchRole,
    plane: 'biz-outer' as NetPlane,
    collapsedOnly: true,
  }))
}

function ogsRules(): VlanTermination[] {
  return ALL_STRUCTURES.map((structure) => ({ structure, role: 'OGSW' as SwitchRole, plane: 'oob' as NetPlane }))
}

/**
 * VLAN 目录。id/语义取自最佳实践 VLAN 信息表；
 * `terminates` 取自原文括号内的“仅 XX 配置 vlanNN”。
 */
export const VLAN_CATALOG: VlanSpec[] = [
  {
    id: 8,
    name: 'OOB-Mgmt',
    plane: 'oob',
    desc: '交换机带外管理网（网络设备管理口）',
    addrHint: '建议由用户提供，全局唯一',
    terminates: ogsRules(),
  },
  {
    id: 10,
    name: 'Server-BMC',
    plane: 'oob',
    desc: '服务器带外管理（IPMI/BMC）',
    addrHint: '建议由用户提供，全局唯一',
    terminates: ogsRules(),
  },
  {
    id: 89,
    name: 'Cloud-Pxe',
    plane: 'pxe',
    desc: 'PXE 装机；vlanif 的 VRRP 虚地址为该网网关，并使能 DHCP relay',
    addrHint: '每组 ASW 建议 /26',
    dhcpRelay: true,
    terminates: aswRules('compute'),
  },
  {
    id: 91,
    name: 'Cloud-Api',
    plane: 'api',
    desc: '云平台带内管理；网关为 vlanif 的 VRRP 虚地址',
    addrHint: '每组 ASW 建议 /26，需用户提供',
    terminates: aswRules('compute'),
  },
  {
    id: 92,
    name: 'Cloud-Ovn',
    plane: 'ovn',
    desc: '业务内网（overlay/Geneve 隧道流量）',
    addrHint: '每组 ASW 建议 /26',
    // 原文“仅业务内网 ASW 和业务外网出口 ISW 配置 vlan92”，但两份规划里 ISW 都没有 92：
    // 实际部署中 ISW 与 ASW 是两台独立设备，默认只有业务内网 ASW 终结 92；
    // 仅当 ASW 与 ISW 复用（intent.collapsed: true）时才在 ISW 侧配。
    terminates: [...bizInnerAswRules(), ...iswCollapsedRules()],
  },
  {
    id: 99,
    name: 'Cloud-ShareNet',
    plane: 'biz-outer',
    desc: 'share-net：XGW 业务外网，与业务外网边界交换机互联',
    addrHint: '业务外网出口 ISW 建议 /28',
    terminates: iswRules(),
  },
  {
    id: 100,
    name: 'Cloud-ExternalNet',
    plane: 'biz-outer',
    desc: '业务外网：租户访问云外（南北向）与云内公共服务（东西向）；多出口场景 100-200 每出口一个 VLAN',
    addrHint: '业务外网出口 ISW 建议 /28',
    terminates: iswRules(),
  },
  {
    id: 103,
    name: 'Pxe-Control',
    plane: 'oob',
    desc: 'master 节点经带外网络向集群内服务器下发 PXE 装机指令',
    addrHint: '带外管理网内规划',
    terminates: ogsRules(),
  },
  {
    id: 891,
    name: 'OSS-Mgmt',
    plane: 'storage',
    desc: '对象存储管理网',
    addrHint: '每组 ASW 建议 /26，需用户提供',
    terminates: aswRules('stor-mgmt'),
  },
  {
    id: 892,
    name: 'Block-Mgmt',
    plane: 'storage',
    desc: '块存储管理网',
    addrHint: '每组 ASW 建议 /26，需用户提供',
    terminates: aswRules('stor-mgmt'),
  },
  {
    id: 893,
    name: 'File-Mgmt',
    plane: 'storage',
    desc: '文件存储管理网',
    addrHint: '每组 ASW 建议 /26，需用户提供',
    terminates: aswRules('stor-mgmt'),
  },
  {
    id: 894,
    name: 'IPSAN-Mgmt',
    plane: 'storage',
    desc: 'IPSAN 存储管理网',
    addrHint: '每组 ASW 建议 /26，需用户提供',
    terminates: aswRules('stor-mgmt'),
  },
  {
    id: 901,
    name: 'OSS-Service',
    plane: 'storage',
    desc: '对象存储业务网（对象存储与 CSG 存储网卡通信）',
    addrHint: '每组 ASW 建议 /26',
    terminates: aswRules('stor-service'),
  },
  {
    id: 902,
    name: 'OSS-Cluster',
    plane: 'storage-cluster',
    desc: '对象存储集群内部通信',
    addrHint: '每组 ASW 建议 /26',
    terminates: aswRules('stor-mgmt'),
  },
  {
    id: 903,
    name: 'Block-Service',
    plane: 'storage',
    desc: '块存储业务网（块存储与管理节点/计算节点存储网卡通信）',
    addrHint: '每组 ASW 建议 /26',
    terminates: aswRules('stor-service'),
  },
  {
    id: 904,
    name: 'Block-Cluster',
    plane: 'storage-cluster',
    desc: '块存储集群内部通信',
    addrHint: '每组 ASW 建议 /26',
    terminates: aswRules('stor-mgmt'),
  },
  {
    id: 905,
    name: 'File-Service',
    plane: 'storage',
    desc: '文件存储业务网（与云租户虚机通信）',
    addrHint: '每组 ASW 建议 /26，需用户提供',
    terminates: iswRules(),
  },
  {
    id: 906,
    name: 'File-Cluster',
    plane: 'storage-cluster',
    desc: '文件存储集群内部通信',
    addrHint: '每组 ASW 建议 /26',
    terminates: aswRules('stor-mgmt'),
  },
  {
    id: 908,
    name: 'Backup-Service',
    plane: 'storage',
    desc: '备份节点内部服务（租户文件备份、容器备份）',
    addrHint: '每组 ASW 建议 /26',
    // 最佳实践 VLAN 信息表只给了用途，未指明由哪个角色终结 vlanif；不猜，留空
    terminates: [],
  },
  {
    id: 909,
    name: 'CSG-Gateway',
    plane: 'biz-outer',
    desc: '对象存储网关（CSG）业务外网 IP：对象存储网关对云外/租户的业务出口，由业务外网出口 ISW 终结',
    addrHint: '业务外网出口 ISW 建议 /28，需用户提供',
    terminates: iswRules(),
  },
  {
    id: 910,
    name: 'IPSAN-Service',
    plane: 'storage',
    desc: 'IPSAN 业务网',
    addrHint: '每组 ASW 建议 /26',
    terminates: aswRules('stor-service'),
  },
  {
    id: 951,
    name: 'Cloud-Storage',
    plane: 'storage',
    desc: 'Y云 本地存储网（云平台集群存储，vlan ID 统一为 951）',
    addrHint: '每组 ASW 建议 /26',
    terminates: [
      { structure: 'triple-fused', role: 'ASW', plane: 'mgmt', aswKind: 'compute' },
      { structure: 'dual-separated', role: 'ASW', plane: 'mgmt', aswKind: 'compute' },
      { structure: 'triple-separated', role: 'ASW', plane: 'storage', aswKind: 'compute' },
    ],
  },
]

/**
 * 项目级参数清单：最佳实践基线由 presets 统一预填，显式项目值优先。
 *  · OSPF 互联 VLAN —— 基线 4094；真实项目取值可显式覆盖
 *  · BGP AS 号 —— 按角色/平面预填；真实项目取值可显式覆盖
 *  · M-LAG domain —— 基线 1，批量规划逐对递增；项目显式值优先
 *  · OSPF 互联地址 —— 不能从结构推导，必须由地址池或意图提供
 */
export const PROJECT_LEVEL_PARAMS = [
  { field: 'routing.ospf.interlinkVlan', hint: 'OSPF 互联 VLAN（基线 4094，真实项目取值可显式覆盖）' },
  { field: 'routing.bgp.as', hint: '本机 BGP AS 号（按角色与平面预填，真实项目取值可显式覆盖）' },
  { field: 'mlag.domainId', hint: 'M-LAG 域号（参考：PSW 1 / ISW 2 / ASW 3..9）' },
  { field: 'routing.ospf.interlinkIp', hint: 'OSPF 互联地址（参考：169.254.255.254/31，成对规划）' },
] as const

/** 某结构下存在的“角色 + 平面”组合 */
export interface RoleSlot {
  role: SwitchRole
  plane: NetPlane
  aswKind?: AswKind
  /** 该组合在最佳实践里的定位说明 */
  note: string
}

export const STRUCTURE_SLOTS: Record<NetworkStructure, RoleSlot[]> = {
  'triple-fused': [
    { role: 'PSW', plane: 'mgmt', note: '融合网汇聚（Spine），部署 M-LAG，为管理墙提供二层网络' },
    { role: 'ASW', plane: 'mgmt', aswKind: 'compute', note: '融合网接入（Leaf），接计算/管理/存储网卡' },
    { role: 'ASW', plane: 'mgmt', aswKind: 'stor-mgmt', note: '块存储业务接入组' },
    { role: 'ASW', plane: 'mgmt', aswKind: 'stor-service', note: '块存储内部接入组' },
    { role: 'ISW', plane: 'biz-outer', note: '业务外网出口，接 XGW/对象存储网关/文件存储业务；不与 ASW 复用时不含 VLAN 92' },
    { role: 'OGSW', plane: 'oob', note: '带外管理核心' },
    { role: 'OSW', plane: 'oob', note: '带外汇聚：OSW-N 接网络设备管理口，OSW-S 汇聚 OASW' },
    { role: 'OASW', plane: 'oob', note: '服务器 IPMI 带外接入' },
  ],
  'dual-separated': [
    { role: 'PSW', plane: 'mgmt', note: '管理网（含存储）汇聚' },
    { role: 'ASW', plane: 'mgmt', aswKind: 'compute', note: '管理网接入，允许 89/91/951' },
    { role: 'ASW', plane: 'mgmt', aswKind: 'stor-mgmt', note: '存储集群接入组（管理网内）' },
    { role: 'ASW', plane: 'mgmt', aswKind: 'stor-service', note: '存储业务接入组（管理网内）' },
    { role: 'PSW', plane: 'biz-inner', note: '业务内网汇聚，两台之间不互联' },
    { role: 'ASW', plane: 'biz-inner', note: '业务内网接入，仅允许 92' },
    { role: 'ISW', plane: 'biz-outer', note: '业务外网出口；不与 ASW 复用时不含 VLAN 92' },
    { role: 'OGSW', plane: 'oob', note: '带外管理核心' },
    { role: 'OSW', plane: 'oob', note: '带外汇聚' },
    { role: 'OASW', plane: 'oob', note: '服务器 IPMI 带外接入' },
  ],
  'triple-separated': [
    { role: 'PSW', plane: 'mgmt', note: '管理网汇聚' },
    { role: 'ASW', plane: 'mgmt', aswKind: 'compute', note: '管理网接入，仅允许 89/91' },
    { role: 'PSW', plane: 'biz-inner', note: '业务内网汇聚' },
    { role: 'ASW', plane: 'biz-inner', note: '业务内网接入，仅允许 92' },
    { role: 'PSW', plane: 'storage', note: '存储网汇聚，与业务内网 PSW 独立' },
    { role: 'ASW', plane: 'storage', aswKind: 'compute', note: '本地存储网接入（951）' },
    { role: 'ASW', plane: 'storage', aswKind: 'stor-mgmt', note: '存储集群接入组' },
    { role: 'ASW', plane: 'storage', aswKind: 'stor-service', note: '存储业务接入组' },
    { role: 'ISW', plane: 'biz-outer', note: '业务外网出口；不与 ASW 复用时不含 VLAN 92' },
    { role: 'OGSW', plane: 'oob', note: '带外管理核心' },
    { role: 'OSW', plane: 'oob', note: '带外汇聚' },
    { role: 'OASW', plane: 'oob', note: '服务器 IPMI 带外接入' },
  ],
}

/** 该结构下是否存在“角色 + 平面 + 用途”组合 */
export function isSlotValid(
  structure: NetworkStructure,
  role: SwitchRole,
  plane: NetPlane,
  aswKind?: AswKind,
): boolean {
  return STRUCTURE_SLOTS[structure].some(
    (s) => s.role === role && s.plane === plane && (role !== 'ASW' || (s.aswKind ?? 'compute') === (aswKind ?? 'compute')),
  )
}

/**
 * 该设备应终结的 VLAN 清单（只含目录内、且规则命中的）。
 * 未命中任何规则时返回空数组——不回落成“全套 VLAN”，避免分离结构下把存储 VLAN 配到管理网 ASW。
 * `opts.collapsed` 表示 ASW 与 ISW 复用于同一台设备，只有此时 ISW 侧才多出 VLAN 92。
 */
export function vlansFor(
  structure: NetworkStructure,
  role: SwitchRole,
  plane?: NetPlane,
  aswKind?: AswKind,
  opts?: { collapsed?: boolean },
): VlanDef[] {
  return VLAN_CATALOG.filter((spec) =>
    spec.terminates.some(
      (t) =>
        t.structure === structure &&
        t.role === role &&
        (plane === undefined || t.plane === plane) &&
        (role !== 'ASW' || (t.aswKind ?? 'compute') === (aswKind ?? 'compute')) &&
        (t.collapsedOnly !== true || opts?.collapsed === true),
    ),
  )
    .sort((a, b) => a.id - b.id)
    .map((spec) => ({ id: spec.id, name: spec.name, plane: spec.plane }))
}

/** 按 VLAN id 查目录条目（用于校验意图里手写的 VLAN 是否属于该设备） */
export function vlanSpec(id: number): VlanSpec | undefined {
  return VLAN_CATALOG.find((v) => v.id === id)
}

/**
 * 角色在给定结构下默认所属的平面。
 *
 * 只用于两件事：校验「结构 + 角色 + 平面 + 用途」组合是否成立、以及角色复用时给额外角色
 * 定位它自己的平面。**不写回意图**——写回等于替规划方决定了没填的参数。
 */
export function defaultPlaneOfRole(structure: NetworkStructure, role: SwitchRole): NetPlane {
  if (role === 'ISW' || role === 'CSW') return 'biz-outer'
  if (role === 'OGSW' || role === 'OSW' || role === 'OASW') return 'oob'
  // 三网分离下 PSW/ASW 会按平面拆成多组，未显式指定时归管理平面这一组；其余角色同样归管理平面
  if (structure === 'triple-separated' && (role === 'PSW' || role === 'ASW')) return 'mgmt'
  return 'mgmt'
}

/**
 * 角色复用时的 VLAN 并集：单角色与多角色走同一套归属规则，取并集后按 VLAN ID 排序。
 *
 * 为什么额外角色要用各自的默认平面，而不是沿用主角色的平面：VLAN 归属规则的键里含平面，
 * ISW 的规则挂在 `biz-outer` 上。一台 ASW（`mgmt`）复用了 ISW 角色时，若仍拿 `mgmt` 去查 ISW 的规则，
 * 命中为空——并集看起来生效了，实际一个 VLAN 都没并进来。
 *
 * 为什么要有这一层而不是让调用方各写一遍循环：归属规则一旦有两处实现，迟早一边改了另一边没改，
 * 表现是“生成器按并集出 VLAN、缺项清单按单角色判断”，两边都自洽但结论互相矛盾。
 */
export function vlansForRoles(
  structure: NetworkStructure,
  role: SwitchRole,
  plane: NetPlane | undefined,
  aswKind: AswKind | undefined,
  opts?: { collapsed?: boolean; roles?: SwitchRole[] },
): VlanDef[] {
  const roles = [role, ...(opts?.roles ?? [])]
  const seen = new Set<number>()
  const out: VlanDef[] = []
  for (const r of roles) {
    const planeOfThisRole = r === role ? plane : defaultPlaneOfRole(structure, r)
    for (const vlan of vlansFor(structure, r, planeOfThisRole, aswKind, { collapsed: opts?.collapsed })) {
      if (seen.has(vlan.id)) continue
      seen.add(vlan.id)
      out.push(vlan)
    }
  }
  return out.sort((a, b) => a.id - b.id)
}

/**
 * 校验意图中的 VLAN 清单是否属于该设备。
 * 返回“不该出现”的 VLAN，供 CLI 以警告形式提示；不自动删除（删了会掩盖规划错误）。
 */
export function unexpectedVlans(
  structure: NetworkStructure,
  role: SwitchRole,
  plane: NetPlane | undefined,
  aswKind: AswKind | undefined,
  vlans: VlanDef[],
  opts?: { collapsed?: boolean; roles?: SwitchRole[] },
): VlanDef[] {
  const allowed = new Set(vlansForRoles(structure, role, plane, aswKind, opts).map((v) => v.id))
  return vlans.filter((v) => vlanSpec(v.id) !== undefined && !allowed.has(v.id))
}

/**
 * 生成结果里关于“本设备为什么是这些 VLAN”的说明行。
 * 目的：让人一眼看出是“结构推导”还是“规划没给”，而不是对着一份看不出出处的 VLAN 列表猜。
 */
export function vlanScopeHint(
  structure: NetworkStructure,
  role: SwitchRole,
  plane: NetPlane | undefined,
  aswKind: AswKind | undefined,
  providedVlans: VlanDef[],
  opts?: { collapsed?: boolean; roles?: SwitchRole[] },
): string[] {
  const expected = vlansForRoles(structure, role, plane, aswKind, opts)
  const lines: string[] = []
  if (expected.length === 0) {
    lines.push('按最佳实践归属规则，该角色在此结构下不终结业务 VLAN（如 PSW 只做二层透传）')
    return lines
  }
  lines.push(`按最佳实践归属规则，该设备应终结 VLAN：${expected.map((v) => v.id).join(' / ')}`)
  if (role === 'ISW' && !opts?.collapsed) {
    lines.push('ASW 与 ISW 未复用（collapsed: false），ISW 不终结 VLAN 92')
  }
  if (providedVlans.length === 0) {
    lines.push('意图未给出 VLAN 清单，未生成 vlan 配置')
    return lines
  }
  const extra = unexpectedVlans(structure, role, plane, aswKind, providedVlans, opts)
  if (extra.length > 0) {
    lines.push(
      `注意：清单含本角色不应终结的 VLAN ${extra.map((v) => v.id).join(' / ')}，请核对网络结构或改角色/平面`,
    )
  }
  return lines
}
