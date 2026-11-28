// RDesign 规划模型 —— 系统单一事实源，所有交付物由它派生
// 契约：字段语义见设计文档 §3；新增可选字段不升 version，改语义/必填才升

import type { NetPlane } from './plane'
import type { AswKind, NetworkStructure } from './structure'

export const SCHEMA_VERSION = 1

export type DeviceType = 'switch' | 'server' | 'firewall' | 'router' | 'storage' | 'other'

/**
 * 硬件规格。全部自由字符串而非数字：真实规划表里写的是
 * 「2×鲲鹏920 5250 48Core」「16*32GB」「2*480G SSD」这类原样描述，
 * 拆成数字会丢掉「几路几核」「几块盘」这些对交付有意义的信息。
 */
export interface DeviceHardware {
  cpu?: string
  memory?: string
  systemDisk?: string
  dataDisk?: string
}

/**
 * 带外管理（BMC/IPMI）与 BIOS 口令。
 *
 * 口令按项目定调不脱敏：生成物里明文写，导入的资料原样留存。
 * 唯一红线是「原始规划文件不进 git」，与这里的明文无关。
 */
export interface DeviceBmc {
  ip?: string
  user?: string
  password?: string
  biosPassword?: string
}

export interface Device {
  id: string
  /**
   * 设备名（主机名）。服务器必须全小写（见 hostname.ts，校验为 error）；
   * 交换机沿用 `switch/naming.ts` 的 `<角色>[-<用途>]-<组>.<序号>` 写法。
   */
  name: string
  type: DeviceType
  /**
   * 设备角色（功能组件），取值见 `catalog.ts` 各类目的 roles。
   * 与 `type` 正交：type 是硬件类别，role 是在网络结构里承担的职责
   * （如同为交换机，PSW 是汇聚、ASW 是接入）。可选，未填即规划未定。
   */
  role?: string
  model: string
  rack: string // 所属机柜 id
  u: number // 起始 U 位（从机柜底部数）
  height: number // 占用 U 数
  vendor?: string // 厂商，缺省 huawei，决定配置脚本模板
  /**
   * 管理平面地址（历史字段）。语义等价于 `ips.mgmt`。
   * 两处同时出现且值不同时 `validateProject` 报 error：同一台设备的管理 IP 有两个
   * 不一致的说法，下游必有一处是错的，不替规划方挑一个。
   */
  mgmtIp?: string
  /**
   * 多平面地址：键是网络平面（见 `plane.ts`），值是 IPv4。
   *
   * 为什么不并到 `Link.vlan` 或端口表：规划阶段关心的是「这台设备在每个平面分到
   * 哪个地址」，而端口与地址的绑定在交换机侧由 `SwitchIntent.ports` 表达。
   * 两者各管一层，合起来才会出现「改一处忘另一处」。
   */
  ips?: Partial<Record<NetPlane, string>>
  sn?: string // 设备序列号（LLD 服务器信息表 / 网络设备信息表）
  /**
   * 交换机服务的网络平面。三网分离下同一个角色会按平面拆成多组设备，
   * 平面与角色正交，所以单独一项。
   *
   * 只对交换机有意义：服务器用 `ips`（在哪几个平面有地址）表达，两者语义不同——
   * 服务器同时属于多个平面，交换机则服务某一个平面。
   * 接入层（ASW/OSW 等）填；汇聚与核心跨平面承载，通常留空，不要硬塞一个平面。
   */
  plane?: NetPlane
  /**
   * 接入交换机的下挂用途（计算 / 块存储业务 / 块存储内部），决定 VLAN 集合。
   * 只在角色为 ASW 时有意义，填在其他角色上校验会告警而不是猜测忽略。
   */
  aswKind?: AswKind
  hardware?: DeviceHardware // 服务器硬件规格；交换机一般只填型号，留空
  bmc?: DeviceBmc // 带外管理，服务器与可管理交换机均可填
  vlans?: number[] // 交换机：需要创建的 VLAN 列表
  /**
   * 上联归属：这台设备属于哪几台交换机（多对多，一台服务器可以同时进多台 ASW、
   * 也可以同时挂带外交换机）。派生出的链路见 `uplink.ts` 的 `effectiveLinks()`。
   * 只对终端设备（服务器/存储/防火墙等）有意义；交换机之间的互联仍走 `links`。
   */
  uplinks?: Uplink[]
  pos?: { x: number; y: number } // 拓扑图拖拽坐标（拖过才出现）
}

export interface Region {
  id: string
  name: string
}

export interface AZ {
  id: string
  name: string
  region: string // 所属 Region id
}

