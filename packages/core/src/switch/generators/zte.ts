// 中兴 ZXROS —— 默认标准配置生成器
//
// 依据：参考规划 zte_sw_cloud 中兴59系列 ASW/业务网 模板。
// 与其余四家的主要差异：
//  · 管理口 mgmt_eth 默认位于 mng VRF，无需自建管理 VRF；M-LAG 心跳另建 keepalive VRF
//  · AAA 用“认证模板 / 授权模板 / 角色绑定”三级结构，而非直接建用户
//  · 多级子模式以 `$` 结尾，聚合口为 smartgroup<ID>
//  · 跨机架聚合（MC-LAG）参数集中在 lacp 子模式中配置
//  · 参考模板未提供 SNMPv3 段，故不输出未经验证的 SNMP 语法

import { PRESET, defaultVlansFor, TODO, mlagEnabled } from '../presets'
import { vlanScopeHint } from '../best-practice'
import { isValidVlanId } from '../../limits'
import {
  CfgWriter,
  SEP,
  hourOffset,
  noteReferenceVlans,
  orTodo,
  prefixToMask,
  writeFooter,
  writeHeader,
} from '../writer'
import { composePlanes } from '../config-planes'
import { panelBasis, planBgp, planBundles, planL3Links, planOspf, planUnusedPorts, prefixToWildcard } from '../plan'
import { planGateways } from '../gateway'
import type { MgmtConfig, SwitchIntent } from '../types'

/** 中兴模板的三级模板 ID：管理员 100 / 操作员 120 / 审计 110 */
const ZTE_TEMPLATE_ID = { admin: 100, operator: 120, audit: 110 } as const

