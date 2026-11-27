// 交换机配置意图的 YAML 读写
//
// 与项目模型（Project）无关：一个意图文件 = 一台交换机。
// 解析只做结构校验，不补任何默认值——缺什么由生成器写 `{字段名}` 占位，避免“导入即被填满”。

import { load as yamlLoad, dump as yamlDump } from 'js-yaml'
import {
  ASW_KINDS,
  CONFIG_PLANE_IDS,
  NET_PLANES,
  NETWORK_STRUCTURES,
  SUPPORTED_VENDORS,
  SWITCH_ROLES,
  type SwitchIntent,
  type VendorId,
} from './types'
import { defaultPlaneOfRole, isSlotValid, unexpectedVlans } from './best-practice'
import { parseHostname } from './naming'
import {
  MIN_VLAN_ID,
  MAX_VLAN_ID,
  isValidVlanId,
  MIN_MTU,
  MAX_MTU,
  isValidMtu,
  isValidTrunkId,
  isValidMlagId,
  isValidMlagDomainId,
  isValidMlagNodeId,
  isValidMlagPriority,
  isValidBgpAs,
  isValidOspfProcessId,
  isValidVrrpVrid,
  isValidVrrpPriority,
  isValidMacAgingSeconds,
  isValidVtyRange,
} from '../limits'
import type { ValidationIssue } from '../yaml'

/**
 * 未显式给出平面时，按角色猜一个平面，**仅用于组合校验与 VLAN 归属提示**。
 *
 * 取值来自 Y云 最佳实践里的角色—平面对应（ISW/CSW 终结业务外网，O 系列在带外），
 * 其余归管理平面。
 * 结果不写回意图：生成器仍拿原意图，缺的平面照旧体现在输出里——
 * 写回等于替用户决定了没填的规划参数。
 */
