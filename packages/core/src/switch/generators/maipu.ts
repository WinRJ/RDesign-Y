// 迈普 MPOS —— 默认标准配置生成器
//
// 依据：参考规划 maipu_sw_cloud 三网分离模板 ASW/管理网/云管理。
// 与华为的主要差异：
//  · 命令风格接近 Cisco：ip vrf / ip vrf forwarding / interface dc0
//  · 角色与用户分离：role + local-user ... class manager + user-role
//  · SSH 只需 ip ssh server；聚合口为 link-aggregation<ID>
//  · M-LAG 为 mlag domain + node id + keepalive ip，缺省复用管理口与 MGMT VRF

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
import type { LocalUser, MgmtConfig, SwitchIntent } from '../types'

/** 迈普角色 → 权限（参考模板：操作员 privilege 5，审计员 privilege 1，管理员不给显式级别） */
function maipuPrivilege(u: LocalUser): number | undefined {
  if (u.role === 'operator') return 5
  if (u.role === 'audit') return 1
  return undefined
}

function maipuRole(u: LocalUser): string {
  if (u.role === 'admin') return 'network-admin'
  if (u.role === 'audit') return 'audit-admin'
  return 'network-operator'
}

export function generateMaipuDefaults(intent: SwitchIntent): string {
  const w = new CfgWriter(composePlanes(intent))
  const mgmt: MgmtConfig = intent.mgmt ?? {}
  const vrf = mgmt.vrf ?? PRESET.mgmtVrf
  const mlag = mlagEnabled(intent)
  const trunkId = intent.mlag?.peerLinkTrunkId ?? PRESET.peerLinkTrunkId

  writeHeader(w, intent, {
    outOfScope: 'NQA/BFD、IPv6 路由',
  })

  w.blank()
  w.add('enable')
  w.add('config terminal')
  w.add(`hostname ${intent.hostname}`)

  // ---------- 管理平面 ----------
  w.blank()
  w.section('管理平面')
  w.comment('管理 VRF（RD/RT 取参考模板，按本项目规划调整）')
  w.open(`ip vrf ${vrf}`)
  w.add(`rd ${mgmt.rd ?? '1000:1'}`)
  w.add(`route-target export ${mgmt.rt ?? '1000:1'}`)
  w.add(`route-target import ${mgmt.rt ?? '1000:1'}`)
  w.add('exit')
  w.close()

  w.add(SEP)
  w.open('interface dc0')
  w.add('description Out-of-band management')
  w.add(`ip vrf forwarding ${vrf}`)
  w.add(`ip address ${orTodo(mgmt.ip)} ${prefixToMask(mgmt.prefix)}`)
  w.add('exit')
  w.close()

  w.add(SEP)
  w.add(`ip route vrf ${vrf} 0.0.0.0 0.0.0.0 ${orTodo(mgmt.routeNextHop ?? mgmt.gateway)} name mgmt_route`)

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
  w.comment('角色定义（参考模板四角色，未使用的角色可删除）')
  for (const role of [
    ['audit-admin', 'audit admin'],
    ['network-admin', 'network admin'],
    ['network-operator', 'network operator'],
    ['security-admin', 'security admin'],
  ]) {
    w.open(`role ${role[0]}`)
    w.add(`description ${role[1]}`)
    w.add('exit')
    w.close()
  }

  w.add(SEP)
  w.comment('三权分立账号：口令、有效期按项目策略核对（参考模板 2160 小时 = 90 天）')
  for (const u of intent.aaa?.users ?? []) {
    w.open(`local-user ${u.name} class manager`)
    w.add('service-type ssh')
    w.add(`user-role ${maipuRole(u)}`)
    w.add(`password 0 ${orTodo(u.password)}`)
    w.add('password-control livetime 2160')
    w.add('password-control max-try-time 5')
    const priv = maipuPrivilege(u)
    if (priv !== undefined) w.add(`privilege ${priv}`)
    w.add('exit')
    w.close()
  }

  w.add(SEP)
  w.comment('密码复杂度策略')
  w.add('password-control complexity min-length 8')
  w.add('password-control complexity composition type-number 3')
  w.add('password-control complexity with user-name-check')
  w.add(`enable password ${intent.ssh?.enablePassword ?? TODO}`)

  if (intent.ssh?.enabled === false) {
    w.comment('SSH 已显式关闭，跳过 SSH 与用户线配置')
  } else {
    w.add(SEP)
    w.add('ip ssh server')

    const vty = intent.ssh?.vtyRange ?? { start: PRESET.vtyStart, end: PRESET.vtyEnd + 1 }
    w.add(SEP)
    w.comment('Console 用户线')
    w.open('line con 0')
    w.add('exec-timeout 600 0')
    w.add(`password ${orTodo(intent.ssh?.consolePassword)}`)
    w.add('login password')
    w.add('exit')
    w.close()

    w.add(SEP)
    w.comment('VTY 用户线：仅允许 SSH，走 AAA')
    w.open(`line vty ${vty.start} ${vty.end}`)
    w.add('exec-timeout 600 0')
    w.add('privilege level 15')
    w.add('protocol input ssh')
    w.add('login aaa')
    w.add('exit')
    w.close()
  }

  // ---------- 系统服务 ----------
  w.blank()
  w.section('系统服务')
  w.add('lldp run')
  w.add('lldp mode-ap')
  w.add('ip dhcp server enable-unicast')
  const tz = mgmt.timezone ?? PRESET.timezone
  const tzHours = hourOffset(mgmt.timezoneOffset ?? (mgmt.timezone ? undefined : PRESET.timezoneOffset))
  w.comment('时区：迈普模板用整小时偏移写法（Beijing 8）')
  w.add(`clock timezone ${tz} ${tzHours}`)
  w.add('ntp enable')
  const ntpServers = mgmt.ntpServers ?? []
  if (ntpServers.length > 0) for (const s of ntpServers) w.add(`ntp server vrf ${vrf} ${s} source dc0`)
  else w.add(`ntp server vrf ${vrf} ${TODO} source dc0`)

  // ---------- SNMP ----------
  w.blank()
  w.section('SNMPv3')
  const snmp = intent.snmp ?? {}
  if (snmp.version === 'v2c') {
    w.comment('首期仅提供 SNMPv3 模板；v2c 需按项目安全规范补充 community 与 ACL')
  } else {
    w.add('snmp-server start')
    w.add(`snmp-server contact ${snmp.contact ?? TODO}`)
    w.add('snmp-server view ISO 1 include')
    for (const oid of ['1.2', '1.0.8802', '1.1.2', '1.3.111', '1.3.6.1']) w.add(`snmp-server view default ${oid} include`)
    const group = snmp.group ?? PRESET.snmpGroup
    w.add(`snmp-server group ${group} v3 noauth read ISO notify ISO`)
    w.add(`snmp-server group ${group} v3 authpriv read default write default notify default`)
    w.add(
      `snmp-server user ${snmp.user ?? PRESET.snmpUser} ${group} v3 auth ${
        snmp.authProtocol ?? PRESET.snmpAuthProtocol
      } ${orTodo(snmp.authPassword)} encrypt aes ${orTodo(snmp.privPassword)}`,
    )
  }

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
    for (const v of vlans) {
      w.open(`vlan ${v.id}`)
      w.add(`name ${v.name}`)
      w.add('exit')
      w.close()
    }
  }

  writeMaipuGateways(w, intent)

  // ---------- 二层防护 ----------
  w.blank()
  w.section('二层防护')
  w.add('arp local-announce enable')
  w.add('spanning-tree enable')
  w.add(`mac-address aging-time ${intent.l2?.macAgingSeconds ?? PRESET.macAgingSeconds}`)
  w.comment('mac-address software-learning 需保存并重启后生效')
  w.add('mac-address software-learning enable')

  // ---------- M-LAG ----------
  w.blank()
  w.section('M-LAG')
  if (!mlag) {
    w.comment('未启用 M-LAG（缺心跳参数或显式关闭），本段跳过')
  } else {
    const m = intent.mlag ?? {}
    w.comment('心跳复用管理口与 MGMT VRF（独立心跳口见参考模板注释）')
    w.open(`mlag domain ${orTodo(m.domainId)}`)
    w.add(`node id ${orTodo(m.systemNumber)}`)
    w.comment('优先级越小越优，两台必须不同')
    w.add(`node role-priority ${orTodo(m.priority)}`)
    w.add(`keepalive ip destination ${orTodo(m.peerKeepAliveIp)} source ${orTodo(m.keepAliveIp ?? mgmt.ip)} vrf ${vrf}`)
    w.add('exit')
    w.close()

    w.add(SEP)
    w.comment('peer-link 聚合组与物理成员口')
    w.add(`link-aggregation ${trunkId} mode lacp`)
    for (const p of m.peerLinkPorts ?? []) {
      w.open(`interface ${p}`)
      w.add('mtu 12288')
      w.add(`link-aggregation ${trunkId} active`)
      w.add('exit')
      w.close()
    }
    if (!m.peerLinkPorts?.length) w.comment(`peer-link 物理成员口未提供：${TODO}`)

    w.add(SEP)
    w.open(`interface link-aggregation${trunkId}`)
    w.add('description To-PeerLink')
    w.add('switchport mode trunk')
    w.add('switchport trunk allowed vlan add 2-4094')
    w.add('no switchport trunk allowed vlan 1')
    w.add('switchport trunk pvid vlan 4094')
    w.add('mlag peer-link')
    w.add('exit')
    w.close()
  }

  writeMaipuPorts(w, intent)
  writeMaipuUnusedPorts(w, intent)
  writeMaipuRouting(w, intent)

  w.blank()
  w.add('end')
  w.comment('核对无误后保存：write')

  w.endPlanes()

  writeFooter(w, intent)
  return w.toString()
}

