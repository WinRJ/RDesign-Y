// 锐捷 RGOS —— 默认标准配置生成器
//
// 依据：参考规划 ruijie_sw_cloud 三网融合模板 ASW/融合网。
// 与华为的主要差异：
//  · ip vrf + ip vrf forwarding；管理口 Mgmt 0
//  · AAA new-model + username privilege（15/4/1），无 local-user
//  · 密码策略 password policy；SSH 需 enable service ssh-server + 生成 ed25519 密钥
//  · M-LAG 为 vap domain（含 data-sync / peer-keepalive 双通道），聚合口为 AggregatePort

import { PRESET, defaultVlansFor, mlagEnabled } from '../presets'
import { vlanScopeHint } from '../best-practice'
import { isValidVlanId } from '../../limits'
import {
  CfgWriter,
  SEP,
  hourOffset,
  noteReferenceVlans,
  ph,
  prefixToMask,
  writeFooter,
  writeHeader,
} from '../writer'
import { composePlanes } from '../config-planes'
import { panelBasis, planBgp, planBundles, planL3Links, planOspf, planUnusedPorts, prefixToWildcard } from '../plan'
import { planGateways } from '../gateway'
import type { LocalUser, MgmtConfig, SwitchIntent } from '../types'

/** 锐捷用户名后直接挂 privilege（参考模板：管理员 15 / 操作员 4 / 审计员 1） */
function ruijiePrivilege(u: LocalUser): number {
  if (u.role === 'admin') return 15
  if (u.role === 'operator') return 4
  return 1
}

