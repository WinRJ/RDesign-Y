// 交换机配置域的“默认参数与缺项收集”
//
// 原则（与项目红线一致）：
//  · 结构性参数（VRF 名、RD/RT、STP 模式、用户角色、VLAN 语义）可给参考模板默认值，并注明来源；
//  · 敏感性参数（口令、密钥、管理地址、掩码、NTP 服务器）一律不给默认值，缺则 <待补充>；
//  · BGP AS、OSPF VLAN、M-LAG 域号等最佳实践基线只补缺失值，显式项目值永远优先。

import type {
  LocalUser,
  MgmtConfig,
  MissingItem,
  SwitchIntent,
  SshConfig,
  SnmpConfig,
  VlanDef,
} from './types'
import { SNMP_TEMPLATE_MISSING, routingEnabled } from './types'
import { placeholderOf } from './placeholder'
import { vlansForRoles } from './best-practice'
import {
  isValidMlagDomainId, isValidMlagNodeId, isValidMlagPriority, isValidTrunkId,
  isValidMacAgingSeconds, isValidVtyRange, isValidOspfProcessId, isValidBgpAs,
  isValidVrrpVrid, isValidVrrpPriority,
} from '../limits'

/** 未提供参数的统一占位符；全文可 grep，刷入前必须清零 */
export const TODO = '<待补充>'

/** 参考模板中的结构性默认值（来自 sw_cloud 五厂商模板，非项目规划） */
export const PRESET = {
  mgmtVrf: 'MGMT',
  rd: '1:1',
  rt: '1:1',
  stpMode: 'rstp' as const,
  macAgingSeconds: 1800,
  timezone: 'BeiJing',
  timezoneOffset: '08:00:00',
  snmpUser: 'netadmin',
  snmpGroup: 'snmpv3_group',
  snmpReadView: 'ISO',
  snmpAuthProtocol: 'sha' as const,
  snmpPrivProtocol: 'des56' as const,
  vtyStart: 0,
  vtyEnd: 4,
  peerLinkTrunkId: 100,
}

/**
 * 结构默认 VLAN 清单。
 * 来源：Y云 基础网络最佳实践 VLAN 信息表 + 原文“仅某角色配置 vlanNN”的归属规则，
 * 按 (网络结构, 角色, 平面, ASW 用途) 推导。不再存在一份“万能 VLAN 清单”——
 * 三网分离下把 951 配到管理网 ASW 就是规划错误。
 */
export function defaultVlansFor(
  intent: Pick<SwitchIntent, 'structure' | 'role' | 'roles' | 'plane' | 'aswKind' | 'collapsed'>,
): VlanDef[] {
  // 角色复用取并集：一台设备既做 ASW 又做存储网关时，两边该终结的 VLAN 都要有，
  // 取主角色一份会把复用角色那半边的 VLAN 静默漏掉。实现只有 vlansForRoles 一处。
  return vlansForRoles(intent.structure, intent.role, intent.plane, intent.aswKind, {
    collapsed: intent.collapsed,
    roles: intent.roles,
  })
}

/** 参考模板的三权分立账号（管理员/操作员/审计员）；口令绝不预置 */
export const REFERENCE_USERS: LocalUser[] = [
  { name: 'netadmin', role: 'admin', privilege: 3 },
  { name: 'operator', role: 'operator', privilege: 2 },
  { name: 'auditadmin', role: 'audit', privilege: 1 },
]

/**
 * M-LAG 三层转发增强的型号分档（来源：华为 CE 系列模板的型号列表，逐字抄录）。
 * 两组语义相同（都是“使能”），只是命令写法不同，不能凭型号猜——只做查表。
 */
export const MLAG_L3_ENHANCED_MODE_B_MODELS = [
  'CE6820H',
  'CE6820H-K',
  'CE6863H',
  'CE6863H-K',
  'CE6881H',
  'CE6881H-K',
  'CE6820S',
]