export function generateZteDefaults(intent: SwitchIntent): string {
  const w = new CfgWriter(composePlanes(intent))
  const mgmt: MgmtConfig = intent.mgmt ?? {}
  const mlag = mlagEnabled(intent)
  const trunkId = intent.mlag?.peerLinkTrunkId ?? PRESET.peerLinkTrunkId

  writeHeader(w, intent, {
    outOfScope: 'NQA/BFD、IPv6 路由',
  })

  w.blank()
  w.add('enable')
  w.add('configure terminal')
  w.add(`hostname ${intent.hostname}`)

  // ---------- 管理平面 ----------
  w.blank()
  w.section('管理平面')
  w.comment('中兴管理口默认位于 mng VRF，无需自建管理 VRF；此处仅建 M-LAG 心跳 VRF')

  w.open('ip vrf keepalive')
  w.add('rd 1:1')
  w.add('address-family ipv4')
  w.add('exit')
  w.add('exit')
  w.close()

  w.add(SEP)
  w.open('interface mgmt_eth')
  w.add('description Out-of-band management')
  w.add(`ip address ${orTodo(mgmt.ip)} ${prefixToMask(mgmt.prefix)}`)
  w.add('exit')
  w.close()

  w.add(SEP)
  w.add(`ip route vrf mng 0.0.0.0 0.0.0.0 ${orTodo(mgmt.routeNextHop ?? mgmt.gateway)}`)

  w.add(SEP)
  w.comment('LoopBack0：路由 ID')
  w.open('interface loopback0')
  w.add('description RouteID')
  w.add(`ip address ${orTodo(intent.loopback?.ip)} 255.255.255.255`)
  w.add('exit')
  w.close()

  // ---------- AAA 与 SSH ----------
  w.blank()
  w.section('AAA 与 SSH')

  w.comment('认证模板（本地认证）')
  for (const id of [2001, 2002, 2003]) {
    w.enter(`aaa-authentication-template ${id}`)
    w.add('aaa-authentication-type local')
    w.leave('$')
  }
  w.add(SEP)
  w.comment('授权模板（本地授权）')
  for (const id of [2001, 2002, 2003]) {
    w.enter(`aaa-authorization-template ${id}`)
    w.add('aaa-authorization-type local')
    w.leave('$')
  }

  w.add(SEP)
  w.comment('角色与模板绑定：rootadmin→100 / operator→120 / inspector→110（参考模板）')
  w.enter('system-user')
  w.add(`enable secret level 15 ${intent.ssh?.enablePassword ?? TODO}`)
  w.add('strong-password length 8 character number capital lowercase special-character')
  w.add('default-privilege-level 15')
  w.comment('role-based model enable 有交互确认（yes），需手工执行')
  w.add('role-based model enable')
  for (const [id, role, authId] of [
    [100, 'rootadmin', 2001],
    [110, 'inspector', 2002],
    [120, 'operator', 2003],
  ] as const) {
    w.enter(`authorization-template ${id}`)
    w.add(`role ${role}`)
    w.add(`bind aaa-authorization-template ${authId}`)
    w.leave('$')
  }
  for (const [id, authId] of [
    [100, 2001],
    [110, 2002],
    [120, 2003],
  ] as const) {
    w.enter(`authentication-template ${id}`)
    w.add(`bind aaa-authentication-template ${authId}`)
    w.leave('$')
  }
  w.add('default-privilege-level 15')
  w.leave('exit')

  w.add(SEP)
  w.comment('三权分立账号：口令必须现场补齐（模板写法为 password encrypted）')
  w.enter('system-user')
  for (const u of intent.aaa?.users ?? []) {
    const id = ZTE_TEMPLATE_ID[u.role]
    w.enter(`user-name ${u.name}`)
    w.add(`bind authentication-template ${id}`)
    w.add(`bind authorization-template ${id}`)
    w.add(`password encrypted ${orTodo(u.password)}`)
    w.add('password-duration 90')
    w.leave('exit')
  }
  w.leave('exit')

  if (intent.ssh?.enabled === false) {
    w.comment('SSH 已显式关闭，跳过密钥与用户线配置')
  } else {
    w.add(SEP)
    w.comment('SSH：生成主机密钥、禁用空认证、限定版本与并发')
    w.add('ssh server generate-key modulus 3072')
    w.add('ssh server generate-key type ecc ed25519')
    w.add('ssh server encryption none disable')
    w.add('ssh server version 2')
    for (const u of (intent.aaa?.users ?? []).filter((x) => x.role === 'admin')) {
      w.add(`ssh server access-user ${u.name} service-type sftp snetconf stelnet`)
    }
    w.add('line console absolute-timeout 500')
    w.add('line console idle-timeout 150')
    w.add('line ssh max-link 5')
    w.comment(`参考模板未提供 Console 口令配置，按项目规范补充：${orTodo(intent.ssh?.consolePassword)}`)
  }

  // ---------- 系统服务 ----------
  w.blank()
  w.section('系统服务')
  w.enter('lldp')
  w.leave('exit')
  w.add('ntp enable')
  const ntpServers = mgmt.ntpServers ?? []
  if (ntpServers.length > 0) {
    for (const s of ntpServers) w.add(`ntp server vrf mng ${s} priority 5 version 4`)
  } else {
    w.add(`ntp server vrf mng ${TODO} priority 5 version 4`)
  }
  w.add('ntp source interface mgmt_eth')
  w.comment('时区：中兴模板未给出命令，按项目规范补充')
  w.comment(`clock timezone ... ${hourOffset(mgmt.timezoneOffset ?? (mgmt.timezone ? undefined : PRESET.timezoneOffset))}`)

  // ---------- SNMP ----------
  w.blank()
  w.section('SNMPv3')
  w.comment('参考模板未提供 SNMPv3 配置段，本生成器不输出未经验证的命令语法')
  w.comment(`需按项目安全规范补齐：认证/加密口令 ${TODO}`)

  // ---------- VLAN ----------
  w.blank()
  w.section('VLAN 平面')
  noteReferenceVlans(w, intent)

  for (const line of vlanScopeHint(intent.structure, intent.role, intent.plane, intent.aswKind, intent.vlans ?? [], {
    collapsed: intent.collapsed,
    roles: intent.roles,
  })) {
    w.comment(line)
  }
  // 过滤非法 VLAN id：批量规划的 VLAN ID 输入框会放过 -1 / 9999，这里生成兜底，不出「vlan -1」
  const vlans = (intent.vlans ?? []).filter((v) => isValidVlanId(v.id)).sort((a, b) => a.id - b.id)
  if (vlans.length === 0) {
    if (defaultVlansFor(intent).length > 0) {
      w.comment(`VLAN 清单未提供：${TODO}`)
    }
  } else {
    w.enter('switchvlan-configuration')
    for (const v of vlans) {
      w.enter(`vlan ${v.id}`)
      w.add(`name ${v.name}`)
      w.leave('$')
    }
    w.leave('exit')
  }

  writeZteGateways(w, intent)

  // ---------- 二层防护 ----------
  w.blank()
  w.section('二层防护')
  w.enter('mac')
  w.add(`aging-time ${intent.l2?.macAgingSeconds ?? PRESET.macAgingSeconds}`)
  w.leave('exit')

  w.enter('spantree')
  w.add('enable')
  w.add(`bridge-address ${orTodo(intent.l2?.bridgeAddress)}`)
  w.add(`mode ${intent.l2?.stpMode ?? PRESET.stpMode}`)
  w.add('mst priority 8192 instance 0')
  w.add('tc-guard enable')
  w.add('vstp enable')
  w.leave('exit')

  // ---------- MC-LAG ----------
  w.blank()
  w.section('MC-LAG')
  if (!mlag) {
    w.comment('未启用 M-LAG（缺心跳参数或显式关闭），本段跳过')
  } else {
    const m = intent.mlag ?? {}
    const kaIf = orTodo(m.keepAliveInterface)

    w.comment('心跳口：独立接口 + keepalive VRF')
    w.enter(`interface ${kaIf}`)
    w.add('description To-PeerKeepalive')
    w.comment('switch attribute disable 有交互确认（yes），需手工执行')
    w.add('switch attribute disable')
    w.add('ip vrf forwarding keepalive')
    w.add(`ip address ${orTodo(m.keepAliveIp)} ${prefixToMask(m.keepAlivePrefix ?? mgmt.prefix)}`)
    w.add('no shutdown')
    w.leave('exit')

    w.enter('samgr')
    w.add(`track keepalive interface ${kaIf}`)
    w.leave('exit')

    w.enter('spantree')
    w.enter(`interface ${kaIf}`)
    w.add('disable')
    w.leave('exit')
    w.leave('exit')

    w.add(SEP)
    w.comment('peer-link：smartgroup 聚合 + 内部端口 + trunk 放行')
    w.enter(`interface smartgroup${trunkId}`)
    w.add('description peer-link')
    w.leave('exit')

    w.enter('lacp')
    w.enter(`interface smartgroup${trunkId}`)
    w.add('lacp mode 802.3ad')
    w.leave('$')
    for (const p of m.peerLinkPorts ?? []) {
      w.enter(`interface ${p}`)
      w.add(`smartgroup ${trunkId} mode active`)
      w.leave('$')
    }
    w.leave('exit')
    w.leave('exit')

    w.enter('spantree')
    w.enter(`interface smartgroup${trunkId}`)
    w.add('internal-port enable')
    w.leave('exit')
    w.leave('exit')

    w.enter('switchvlan-configuration')
    w.enter(`interface smartgroup${trunkId}`)
    w.add('switchport mode trunk')
    w.add('switchport trunk vlan 2-4094')
    w.leave('exit')
    w.leave('exit')

    w.add(SEP)
    w.comment('MC-LAG 参数（sys-priority 取参考模板 100）')
    w.enter('lacp')
    w.add(`lacp peer-link smartgroup${trunkId}`)
    w.add('mc-lag consistency-check type normal')
    w.comment('优先级越小越优，两台必须不同')
    w.add(`mc-lag priority ${orTodo(m.priority)}`)
    w.add(`mc-lag ipv4 source ${orTodo(m.keepAliveIp)} destination ${orTodo(m.peerKeepAliveIp)} vrf keepalive`)
    w.add('mc-lag track keepalive peer-type')
    w.add(`mc-lag sys-id ${orTodo(m.systemMac)} sys-priority ${m.systemPriority ?? 100}`)
    w.add(`mc-lag exempt ${kaIf}`)
    w.leave('exit')
  }

  writeZtePorts(w, intent)
  writeZteUnusedPorts(w, intent)
  writeZteRouting(w, intent)

  w.blank()
  w.add('exit')
  w.comment('核对无误后保存：write')

  w.endPlanes()

  writeFooter(w, intent)
  return w.toString()
}