export function parseSwitchIntent(text: string): { intent?: SwitchIntent; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  let raw: unknown
  try {
    raw = yamlLoad(text)
  } catch (e) {
    return { issues: [{ level: 'error', message: `YAML 语法错误：${(e as Error).message}` }] }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { issues: [{ level: 'error', message: '意图文件必须是 YAML 对象（一台交换机一份）' }] }
  }
  const it = raw as SwitchIntent

  if (typeof it.hostname !== 'string' || !it.hostname) issues.push({ level: 'error', message: '缺少 hostname（设备名）' })
  if (!SUPPORTED_VENDORS.includes(it.vendor)) {
    issues.push({ level: 'error', message: `vendor 必须是以下之一：${SUPPORTED_VENDORS.join(' / ')}` })
  }
  if (!SWITCH_ROLES.includes(it.role)) {
    issues.push({ level: 'error', message: `role 必须是以下之一：${SWITCH_ROLES.join(' / ')}` })
  }
  if (!NETWORK_STRUCTURES.includes(it.structure)) {
    issues.push({ level: 'error', message: `structure 必须是以下之一：${NETWORK_STRUCTURES.join(' / ')}` })
  }
  if (it.vlans !== undefined && !Array.isArray(it.vlans)) issues.push({ level: 'error', message: 'vlans 必须是数组' })
  if (Array.isArray(it.vlans)) {
    const seen = new Map<number, number>()
    it.vlans.forEach((v, i) => {
      if (typeof v?.id !== 'number') {
        issues.push({ level: 'error', message: `vlans[${i}] 缺少数字 id` })
      } else if (!Number.isInteger(v.id) || v.id < 1 || v.id > 4094) {
        issues.push({ level: 'error', message: `vlans[${i}] 的 id ${v.id} 超出 VLAN 范围（1-4094）` })
      } else if (seen.has(v.id)) {
        issues.push({ level: 'error', message: `VLAN ${v.id} 重复出现（vlans[${seen.get(v.id)}] 与 vlans[${i}]）` })
      } else {
        seen.set(v.id, i)
      }
      if (typeof v?.name !== 'string' || !v.name) issues.push({ level: 'error', message: `vlans[${i}] 缺少 name` })
      // MTU 同一防线：填 0 / 负数 / 999999 会原样进「mtu N」刷进设备。合法范围 1500-65535。
      if (v?.mtu != null && !isValidMtu(v.mtu)) {
        issues.push({ level: 'error', message: `vlans[${i}] 的 mtu ${v.mtu} 超出范围（${MIN_MTU}-${MAX_MTU}）` })
      }
    })
  }
  if (it.mgmt !== undefined && typeof it.mgmt !== 'object') issues.push({ level: 'error', message: 'mgmt 必须是对象' })
  if (it.plane !== undefined && !NET_PLANES.includes(it.plane)) {
    issues.push({ level: 'error', message: `plane 必须是以下之一：${NET_PLANES.join(' / ')}` })
  }
  if (it.aswKind !== undefined && !ASW_KINDS.includes(it.aswKind)) {
    issues.push({ level: 'error', message: `aswKind 必须是以下之一：${ASW_KINDS.join(' / ')}` })
  }
  if (it.collapsed !== undefined && typeof it.collapsed !== 'boolean') {
    issues.push({ level: 'error', message: 'collapsed 必须是布尔值（ASW 与 ISW 是否复用于同一台设备）' })
  }
  // 角色复用：列出的每个角色都必须可识别，且不能与主角色重复（重复写等于没写，容易掩盖漏项）
  if (it.roles !== undefined) {
    if (!Array.isArray(it.roles)) {
      issues.push({ level: 'error', message: 'roles 必须是数组（角色复用时列出额外角色，主角色仍写 role）' })
    } else {
      const seen = new Set<string>()
      it.roles.forEach((r, i) => {
        if (!SWITCH_ROLES.includes(r)) {
          issues.push({ level: 'error', message: `roles[${i}] 必须是以下之一：${SWITCH_ROLES.join(' / ')}` })
        } else if (r === it.role) {
          issues.push({ level: 'error', message: `roles[${i}] 与 role 重复（${r}）；主角色只写 role 一处` })
        } else if (seen.has(r)) {
          issues.push({ level: 'error', message: `roles 里 ${r} 重复出现` })
        } else {
          seen.add(r)
        }
      })
    }
  }
  // 平面清单：给的是“要哪几段”，写错名字会静默不输出该段，因此必须挡住
  if (it.planes !== undefined) {
    if (!Array.isArray(it.planes)) {
      issues.push({ level: 'error', message: `planes 必须是数组（可选：${CONFIG_PLANE_IDS.join(' / ')}）` })
    } else {
      it.planes.forEach((p, i) => {
        if (!CONFIG_PLANE_IDS.includes(p)) {
          issues.push({
            level: 'error',
            message: `planes[${i}] 为 ${String(p)}，不是已知平面，可选：${CONFIG_PLANE_IDS.join(' / ')}`,
          })
        }
      })
    }
  }
  // ---------- 设备内部编号范围（REQ-096） ----------
  // 这些编号 / id / 优先级会原样拼进设备命令（如 `interface Vlanif99999`、`router bgp -5`、
  // `m-lag system-priority 0`），设备直接拒绝。录入侧拦掉，比生成完再让现场发现强。
  if (it.ssh?.vtyRange !== undefined && !isValidVtyRange(it.ssh.vtyRange)) {
    issues.push({ level: 'error', message: 'ssh.vtyRange 非法：start/end 须为 0-15 的整数且 start ≤ end' })
  }
  if (it.mlag?.domainId !== undefined && !isValidMlagDomainId(it.mlag.domainId)) {
    issues.push({ level: 'error', message: `mlag.domainId 须为 1-65535 的整数（收到 ${it.mlag.domainId}）` })
  }
  if (it.mlag?.systemNumber !== undefined && !isValidMlagNodeId(it.mlag.systemNumber)) {
    issues.push({ level: 'error', message: `mlag.systemNumber 须为 0-65535 的整数（收到 ${it.mlag.systemNumber}）` })
  }
  if (it.mlag?.nodeId !== undefined && !isValidMlagNodeId(it.mlag.nodeId)) {
    issues.push({ level: 'error', message: `mlag.nodeId 须为 0-65535 的整数（收到 ${it.mlag.nodeId}）` })
  }
  if (it.mlag?.priority !== undefined && !isValidMlagPriority(it.mlag.priority)) {
    issues.push({ level: 'error', message: `mlag.priority 须为 1-65535 的整数（收到 ${it.mlag.priority}）` })
  }
  if (it.mlag?.systemPriority !== undefined && !isValidMlagPriority(it.mlag.systemPriority)) {
    issues.push({ level: 'error', message: `mlag.systemPriority 须为 1-65535 的整数（收到 ${it.mlag.systemPriority}）` })
  }
  if (it.l2?.macAgingSeconds !== undefined && !isValidMacAgingSeconds(it.l2.macAgingSeconds)) {
    issues.push({ level: 'error', message: `l2.macAgingSeconds 须为 1-65535 的整数（收到 ${it.l2.macAgingSeconds}）` })
  }
  if (it.routing?.ospf?.processId !== undefined && !isValidOspfProcessId(it.routing.ospf.processId)) {
    issues.push({ level: 'error', message: `routing.ospf.processId 须为 1-65535 的整数（收到 ${it.routing.ospf.processId}）` })
  }
  if (it.routing?.bgp?.as !== undefined && !isValidBgpAs(it.routing.bgp.as)) {
    issues.push({ level: 'error', message: `routing.bgp.as 须为 1-4294967295 的整数（收到 ${it.routing.bgp.as}）` })
  }
  // 聚合口编号 / M-LAG 组号：trunkId 拼进 Eth-Trunk <id>，mlagId 拼进 dfs-group m-lag <id>
  // 畸形输入（ports.bundles 被写成对象 / 字符串）一律不抛：先判 Array.isArray 再遍历，
  // 类型不对时结构校验上方已报「缺少 memberPorts 数组」，这里不再重复处理。
  if (Array.isArray(it.ports?.bundles)) {
    for (const [i, b] of it.ports.bundles.entries()) {
      if (b?.trunkId !== undefined && !isValidTrunkId(b.trunkId)) {
        issues.push({ level: 'error', message: `ports.bundles[${i}].trunkId 须为 1-65535 的整数（收到 ${b.trunkId}）` })
      }
      if (b?.mlagId !== undefined && !isValidMlagId(b.mlagId)) {
        issues.push({ level: 'error', message: `ports.bundles[${i}].mlagId 须为 1-65535 的整数（收到 ${b.mlagId}）` })
      }
    }
  }
  // BGP 邻居的对端 AS：同样走 ASN 范围防线
  if (Array.isArray(it.routing?.bgp?.peers)) {
    for (const [i, p] of it.routing.bgp.peers.entries()) {
      if (p?.as !== undefined && !isValidBgpAs(p.as)) {
        issues.push({ level: 'error', message: `routing.bgp.peers[${i}].as 须为 1-4294967295 的整数（收到 ${p.as}）` })
      }
    }
  }
  // VLAN-IF 网关的 VRRP 组号 / 优先级：RFC 3768/5798 定 1-255（vrid）与 1-254（priority）
  if (Array.isArray(it.vlans)) {
    for (const [i, v] of it.vlans.entries()) {
      if (v?.vrrpVrid !== undefined && !isValidVrrpVrid(v.vrrpVrid)) {
        issues.push({ level: 'error', message: `vlans[${i}].vrrpVrid 须为 1-255 的整数（收到 ${v.vrrpVrid}）` })
      }
      if (v?.vrrpPriority !== undefined && !isValidVrrpPriority(v.vrrpPriority)) {
        issues.push({ level: 'error', message: `vlans[${i}].vrrpPriority 须为 1-254 的整数（收到 ${v.vrrpPriority}）` })
      }
    }
  }
  if (it.ports !== undefined && typeof it.ports !== 'object') {
    issues.push({ level: 'error', message: 'ports 必须是对象（bundles / l3Links）' })
  }
  if (Array.isArray(it.ports?.bundles)) {
    it.ports.bundles.forEach((b, i) => {
      if (typeof b?.trunkId !== 'number') issues.push({ level: 'error', message: `ports.bundles[${i}] 缺少数字 trunkId` })
      if (!Array.isArray(b?.memberPorts)) {
        issues.push({ level: 'error', message: `ports.bundles[${i}] 缺少 memberPorts 数组` })
      }
    })
  }
  if (Array.isArray(it.ports?.l3Links)) {
    it.ports.l3Links.forEach((l, i) => {
      if (typeof l?.interface !== 'string' || !l.interface) {
        issues.push({ level: 'error', message: `ports.l3Links[${i}] 缺少 interface（物理口名）` })
      }
      if (typeof l?.ip !== 'string' || !l.ip) issues.push({ level: 'error', message: `ports.l3Links[${i}] 缺少 ip` })
      if (typeof l?.prefix !== 'number') {
        issues.push({ level: 'error', message: `ports.l3Links[${i}] 缺少数字 prefix（掩码前缀）` })
      }
    })
  }
  if (it.routing !== undefined && typeof it.routing !== 'object') {
    issues.push({ level: 'error', message: 'routing 必须是对象（ospf / bgp）' })
  }
  if (it.routing?.ospf?.interlinkVlan != null && typeof it.routing.ospf.interlinkVlan !== 'number') {
    issues.push({ level: 'error', message: 'routing.ospf.interlinkVlan 必须是数字；缺省时由调用方预填最佳实践默认值' })
  }
  // 它是 VLAN 语义（IEEE 802.1Q），但此前只判类型不判范围：99999 会一路拼出
  // 「interface Vlanif99999」非法命令。与 Link.vlan / device.vlans 同一防线。
  if (typeof it.routing?.ospf?.interlinkVlan === 'number' && !isValidVlanId(it.routing.ospf.interlinkVlan)) {
    issues.push({ level: 'error', message: `routing.ospf.interlinkVlan 须为 ${MIN_VLAN_ID}-${MAX_VLAN_ID} 的整数（收到 ${it.routing.ospf.interlinkVlan}）` })
  }
  if (it.routing?.bgp?.as != null && typeof it.routing.bgp.as !== 'number') {
    issues.push({ level: 'error', message: 'routing.bgp.as 必须是数字；缺省时由调用方按角色与平面预填' })
  }
  if (it.routing?.ospf?.enabled === true && it.routing.ospf.interlinkVlan == null) {
    issues.push({ level: 'warn', message: '未提供 OSPF 互联 VLAN；生成前将预填最佳实践默认值 4094，可按项目修改' })
  }
  if (it.routing?.ospf?.enabled === true && !it.routing.ospf.interlinkIp) {
    issues.push({ level: 'error', message: 'routing.ospf.enabled 为 true 时必须给出 interlinkIp；IP 地址没有默认值' })
  }
  if (it.routing?.bgp?.enabled === true && it.routing.bgp.as == null) {
    issues.push({ level: 'warn', message: '未提供本机 BGP AS；生成前将按角色与平面预填最佳实践默认值，可按项目修改' })
  }

  if (issues.some((i) => i.level === 'error')) return { issues }

  // 以下为结构一致性提示：不阻断生成，但必须显式报出，避免“配了不该配的 VLAN”被静默放过
  if (typeof it.hostname === 'string' && it.hostname) {
    const parsed = parseHostname(it.hostname)
    if (parsed.error) {
      issues.push({ level: 'warn', message: `设备名 ${it.hostname}：${parsed.error}` })
    } else {
      for (const d of parsed.deviations) issues.push({ level: 'warn', message: `设备名 ${it.hostname}：${d}` })
      if (parsed.parts && parsed.parts.role !== it.role) {
        issues.push({
          level: 'warn',
          message: `设备名前缀为 ${parsed.parts.role}，与 role: ${it.role} 不一致`,
        })
      }
    }
  }

  if (!isSlotValid(it.structure, it.role, it.plane ?? defaultPlaneOfRole(it.structure, it.role), it.aswKind)) {
    issues.push({
      level: 'warn',
      message: `该“结构 + 角色 + 平面 + 用途”组合在最佳实践中不存在，请核对 structure/plane/aswKind`,
    })
  }

  if (Array.isArray(it.vlans)) {
    const extra = unexpectedVlans(
      it.structure,
      it.role,
      it.plane ?? defaultPlaneOfRole(it.structure, it.role),
      it.aswKind,
      it.vlans,
      { collapsed: it.collapsed },
    )
    if (extra.length > 0) {
      issues.push({
        level: 'warn',
        message: `VLAN ${extra.map((v) => v.id).join(' / ')} 不属于该角色在当前结构下的归属，请核对`,
      })
    }
  }
  if (it.collapsed === true && it.role !== 'ISW') {
    issues.push({ level: 'warn', message: 'collapsed（ASW/ISW 复用）只对 role: ISW 有意义，当前角色不生效' })
  }
  if (it.collapsed === true && it.role === 'ISW' && Array.isArray(it.vlans)) {
    const has92 = it.vlans.some((v) => v.id === 92)
    if (!has92) {
      issues.push({
        level: 'warn',
        message: 'collapsed 为 true 但 VLAN 清单没有 92：ASW/ISW 复用时应终结业务内网 VLAN 92',
      })
    }
  }
  return { intent: { ...it, vendor: it.vendor as VendorId }, issues }
}