/** 端口平面：link-aggregation + 成员口 link-aggregation N active + 三层口 no switchport */
function writeMaipuPorts(w: CfgWriter, intent: SwitchIntent): void {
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
        : `聚合口 ${b.trunkId}：M-LAG 双归（mlag group ${b.mlagId}）`,
    )
    w.add(`link-aggregation ${b.trunkId} mode lacp`)
    if (b.memberPorts.length > 0) {
      for (const p of b.memberPorts) {
        w.open(`interface ${p}`)
        w.add(`link-aggregation ${b.trunkId} active`)
        w.add('exit')
        w.close()
      }
    } else {
      w.comment(`聚合口 ${b.trunkId} 的物理成员口未提供：${TODO}`)
    }

    w.open(`interface link-aggregation${b.trunkId}`)
    if (b.description) w.add(`description ${b.description}`)
    if (b.mode === 'access') {
      w.add('switchport mode access')
      w.add(`switchport access vlan ${b.pvid !== undefined ? b.pvid : TODO}`)
    } else {
      w.add('switchport mode trunk')
      // 模板中 add 只出现过单 VLAN 写法，多 VLAN 逐条 add 是最安全的等价形式
      for (const v of b.allowVlans) w.add(`switchport trunk allowed vlan add ${v}`)
      if (b.allowVlans.length === 0) w.add(`switchport trunk allowed vlan add ${TODO}`)
      w.add('no switchport trunk allowed vlan 1')
      if (b.pvid !== undefined) w.add(`switchport trunk pvid vlan ${b.pvid}`)
    }
    if (b.mlagId !== undefined) w.add(`mlag group ${b.mlagId}`)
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
    w.add('exit')
    w.close()
  }
}