export function generateRuijieDefaults(intent: SwitchIntent): string {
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
  w.comment('管理 VRF（RD/RT 取参考模板 1000:1，按本项目规划调整）')
  w.open(`ip vrf ${vrf}`)
  w.add(`rd ${mgmt.rd ?? '1000:1'}`)
  w.add(`route-target both ${mgmt.rt ?? '1000:1'}`)
  w.add('exit')
  w.close()

  w.add(SEP)
  w.open('interface Mgmt 0')
  w.add('description Out-of-band management')
  w.add(`ip vrf forwarding ${vrf}`)
  w.add(`ip address ${ph(mgmt.ip, 'mgmtIp')} ${prefixToMask(mgmt.prefix, 'mgmtMask')}`)
  w.add('exit')
  w.close()

  w.add(SEP)
  w.add(`ip route vrf ${vrf} 0.0.0.0 0.0.0.0 ${ph(mgmt.routeNextHop ?? mgmt.gateway, 'mgmtGateway')} name mgmt_route`)

  w.add(SEP)
  w.comment('LoopBack0：路由 ID')
  w.open('interface Loopback0')
  w.add('description RouteID')
  w.add(`ip address ${ph(intent.loopback?.ip, 'loopbackIp')} 255.255.255.255`)
  w.add('exit')
  w.close()

  // ---------- AAA 与 SSH ----------
  w.blank()
  w.section('AAA 与 SSH')
  w.add('aaa new-model')
  w.add('aaa authentication login login-method local')
  w.add('aaa authorization exec exec-method local')

  w.add(SEP)
  w.comment('三权分立账号：管理员 15 / 操作员 4 / 审计员 1（参考模板）')
  for (const u of intent.aaa?.users ?? []) {
    w.add(`username ${u.name} privilege ${ruijiePrivilege(u)} password 0 ${ph(u.password, `${u.name}Password`)}`)
  }

  w.add(SEP)
  w.comment('密码策略')
  w.add('password policy min-size 8')
  w.add('password policy strong')
  w.add('password policy forced-password-modify')
  w.add('password policy life-cycle 90')
  w.add('password policy no-repeat-times 2')
  w.add('service password-encryption')
  w.add(`enable secret 0 ${ph(intent.ssh?.enablePassword, 'enablePassword')}`)

  if (intent.ssh?.enabled === false) {
    w.comment('SSH 已显式关闭，跳过 SSH 与用户线配置')
  } else {
    w.add(SEP)
    w.comment('SSH 服务与 ed25519 主机密钥（交互式生成，按提示确认）')
    w.add('enable service ssh-server')
    w.add('ip ssh version 2')
    w.add('ip scp server enable')
    w.add('crypto key generate ed25519')

    w.add(SEP)
    w.comment('Console 用户线')
    w.open('line console 0')
    w.add('absolute-timeout 600')
    w.add('terminal exec-character-bits 8')
    w.add(`password ${ph(intent.ssh?.consolePassword, 'consolePassword')}`)
    w.add('login password')
    w.add('exit')
    w.close()

    const vty = intent.ssh?.vtyRange ?? { start: PRESET.vtyStart, end: PRESET.vtyEnd }
    w.add(SEP)
    w.comment('VTY 用户线：本地认证 + 授权方法表')
    w.open(`line vty ${vty.start} ${vty.end}`)
    w.add('absolute-timeout 600')
    w.add('terminal exec-character-bits 8')
    w.add('privilege level 15')
    w.add('monitor')
    w.add('login local')
    w.add('login authentication login-method')
    w.add('authorization exec exec-method')
    w.add('exit')
    w.close()
  }

  // ---------- 系统服务 ----------
  w.blank()
  w.section('系统服务')
  w.add('lldp enable')
  w.add('lldp compliance vendor')
  w.add('service dhcp')
  const tz = mgmt.timezone ?? PRESET.timezone
  const tzHours = hourOffset(mgmt.timezoneOffset ?? (mgmt.timezone ? undefined : PRESET.timezoneOffset))
  w.comment('时区：锐捷模板用整小时偏移写法（Beijing 8）')
  w.add(`clock timezone ${tz} ${tzHours}`)
  w.add('clock update-calendar')
  const ntpServers = mgmt.ntpServers ?? []
  if (ntpServers.length > 0) for (const s of ntpServers) w.add(`ntp server vrf ${vrf} ${s} source mgmt 0`)
  else w.add(`ntp server vrf ${vrf} ${ph(undefined, 'ntpServer')} source mgmt 0`)

  // ---------- SNMP ----------
  w.blank()
  w.section('SNMPv3')
  const snmp = intent.snmp ?? {}
  if (snmp.version === 'v2c') {
    w.comment('首期仅提供 SNMPv3 模板；v2c 需按项目安全规范补充 community 与 ACL')
  } else {
    w.add('enable service snmp-agent')
    w.add(`snmp-server contact ${ph(snmp.contact, 'snmpContact')}`)
    w.add('snmp-server view ISO 1 include')
    for (const oid of ['1.2', '1.0.8802', '1.1.2', '1.3.111', '1.3.6.1']) w.add(`snmp-server view default ${oid} include`)
    const group = snmp.group ?? PRESET.snmpGroup
    w.add(`snmp-server group ${group} v3 priv read ISO`)
    w.add(
      `snmp-server user ${snmp.user ?? PRESET.snmpUser} ${group} v3 auth ${
        snmp.authProtocol ?? PRESET.snmpAuthProtocol
      } ${ph(snmp.authPassword, 'snmpAuthPassword')} priv ${snmp.privProtocol ?? PRESET.snmpPrivProtocol} ${ph(snmp.privPassword, 'snmpPrivPassword')}`,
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
  const plannedVlans = (intent.vlans ?? []).filter((v) => isValidVlanId(v.id)).sort((a, b) => a.id - b.id)
  // 未录入清单时用最佳实践的结构默认值：来源是角色—平面归属，不是编造
  const structural = plannedVlans.length === 0
    ? defaultVlansFor(intent).filter((v) => isValidVlanId(v.id)).sort((a, b) => a.id - b.id)
    : []
  const vlans = plannedVlans.length > 0 ? plannedVlans : structural
  if (plannedVlans.length === 0 && structural.length > 0) {
    w.comment('本机未录入 VLAN 清单：以下按 Y云 最佳实践的结构归属生成，VLAN ID 必须按本项目 IP 规划核对')
  }
  if (vlans.length === 0) {
    w.comment('本机不终结任何 VLAN（结构推导为空），按需补一条；不需要请整段删除')
    w.open(`vlan ${ph(undefined, 'vlanId')}`)
    w.add(`name ${ph(undefined, 'vlanName')}`)
    w.add('exit')
    w.close()
    for (const v of vlans) {
      w.open(`vlan ${v.id}`)
      w.add(`name ${v.name}`)
      w.add('exit')
      w.close()
    }
  }


  // ---------- 二层防护 ----------
  w.blank()
  w.section('二层防护')
  w.add('spanning-tree')
  w.add(`mac-address-table aging-time ${intent.l2?.macAgingSeconds ?? PRESET.macAgingSeconds}`)

  // ---------- M-LAG ----------
  w.blank()
  w.section('M-LAG')
  if (intent.mlag?.enabled === false) {
    w.comment('意图里显式关闭 M-LAG（mlag.enabled: false），本段不输出')
  } else {
    const m = intent.mlag ?? {}
    if (!mlag) {
      w.comment('本机未提供心跳参数，按标准骨架输出；单机运行请整段删除')
      w.comment('启用条件：意图里给 mlag.peerKeepAliveIp 或 mlag.peerLinkPorts，或显式 mlag.enabled: true')
    } else {
      w.comment('vap domain：含 data-sync 与 peer-keepalive 双通道')
    }
    w.comment('data-sync 地址取参考模板链路本地对（169.254.255.254/255），多套 M-LAG 并存时需改')
    w.open(`vap domain ${ph(m.domainId, 'mlagDomainId')}`)
    w.add('recover up-delay 30')
    w.comment('优先级越小越优，两台必须不同')
    w.add(`priority ${ph(m.priority, 'mlagPriority')}`)
    w.add('data-sync local 169.254.255.254 peer 169.254.255.255')
    w.add(`peer-keepalive local ${ph(m.keepAliveIp ?? mgmt.ip, 'mgmtIp')} peer ${ph(m.peerKeepAliveIp, 'peerKeepAliveIp')}`)
    w.add('dual-active auto recovery')
    w.add('exit')
    w.close()

    w.add(SEP)
    w.comment('peer-link 聚合组与物理成员口')
    w.add(`interface AggregatePort ${trunkId}`)
    w.add('exit')
    for (const p of m.peerLinkPorts ?? []) {
      w.open(`interface ${p}`)
      w.add(`port-group ${trunkId}`)
      w.add('exit')
      w.close()
    }
    if (!m.peerLinkPorts?.length) {
      w.open(`interface ${ph(undefined, 'peerLinkPorts')}`)
      w.add(`port-group ${trunkId}`)
      w.add('exit')
      w.close()
    }

    w.add(SEP)
    w.open(`interface AggregatePort ${trunkId}`)
    w.add('description To-PeerLink')
    w.add('load-interval 30')
    w.add('no mac-address-learning')
    w.add('switchport mode trunk')
    w.add('switchport trunk native vlan 4094')
    w.add('switchport trunk allowed vlan only 2-4094')
    w.add('peer-link')
    w.add('exit')
    w.close()
  }

  writeRuijiePorts(w, intent)
  writeRuijieRouting(w, intent)
  writeRuijieGateways(w, intent)
  writeRuijieUnusedPorts(w, intent)

  w.blank()
  w.add('end')
  w.comment('核对无误后保存：write')

  w.endPlanes()

  writeFooter(w, intent)
  return w.toString()
}

/**
 * 端口平面：AggregatePort + 成员口 port-group + 三层口 no switchport。
 * M-LAG 双归在锐捷上不是“聚合口绑组”，而是各聚合口加入自己的 vap 组（模板：`vap 1`），
 * 因此按 mlagId 生成 vap 组号，不臆造 `mlag group`。
 */
function writeRuijiePorts(w: CfgWriter, intent: SwitchIntent): void {
  const bundles = planBundles(intent)
  const links = planL3Links(intent)

  w.blank()
  w.section('端口平面')
  if (bundles.length === 0 && links.length === 0) {
    w.comment('本机未提供端口规划，按标准骨架输出；不需要请整段删除')
  }

  for (const [bi, b] of bundles.entries()) {
    if (bi > 0) w.add(SEP)
    w.comment(
      b.mlagId === undefined
        ? `聚合口 ${b.trunkId}：单机聚合`
        : `聚合口 ${b.trunkId}：M-LAG 双归（加入 vap 域 ${intent.mlag?.domainId ?? '{mlagDomainId}'}）`,
    )
    if (b.memberPorts.length > 0) {
      for (const p of b.memberPorts) {
        w.open(`interface ${p}`)
        w.add(`port-group ${b.trunkId} mode active`)
        w.add('exit')
        w.close()
      }
    } else {
      w.comment(`聚合口 ${b.trunkId} 的物理成员口未提供：{memberPorts}（逐口加入聚合组）`)
    }

    w.open(`interface AggregatePort ${b.trunkId}`)
    if (b.description) w.add(`description ${b.description}`)
    if (b.mode === 'access') {
      w.add('switchport mode access')
      w.add(`switchport access vlan ${b.pvid !== undefined ? b.pvid : ph(undefined, 'pvid')}`)
    } else {
      w.add('switchport mode trunk')
      w.add(
        `switchport trunk allowed vlan only ${b.allowVlans.length > 0 ? b.allowVlans.join(',') : ph(undefined, 'allowVlans')}`,
      )
      // 锐捷以 native vlan 表达 pvid；未给时不写，按设备默认 VLAN 1
      if (b.pvid !== undefined) w.add(`switchport trunk native vlan ${b.pvid}`)
    }
    if (b.mlagId !== undefined) w.add(`vap ${b.mlagId}`)
    w.add('exit')
    w.close()
  }

  for (const [li, l] of links.entries()) {
    if (li > 0 || bundles.length > 0) w.add(SEP)
    w.comment(l.peerHostname ? `三层互联口：To ${l.peerHostname}` : '三层互联口')
    w.open(`interface ${l.interface}`)
    w.add('no switchport')
    if (l.peerHostname) w.add(`description To_${l.peerHostname}`)
    w.add(`ip address ${l.ip} ${prefixToMask(l.prefix, 'l3Mask')}`)
    w.add('exit')
    w.close()
  }

  // 骨架：没有规划时给一条聚合口 + 一条三层互联口，端口名留占位
  if (bundles.length === 0) {
    w.comment('聚合口骨架：服务器接入按规划逐口填；成员口另开 interface <口名> → port-group <聚合口> mode active')
    w.open(`interface ${ph(undefined, 'memberPorts')}`)
    w.add(`port-group ${ph(undefined, 'trunkId')} mode active`)
    w.add('exit')
    w.close()
    w.open(`interface AggregatePort ${ph(undefined, 'trunkId')}`)
    w.add(`description ${ph(undefined, 'bundleDescription')}`)
    w.add('switchport mode trunk')
    w.add(`switchport trunk allowed vlan only ${ph(undefined, 'allowVlans')}`)
    w.add('exit')
    w.close()
  }
  if (links.length === 0) {
    if (bundles.length === 0) w.add(SEP)
    w.comment('三层互联口骨架：上行按规划逐口填（no switchport 后配地址）')
    w.open(`interface ${ph(undefined, 'l3Interface')}`)
    w.add('no switchport')
    w.add(`description To_${ph(undefined, 'peerHostname')}`)
    w.add(`ip address ${ph(undefined, 'l3Ip')} ${ph(undefined, 'l3Mask')}`)
    w.add('exit')
    w.close()
  }
}

/** 路由平面：router ospf（被动接口 + 互联 VLAN）/ router bgp（peer-group） */
function writeRuijieRouting(w: CfgWriter, intent: SwitchIntent): void {
  const ospf = planOspf(intent)
  const bgp = planBgp(intent)

  w.blank()
  w.section('路由平面')
  w.comment('模型：M-LAG 横连跑 OSPF 传 loopback 路由，再经 loopback 建 iBGP；上行用直连口建 eBGP')
  if (!ospf.enabled && !bgp.enabled) {
    w.comment('本机未规划动态路由，按标准骨架输出；不需要请整段删除')
  }

  w.comment('OSPF 互联 VLAN：M-LAG peer-link 上跑 p2p（项目级参数）')
  w.open(`interface Vlan ${isValidVlanId(ospf.interlinkVlan) ? ospf.interlinkVlan : ph(undefined, 'interlinkVlan')}`)
  w.add('description Ospf-Link')
  w.add(`ip address ${ph(ospf.interlinkIp, 'interlinkIp')} ${prefixToMask(ospf.interlinkPrefix, 'interlinkMask')}`)
  w.add('ip ospf network point-to-point')
  w.add('exit')
  w.close()

  w.add(SEP)
  w.open(`router ospf ${ospf.processId}`)
  w.add(`router-id ${ph(ospf.routerId, 'loopbackIp')}`)
  w.add('graceful-restart')
  w.add('passive-interface default')
  w.add(`no passive-interface Vlan ${isValidVlanId(ospf.interlinkVlan) ? ospf.interlinkVlan : ph(undefined, 'interlinkVlan')}`)
  if (ospf.networks.length === 0) {
    w.add(`network ${ph(undefined, 'ospfNetwork')} ${ph(undefined, 'ospfWildcard')} area ${ospf.area}`)
  } else {
    for (const n of ospf.networks) {
      w.add(`network ${n.ip} ${prefixToWildcard(n.prefix) ?? ph(undefined, 'ospfWildcard')} area ${ospf.area}`)
    }
  }
  w.add('exit')
  w.close()

  w.add(SEP)
  w.comment('BGP：横向 iBGP 经 loopback（同一 AS），上行 eBGP 走直连口')
  w.open(`router bgp ${ph(bgp.as, 'bgpAs')}`)
  w.add(`bgp router-id ${ph(bgp.routerId, 'loopbackIp')}`)

  const noPeers = bgp.ibgp.length === 0 && bgp.ebgp.length === 0
  if (bgp.ibgp.length > 0) {
    w.add('neighbor PEER-IBGP peer-group')
    if (bgp.as !== undefined) w.add(`neighbor PEER-IBGP remote-as ${bgp.as}`)
    w.add(`neighbor PEER-IBGP update-source ${bgp.ibgp[0]?.updateSource ?? 'Loopback0'}`)
    for (const p of bgp.ibgp) w.add(`neighbor ${p.address} peer-group PEER-IBGP`)
  }
  if (bgp.ebgp.length > 0) {
    w.add('neighbor PEER-EBGP peer-group')
    for (const p of bgp.ebgp) {
      if (p.as !== undefined) w.add(`neighbor ${p.address} remote-as ${p.as}`)
      w.add(`neighbor ${p.address} peer-group PEER-EBGP`)
    }
  }
  if (noPeers) {
    w.comment('骨架：横向 iBGP 邻居（上行 eBGP 另加 neighbor PEER-EBGP peer-group，remote-as 填对端 AS）')
    w.add('neighbor PEER-IBGP peer-group')
    w.add(`neighbor PEER-IBGP remote-as ${ph(bgp.as ?? undefined, 'bgpAs')}`)
    w.add('neighbor PEER-IBGP update-source Loopback0')
    w.add(`neighbor ${ph(undefined, 'bgpPeerIp')} remote-as ${ph(undefined, 'bgpPeerAs')}`)
    w.add(`neighbor ${ph(undefined, 'bgpPeerIp')} peer-group PEER-IBGP`)
  }

  w.enter('address-family ipv4 unicast')
  if (bgp.ibgp.length > 0) w.add('neighbor PEER-IBGP activate')
  if (bgp.ebgp.length > 0) w.add('neighbor PEER-EBGP activate')
  if (noPeers) {
    w.add('neighbor PEER-IBGP activate')
    w.add(`neighbor ${ph(undefined, 'bgpPeerIp')} activate`)
  }
  for (const p of [...bgp.ibgp, ...bgp.ebgp]) w.add(`neighbor ${p.address} activate`)
  for (const n of bgp.networks) w.add(`network ${n.ip} ${prefixToMask(n.prefix)}`)
  w.leave('exit')
  w.add('exit')
  w.close()
}


function writeRuijieGateways(w: CfgWriter, intent: SwitchIntent): void {
  const gateways = planGateways(intent)
  w.blank()
  w.section('VLAN-IF 业务网关')
  if (gateways.length === 0) {
    w.comment('本机未提供需要终结网关的 VLAN，按标准骨架输出；不需要请整段删除')
    w.open(`interface vlan${ph(undefined, 'gatewayVlanId')}`)
    w.add(`description ${ph(undefined, 'gatewayName')}`)
    w.add(`ip address ${ph(undefined, 'gatewayIp')} ${ph(undefined, 'gatewayMask')}`)
    w.add('exit')
    w.close()
    return
  }
  for (const gateway of gateways) {
    w.open(`interface vlan${gateway.id}`)
    w.add(`description ${gateway.name}`)
    if (gateway.mtu) w.add(`mtu ${gateway.mtu}`)
    w.add(`ip address ${ph(gateway.ip, 'gatewayIp')} ${prefixToMask(gateway.prefix, 'gatewayMask')}`)
    if (gateway.vrrpVirtualIp) {
      w.add(`vrrp ${gateway.vrrpVrid} ip ${gateway.vrrpVirtualIp}`)
      w.add('vrrp mode dual-active')
    }
    if (gateway.dhcpServers?.length) {
      if (gateway.ip) w.add(`ip dhcp relay source ${gateway.ip}`)
      for (const server of gateway.dhcpServers) w.add(`ip helper-address ${server}`)
    }
    w.add('exit')
    w.close()
  }
}


function writeRuijieUnusedPorts(w: CfgWriter, intent: SwitchIntent): void {
  const ports = planUnusedPorts(intent)
  w.blank()
  w.section('未使用端口（默认 shutdown）')
  if (intent.ports?.shutdownUnused === false) {
    w.comment('意图里显式关闭未使用端口自动 shutdown（ports.shutdownUnused: false），本段不输出')
    return
  }
  if (ports.length === 0) {
    w.comment('型号面板未收录、也未给显式端口清单，按骨架输出一条示例；实际按面板逐口复制')
    w.open(`interface ${ph(undefined, 'unusedPort')}`)
    w.add('description Unused-Shutdown')
    w.add('shutdown')
    w.add('exit')
    w.close()
    return
  }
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