/**
 * 意图序列化：派生产物要能落成文件、被人接着改，再被 `parseSwitchIntent` 读回来。
 * 不剔除默认值——派生意图里那些 AAA/SNMP/SSH 默认值是生成器的输入，删掉会让
 * “改了文件但配置没变”这种事查不出来。undefined 由 js-yaml 自动跳过。
 */
export function intentToYaml(intent: SwitchIntent): string {
  return yamlDump(intent, { indent: 2, lineWidth: 120, noRefs: true, sortKeys: false })
}

/** 意图文件模板：字段即全部可配项，注释说明枚举值；示例地址仅作占位，需替换 */
export function switchIntentTemplate(): string {
  return `# RDesign 交换机配置意图（一台交换机一份）
# 最佳实践只预填缺失的 AS、VLAN、OSPF VLAN、M-LAG 域号，显式值优先
# IP、端口、口令等不编造；未提供的项写作 {字段名} 占位（如 {mgmtIp}），示例地址均需替换
hostname: dc-ASW-1.1
vendor: huawei              # huawei | h3c | maipu | ruijie | zte
model: CE6866               # 型号影响 M-LAG 三层转发增强的写法
role: ASW                   # CSW | PSW | ISW | ASW | OGSW | OSW | OASW | SSW
structure: triple-fused     # triple-fused 三网融合 | triple-separated 三网分离 | dual-separated 两网分离
plane: mgmt                 # mgmt | biz-inner | storage | biz-outer | oob（分离结构下区分同名的三套 ASW/PSW）
aswKind: compute            # compute 计算节点 | stor-mgmt 块存储业务 | stor-service 块存储内部（仅 ASW）
# 角色复用：一台设备同时承担多个角色时列出额外角色，主角色仍写 role。
# VLAN 集合按各角色并集推导；不写就是单角色。
# roles: [ISW]
# 平面清单：不写 = 11 个平面全部输出（缺参数的段写 {字段名} 占位，本机用不到的段由你删）。
# 只想要其中几段时显式列出；依赖段会自动补回并在文件头写明。
# planes: [mgmt, aaa, vlan, l2guard, ports]
# collapsed: true          # 仅 role: ISW 且与 ASW 复用同一台设备时置 true；只有此时 ISW 才终结 VLAN 92
# vlans 省略时按“结构 + 角色 + 平面 + 用途”从最佳实践推导；显式给出则以此为准
# vlans 的 cidr 同时用于 BGP 的 network 宣告，建议填全
# vlans:
#   - { id: 92, name: Cloud-Ovn, cidr: 10.10.92.0/26, ip: 10.10.92.60, vrrpVirtualIp: 10.10.92.62 }

mgmt:
  vrf: MGMT                 # 参考模板固定 MGMT
  ip: 192.168.1.3           # 管理口地址（不含掩码）
  prefix: 24                # 管理口掩码前缀
  gateway: 192.168.1.254    # 管理网默认网关
  ntpServers:
    - 192.168.1.100

aaa:
  users:
    - { name: netadmin, role: admin }
    - { name: operator, role: operator }
    - { name: auditadmin, role: audit }

ssh:
  consolePassword:          # 留空 → {consolePassword}

snmp:
  version: v3
  authPassword:             # 留空 → {snmpAuthPassword}
  privPassword:

mlag:
  enabled: true
  domainId:                 # 缺省预填最佳实践基线 1，可按项目修改
  keepAliveIp: 192.168.1.3
  peerKeepAliveIp: 192.168.1.4
  keepAliveInterface: XGE1/0/48      # H3C/中兴要求独立心跳口
  peerLinkPorts: [100GE1/0/1, 100GE1/0/2]
  priority:                 # 两台必须不同，留空 → {mlagPriority}

l2:
  bridgeAddress:            # V-STP 桥 MAC，留空 → {bridgeAddress}

loopback:
  ip: 192.168.3.3

# 端口平面：聚合口（服务器/裸金属接入）与三层互联口（上行）
# 端口名逐机型不同，必须按本机实际面板填写；成员口留空会写 {memberPorts} 并列入清单
ports:
  physicalPorts: [10GE1/0/1, 10GE1/0/2, 10GE1/0/3, 100GE1/0/1, 100GE1/0/2, 100GE1/0/5, 100GE1/0/6]
  unusedPorts: []            # 额外指定关闭的端口；与已占用端口冲突时阻断生成
  shutdownUnused: true       # 默认 true：physicalPorts 中未被规划占用的端口逐口显式 shutdown
  bundles:
    - trunkId: 1
      description: To-MasterNode1-T1
      memberPorts: [10GE1/0/1, 10GE1/0/2]
      mlagId: 1                 # 给出即按 M-LAG 双归生成；不给出为单机聚合
      mode: trunk
      # allowVlans 省略时取本设备 VLAN 清单
      pvid: 89                  # 省略则不写 pvid（设备默认 VLAN 1）
  l3Links:
    - { interface: 100GE1/0/5, ip: 10.255.64.2, prefix: 31, peerHostname: PSW-1.1, plane: mgmt }
    - { interface: 100GE1/0/6, ip: 10.255.64.4, prefix: 31, peerHostname: PSW-1.2, plane: mgmt }

# 路由平面：M-LAG 横连跑 OSPF 传 loopback → loopback 建 iBGP → 上行直连口建 eBGP
# 接入交换机两侧都需要：只配 OSPF 或只配 BGP 都不成立
routing:
  ospf:
    enabled: false            # 启用时 interlinkIp 必填；interlinkVlan 缺省预填 4094
    processId: 1
    area: 0.0.0.0
    interlinkVlan:            # 缺省预填最佳实践基线 4094；真实项目值（如 4063）可显式覆盖
    interlinkIp: 169.254.255.254
    interlinkPrefix: 31
    # networks: [44.10.0.0/16]
  bgp:
    enabled: false            # 启用时按角色与平面预填 AS；显式 AS 永远优先
    as:                       # ASW 65100 / PSW 65200、65210、65220 / ISW 65300；其他角色不猜
    peers:
      - { address: 192.168.3.4, as: 65100, name: ASW-1.2, internal: true }     # 横向 iBGP，经 loopback
      - { address: 10.255.64.1, as: 65200, name: PSW-1.1 }                      # 上行 eBGP，经直连口
`
}