export const MLAG_L3_ENHANCED_MODE_A_MODELS = [
  'CE6866',
  'CE6860-SAN',
  'CE6860-HAM',
  'CE6866K',
  'CE8851-32CQ8DQ-P',
  'CE8850-SAN',
  'CE8850-HAM',
  'CE8851K',
  'CE8855',
  'CE8851-32CQ4BQ',
  'CE6855-48XS8CQ',
  'CE6885',
  'CE6885-T',
  'CE6885-LL',
  'CE6885-SAN',
  'CE6863E-48S8CQ',
]

/** undo-disable = 模板对 A 组型号的写法；enable = 模板对 B 组型号的写法 */
export type MlagL3EnhancedMode = 'undo-disable' | 'enable'

/** 按型号查表；型号未收录时返回 undefined（调用方输出待补充，不猜） */
export function mlagL3EnhancedMode(model?: string): MlagL3EnhancedMode | undefined {
  if (!model) return undefined
  const m = model.trim().toUpperCase()
  if (MLAG_L3_ENHANCED_MODE_A_MODELS.some((x) => x.toUpperCase() === m)) return 'undo-disable'
  if (MLAG_L3_ENHANCED_MODE_B_MODELS.some((x) => x.toUpperCase() === m)) return 'enable'
  return undefined
}

/** M-LAG 路由收敛增强仅 B 组型号支持 */
export function supportsMlagRouteConvergence(model?: string): boolean {
  if (!model) return false
  const m = model.trim().toUpperCase()
  return MLAG_L3_ENHANCED_MODE_B_MODELS.some((x) => x.toUpperCase() === m)
}

/** 角色 → 参考权限级别（华为 level 语义，其余厂商映射到各自模型） */
export function privilegeOfRole(role: LocalUser['role']): number {
  return role === 'admin' ? 3 : role === 'operator' ? 2 : 1
}

/** createDefaultIntent 的入参：只强制四要素，其余可缺省 */
export interface SwitchIntentInput
  extends Partial<Omit<SwitchIntent, 'hostname' | 'vendor' | 'role' | 'structure'>> {
  hostname: string
  vendor: SwitchIntent['vendor']
  role: SwitchIntent['role']
  structure: SwitchIntent['structure']
}

/**
 * 构造一份“结构完整、取值留白”的意图。
 * 会把参考模板的 VRF/RD/RT、三用户、VLAN 语义、SNMP 用户组填上，
 * 但所有口令、管理地址、掩码、NTP 服务器保持 undefined —— 交给生成器输出 <待补充>。
 */
export function createDefaultIntent(input: SwitchIntentInput): SwitchIntent {
  const mgmt: MgmtConfig = {
    vrf: PRESET.mgmtVrf,
    ...input.mgmt,
  }
  const aaaUsers = input.aaa?.users ?? REFERENCE_USERS.map((u) => ({ ...u }))
  const snmp: SnmpConfig = {
    version: 'v3',
    user: PRESET.snmpUser,
    group: PRESET.snmpGroup,
    readView: PRESET.snmpReadView,
    authProtocol: PRESET.snmpAuthProtocol,
    privProtocol: PRESET.snmpPrivProtocol,
    ...input.snmp,
  }
  const ssh: SshConfig = {
    enabled: true,
    disableBanner: true,
    vtyRange: { start: PRESET.vtyStart, end: PRESET.vtyEnd },
    ...input.ssh,
  }

  return withBestPracticeDefaults({
    ...input,
    mgmt,
    vlans: (input.vlans ?? defaultVlansFor(input)).map((v) => ({ ...v })),
    aaa: { disablePasswordChangePolicy: true, ...input.aaa, users: aaaUsers },
    ssh,
    snmp,
  })
}

/**
 * 显式套用“结构性推导”：仅当意图没有 VLAN 清单时，按最佳实践补一份。
 * 与解析器分离——解析只校验、不改值；这一步由调用方（CLI/表单）主动选择是否执行，
 * 执行后生成结果头会注明“VLAN 集合按最佳实践推导”。
 */
export function withStructuralVlans(intent: SwitchIntent): SwitchIntent {
  if (intent.vlans?.length) return intent
  return { ...intent, vlans: defaultVlansFor(intent) }
}

export const DEFAULT_OSPF_VLAN = 4094
export const DEFAULT_MLAG_DOMAIN = 1

