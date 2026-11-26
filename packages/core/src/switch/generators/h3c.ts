// H3C Comware —— 默认标准配置生成器
//
// 依据：参考规划 h3c_sw_cloud 华三DC系列 ASW/业务网 模板。
// 与华为的主要差异：
//  · 管理口 M-Gi0/0/0；管理 VRF 之外另建 Mlag-KeepAliveLink VRF（心跳独立）
//  · 本地用户 local-user ... class manage + authorization-attribute user-role
//  · 密码策略 password-control；SSH 用 public-key local create rsa + ssh server enable
//  · M-LAG 用 m-lag system-mac / system-number / peer-link，聚合口为 Bridge-Aggregation
//  · 参考模板未提供 SNMPv3 段，故本生成器不输出未经验证的 SNMP 语法

import { PRESET, defaultVlansFor, TODO, mlagEnabled, privilegeOfRole } from '../presets'
import { vlanScopeHint } from '../best-practice'
import { isValidVlanId } from '../../limits'
import { CfgWriter, SEP, noteReferenceVlans, orTodo, prefixToMask, writeFooter, writeHeader } from '../writer'
import { composePlanes } from '../config-planes'
import { interfaceToward, panelBasis, planBgp, planBundles, planL3Links, planOspf, planUnusedPorts, prefixToWildcard } from '../plan'
import { planGateways } from '../gateway'
import type { LocalUser, MgmtConfig, SwitchIntent } from '../types'

/** H3C 用户角色：管理员 network-admin，操作员/审计按最小权限收敛到 network-operator */
function h3cRole(u: LocalUser): string {
  return u.role === 'admin' ? 'network-admin' : 'network-operator'
}

