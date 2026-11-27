// 交换机配置域 —— 厂商无关的“配置意图”模型
//
// 契约：
//  1. 本文件只描述“要配什么”（意图），不描述“怎么配”（命令语法）。语法归各厂商生成器。
//  2. 最佳实践默认值由 presets/batch 在创建规划时预填，显式值优先；生成器不猜测 IP、端口或口令。
//  3. 参考模板（华为/H3C/迈普/锐捷/中兴 sw_cloud）提供可编辑基线，真实项目导入值不被覆盖。

/** 支持的厂商；与 vendors/ 下的链路配置厂商区分，这里是交换机配置模板厂商 */
export type VendorId = 'huawei' | 'h3c' | 'maipu' | 'ruijie' | 'zte'

export const VENDOR_LABEL: Record<VendorId, string> = {
  huawei: '华为 VRP/CE',
  h3c: 'H3C Comware',
  maipu: '迈普 MPOS',
  ruijie: '锐捷 RGOS',
  zte: '中兴 ZXROS',
}

export const SUPPORTED_VENDORS: VendorId[] = ['huawei', 'h3c', 'maipu', 'ruijie', 'zte']

/**
 * 厂商中文名 → 配置厂商 id。Device.vendor 允许中文名双写（findVendorOption 两条命中路径），
 * 手填或导入台账可能存中文，这里按前缀识别——`华为`/`华为云`/`华为数通` 都算 huawei。
 * 识别不了返回 undefined，不强行归到某家，避免把台商品牌错配成配置厂商。
 */
const VENDOR_CN_ALIAS: Array<[VendorId, string]> = [
  ['huawei', '华为'],
  ['h3c', '新华三'],
  ['h3c', '华三'],
  ['maipu', '迈普'],
  ['ruijie', '锐捷'],
  ['zte', '中兴'],
]

/** 字符串转厂商 id；无法识别时返回 undefined（由调用方决定报错或走默认） */
export function toVendorId(v: string | undefined | null): VendorId | undefined {
  if (!v) return undefined
  const key = v.trim()
  if (!key) return undefined
  const lower = key.toLowerCase()
  if ((SUPPORTED_VENDORS as string[]).includes(lower)) return lower as VendorId
  for (const [id, cn] of VENDOR_CN_ALIAS) {
    if (key.startsWith(cn)) return id
  }
  return undefined
}

/**
 * 交换机角色。名称与释义逐条取自 Y云 基础网络最佳实践（三网融合/两网分离/三网分离）
 * 的设备缩写表，不使用自造叫法。
 */
export type SwitchRole = 'CSW' | 'PSW' | 'ISW' | 'ASW' | 'OGSW' | 'OSW' | 'OASW' | 'SSW'

export const ROLE_LABEL: Record<SwitchRole, string> = {
  CSW: '专线接入交换机',
  PSW: '汇聚交换机（Spine）',
  ISW: '业务外网出口交换机',
  ASW: '接入交换机（Leaf）',
  OGSW: '运维管理核心交换机',
  OSW: '带外管理汇聚交换机',
  OASW: '带外管理接入交换机',
  SSW: '存储交换机（兼容旧数据，最佳实践中存储用 ASW + 存储平面表达）',
}

export const SWITCH_ROLES: SwitchRole[] = ['CSW', 'PSW', 'ISW', 'ASW', 'OGSW', 'OSW', 'OASW', 'SSW']

/**
 * 参考模板里没有 SNMPv3 段的厂商。
 * 这不是“能力分级”，是事实：这两家的模板里该段只有占位说明，没有可核对的命令。
 * 因此生成时不输出空壳段落，文件头写明原因；缺项收集也不再要求 SNMP 口令。
 */
export const SNMP_TEMPLATE_MISSING: VendorId[] = ['h3c', 'zte']

/**
 * 配置平面：生成器输出的一节（`# ---- 标题 ----`）就是一个平面。
 *
 * 为什么把平面做成显式装配单位，而不是生成器里写死的顺序：
 *  · 可读性——一份几百行的配置要能按平面定位，而不是从头读到尾；
 *  · 可组合——角色复用（一台设备既是 ASW 又是存储网关）时，平面取并集即可，
 *    不必为每种组合再写一个生成器分支；
 *  · 可裁剪——不涉及的平面直接不输出，避免出现「本段跳过」一类空壳段落。
 *
 * 装配规则在 `config-planes.ts`，本文件只定义词汇。
 */