/**
 * 成对设备的默认编号与优先级。批量展开与项目派生共用这一处常量：
 * 两边各写一份 120/110、1/2、0/1，改一处漏一处会让同一对设备配出相反的主备。
 *
 * 来源：VRRP 主 120 / 备 110（高于缺省 100 且两台错开）；
 * systemNumber 1/2 来自新华三 M-LAG 模板，nodeId 0/1 来自中兴跨机架聚合模板；
 * peerLinkTrunkId 100 沿用参考模板（PRESET.peerLinkTrunkId）。
 *
 * M-LAG 节点优先级两个入口当前取值不同：batch 用 100/200（越小越优），
 * derive 用 120/110。出处未确认，不擅自改配置语义，先按原行为分列；
 * 待定方向后合并（见 docs/枚举与默认值清单.md §四 #3）。
 */
export const VRRP_PRIORITY = { primary: 120, secondary: 110 } as const
export const MLAG_SYSTEM_NUMBER = { primary: 1, secondary: 2 } as const
export const MLAG_NODE_ID = { primary: 0, secondary: 1 } as const
export const MLAG_PRIORITY_BY_ENTRY = {
  batch: { primary: 100, secondary: 200 },
  derive: { primary: 120, secondary: 110 },
} as const

/** 按 pair 内主/备取默认值；调用方只传 isPrimary，不再各写一份三元表达式。 */
export function pairedDefaults(isPrimary: boolean, entry: keyof typeof MLAG_PRIORITY_BY_ENTRY) {
  const priority = MLAG_PRIORITY_BY_ENTRY[entry]
  return {
    vrrpPriority: isPrimary ? VRRP_PRIORITY.primary : VRRP_PRIORITY.secondary,
    mlagPriority: isPrimary ? priority.primary : priority.secondary,
    systemNumber: isPrimary ? MLAG_SYSTEM_NUMBER.primary : MLAG_SYSTEM_NUMBER.secondary,
    nodeId: isPrimary ? MLAG_NODE_ID.primary : MLAG_NODE_ID.secondary,
  }
}

/** 最佳实践中的角色/平面 AS 基线；未定义的角色不猜 AS。 */
export function defaultBgpAs(role: SwitchIntent['role'], plane: SwitchIntent['plane']): number | undefined {
  if (role === 'ASW') return 65100
  if (role === 'ISW') return 65300
  if (role !== 'PSW') return undefined
  if (plane === 'biz-inner') return 65210
  if (plane === 'storage') return 65220
  return 65200
}

/**
 * 只在字段缺失时填最佳实践基线，显式值（包括真实项目导入值）永远优先。
 *
 * REQ-096 生成侧兜底：这是所有生成器消费前的统一归一层。生成器直接读
 * `macAgingSeconds` / `peerLinkTrunkId` / `systemPriority` / `systemNumber` / `nodeId`
 * 并用 `?? PRESET` 兜底，但 `??` 只处理 undefined，拦不住「显式给了 0 / 负数 / 天文数字」。
 * 这里把越界值归回 undefined，让 `?? PRESET` 自然回落合法默认；录入侧（parseSwitchIntent /
 * batch）已报 error，生成侧只保证脏数据绕过来时绝不出非法命令。
 */