export function generateH3cDefaults(intent: SwitchIntent): string {
  const w = new CfgWriter(composePlanes(intent))
  const mgmt: MgmtConfig = intent.mgmt ?? {}
  const vrf = mgmt.vrf ?? PRESET.mgmtVrf
  const mlag = mlagEnabled(intent)
  const MLAG_VRF = intent.mlag?.keepAliveVrf ?? 'Mlag-KeepAliveLink'

  writeHeader(w, intent, {
    outOfScope: 'NQA/BFD、IPv6 路由',
  })

  w.blank()
  w.add('system-view')
  w.add(`sysname ${intent.hostname}`)

  // ---------- 管理平面 ----------
  w.blank()
  w.section('管理平面')

  w.comment('管理 VRF（RD/RT 取参考模板，按本项目规划调整）')
  w.open(`ip vpn-instance ${vrf}`)
  w.add(`route-distinguisher ${mgmt.rd ?? PRESET.rd}`)
  w.add(`vpn-target ${mgmt.rt ?? PRESET.rt} import-extcommunity`)
  w.add(`vpn-target ${mgmt.rt ?? PRESET.rt} export-extcommunity`)
  w.add('quit')
  w.close()

  if (mlag && MLAG_VRF !== vrf) {
    w.add(SEP)
    w.comment('M-LAG 心跳独立 VRF（华三模板要求与业务隔离）')
    w.open(`ip vpn-instance ${MLAG_VRF}`)
    w.add('route-distinguisher 2:1')
    w.add('vpn-target 2:1 import-extcommunity')
    w.add('vpn-target 2:1 export-extcommunity')
    w.add('quit')
    w.close()
  }

  w.add(SEP)
  w.open('interface M-Gi0/0/0')
  w.add('description Out-of-band management')
  w.add(`ip binding vpn-instance ${vrf}`)
  w.add(`ip address ${orTodo(mgmt.ip)} ${prefixToMask(mgmt.prefix)}`)
  w.add('quit')
  w.close()

  w.add(SEP)
  w.add(`ip route-static vpn-instance ${vrf} 0.0.0.0 0.0.0.0 ${orTodo(mgmt.routeNextHop ?? mgmt.gateway)}`)

  w.add(SEP)
  w.comment('LoopBack0：路由 ID')
  w.open('interface LoopBack0')
  w.add('description RouteID')
  w.add(`ip address ${orTodo(intent.loopback?.ip)} 32`)
  w.add('quit')
  w.close()

  // ---------- AAA 与 SSH ----------
  w.blank()
  w.section('AAA 与 SSH')

  w.comment('密码策略（aging 取参考模板 3600，按项目策略核对单位与时长）')
  w.add('password-control enable network-class')
  w.add('password-control aging 3600')
  w.add('password-control length 8')
  w.add('password-control complexity same-character check')
  w.add('password-control login-attempt 5 lock-time 15')
  w.open('user-group system')
  w.add('quit')
  w.close()

  w.add(SEP)
  w.comment('三权分立账号；password simple 为模板写法，建议改用 password hash')
  w.comment('注：参考模板把操作员也配为 network-admin，此处按最小权限收紧为 network-operator')
  for (const u of intent.aaa?.users ?? []) {
    w.open(`local-user ${u.name} class manage`)
    w.add(`password simple ${orTodo(u.password)}`)
    w.add('service-type ssh')
    w.add(`authorization-attribute user-role ${h3cRole(u)}`)
    w.add('quit')
    w.close()
  }
  w.comment(`权限级别参考：管理员 3 / 操作员 2 / 审计 1（华为语义，H3C 侧由 user-role 决定）`)
  for (const u of intent.aaa?.users ?? []) {
    w.comment(`  ${u.name} → level ${u.privilege ?? privilegeOfRole(u.role)}`)
  }

  if (intent.ssh?.enabled === false) {
    w.comment('SSH 已显式关闭，跳过密钥与用户线配置')
  } else {
    w.add(SEP)
    w.comment('RSA 主机密钥为交互式生成命令')
    w.add('public-key local create rsa')
    w.add('ssh server enable')

    w.add(SEP)
    w.comment('Console 用户线（华三模板用 line class aux）')
    w.open('line class aux')
    w.add('authentication-mode password')
    w.add(`set authentication password ${orTodo(intent.ssh?.consolePassword)}`)
    w.add('quit')
    w.close()

    const vty = intent.ssh?.vtyRange ?? { start: PRESET.vtyStart, end: PRESET.vtyEnd + 1 }
    w.add(SEP)
    w.comment('VTY 用户线：仅允许 SSH，走 AAA')
    w.open(`line vty ${vty.start} ${vty.end}`)
    w.add('authentication-mode scheme')
    w.add('protocol inbound ssh')
    w.add('quit')
    w.close()
  }

  // ---------- 系统服务 ----------
  w.blank()
  w.section('系统服务')
  w.add('lldp enable')
  w.add('dhcp enable')
  w.add('ntp-service enable')
  w.add('clock protocol ntp')
  const tz = mgmt.timezone ?? PRESET.timezone
  const tzOffset = mgmt.timezoneOffset ?? (mgmt.timezone ? TODO : PRESET.timezoneOffset)
  w.add(`clock timezone ${tz} add ${tzOffset}`)
  const ntpServers = mgmt.ntpServers ?? []
  if (ntpServers.length > 0) for (const s of ntpServers) w.add(`ntp-service unicast-server ${s} vpn-instance ${vrf}`)
  else w.add(`ntp-service unicast-server ${TODO} vpn-instance ${vrf}`)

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
    for (const v of vlans) {
      w.open(`vlan ${v.id}`)
      w.add(`name ${v.name}`)
      w.add('quit')
      w.close()
    }
  }

  writeH3cGateways(w, intent)

  // ---------- 二层防护 ----------
  w.blank()
  w.section('二层防护')
  w.comment('stp instance 0 root primary 仅根桥（核心/汇聚）需要；接入设备请删除本行')
  if (intent.l2?.stpMode) w.add(`stp mode ${intent.l2.stpMode}`)
  w.add('stp instance 0 root primary')
  w.add('stp global enable')
  w.add('stp tc-protection')
  if (intent.l2?.bpduProtection !== false) w.add('stp bpdu-protection')
  w.add(`mac-address aging-time ${intent.l2?.macAgingSeconds ?? PRESET.macAgingSeconds}`)

  // ---------- M-LAG ----------
  w.blank()
  w.section('M-LAG')
  if (!mlag) {
    w.comment('未启用 M-LAG（缺心跳参数或显式关闭），本段跳过')
  } else {
    const m = intent.mlag ?? {}
    w.comment(MLAG_VRF === vrf ? '心跳口：独立接口 + 复用管理 VRF' : '心跳口：独立接口 + 独立 VRF')
    w.open(`interface ${orTodo(m.keepAliveInterface)}`)
    w.add('port link-mode route')
    w.add(`ip binding vpn-instance ${MLAG_VRF}`)
    w.add('description Mlag-KeepAlive')
    w.add(`ip address ${orTodo(m.keepAliveIp)} ${prefixToMask(m.keepAlivePrefix ?? mgmt.prefix)}`)
    w.add('quit')
    w.close()

    w.add(SEP)
    w.comment('M-LAG 参数')
    w.add(`m-lag role priority ${orTodo(m.priority)}`)
    w.add(`m-lag system-mac ${orTodo(m.systemMac)}`)
    w.add(`m-lag system-number ${orTodo(m.systemNumber)}`)
    w.add(`m-lag system-priority ${m.systemPriority ?? 10000}`)
    w.add('m-lag standalone enable')
    w.add(`m-lag keepalive ip destination ${orTodo(m.peerKeepAliveIp)} source ${orTodo(m.keepAliveIp)} vpn-instance ${MLAG_VRF}`)
    w.add(`m-lag mad exclude interface ${orTodo(m.keepAliveInterface)}`)
    w.add('m-lag restore-delay 300')

    w.add(SEP)
    w.comment('peer-link：Bridge-Aggregation + port m-lag peer-link')
    w.open(`interface Bridge-Aggregation ${m.peerLinkTrunkId ?? PRESET.peerLinkTrunkId}`)
    w.add('description To-PeerLink')
    w.add('port m-lag peer-link 1')
    w.add('port link-type trunk')
    w.add('port trunk permit vlan all')
    w.add('undo port trunk permit vlan 1')
    w.add('quit')
    w.close()

    const ports = m.peerLinkPorts ?? []
    if (ports.length > 0) {
      w.add(SEP)
      w.comment('peer-link 物理成员口')
      w.open(`interface range ${ports.join(' ')}`)
      w.add(`port link-aggregation group ${m.peerLinkTrunkId ?? PRESET.peerLinkTrunkId}`)
      w.add('quit')
      w.close()
    }
  }

  writeH3cPorts(w, intent)
  writeH3cUnusedPorts(w, intent)
  writeH3cRouting(w, intent)

  w.blank()
  w.add('return')
  w.comment('核对无误后保存：save force')

  w.endPlanes()

  writeFooter(w, intent)
  return w.toString()
}