/**
 * 端口平面：smartgroup 聚合 + 成员口 `smartgroup N mode active` + 三层口 `no switchport`。
 * 二层属性（trunk/access、允许 VLAN）在中兴上要进 `switchvlan-configuration` 子模式，单独成块。
 */
function writeZtePorts(w: CfgWriter, intent: SwitchIntent): void {
  const bundles = planBundles(intent)
  const links = planL3Links(intent)
  if (bundles.length === 0 && links.length === 0) return

  w.blank()
  w.section('端口平面')

  for (const [bi, b] of bundles.entries()) {
    if (bi > 0) w.add(SEP)
    w.comment(
      b.mlagId === undefined
        ? `聚合口 ${b.trunkId}：单机聚合`
        : `聚合口 ${b.trunkId}：跨机架聚合（mc-lag roid ${b.mlagId}）`,
    )
    w.open(`interface smartgroup${b.trunkId}`)
    if (b.description) w.add(`description ${b.description}`)
    w.add('lacp mode 802.3ad')
    if (b.mlagId !== undefined) {
      w.add('mc-lag mode force-master')
      w.add(`mc-lag roid ${b.mlagId} node-id ${orTodo(intent.mlag?.nodeId)}`)
    }
    w.add('$')
    w.close()

    if (b.memberPorts.length > 0) {
      for (const p of b.memberPorts) {
        w.open(`interface ${p}`)
        w.add(`smartgroup ${b.trunkId} mode active`)
        w.add('$')
        w.close()
      }
    } else {
      w.comment(`聚合口 ${b.trunkId} 的物理成员口未提供：${TODO}`)
    }
  }

  const needVlanBlock = bundles.length > 0
  if (needVlanBlock) {
    w.add(SEP)
    w.comment('二层属性：中兴需在 switchvlan-configuration 子模式下配置 trunk/access 与允许 VLAN')
    w.open('switchvlan-configuration')
    for (const b of bundles) {
      w.open(`interface smartgroup${b.trunkId}`)
      if (b.mode === 'access') {
        w.add('switchport mode access')
        w.add(`switchport access vlan ${b.pvid !== undefined ? b.pvid : TODO}`)
      } else {
        w.add('switchport mode trunk')
        w.add(`switchport trunk vlan ${b.allowVlans.length > 0 ? b.allowVlans.join(',') : TODO}`)
        w.add('no switchport trunk vlan 1')
      }
      w.add('exit')
      w.close()
    }
    w.add('exit')
    w.close()
  }

  for (const [li, l] of links.entries()) {
    if (li > 0 || bundles.length > 0) w.add(SEP)
    w.comment(l.peerHostname ? `三层互联口：To ${l.peerHostname}` : '三层互联口')
    w.open(`interface ${l.interface}`)
    w.add('no switchport')
    if (l.peerHostname) w.add(`description To_${l.peerHostname}`)
    w.add(`ip address ${l.ip} ${prefixToMask(l.prefix)}`)
    w.add('$')
    w.close()
  }
}