/**
 * 机房（数据中心楼/园区）。层级：Region → AZ → 机房 → 机柜 → 设备。
 *
 * 为什么要有这一层：机房以前只能逐柜手填一个字符串，于是同一个机房被写成
 * 「A 楼」「A栋」「A楼机房」三种，LLD 的机房列就分不清是几个机房；空机房也不存在
 * （没有机柜就没有机房），规划时没法「先定机房再补机柜」。
 *
 * `name` 是引用键（机柜上存的是名字，见 `Rack.datacenter`），同一 AZ 内唯一；
 * 不同 AZ 允许同名（同一栋楼里划分多个 AZ 是常见的）。分组与改名逻辑在 `site.ts`。
 */
export interface Datacenter {
  name: string
  az: string // 所属 AZ id
  /**
   * 房间号 / 模块，如「A-201」。
   *
   * 为什么在机房这一级而不是逐柜（2026-11-25 RJ 定）：一个机房就是一个房间，
   * 一个机房下十几台机柜本该是同一个房间号。逐柜填的后果是同一串 `A-201` 在
   * 十几行里重复，改房间要改十几处、漏一处就凭空多出一个房间。
   * 取值唯一入口是 `site.ts` 的 `roomOf()`：机房级优先，机柜未归属机房时才回落到
   * 柜级遗留字段 `Rack.room`（老 YAML 里的逐柜房间号不丢）。
   */
  room?: string
}

export interface Rack {
  id: string
  name: string
  /** 总 U 数，常见 42。物理上限 60U，见 limits.ts 的 MAX_RACK_UNITS / isValidRackUnits */
  units: number
  az: string // 所属 AZ id
  /**
   * 机房与房间号挂在机柜上，不挂设备。
   * 同一个机柜里的设备必然在同一房间，逐台填就会漂移（改机柜位置要改几十条设备）。
   * LLD 的「服务器信息表 / 网络设备信息表」里的机房列由 device.rack → rack 推导。
   */
  datacenter?: string // 机房名，如「DC-A」
  /**
   * 房间号（遗留逐柜字段）。**新数据不再写它**，房间号在 `Datacenter.room`。
   * 只服务「没有归属机房的老机柜」：读取一律走 `site.ts` 的 `roomOf()`，
   * 机房级有值就以机房为准，避免同一房间出现两个说法。
   */
  room?: string
}

/**
 * 设备上联归属：这台设备接到哪台交换机。
 *
 * 为什么要单独一层，而不是直接建链路：规划阶段先定「哪台服务器进哪个接入组」，
 * 端口是这一步的产物而不是输入。服务器侧端口的写法是固定的行业口径——
 * 带外接 `IPMI`、业务/存储接 `T1/T2/T3/T4`，逐条手敲既慢又容易写成 `T0`、`GE1`。
 * 所以归属由 `uplink.ts` 派生链路（`effectiveLinks`），接线表照常读链路，口径仍是一份。
 *
 * 与 `Link` 的分工：`uplinks` 表达「属于哪台交换机」，`links` 表达「两端哪个口、
 * 什么介质、多长」。同一条上联只写在 `uplinks` 里，派生出的线不会与手工链路重复。
 */
export interface Uplink {
  /** 交换机 device id */
  switch: string
  /**
   * 设备侧端口。缺省按交换机类型推导：带外 → `IPMI`，接入（ASW/ISW）→ `T1`、`T2`…
   * 显式值优先，用于 `T10` 之后或厂商另有写法的情况。
   */
  port?: string
  /** 交换机侧端口。不推导——端口排布是人工按面板/规划定的，猜一个就会与真实配置错位 */
  switchPort?: string
}

/**
 * 网段规划：一条 = 某平面上的一个 VLAN 网段。
 *
 * 这是 LLD「IP 总体规划 / 云内 IP 规划」的数据源，也是交换机配置里
 * 「这个 VLAN 该在哪些设备上终结」的依据。
 *
 * `terminatedBy` 显式写终结设备，不按角色猜：VLAN 908 在有的项目由 CSW 终结，
 * 有的落在 PSW，取决于该项目是否做网关下沉。猜错等于把业务网关配到错的设备上。
 */
export interface NetworkSegment {
  id: string
  plane: NetPlane
  vlan?: number // 未规划 VLAN 时可缺，如纯三层互联段
  cidr: string // 如 10.89.12.0/24
  gateway?: string // 网关地址；网关下沉时指向 terminatedBy 上的接口
  usage?: string // 用途说明，用于 LLD 与交接
  terminatedBy?: string // 终结设备名（交换机名，大小写敏感）
  desc?: string
}