export function withBestPracticeDefaults(intent: SwitchIntent): SwitchIntent {
  const withVlans = withStructuralVlans(intent)
  const bgp = withVlans.routing?.bgp
  const ospf = withVlans.routing?.ospf
  const mlag = withVlans.mlag
  // M-LAG 内部编号：越界值归 undefined（domainId 由下面的基线补齐层接手）
  const mlagSanitized = mlag
    ? {
        domainId: DEFAULT_MLAG_DOMAIN,
        ...mlag,
        ...(isValidMlagDomainId(mlag.domainId) ? {} : { domainId: DEFAULT_MLAG_DOMAIN }),
        peerLinkTrunkId: isValidTrunkId(mlag.peerLinkTrunkId) ? mlag.peerLinkTrunkId : undefined,
        systemNumber: isValidMlagNodeId(mlag.systemNumber) ? mlag.systemNumber : undefined,
        nodeId: isValidMlagNodeId(mlag.nodeId) ? mlag.nodeId : undefined,
        priority: isValidMlagPriority(mlag.priority) ? mlag.priority : undefined,
        systemPriority: isValidMlagPriority(mlag.systemPriority) ? mlag.systemPriority : undefined,
      }
    : undefined
  // 生成器直接读的其余编号：MAC 老化时间越界回落 PRESET.macAgingSeconds
  const l2 = withVlans.l2
    ? { ...withVlans.l2, macAgingSeconds: isValidMacAgingSeconds(withVlans.l2.macAgingSeconds) ? withVlans.l2.macAgingSeconds : undefined }
    : undefined
  // SSH VTY 范围整体非法时归 undefined，生成器回落 PRESET.vtyStart/vtyEnd
  const ssh = withVlans.ssh
    ? { ...withVlans.ssh, vtyRange: isValidVtyRange(withVlans.ssh.vtyRange) ? withVlans.ssh.vtyRange : undefined }
    : undefined
  // VLAN-IF 网关侧：vrrpVrid / vrrpPriority 越界归 undefined（gateway.ts 会再兜 vrrpVrid，这里一并清）
  const vlansSanitized = withVlans.vlans?.map((v) => ({
    ...v,
    vrrpVrid: isValidVrrpVrid(v.vrrpVrid) ? v.vrrpVrid : undefined,
    vrrpPriority: isValidVrrpPriority(v.vrrpPriority) ? v.vrrpPriority : undefined,
  }))
  return {
    ...withVlans,
    mlag: mlagSanitized,
    l2,
    ssh,
    vlans: vlansSanitized,
    routing: withVlans.routing
      ? {
          ...withVlans.routing,
          bgp: bgp
            ? {
                ...bgp,
                as: isValidBgpAs(bgp.as) ? (bgp.as ?? defaultBgpAs(withVlans.role, withVlans.plane)) : undefined,
                peers: bgp.peers?.map((p) => ({ ...p, as: isValidBgpAs(p.as) ? p.as : undefined })),
              }
            : undefined,
          ospf: ospf
            ? {
                ...ospf,
                processId: isValidOspfProcessId(ospf.processId) ? ospf.processId : undefined,
                interlinkVlan: ospf.interlinkVlan ?? DEFAULT_OSPF_VLAN,
              }
            : undefined,
        }
      : undefined,
  }
}

/** M-LAG 是否启用（未显式关闭且提供了心跳参数时视为启用） */
export function mlagEnabled(intent: SwitchIntent): boolean {
  if (intent.mlag?.enabled === true) return true
  if (intent.mlag?.enabled === false) return false
  return Boolean(intent.mlag?.peerKeepAliveIp || intent.mlag?.peerLinkPorts?.length)
}

/**
 * 收集“生成时确实缺失、必须人工补齐”的参数。
 * 只报必备项，不报可选项（如 IPv6、路由收敛增强），避免清单噪音。
 */