/** 端口平面：聚合口 Bridge-Aggregation + 三层互联口（port link-mode route） */
function writeH3cPorts(w: CfgWriter, intent: SwitchIntent): void {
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
        : `聚合口 ${b.trunkId}：M-LAG 双归（m-lag group ${b.mlagId}）`,
    )
    if (b.memberPorts.length > 0) {
      w.open(`interface range ${b.memberPorts.join(' ')}`)
      w.add(`port link-aggregation group ${b.trunkId}`)
      w.add('quit')
      w.close()
    } else {
      w.comment(`聚合口 ${b.trunkId} 的物理成员口未提供：${TODO}`)
    }

    w.open(`interface Bridge-Aggregation ${b.trunkId}`)
    if (b.description) w.add(`description ${b.description}`)
    w.add('link-aggregation mode dynamic')
    if (b.mode === 'access') {
      w.add('port link-type access')
      w.add(`port access vlan ${b.pvid !== undefined ? b.pvid : TODO}`)
    } else {
      w.add('port link-type trunk')
      w.add(`port trunk permit vlan ${b.allowVlans.length > 0 ? b.allowVlans.join(' ') : TODO}`)
      w.add('undo port trunk permit vlan 1')
      if (b.pvid !== undefined) w.add(`port trunk pvid vlan ${b.pvid}`)
    }
    if (b.mlagId !== undefined) w.add(`port m-lag group ${b.mlagId}`)
    w.add('quit')
    w.close()
  }

  for (const [li, l] of links.entries()) {
    if (li > 0 || bundles.length > 0) w.add(SEP)
    w.comment(l.peerHostname ? `三层互联口：To ${l.peerHostname}` : '三层互联口')
    w.open(`interface ${l.interface}`)
    w.add('port link-mode route')
    if (l.peerHostname) w.add(`description To_${l.peerHostname}`)
    w.add(`ip address ${l.ip} ${prefixToMask(l.prefix)}`)
    w.add('quit')
    w.close()
  }
}