export interface Endpoint {
  device: string // device id
  port: string // 端口名，如 GE1/0/1
}

/**
 * 链路语义（REQ-109，2026-11-28 RJ 拍板）。生成交换机配置要知道「这条链路是什么关系」，
 * 否则派生只能按「对端是不是服务器」二分：交换机之间、连防火墙、连路由器全被当成二层 trunk，
 * `ports.l3Links` 与 `routing.bgp.peers` 一个都推不出，整份配置这两段永远是骨架。
 *
 * 为什么放 `Link` 而不放设备意图：语义是「这条链路是什么关系」，属链路属性；且派生已经在遍历
 * `effectiveLinks`，加 role 是最小侵入，不必改设备模型。
 *
 * RJ 拍板（2026-11-28）：保留 `fw-transit` 单列；旁挂与串接**统一按三层口处理**、HA 双机热备本轮不做；
 * 交换机间链路只做单链路（交叉上联靠两条独立链路表达，聚合后续让一条链路挂多端口）。
 */
export type LinkRole = 'server-access' | 'trunk-uplink' | 'l3-interconnect' | 'fw-transit' | 'peer-link'

export const LINK_ROLE_LABEL: Record<LinkRole, string> = {
  'server-access': '服务器接入',
  'trunk-uplink': '二层上联',
  'l3-interconnect': '三层互联',
  'fw-transit': '防火墙旁挂',
  'peer-link': 'M-LAG 横连',
}

export const LINK_ROLES: LinkRole[] = ['server-access', 'trunk-uplink', 'l3-interconnect', 'fw-transit', 'peer-link']

export interface Link {
  id: string
  a: Endpoint
  b: Endpoint
  media: string // 介质：DAC / MMF-OM3 / CAT6 ...
  /**
   * 线缆长度（米）。施工领料、备线、验收都要用，但**只录真实值**。
   *
   * 为什么不按机柜/U 位估算：U 位只能算直线距离，实际绕桥架、走线槽、留余量后
   * 常常差一倍；DAC 又是 1m/3m/5m 的固定规格，估算值既不能下单也不能验收。
   * 未勘测就留空，交付表写 `<待补充>` 并进缺口清单。
   */
  lengthM?: number
  vlan?: number // access VLAN（服务器侧链路）；只喂配置生成，不进交付接线表
  desc?: string
  /**
   * 链路语义（REQ-109）。缺省时派生按「对端是不是服务器/存储」二分兜底
   * （是→server-access，否→trunk-uplink），旧数据无 role 也不丢行为。
   * 显式给了 role 就以 role 为准，不再靠对端类型猜。
   */
  role?: LinkRole
  /**
   * 三层互联地址（REQ-109）。role 为 `l3-interconnect` / `fw-transit` 时两端各写。
   * 为什么两端都录而不自动分配：守既有「地址一律不编」的决定，编出来的互联地址会
   * 静默配错；缺任一端进 gaps 点名，不猜。对端设备名自动进 `L3Link.peerHostname`。
   */
  aIp?: string // a 端本端地址（不带掩码）
  aPrefix?: number // a 端掩码前缀，参考规划多为 /30 或 /31
  bIp?: string // b 端本端地址（不带掩码）
  bPrefix?: number // b 端掩码前缀
}

export interface Project {
  version?: number // schema 版本，缺省视为 1
  name: string
  regions: Region[]
  azs: AZ[]
  /**
   * 机房目录（可缺省）。缺省时界面按机柜上已有的机房名分组，不会丢数据；
   * 一旦目录存在，机柜上的机房名就必须是目录里的一个（校验给 warn）。
   */
  datacenters?: Datacenter[]
  racks: Rack[]
  devices: Device[]
  links: Link[]
  /**
   * 网段规划（可缺省）。缺省时 LLD 的 IP 相关表全为 `<待补充>`，
   * 这不是缺陷而是「还没规划到那一步」，渲染器不得编造网段。
   */
  networks?: NetworkSegment[]
  /**
   * 网络结构（三网融合 / 三网分离 / 两网分离）。项目级，不逐台填。
   *
   * 结构是 VLAN 集合的判据之一：三网分离下管理网 ASW 只有 89/91，融合下才带业务与存储。
   * 未填就不猜——派生配置意图时缺这一项只能报缺口，因为按角色名推会把 VLAN 配错。
   */
  structure?: NetworkStructure
  domains?: Record<string, unknown> // 各域模块的私有数据段（v3.0 预留）
}