export type ConfigPlaneId =
  | 'mgmt'
  | 'aaa'
  | 'service'
  | 'snmp'
  | 'vlan'
  | 'l2guard'
  | 'mlag'
  | 'ports'
  | 'routing'
  | 'gateway'
  | 'unused'

/** 平面顺序即输出顺序；改顺序会改全部快照，需逐份读 diff */
export const CONFIG_PLANE_IDS: ConfigPlaneId[] = [
  'mgmt',
  'aaa',
  'service',
  'snmp',
  'vlan',
  'l2guard',
  'mlag',
  'ports',
  'routing',
  'gateway',
  'unused',
]

export const CONFIG_PLANE_LABEL: Record<ConfigPlaneId, string> = {
  mgmt: '管理平面',
  aaa: 'AAA 与 SSH',
  service: '系统服务',
  snmp: 'SNMPv3',
  vlan: 'VLAN 平面',
  l2guard: '二层防护',
  mlag: 'M-LAG',
  ports: '端口平面',
  routing: '路由平面',
  gateway: 'VLAN-IF 网关',
  unused: '未使用端口',
}

/**
 * 网络平面。定义已上移到 `core/src/plane.ts`——规划模型（`Device.ips`、
 * `Project.networks`）也要用它，而 model 不能反向依赖 switch 域。
 * 这里 import 一份供本文件内的字段类型使用，同时 re-export 不破坏既有的
 * `from './types'` 引用。
 */
import type { NetPlane } from '../plane'
export { NET_PLANE_LABEL, NET_PLANES, isNetPlane } from '../plane'
export type { NetPlane } from '../plane'

// 网络结构与 ASW 用途的词汇在 `../structure`（规划模型也要用），这里 re-export 保持既有引用不破
import {
  ASW_KIND_LABEL,
  ASW_KINDS,
  NETWORK_STRUCTURES,
  STRUCTURE_LABEL,
  isAswKind,
  isNetworkStructure,
  type AswKind,
  type NetworkStructure,
} from '../structure'

export {
  ASW_KIND_LABEL,
  ASW_KINDS,
  NETWORK_STRUCTURES,
  STRUCTURE_LABEL,
  isAswKind,
  isNetworkStructure,
}
export type { AswKind, NetworkStructure }

/** VLAN 所属平面（语义标签，与最佳实践的 VLAN 说明表对应） */
export type VlanPlane = 'pxe' | 'api' | 'ovn' | 'biz-outer' | 'storage' | 'storage-cluster' | 'ospf-link' | 'oob' | 'other'

export const VLAN_PLANE_LABEL: Record<VlanPlane, string> = {
  pxe: 'PXE 部署',
  api: 'API/带内管理',
  ovn: 'OVN/Geneve 隧道',
  'biz-outer': '业务外网',
  storage: '存储业务',
  'storage-cluster': '存储集群',
  'ospf-link': 'OSPF 互联',
  oob: '带外管理',
  other: '其他',
}

/** 管理平面参数 */
export interface MgmtConfig {
  /** 管理 VRF 名；参考模板为 MGMT */
  vrf?: string
  /** 管理口地址（不带掩码），如 192.168.1.3 */
  ip?: string
  /** 管理口掩码前缀，如 24；未提供则输出 <待补充> */
  prefix?: number
  /** 管理网默认网关 */
  gateway?: string
  /** 管理静态路由下一跳；缺省时生成器使用 gateway */
  routeNextHop?: string
  /** 管理路由表 RD / RT；参考模板为 1:1 */
  rd?: string
  rt?: string
  /** NTP 服务器地址列表 */
  ntpServers?: string[]
  /** 时区名与偏移；参考模板 BeiJing / 08:00:00 */
  timezone?: string
  timezoneOffset?: string
}

/** AAA 本地用户 */
export interface LocalUser {
  name: string
  /** 角色决定权限级别：admin 3 / operator 2 / audit 1（华为 level，其余厂商映射到各自权限模型） */
  role: 'admin' | 'operator' | 'audit'
  /** 显式权限级别；未提供时按 role 映射参考模板取值 */
  privilege?: number
  /** 明文口令；未提供则输出 <待补充>，禁止填示例口令 */
  password?: string
}