/** 路由平面：router ospf（area 下 network + 互联 VLAN 接口）/ router bgp（peer-group） */
function writeZteRouting(w: CfgWriter, intent: SwitchIntent): void {
  const ospf = planOspf(intent)
  const bgp = planBgp(intent)
  if (!ospf.enabled && !bgp.enabled) return

  w.blank()
  w.section('路由平面')
  w.comment('模型：M-LAG 横连跑 OSPF 传 loopback 路由，再经 loopback 建 iBGP；上行用直连口建 eBGP')

  if (ospf.enabled) {
    w.comment('OSPF 互联 VLAN：M-LAG peer-link 上跑 p2p（项目级参数）')
    if (isValidVlanId(ospf.interlinkVlan)) {
      w.open(`interface vlan${ospf.interlinkVlan}`)
      w.add('description Ospf-Link')
      w.add(`ip address ${orTodo(ospf.interlinkIp)} ${prefixToMask(ospf.interlinkPrefix)}`)
      w.add('$')
      w.close()
    } else {
      w.comment(`OSPF 互联 VLAN 未提供或越界：vlan ${TODO}（项目级参数，禁止猜）`)
    }

    w.add(SEP)
    w.open(`router ospf ${ospf.processId}`)
    w.add(`router-id ${orTodo(ospf.routerId)}`)
    w.enter(`area ${ospf.area}`)
    for (const n of ospf.networks) {
      w.add(`network ${n.ip} ${prefixToWildcard(n.prefix) ?? TODO}`)
    }
    if (isValidVlanId(ospf.interlinkVlan)) w.add(`interface vlan${ospf.interlinkVlan}`)
    w.leave('$')
    w.add('$')
    w.close()
  }

  if (bgp.enabled) {
    if (ospf.enabled) w.add(SEP)
    w.comment('BGP：横向 iBGP 经 loopback（同一 AS），上行 eBGP 走直连口')
    w.open(`router bgp ${orTodo(bgp.as)}`)
    w.add('synchronization disable')
    w.add(`bgp router-id ${orTodo(bgp.routerId)}`)

    if (bgp.ibgp.length > 0) {
      w.add('neighbor PEER-IBGP peer-group')
      if (bgp.as !== undefined) w.add(`neighbor PEER-IBGP remote-as ${bgp.as}`)
      w.add('neighbor PEER-IBGP activate')
      w.add('neighbor PEER-IBGP next-hop-self')
      w.add(`neighbor PEER-IBGP update-source ${bgp.ibgp[0]?.updateSource ?? 'loopback0'}`)
      for (const p of bgp.ibgp) w.add(`neighbor ${p.address} peer-group PEER-IBGP`)
    }
    if (bgp.ebgp.length > 0) {
      w.add('neighbor PEER-EBGP peer-group')
      for (const p of bgp.ebgp) {
        if (p.as !== undefined) w.add(`neighbor ${p.address} remote-as ${p.as}`)
        w.add(`neighbor ${p.address} peer-group PEER-EBGP`)
      }
    }

    for (const n of bgp.networks) w.add(`network ${n.ip} ${prefixToMask(n.prefix)}`)
    w.add('$')
    w.close()
  }
}