/** 路由平面：OSPF（vlan 接口 p2p）+ iBGP 经 loopback + eBGP 直连口 */
function writeH3cRouting(w: CfgWriter, intent: SwitchIntent): void {
  const ospf = planOspf(intent)
  const bgp = planBgp(intent)
  if (!ospf.enabled && !bgp.enabled) return

  w.blank()
  w.section('路由平面')
  w.comment('模型：M-LAG 横连跑 OSPF 传 loopback 路由，再经 loopback 建 iBGP；上行用直连口建 eBGP')

  if (ospf.enabled) {
    w.comment('OSPF 互联 VLAN：M-LAG peer-link 上跑 p2p（项目级参数）')
    if (isValidVlanId(ospf.interlinkVlan)) {
      w.open(`vlan ${ospf.interlinkVlan}`)
      w.add('name Ospf-Link')
      w.add('quit')
      w.close()

      w.open(`interface vlan ${ospf.interlinkVlan}`)
      w.add('description OSPF-Link')
      w.add(`ip address ${orTodo(ospf.interlinkIp)} ${prefixToMask(ospf.interlinkPrefix)}`)
      w.add('ospf network-type p2p')
      w.add('quit')
      w.close()
    } else {
      w.comment(`OSPF 互联 VLAN 未提供或越界：vlan ${TODO}（项目级参数，禁止猜）`)
    }

    w.add(SEP)
    w.open(`ospf ${ospf.processId} router-id ${orTodo(ospf.routerId)}`)
    w.add('non-stop-routing')
    w.add('silent-interface all')
    w.add(`undo silent-interface vlan ${isValidVlanId(ospf.interlinkVlan) ? ospf.interlinkVlan : TODO}`)
    w.add('spf-schedule-interval 10')
    w.add('bandwidth-reference 100000')
    w.enter(`area ${ospf.area}`)
    for (const n of ospf.networks) w.add(`network ${n.ip} ${prefixToWildcard(n.prefix) ?? TODO}`)
    w.leave('quit')
    w.add('quit')
    w.close()
  }

  if (bgp.enabled) {
    if (ospf.enabled) w.add(SEP)
    w.comment('BGP：横向 iBGP 经 loopback（同一 AS），上行 eBGP 走直连口')
    w.open(`bgp ${orTodo(bgp.as)}`)
    w.add(`router-id ${orTodo(bgp.routerId)}`)

    if (bgp.ibgp.length > 0) {
      w.add('group PEER-IBGP internal')
      w.add('peer PEER-IBGP connect-interface LoopBack0')
      for (const p of bgp.ibgp) {
        if (p.as !== undefined) w.add(`peer ${p.address} as-number ${p.as}`)
        w.add(`peer ${p.address} group PEER-IBGP`)
      }
    }
    if (bgp.ebgp.length > 0) {
      w.add('group PEER-EBGP external')
      for (const p of bgp.ebgp) {
        if (p.as !== undefined) w.add(`peer ${p.address} as-number ${p.as}`)
        w.add(`peer ${p.address} group PEER-EBGP`)
        w.add(`peer ${p.address} connect-interface ${p.updateSource ?? interfaceToward(intent, p.address) ?? TODO}`)
      }
    }

    w.enter('address-family ipv4 unicast')
    if (bgp.ibgp.length > 0) {
      w.add('peer PEER-IBGP enable')
      w.add('peer PEER-IBGP next-hop-local')
      if (bgp.ibgp.some((p) => p.defaultRouteAdvertise)) w.add('peer PEER-IBGP default-route-advertise')
    }
    if (bgp.ebgp.length > 0) {
      w.add('peer PEER-EBGP enable')
      if (bgp.ebgp.some((p) => p.defaultRouteAdvertise)) w.add('peer PEER-EBGP default-route-advertise')
    }
    for (const p of [...bgp.ibgp, ...bgp.ebgp]) w.add(`peer ${p.address} enable`)
    for (const n of bgp.networks) w.add(`network ${n.ip} ${prefixToMask(n.prefix)}`)
    w.leave('quit')
    w.add('quit')
    w.close()
  }
}


function writeH3cGateways(w: CfgWriter, intent: SwitchIntent): void {
  const gateways = planGateways(intent)
  if (gateways.length === 0) return
  w.blank()
  w.section('VLAN-IF 业务网关')
  for (const gateway of gateways) {
    w.open(`interface vlan ${gateway.id}`)
    w.add(`description ${gateway.name}`)
    if (gateway.mtu) w.add(`mtu ${gateway.mtu}`)
    w.add(`ip address ${orTodo(gateway.ip)} ${prefixToMask(gateway.prefix)}`)
    if (gateway.vrrpVirtualIp) {
      w.add(`vrrp vrid ${gateway.vrrpVrid} virtual-ip ${gateway.vrrpVirtualIp}`)
      if (gateway.vrrpPriority !== undefined) w.add(`vrrp vrid ${gateway.vrrpVrid} priority ${gateway.vrrpPriority}`)
    }
    if (gateway.dhcpServers?.length) {
      w.add('dhcp select relay')
      w.add(`dhcp relay server-address ${gateway.dhcpServers.join(' ')}`)
    }
    w.add('quit')
    w.close()
  }
}


function writeH3cUnusedPorts(w: CfgWriter, intent: SwitchIntent): void {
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
    w.add('quit')
    w.close()
  }
}