export interface AaaConfig {
  /** 未提供时生成器使用参考模板的三用户（netadmin/operator/auditadmin），口令一律 <待补充> */
  users?: LocalUser[]
  /** 关闭口令定期修改策略（参考模板 undo local-user policy password change） */
  disablePasswordChangePolicy?: boolean
}

export interface SshConfig {
  enabled?: boolean
  /** 关闭登录 banner（参考模板 ssh server security-banner disable） */
  disableBanner?: boolean
  /** VTY 范围；参考模板 vty 0 4 */
  vtyRange?: { start: number; end: number }
  /** Console 口令；未提供则 <待补充> */
  consolePassword?: string
  /**
   * 特权模式口令（迈普 `enable password` / 锐捷 `enable secret` / 中兴 `enable secret level 15`）。
   * 华为、H3C 走 AAA 授权，不单独设特权口令，因此这两家不读该字段。
   * 未提供则 <待补充>——这是上线必须项，不给默认值。
   */
  enablePassword?: string
}

export interface SnmpConfig {
  version?: 'v3' | 'v2c'
  /** USM 用户名；参考模板 netadmin */
  user?: string
  /** 用户组名；参考模板 snmpv3_group */
  group?: string
  authProtocol?: 'sha' | 'md5' | 'sha2-256'
  privProtocol?: 'des56' | 'aes128' | 'aes256'
  /** 认证/加密口令；未提供则 <待补充> */
  authPassword?: string
  privPassword?: string
  /** 只读视图名；参考模板 ISO */
  readView?: string
  /** 联系人（迈普/锐捷模板 `snmp-server contact`）；未提供则 <待补充>。模板里没有 location 行，故不设该字段 */
  contact?: string
}

export interface MlagConfig {
  enabled?: boolean
  /** dfs-group / m-lag 域号；参考模板为 1 */
  domainId?: number
  /** 心跳源地址（通常复用管理口地址） */
  keepAliveIp?: string
  /** 对端心跳地址 */
  peerKeepAliveIp?: string
  /** 独立心跳口（H3C/中兴模板要求独立接口，迈普/锐捷缺省复用管理口） */
  keepAliveInterface?: string
  /** 心跳地址掩码；独立心跳网段与管理网段前缀不同时使用 */
  keepAlivePrefix?: number
  /** 心跳 VRF；H3C 可显式复用 MGMT，缺省使用独立 Mlag-KeepAliveLink */
  keepAliveVrf?: string
  /** peer-link 聚合口编号；参考模板为 100 */
  peerLinkTrunkId?: number
  /** peer-link 物理成员口 */
  peerLinkPorts?: string[]
  /** 节点选举优先级（越小越优）。必须两台不同，禁止默认同值，否则选举打平 */
  priority?: number
  /** M-LAG 系统 MAC（H3C/中兴要求，成对一致且全网唯一） */
  systemMac?: string
  /** M-LAG 系统编号（H3C 1/2；中兴 node-id），两台必须不同 */
  systemNumber?: number
  /** 中兴跨机架聚合节点号（0/1），两台必须不同 */
  nodeId?: number
  /** 系统优先级（H3C/ZTE） */
  systemPriority?: number
  /** 三层转发增强：true 显式使能，false 不输出，undefined 视为“按型号选配”，只出注释 */
  layer3Enhanced?: boolean
  /** M-LAG 路由收敛增强（仅部分型号支持） */
  routeConvergenceEnhanced?: boolean
  /** Overlay 场景二层转发增强 */
  layer2OverlayEnhanced?: boolean
}

/** VLAN 定义；地址相关字段可缺省，缺省时生成器不生成 VLAN-IF，留待接口平面阶段 */
export interface VlanDef {
  id: number
  name: string
  plane?: VlanPlane
  /** 网段 CIDR，如 192.168.4.0/26 */
  cidr?: string
  /** 本机 VLAN-IF 地址（不带掩码） */
  ip?: string
  /** VRRP 虚拟地址 */
  vrrpVirtualIp?: string
  /** VRRP 组号；缺省按 VLAN ID 取可用值，可显式覆盖 */
  vrrpVrid?: number
  /** 本机 VRRP 优先级；双机批量规划自动错开 */
  vrrpPriority?: number
  /** 中兴 Anycast 网关 MAC；不能使用普通 VRRP 代替 */
  anycastMac?: string
  /** VLAN 接口 MTU；仅显式规划时生成 */
  mtu?: number
  /** DHCP relay 服务器地址 */
  dhcpServers?: string[]
  /** 是否生成 VLAN-IF；仅宣告网段但不终结网关时设为 false */
  gatewayEnabled?: boolean
}