/** 路由平面：router ospf（被动接口 + 互联 VLAN）/ router bgp（peer-group） */
function writeMaipuRouting(w: CfgWriter, intent: SwitchIntent): void {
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
      w.add('ip ospf network point-to-point')
      w.add('exit')
      w.close()
    } else {
      w.comment(`OSPF 互联 VLAN 未提供或越界：vlan ${TODO}（项目级参数，禁止猜）`)
    }

    w.add(SEP)
    w.open(`router ospf ${ospf.processId}`)
    w.add(`router-id ${orTodo(ospf.routerId)}`)
    w.add('passive-interface default')
    w.add(`no passive-interface vlan${isValidVlanId(ospf.interlinkVlan) ? ospf.interlinkVlan : TODO}`)
    for (const n of ospf.networks) {
      w.add(`network ${n.ip} ${prefixToWildcard(n.prefix) ?? TODO} area ${ospf.area}`)
    }
    w.add('exit')
    w.close()
  }

  if (bgp.enabled) {
    if (ospf.enabled) w.add(SEP)
    w.comment('BGP：横向 iBGP 经 loopback（同一 AS），上行 eBGP 走直连口')
    w.open(`router bgp ${orTodo(bgp.as)}`)
    w.add('no auto-summary')
    w.add('no synchronization')
    w.add(`bgp router-id ${orTodo(bgp.routerId)}`)

    if (bgp.ibgp.length > 0) {
      w.add('neighbor PEER-IBGP peer-group')
      if (bgp.as !== undefined) w.add(`neighbor PEER-IBGP remote-as ${bgp.as}`)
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

    w.enter('address-family ipv4 unicast')
    for (const n of bgp.networks) w.add(`network ${n.ip} ${prefixToMask(n.prefix)}`)
    w.leave('exit')
    w.add('exit')
    w.close()
  }
}


function writeMaipuGateways(w: CfgWriter, intent: SwitchIntent): void {
  const gateways = planGateways(intent)
  if (gateways.length === 0) return
  w.blank()
  w.section('VLAN-IF 业务网关')
  for (const gateway of gateways) {
    w.open(`interface vlan${gateway.id}`)
    w.add(`description ${gateway.name}`)
    if (gateway.mtu) {
      w.add('jumbo-frame enable')
      w.add(`mtu ${gateway.mtu}`)
    }
    w.add(`ip address ${orTodo(gateway.ip)} ${orTodo(gateway.prefix)}`)
    if (gateway.vrrpVirtualIp) {
      w.add(`vrrp ${gateway.vrrpVrid} ip ${gateway.vrrpVirtualIp}`)
      if (gateway.vrrpPriority !== undefined) w.add(`vrrp ${gateway.vrrpVrid} priority ${gateway.vrrpPriority}`)
      w.add(`vrrp ${gateway.vrrpVrid} static`)
    }
    if (gateway.dhcpServers?.length) {
      w.add('ip dhcp relay')
      w.add(`ip dhcp relay server-address ${gateway.dhcpServers.join(' ')}`)
    }
    w.add('exit')
    w.close()
  }
}


function writeMaipuUnusedPorts(w: CfgWriter, intent: SwitchIntent): void {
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
    w.add('exit')
    w.close()
  }
}