function writeZteGateways(w: CfgWriter, intent: SwitchIntent): void {
  const gateways = planGateways(intent)
  if (gateways.length === 0) return
  w.blank()
  w.section('VLAN-IF Anycast 业务网关')
  for (const gateway of gateways.filter((item) => item.dhcpServers?.length)) {
    w.open(`ip dhcp relay server group ${gateway.id}`)
    w.add('algorithm forward-all')
    w.add(`description ${gateway.name}`)
    gateway.dhcpServers!.forEach((server, index) => w.add(`server ${index + 1} ${server}`))
    w.add('exit')
    w.close()
  }
  if (gateways.some((gateway) => gateway.dhcpServers?.length)) {
    w.enter('dhcp')
    w.add('enable')
    w.add('relay forward release unrestricted')
    for (const gateway of gateways.filter((item) => item.dhcpServers?.length)) {
      w.enter(`interface vlan${gateway.id}`)
      w.add('mode relay')
      w.add(`relay server group ${gateway.id}`)
      w.add('relay forward reply unrestricted')
      w.add(`relay agent ${orTodo(gateway.vrrpVirtualIp ?? gateway.ip)}`)
      w.leave('exit')
    }
    w.leave('exit')
  }
  for (const gateway of gateways) {
    w.open(`interface vlan${gateway.id}`)
    w.add(`description ${gateway.name}`)
    if (gateway.mtu) w.add(`ip mtu ${gateway.mtu}`)
    if (gateway.vrrpVirtualIp) {
      w.add(`ip address ${gateway.vrrpVirtualIp} ${prefixToMask(gateway.prefix)}`)
      w.add(`ip address ${orTodo(gateway.ip)} ${prefixToMask(gateway.prefix)} secondary extra-mc-lag`)
    } else {
      w.add(`ip address ${orTodo(gateway.ip)} ${prefixToMask(gateway.prefix)}`)
    }
    w.add(`interface mac-address ${gateway.anycastMac} anycast`)
    w.add('$')
    w.close()
  }
}


function writeZteUnusedPorts(w: CfgWriter, intent: SwitchIntent): void {
  const ports = planUnusedPorts(intent)
  if (ports.length === 0) return
  w.blank()
  w.section('未使用端口（默认 shutdown）')
  const basis = panelBasis(intent)
  if (basis) w.comment(basis)
  for (const port of ports) {
    w.open(`interface ${port}`)
    w.add('description Unused-Shutdown')
    w.add('shutdown')
    w.add('$')
    w.close()
  }
}