/** 二层防护参数 */
export interface L2GuardConfig {
  stpMode?: 'rstp' | 'mstp'
  /** V-STP（M-LAG 场景必开） */
  vstp?: boolean
  bpduProtection?: boolean
  flushDisable?: boolean
  /** V-STP 桥 MAC，M-LAG 对需一致且全网唯一；未提供则 <待补充> */
  bridgeAddress?: string
  /** MAC 老化时间（秒）；参考模板 1800 */
  macAgingSeconds?: number
}

/** 环回口（路由 ID） */
export interface LoopbackConfig {
  ip?: string
}

/**
 * 一个聚合口（Eth-Trunk / Bridge-Aggregation / AggregatePort / smartgroup）。
 * 二层双归接入与服务器互联都用它；`mlagId` 有值即按 M-LAG 双归生成。
 */
export interface PortBundle {
  /** 聚合口编号，如 1 → Eth-Trunk 1 / Bridge-Aggregation 1 / AggregatePort 1 / smartgroup1 */
  trunkId: number
  /** 物理成员口，按本机实际端口名写（如 10GE1/0/1） */
  memberPorts: string[]
  /** 描述，如 To-xxx-Node1-T1 */
  description?: string
  /** M-LAG 组号；给出即生成 `dfs-group <域号> m-lag <组号>` 一类双归命令 */
  mlagId?: number
  /** trunk（默认）或 access（单 VLAN 不打标） */
  mode?: 'trunk' | 'access'
  /** 允许通过的 VLAN；缺省取本设备 VLAN 清单 */
  allowVlans?: number[]
  /** 缺省取 allowVlans 最小值；裸金属/网关组参考模板写 1 */
  pvid?: number
}

/** 一条三层互联口（点对点） */
export interface L3Link {
  /** 物理口名或聚合口名（如 100GE1/0/5） */
  interface: string
  /** 本端地址（不带掩码） */
  ip: string
  /** 掩码前缀，参考规划多为 /30 或 /31 */
  prefix: number
  /** 对端设备名，仅进 description，便于核对 */
  peerHostname?: string
  /** 所属平面；缺省不参与路由宣告 */
  plane?: NetPlane
}

/** OSPF：M-LAG 横连（peer-link 的互联 VLAN）上跑 p2p，只传 loopback 与互联网段 */
export interface OspfConfig {
  enabled?: boolean
  /** 进程号，参考模板 1 */
  processId?: number
  /** 区域，参考模板 0.0.0.0 */
  area?: string
  /** 路由 ID；缺省取 loopback 地址 */
  routerId?: string
  /** OSPF 互联 VLAN（项目级参数：联试环境甲 4063 / 客户乙整体规划 4094） */
  interlinkVlan?: number
  /** 本端 OSPF 互联地址（与对端同网段，参考规划为 169.254.255.x/31） */
  interlinkIp?: string
  /** 互联掩码前缀，参考模板 31 */
  interlinkPrefix?: number
  /** 额外宣告的网段（CIDR），如 44.10.0.0/16 */
  networks?: string[]
}

/** 一个 BGP 邻居 */
export interface BgpPeer {
  address: string
  /** 对端 AS；iBGP 可与本机同 AS */
  as?: number
  /** 对端设备名，进 group 名与注释 */
  name?: string
  /** 是否 iBGP（同一 AS，经 loopback 建邻居） */
  internal?: boolean
  /** iBGP 连接源接口，缺省 loopback 名 */
  updateSource?: string
  /** 向该邻居下发默认路由（通常指向上行出口） */
  defaultRouteAdvertise?: boolean
}

/**
 * BGP：iBGP 经 loopback（OSPF 已把 loopback 路由带过去），eBGP 经互联口直连。
 * 接入交换机两侧都有：横向 iBGP 与上行 eBGP。
 */