export function collectMissing(intent: SwitchIntent): MissingItem[] {
  const out: MissingItem[] = []
  const mgmt = intent.mgmt ?? {}

  if (!mgmt.ip) out.push({ field: 'mgmt.ip', hint: '管理口 IP 地址' })
  if (mgmt.prefix === undefined) out.push({ field: 'mgmt.prefix', hint: '管理口掩码前缀（如 24）' })
  if (!mgmt.gateway) out.push({ field: 'mgmt.gateway', hint: '管理网默认网关' })
  if (!mgmt.ntpServers?.length) out.push({ field: 'mgmt.ntpServers', hint: 'NTP 服务器地址' })

  for (const u of intent.aaa?.users ?? []) {
    if (!u.password) out.push({ field: `aaa.users.${u.name}.password`, hint: `${u.name} 登录口令` })
  }

  if (intent.ssh?.enabled !== false && !intent.ssh?.consolePassword) {
    out.push({ field: 'ssh.consolePassword', hint: 'Console 登录口令' })
  }
  // 特权口令只有这三家模板里是独立命令；华为/H3C 走 AAA 授权，不单独要求
  if (['maipu', 'ruijie', 'zte'].includes(intent.vendor) && !intent.ssh?.enablePassword) {
    out.push({ field: 'ssh.enablePassword', hint: '特权模式口令（enable）' })
  }

  // SNMPv3 段被装配层略过的厂商，不再要求 SNMP 口令：
  // 要求一个根本不会落地的参数，只会让待补充清单变成噪音，掩盖真正的缺项。
  if (!SNMP_TEMPLATE_MISSING.includes(intent.vendor)) {
    const snmp = intent.snmp ?? {}
    if (!snmp.authPassword) out.push({ field: 'snmp.authPassword', hint: 'SNMPv3 认证口令' })
    if (!snmp.privPassword) out.push({ field: 'snmp.privPassword', hint: 'SNMPv3 加密口令' })
    // contact 只有迈普/锐捷模板带该行
    if (snmp.version !== 'v2c' && ['maipu', 'ruijie'].includes(intent.vendor) && !snmp.contact) {
      out.push({ field: 'snmp.contact', hint: 'SNMP 联系人（写进 snmp-server contact）' })
    }
  }

  if (mlagEnabled(intent)) {
    if (!intent.mlag?.keepAliveIp) out.push({ field: 'mlag.keepAliveIp', hint: 'M-LAG 心跳源地址（通常复用管理口 IP）' })
    if (!intent.mlag?.peerKeepAliveIp) out.push({ field: 'mlag.peerKeepAliveIp', hint: 'M-LAG 对端心跳地址' })
    if (!intent.mlag?.peerLinkPorts?.length) out.push({ field: 'mlag.peerLinkPorts', hint: 'peer-link 物理成员口' })
    // 域号通常已由 withBestPracticeDefaults 预填；未走默认层的裸意图仍需点名缺项
    if (intent.mlag?.domainId === undefined) {
      out.push({ field: 'mlag.domainId', hint: 'M-LAG 域号（按本项目规划，PSW/ISW/ASW 各不相同）' })
    }
    // 选举优先级必须两台不同，没有可用的默认值
    if (intent.mlag?.priority === undefined) {
      out.push({ field: 'mlag.priority', hint: 'M-LAG 节点优先级（越小越优，两台必须不同）' })
    }
    // 各厂商对 M-LAG 身份参数的依赖不同，按模板实测结果分厂商要求，避免无关噪音
    if (intent.vendor === 'huawei' || intent.vendor === 'zte') {
      if (!intent.l2?.bridgeAddress) out.push({ field: 'l2.bridgeAddress', hint: 'V-STP 桥 MAC（M-LAG 对一致且全网唯一）' })
    }
    if (intent.vendor === 'h3c' || intent.vendor === 'zte') {
      if (!intent.mlag?.keepAliveInterface) {
        out.push({ field: 'mlag.keepAliveInterface', hint: '独立心跳口（该厂商模板要求独立接口）' })
      }
      if (!intent.mlag?.systemMac) out.push({ field: 'mlag.systemMac', hint: 'M-LAG 系统 MAC（成对一致且全网唯一）' })
    }
    if (intent.vendor === 'h3c' || intent.vendor === 'maipu') {
      if (intent.mlag?.systemNumber === undefined) {
        out.push({ field: 'mlag.systemNumber', hint: 'M-LAG 节点编号（两台必须不同，通常 1/2）' })
      }
    }
  }

  // 报"缺 VLAN 清单"之前要先看该角色在该平面是不是本来就不终结 VLAN：
  // PSW、OSW 按最佳实践 vlansFor 返回空（汇聚只做二层透传 + M-LAG，VLAN 终结在 ASW/ISW），
  // 无条件要求会把它们报成漏填，让人去补一堆本不该存在的 VLAN。
  // 角色复用时不看单角色：并集为空才说明这台设备本来就不终结 VLAN
  const expectedVlans = defaultVlansFor(intent)
  if (expectedVlans.length > 0 && !intent.vlans?.length) {
    out.push({ field: 'vlans', hint: 'VLAN 清单' })
  }
  // loopback 只作路由 ID 用；路由平面被裁掉的设备（如纯二层带外接入）不该被点名要地址
  if (routingEnabled(intent) && !intent.loopback?.ip) {
    out.push({ field: 'loopback.ip', hint: 'LoopBack0 路由 ID 地址' })
  }

  for (const [i, vlan] of (intent.vlans ?? []).entries()) {
    const gateway = vlan.gatewayEnabled === true || (vlan.gatewayEnabled !== false && Boolean(vlan.ip || vlan.vrrpVirtualIp))
    if (!gateway) continue
    if (!vlan.ip) out.push({ field: `vlans[${i}].ip`, hint: `VLAN ${vlan.id} 本机网关地址` })
    if (!vlan.cidr) out.push({ field: `vlans[${i}].cidr`, hint: `VLAN ${vlan.id} 网关网段与掩码` })
  }

  // ---------- 端口平面 ----------
  // 端口名逐机型不同。型号在面板表里（`panel.ts`）时，未使用口按型号展开；
  // 型号未收录时退回“只认显式 physicalPorts”。
  // 这里**不**把“面板未收录”列为缺失项：面板是新增能力，列进去会让原本参数给齐的
  // 意图突然变成“缺一项”，把一个可选增强说成漏填。展开不到时配置里不会出现
  // `面板来源：型号 …` 那行依据，一眼能看出这次是按显式清单走的。
  for (const [i, b] of (intent.ports?.bundles ?? []).entries()) {
    if (!b.memberPorts?.length) {
      out.push({ field: `ports.bundles[${i}].memberPorts`, hint: `聚合口 ${b.trunkId} 的物理成员口` })
    }
    if (b.mlagId !== undefined && intent.mlag?.domainId === undefined) {
      out.push({ field: 'mlag.domainId', hint: 'M-LAG 双归聚合需要域号' })
    }
    if (b.mlagId !== undefined && intent.vendor === 'zte' && intent.mlag?.nodeId === undefined) {
      out.push({ field: 'mlag.nodeId', hint: '中兴跨机架聚合节点号（0/1，两台必须不同）' })
    }
  }
  for (const [i, l] of (intent.ports?.l3Links ?? []).entries()) {
    if (!Number.isInteger(l.prefix) || l.prefix < 0 || l.prefix > 32) {
      out.push({ field: `ports.l3Links[${i}].prefix`, hint: '三层互联口掩码前缀（0-32）' })
    }
  }

  // ---------- 路由平面 ----------
  const ospf = intent.routing?.ospf
  if (ospf?.enabled) {
    if (ospf.interlinkVlan === undefined) {
      out.push({ field: 'routing.ospf.interlinkVlan', hint: 'OSPF 互联 VLAN（项目级参数：4063 / 4094 等）' })
    }
    if (!ospf.interlinkIp) {
      out.push({ field: 'routing.ospf.interlinkIp', hint: 'OSPF 互联本端地址（参考 169.254.255.x）' })
    }
    if (ospf.interlinkPrefix === undefined) {
      out.push({ field: 'routing.ospf.interlinkPrefix', hint: 'OSPF 互联掩码前缀（参考模板 31）' })
    }
  }
  const bgp = intent.routing?.bgp
  if (bgp?.enabled) {
    if (bgp.as === undefined) out.push({ field: 'routing.bgp.as', hint: '本机 BGP AS 号（项目级参数）' })
    if (!bgp.peers?.length) {
      out.push({ field: 'routing.bgp.peers', hint: 'BGP 邻居：横向 iBGP 用 loopback，上行 eBGP 用互联口地址' })
    }
    for (const [i, p] of (bgp.peers ?? []).entries()) {
      if (p.as === undefined) {
        out.push({ field: `routing.bgp.peers[${i}].as`, hint: `邻居 ${p.address} 的对端 AS 号` })
      }
    }
  }

  for (const item of out) {
    const p = placeholderOf(item.field)
    if (p) item.placeholder = p
  }
  return out
}

/**
 * VLAN 清单是否与“按最佳实践推导的清单”一致。
 * 一致说明没被手工调整过，生成结果头会提示“结构来自最佳实践，地址仍按本项目规划”。
 */
export function usesBestPracticeVlans(intent: SwitchIntent): boolean {
  const ids = (intent.vlans ?? []).map((v) => v.id).sort().join(',')
  const derived = defaultVlansFor(intent).map((v) => v.id).sort().join(',')
  return ids === derived
}