export const DEVICE_TYPE_LABEL: Record<DeviceType, string> = {
  switch: '交换机',
  server: '服务器',
  firewall: '防火墙',
  router: '路由器',
  storage: '存储',
  other: '其他',
}

// 设备类型着色：拓扑图、上架图、Excel 填色共用
export const TYPE_COLORS: Record<DeviceType, string> = {
  switch: '#1677FF',
  server: '#16A34A',
  firewall: '#DC2626',
  router: '#9333EA',
  storage: '#EA580C',
  other: '#64748B',
}

export function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`
}

// 示例项目：打开即见效果，可一键重置；同时是 golden test 的基准输入
export function sampleProject(): Project {
  return {
    version: 1,
    name: '示例：XX 数据中心一期',
    // 示例是单网络：管理与业务共用 SW-CORE / SW-ACC，靠 VLAN 10/20/100 隔离
    structure: 'triple-fused',
    regions: [
      { id: 'region-1', name: '华北' },
    ],
    azs: [
      { id: 'az-1', name: 'AZ1', region: 'region-1' },
      { id: 'az-2', name: 'AZ2', region: 'region-1' },
    ],
    // 机房目录：房间号在机房这一级（一个机房一个房间），机柜不再各存一份。
    // 示例值用中性占位 DC-A——参考规划文件里的真实地名不进代码（脱敏红线 #3）
    datacenters: [
      { name: 'DC-A', az: 'az-1', room: 'A-201' },
      { name: 'DC-A', az: 'az-2', room: 'A-202' },
    ],
    racks: [
      { id: 'R01', name: 'R01', units: 42, az: 'az-1', datacenter: 'DC-A' },
      { id: 'R02', name: 'R02', units: 42, az: 'az-2', datacenter: 'DC-A' },
    ],
    devices: [
      { id: 'sw-core-01', name: 'SW-CORE-01', type: 'switch', role: 'PSW', model: 'CE6881-48S6CQ', rack: 'R01', u: 40, height: 1, vendor: 'huawei', mgmtIp: '10.255.0.11', sn: '2102312XYZ0001', vlans: [10, 20, 100] },
      { id: 'sw-core-02', name: 'SW-CORE-02', type: 'switch', role: 'PSW', model: 'CE6881-48S6CQ', rack: 'R02', u: 40, height: 1, vendor: 'huawei', mgmtIp: '10.255.0.12', vlans: [10, 20, 100] },
      { id: 'sw-acc-01', name: 'SW-ACC-01', type: 'switch', role: 'ASW', plane: 'mgmt', aswKind: 'compute', model: 'CE6881-48S6CQ', rack: 'R01', u: 20, height: 1, vendor: 'huawei', mgmtIp: '10.255.0.21', vlans: [10, 20] },
      { id: 'sw-acc-02', name: 'SW-ACC-02', type: 'switch', role: 'ASW', plane: 'mgmt', aswKind: 'compute', model: 'CE6881-48S6CQ', rack: 'R02', u: 20, height: 1, vendor: 'huawei', mgmtIp: '10.255.0.22', vlans: [10, 20] },
      { id: 'fw-01', name: 'FW-01', type: 'firewall', role: 'egress-fw', model: 'USG6625F', rack: 'R01', u: 38, height: 1, mgmtIp: '10.255.0.1' },
      // 服务器主机名必须全小写（见 hostname.ts）：srv-01 而非 SRV-01
      { id: 'srv-01', name: 'srv-01', type: 'server', role: 'compute', model: '2288H V6', rack: 'R01', u: 10, height: 2, mgmtIp: '10.10.0.11',
        sn: '2102312XYZ0101',
        hardware: { cpu: '2×鲲鹏920 5250 48Core', memory: '16×32GB', systemDisk: '2×480G SSD', dataDisk: '8×3.84T NVMe' },
        bmc: { ip: '10.10.1.11', user: 'Administrator' },
        ips: { 'biz-inner': '192.168.10.11', storage: '192.168.30.11' } },
      { id: 'srv-02', name: 'srv-02', type: 'server', role: 'compute', model: '2288H V6', rack: 'R01', u: 12, height: 2, mgmtIp: '10.10.0.12',
        hardware: { cpu: '2×鲲鹏920 5250 48Core', memory: '16×32GB', systemDisk: '2×480G SSD', dataDisk: '8×3.84T NVMe' },
        bmc: { ip: '10.10.1.12', user: 'Administrator' },
        ips: { 'biz-inner': '192.168.20.12', storage: '192.168.30.12' } },
      { id: 'srv-03', name: 'srv-03', type: 'server', role: 'compute', model: '2288H V6', rack: 'R02', u: 10, height: 2, mgmtIp: '10.20.0.11',
        ips: { 'biz-inner': '192.168.10.13' } },
      { id: 'srv-04', name: 'srv-04', type: 'server', role: 'ebs', model: '2288H V6', rack: 'R02', u: 12, height: 2, mgmtIp: '10.20.0.12',
        ips: { 'biz-inner': '192.168.20.14', storage: '192.168.30.14' } },
    ],
    links: [
      // 端口名按型号真实面板写：CE6881-48S6CQ 是 48×10G + 6×100G，
      // 下行 10GE1/0/1..48、上行 100GE1/0/1..6；写成 GE1/0/49 在设备上不存在
      { id: 'lk-1', a: { device: 'sw-core-01', port: '100GE1/0/1' }, b: { device: 'sw-acc-01', port: '100GE1/0/1' }, media: 'MPO-OM3', lengthM: 3, desc: '核心-接入互联' },
      { id: 'lk-2', a: { device: 'sw-core-02', port: '100GE1/0/1' }, b: { device: 'sw-acc-01', port: '100GE1/0/2' }, media: 'MPO-OM3', lengthM: 10, desc: '核心-接入互联' },
      { id: 'lk-3', a: { device: 'sw-core-01', port: '100GE1/0/2' }, b: { device: 'sw-acc-02', port: '100GE1/0/1' }, media: 'MPO-OM3', lengthM: 10, desc: '核心-接入互联' },
      // lk-4 故意不给长度：跨柜光纤要走桥架，现场量过才知道，填个估算值反而会被当成验收依据
      { id: 'lk-4', a: { device: 'sw-core-02', port: '100GE1/0/2' }, b: { device: 'sw-acc-02', port: '100GE1/0/2' }, media: 'MPO-OM3', desc: '核心-接入互联' },
      { id: 'lk-5', a: { device: 'fw-01', port: 'GE1/0/0' }, b: { device: 'sw-core-01', port: '10GE1/0/24' }, media: 'CAT6', lengthM: 1, desc: '出口防火墙' },
      { id: 'lk-6', a: { device: 'srv-01', port: 'NIC1' }, b: { device: 'sw-acc-01', port: '10GE1/0/1' }, media: 'DAC', lengthM: 3, vlan: 10, desc: '业务网' },
      { id: 'lk-7', a: { device: 'srv-01', port: 'NIC2' }, b: { device: 'sw-acc-02', port: '10GE1/0/1' }, media: 'MMF-OM3', lengthM: 10, vlan: 10, desc: '业务网' },
      { id: 'lk-8', a: { device: 'srv-02', port: 'NIC1' }, b: { device: 'sw-acc-01', port: '10GE1/0/2' }, media: 'DAC', lengthM: 3, vlan: 20, desc: '业务网' },
      { id: 'lk-9', a: { device: 'srv-03', port: 'NIC1' }, b: { device: 'sw-acc-02', port: '10GE1/0/2' }, media: 'DAC', lengthM: 3, vlan: 10, desc: '业务网' },
      { id: 'lk-10', a: { device: 'srv-04', port: 'NIC1' }, b: { device: 'sw-acc-02', port: '10GE1/0/3' }, media: 'DAC', lengthM: 3, vlan: 20, desc: '业务网' },
    ],
    networks: [
      { id: 'net-mgmt', plane: 'mgmt', vlan: 101, cidr: '10.10.0.0/24', gateway: '10.10.0.254', usage: '服务器带内管理', terminatedBy: 'SW-CORE-01' },
      { id: 'net-biz-10', plane: 'biz-inner', vlan: 10, cidr: '192.168.10.0/24', gateway: '192.168.10.254', usage: '业务内网 A 组', terminatedBy: 'SW-CORE-01' },
      { id: 'net-biz-20', plane: 'biz-inner', vlan: 20, cidr: '192.168.20.0/24', gateway: '192.168.20.254', usage: '业务内网 B 组', terminatedBy: 'SW-CORE-01' },
      { id: 'net-stor', plane: 'storage', vlan: 30, cidr: '192.168.30.0/24', usage: '存储网', terminatedBy: 'SW-CORE-01' },
      // 交换机自己的管理网段：设备 mgmtIp 是 10.255.0.x，没有这一段就推不出前缀与网关
      { id: 'net-swmgmt', plane: 'oob', vlan: 8, cidr: '10.255.0.0/24', gateway: '10.255.0.254', usage: '网络设备管理', terminatedBy: 'SW-CORE-01' },
    ],
  }
}