export interface BgpConfig {
  enabled?: boolean
  /** 本机 AS；项目级参数，缺省 <待补充> */
  as?: number
  /** 路由 ID，缺省取 loopback */
  routerId?: string
  peers?: BgpPeer[]
  /** 额外宣告的网段（CIDR）；VLAN 网段自动从 vlans[].cidr 取 */
  networks?: string[]
}

export interface RoutingConfig {
  ospf?: OspfConfig
  bgp?: BgpConfig
}

export interface PortsConfig {
  bundles?: PortBundle[]
  l3Links?: L3Link[]
  /** 整机业务物理端口清单；提供后才可自动计算未使用端口 */
  physicalPorts?: string[]
  /** 显式追加的未使用端口；与已占用端口冲突时判定为规划错误 */
  unusedPorts?: string[]
  /** 未使用端口显式生成 shutdown；缺省为 true，false 才关闭 */
  shutdownUnused?: boolean
}

/** 一台交换机的完整配置意图 */
export interface SwitchIntent {
  hostname: string
  vendor: VendorId
  /** 设备型号，如 CE6866；M-LAG 能力按型号分档时需要 */
  model?: string
  role: SwitchRole
  structure: NetworkStructure
  /** 所在网络平面；分离结构中 ASW/PSW 三套同名设备靠它区分。缺省时按结构推导单一平面 */
  plane?: NetPlane
  /** ASW 的下挂用途；决定该 ASW 终结哪组 VLAN。缺省按 compute 处理 */
  aswKind?: AswKind
  /**
   * 角色复用：一台设备同时承担多个配置角色时在这里列出，主角色仍写 `role`
   * （`role` 决定文件名、头部标注与 M-LAG 配对判据，`roles` 只参与取并集）。
   *
   * 典型场景：一台设备既是 ASW 又兼存储网关、或 ASW 与 ISW 复用。
   * 不给 `roles` 就是单角色，行为与以前完全一致。
   */
  roles?: SwitchRole[]
  /**
   * 显式指定本机生成哪些平面，顺序不敏感（按 `CONFIG_PLANE_IDS` 排序输出）。
   * 缺省时按角色与已录数据自动组合，规则见 `config-planes.ts`。
   * 显式给出后依赖缺失会被自动补回，并在文件头写明补了哪几段——不静默改你的选择。
   */
  planes?: ConfigPlaneId[]
  /**
   * 本机是否把 ASW 与 ISW 复用在一台设备上（同机双角色）。
   * 最佳实践只在“ASW 与 ISW 复用”时才允许 ISW 侧配 VLAN 92；默认不复用，ISW 不终结 92。
   */
  collapsed?: boolean
  mgmt?: MgmtConfig
  vlans?: VlanDef[]
  aaa?: AaaConfig
  ssh?: SshConfig
  snmp?: SnmpConfig
  mlag?: MlagConfig
  l2?: L2GuardConfig
  loopback?: LoopbackConfig
  ports?: PortsConfig
  routing?: RoutingConfig
}

/** 生成时缺失的必备参数（用于文件头与末尾清单，杜绝“看着像配好了”的假完整） */
export interface MissingItem {
  /** 意图中的字段路径，如 mgmt.prefix */
  field: string
  /** 人话说明 */
  hint: string
  /**
   * 配置正文里的占位符名（不带花括号），如 `mgmtIp` 对应正文的 `{mgmtIp}`。
   * 与 `field` 分开是因为正文要能直接搜、能成批替换，YAML 路径里的点与中括号
   * 在配置里既不好搜也不好用编辑器批量替换。
   *
   * 允许给两个名字：同一参数在点分掩码厂商（H3C/锐捷/中兴/迈普）与华为的前缀写法下
   * 占位符不同（`{l3Mask}` / `{l3Prefix}`），清单要把两边都列出来，否则换一家就搜不到。
   */
  placeholder?: string | string[]
}

/**
 * 本机是否规划了动态路由。
 *
 * 放在这里而不是 `config-planes.ts`：装配层要用它判断路由平面是否输出，
 * 缺项收集要用它判断 loopback 地址是否必填——两处必须同一判据，
 * 各写一遍迟早出现“路由段没输出、清单却要 loopback”这种自相矛盾。
 */
export function routingEnabled(intent: SwitchIntent): boolean {
  return Boolean(intent.routing?.ospf?.enabled || intent.routing?.bgp?.enabled)
}
