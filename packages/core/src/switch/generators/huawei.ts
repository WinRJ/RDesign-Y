// 华为 VRP / CE 系列 —— 标准配置骨架生成器
//
// 依据：参考规划中 sw_cloud 华为 CE 系列模板（ASW/融合网）的管理平面、VLAN、二层防护、M-LAG 四段。
//
// 骨架形态（2026-11-27 起）：11 个平面一律落地，缺参数写 `{字段名}` 占位。
// 为什么不整段跳过：配置是交付底稿，读者要在同一份文件里增删段落；整段消失时分不清
// “本机不需要”与“生成器没做”，只能回去改意图再生成一遍。用不到的段由读者删。
//
// 命令差异要点（与其余四家对比）：
//  · 管理口 Meth0/0/0，用 ip binding vpn-instance 绑定 VRF
//  · 本地用户用 local-user + level（3/2/1），SSH 用 stelnet server enable
//  · M-LAG 用 dfs-group + peer-link + dfs-group x m-lag y

import {
  defaultVlansFor,
  PRESET,
  mlagEnabled,
  mlagL3EnhancedMode,
  privilegeOfRole,
  supportsMlagRouteConvergence,
} from '../presets'
import { vlanScopeHint } from '../best-practice'
import { isValidVlanId } from '../../limits'
import { CfgWriter, SEP, noteReferenceVlans, ph, prefixToMask, writeFooter, writeHeader } from '../writer'
import { composePlanes } from '../config-planes'
import {
  interfaceToward,
  panelBasis,
  planBgp,
  planBundles,
  planL3Links,
  planOspf,
  planUnusedPorts,
  prefixToWildcard,
} from '../plan'
import { planGateways } from '../gateway'
import type { MgmtConfig, SwitchIntent } from '../types'

export function generateHuaweiDefaults(intent: SwitchIntent): string {
  const w = new CfgWriter(composePlanes(intent))
  const mgmt: MgmtConfig = intent.mgmt ?? {}
  const vrf = mgmt.vrf ?? PRESET.mgmtVrf
  const mlag = mlagEnabled(intent)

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

  w.add(SEP)
  w.comment('管理口：带外管理 + M-LAG 心跳复用')
  w.open('interface Meth0/0/0')
  w.add('description OOB&&Mlag-KeepAlive')
  w.add(`ip binding vpn-instance ${vrf}`)
  w.add(`ip address ${ph(mgmt.ip, 'mgmtIp')} ${ph(mgmt.prefix, 'mgmtPrefix')}`)
  w.add('quit')
  w.close()

  w.add(SEP)
  w.comment('管理静态路由（IPv6 管理路由未纳入首期）')
  w.add(
    `ip route-static vpn-instance ${vrf} 0.0.0.0 0.0.0.0 ${ph(mgmt.routeNextHop ?? mgmt.gateway, 'mgmtGateway')}`,
  )

  w.add(SEP)
  w.comment('LoopBack0：路由 ID（参考模板置于接口平面，此处作为基础配置生成）')
  w.open('interface LoopBack0')
  w.add('description RouteID')
  w.add(`ip address ${ph(intent.loopback?.ip, 'loopbackIp')} 32`)
  w.add('quit')
  w.close()

  // ---------- AAA 与 SSH ----------
  w.blank()
  w.section('AAA 与 SSH')

  w.comment('三权分立账号：管理员 / 操作员 / 审计员；口令必须现场补齐')
  w.open('aaa')
  if (intent.aaa?.disablePasswordChangePolicy !== false) w.add('undo local-user policy password change')
  w.add('commit')
  for (const u of intent.aaa?.users ?? []) {
    const level = u.privilege ?? privilegeOfRole(u.role)
    w.add(`local-user ${u.name} password irreversible-cipher ${ph(u.password, `${u.name}Password`)}`)
    w.add(`local-user ${u.name} service-type ssh`)
    w.add(`local-user ${u.name} level ${level}`)
  }
  w.add('commit')
  w.add('quit')
  w.close()

  if (intent.ssh?.enabled === false) {
    w.comment('SSH 已显式关闭，跳过 stelnet 与用户线配置')
  } else {
    w.add(SEP)
    w.comment('RSA/ECC 密钥为交互式生成命令，执行时按提示确认密钥长度')
    w.add('stelnet server enable')
    w.add('rsa local-key-pair create')
    w.add('ecc local-key-pair create')
    if (intent.ssh?.disableBanner !== false) w.add('ssh server security-banner disable')
    w.add('ssh server-source all-interface')
    w.add('ssh client first-time enable')

    const vty = intent.ssh?.vtyRange ?? { start: PRESET.vtyStart, end: PRESET.vtyEnd }
    w.add(SEP)
    w.comment('Console 用户线')
    w.open('user-interface console 0')
    w.add('authentication-mode password')
    w.add(`set authentication password cipher ${ph(intent.ssh?.consolePassword, 'consolePassword')}`)
    w.add('user privilege level 3')
    w.add('quit')
    w.close()

    w.add(SEP)
    w.comment('VTY 用户线：仅允许 SSH')
    w.open(`user-interface vty ${vty.start} ${vty.end}`)
    w.add('authentication-mode aaa')
    w.add('user privilege level 3')
    w.add('protocol inbound ssh')
    w.add('quit')
    w.close()

    w.add(SEP)
    w.comment('关闭明文 Telnet')
    w.add('telnet server disable')
    w.add('telnet ipv6 server disable')
    w.add('undo telnet server-source all-interface')
    w.add('undo telnet ipv6 server-source all-interface')
  }

  // ---------- 系统服务 ----------
  w.blank()
  w.section('系统服务')

  w.add('lldp enable')
  w.add('dhcp enable')
  const tz = mgmt.timezone ?? PRESET.timezone
  const tzOffset = mgmt.timezoneOffset ?? (mgmt.timezone ? '{timezoneOffset}' : PRESET.timezoneOffset)
  w.add(`clock timezone ${tz} add ${tzOffset}`)
  w.add(`ntp source Meth0/0/0 vpn-instance ${vrf}`)
  const ntpServers = mgmt.ntpServers ?? []
  if (ntpServers.length > 0) {
    for (const s of ntpServers) w.add(`ntp unicast-server ${s} vpn-instance ${vrf}`)
  } else {
    w.add(`ntp unicast-server ${ph(undefined, 'ntpServer')} vpn-instance ${vrf}`)
  }

  // ---------- SNMPv3 ----------
  w.blank()
  w.section('SNMPv3')
  const snmp = intent.snmp ?? {}
  if (snmp.version === 'v2c') {
    w.comment('首期仅提供 SNMPv3 模板；v2c 需按本项目安全规范补充 community 与 ACL')
  } else {
    w.add('snmp-agent')
    w.add('snmp-agent sys-info version v3')
    w.add(`snmp-agent mib-view included ${snmp.readView ?? PRESET.snmpReadView} internet`)
    w.add(
      `snmp-agent group v3 ${snmp.group ?? PRESET.snmpGroup} privacy read-view ${
        snmp.readView ?? PRESET.snmpReadView
      } notify-view ${snmp.readView ?? PRESET.snmpReadView}`,
    )
    const user = snmp.user ?? PRESET.snmpUser
    w.add(`snmp-agent usm-user v3 ${user}`)
    w.add(`snmp-agent usm-user v3 ${user} group ${snmp.group ?? PRESET.snmpGroup}`)
    // 口令按明文写在命令里。`cipher` 是 VRP 的参数名（表示“该口令需加密存储”），
    // 设备收到明文后自行转成 `%^%#...#%^%#` 存盘——真实配置里就是这个形态
    // （ISW-MGMT-1/2、PSW1 等 39 份参考配置均为 `authentication-mode sha cipher %^%#...%^%#`）。
    w.add(
      `snmp-agent usm-user v3 ${user} authentication-mode ${snmp.authProtocol ?? PRESET.snmpAuthProtocol} cipher ${ph(
        snmp.authPassword,
        'snmpAuthPassword',
      )}`,
    )
    w.add(
      `snmp-agent usm-user v3 ${user} privacy-mode ${snmp.privProtocol ?? PRESET.snmpPrivProtocol} cipher ${ph(
        snmp.privPassword,
        'snmpPrivPassword',
      )}`,
    )
    w.add('snmp-agent protocol source-interface Meth0/0/0')
    w.add('snmp-agent protocol source-status all-interface')
  }

  // ---------- VLAN 平面 ----------
  w.blank()
  w.section('VLAN 平面')
  noteReferenceVlans(w, intent)

  for (const line of vlanScopeHint(intent.structure, intent.role, intent.plane, intent.aswKind, intent.vlans ?? [], {
    collapsed: intent.collapsed,
    roles: intent.roles,
  })) {
    w.comment(line)
  }
  // 过滤非法 VLAN id：批量规划的 VLAN ID 输入框此前无范围校验，-1 / 9999 会一路进来，
  // 生成「vlan -1」这种非法命令。intent 校验（intent-yaml.ts）会拦，这里是生成兜底。
  const plannedVlans = (intent.vlans ?? []).filter((v) => isValidVlanId(v.id)).sort((a, b) => a.id - b.id)
  // 未录入清单时用最佳实践的结构默认值：这套 VLAN 有明确来源（角色—平面归属），不是编造；
  // 只有“该角色压根不终结 VLAN”时才真的没有任何 VLAN 可写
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
    w.add('quit')
    w.close()
  } else {
    for (const v of vlans) {
      w.open(`vlan ${v.id}`)
      w.add(`name ${v.name}`)
      w.add('quit')
      w.close()
    }
  }


  // ---------- 二层防护 ----------
  w.blank()
  w.section('二层防护')
  w.add(`stp mode ${intent.l2?.stpMode ?? PRESET.stpMode}`)
  if (mlag || intent.l2?.vstp) {
    w.add('stp v-stp enable')
  } else {
    w.comment('未启用 M-LAG，V-STP 保持关闭；启用 M-LAG 后需打开 V-STP 并核对桥 MAC')
  }
  if (intent.l2?.bpduProtection !== false) w.add('stp bpdu-protection')
  if (intent.l2?.flushDisable !== false) w.add('stp flush disable')
  if (mlag) {
    w.add(`stp bridge-address ${ph(intent.l2?.bridgeAddress, 'bridgeAddress')}`)
  }
  w.add(`mac-address aging-time ${intent.l2?.macAgingSeconds ?? PRESET.macAgingSeconds}`)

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
      w.comment('DFG Group：主备协商；心跳复用管理口 / MGMT VRF')
    }
    w.open(`dfs-group ${ph(m.domainId, 'mlagDomainId')}`)
    w.add(`priority ${ph(m.priority, 'mlagPriority')}`)
    w.add(
      `source ip ${ph(m.keepAliveIp ?? mgmt.ip, 'mgmtIp')} vpn-instance ${vrf} peer ${ph(
        m.peerKeepAliveIp,
        'peerKeepAliveIp',
      )}`,
    )
    w.add('quit')
    w.close()

    w.add(SEP)
    w.comment('peer-link：负载分担与故障倒换通道（成员口逐行 trunkport <端口名>）')
    w.open(`interface Eth-Trunk ${m.peerLinkTrunkId ?? PRESET.peerLinkTrunkId}`)
    w.add('description To-PeerLink')
    const ports = m.peerLinkPorts ?? []
    if (ports.length > 0) for (const p of ports) w.add(`trunkport ${p}`)
    else w.add(`trunkport ${ph(undefined, 'peerLinkPorts')}`)
    w.add('mode lacp-static')
    w.add('peer-link 1')
    w.add('port vlan exclude 1')
    w.add('commit')
    w.add('quit')
    w.close()

    if (mlag) {
      w.add(SEP)
      w.comment('M-LAG 转发能力：按型号分档（两组语义均为使能，仅命令写法不同）')
      const l3Mode = mlagL3EnhancedMode(intent.model)
      const l3Wanted = m.layer3Enhanced ?? (l3Mode ? true : undefined)
      if (l3Wanted === true) {
        if (l3Mode === 'undo-disable') {
          w.comment(`按型号 ${intent.model} 查表：A 组写法（恢复默认即增强）`)
          w.add('undo m-lag forward layer-3 enhanced disable')
        } else if (l3Mode === 'enable') {
          w.comment(`按型号 ${intent.model} 查表：B 组写法（显式使能）`)
          w.add('m-lag forward layer-3 enhanced enable')
        } else {
          w.comment(`型号未收录于参考型号表，按显式使能处理；确认型号后核对：${'{model}'}`)
          w.add('m-lag forward layer-3 enhanced enable')
        }
      } else if (l3Wanted === false) {
        w.comment('三层转发增强未启用（规划明确不需要或型号默认已满足）')
      } else {
        w.comment(
          intent.model
            ? `型号 ${intent.model} 未收录于参考型号表，三层转发增强写法待确认`
            : '型号未提供，三层转发增强写法待确认；确认后补 m-lag forward layer-3 enhanced',
        )
      }
      if (m.routeConvergenceEnhanced) {
        if (supportsMlagRouteConvergence(intent.model)) {
          w.add('m-lag forward route convergence enhanced enable')
        } else {
          w.comment('路由收敛增强仅 CE6820H/CE6863H/CE6881H 系列支持，当前型号不支持，已跳过')
        }
      }
      if (m.layer2OverlayEnhanced) {
        w.add('m-lag forward layer-2 overlay enhanced enable')
      }
    }
  }

  writeHuaweiPorts(w, intent)
  writeHuaweiRouting(w, intent)
  writeHuaweiGateways(w, intent)
  writeHuaweiUnusedPorts(w, intent)

  w.blank()
  w.add('return')
  w.comment('核对无误后保存：save')

  w.endPlanes()

  writeFooter(w, intent)
  return w.toString()
}

/**
 * 端口平面：服务器/裸金属接入的 Eth-Trunk，与上行三层互联口。
 * 写法取自参考配置：`interface Eth-Trunk N` + `trunkport <物理口>` + `mode lacp-static`
 * +（M-LAG 双归时）`dfs-group <域号> m-lag <组号>`。
 */
function writeHuaweiPorts(w: CfgWriter, intent: SwitchIntent): void {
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
        : `聚合口 ${b.trunkId}：M-LAG 双归（dfs-group ${intent.mlag?.domainId ?? '{mlagDomainId}'} m-lag ${b.mlagId}）`,
    )
    w.open(`interface Eth-Trunk ${b.trunkId}`)
    if (b.description) w.add(`description ${b.description}`)
    w.add('mode lacp-static')
    if (b.memberPorts.length > 0) for (const p of b.memberPorts) w.add(`trunkport ${p}`)
    else w.add(`trunkport ${ph(undefined, 'memberPorts')}`)
    if (b.mlagId !== undefined) w.add(`dfs-group ${ph(intent.mlag?.domainId, 'mlagDomainId')} m-lag ${b.mlagId}`)
    if (b.mode === 'access') {
      w.add('port link-type access')
      w.add(`port default vlan ${b.pvid !== undefined ? b.pvid : ph(undefined, 'pvid')}`)
    } else {
      w.add('port link-type trunk')
      w.add(`port trunk allow-pass vlan ${b.allowVlans.length > 0 ? b.allowVlans.join(' ') : ph(undefined, 'allowVlans')}`)
      w.add('undo port trunk allow-pass vlan 1')
      // 未给 pvid 时不写：设备默认 VLAN 1，不为规划做决定
      if (b.pvid !== undefined) w.add(`port trunk pvid vlan ${b.pvid}`)
    }
    w.add('commit')
    w.add('quit')
    w.close()
  }

  for (const [li, l] of links.entries()) {
    if (li > 0 || bundles.length > 0) w.add(SEP)
    w.comment(l.peerHostname ? `三层互联口：To ${l.peerHostname}` : '三层互联口')
    w.open(`interface ${l.interface}`)
    if (l.peerHostname) w.add(`description To_${l.peerHostname}`)
    w.add('undo portswitch')
    w.add(`ip address ${l.ip} ${prefixToMask(l.prefix, 'l3Mask')}`)
    w.add('commit')
    w.add('quit')
    w.close()
  }

  // 骨架：没有规划时给一条聚合口 + 一条三层互联口，端口名留占位
  if (bundles.length === 0) {
    w.comment('聚合口骨架：服务器/裸金属接入按规划逐口填（服务器侧双归时加 dfs-group <域号> m-lag <组号>）')
    w.open(`interface Eth-Trunk ${ph(undefined, 'trunkId')}`)
    w.add(`description ${ph(undefined, 'bundleDescription')}`)
    w.add('mode lacp-static')
    w.add(`trunkport ${ph(undefined, 'memberPorts')}`)
    w.add('port link-type trunk')
    w.add(`port trunk allow-pass vlan ${ph(undefined, 'allowVlans')}`)
    w.add('undo port trunk allow-pass vlan 1')
    w.add('commit')
    w.add('quit')
    w.close()
  }
  if (links.length === 0) {
    if (bundles.length === 0) w.add(SEP)
    w.comment('三层互联口骨架：上行按规划逐口填（undo portswitch 后配地址）')
    w.open(`interface ${ph(undefined, 'l3Interface')}`)
    w.add(`description To_${ph(undefined, 'peerHostname')}`)
    w.add('undo portswitch')
    w.add(`ip address ${ph(undefined, 'l3Ip')} ${ph(undefined, 'l3Mask')}`)
    w.add('commit')
    w.add('quit')
    w.close()
  }
}

/**
 * 路由平面：M-LAG 横连跑 OSPF（只传 loopback 与互联路由）→ loopback 建 iBGP → 上行直连口建 eBGP。
 * 依据参考配置：Vlanif<互联 VLAN> 配 `ospf network-type p2p`；ospf 进程 `silent-interface all` 后
 * 单独放开该 VLAN；BGP 的 iBGP 组 `connect-interface LoopBack0`，eBGP 逐邻居 `connect-interface <直连口>`。
 */
function writeHuaweiRouting(w: CfgWriter, intent: SwitchIntent): void {
  const ospf = planOspf(intent)
  const bgp = planBgp(intent)

  w.blank()
  w.section('路由平面')
  w.comment('模型：M-LAG 横连跑 OSPF 传 loopback 路由，再经 loopback 建 iBGP；上行用直连口建 eBGP')
  if (!ospf.enabled && !bgp.enabled) {
    w.comment('本机未规划动态路由，按标准骨架输出；不需要请整段删除')
  }

  w.comment('OSPF 互联 VLAN：M-LAG peer-link 上跑 p2p（项目级参数，按本项目 IP 规划取值）')
  if (isValidVlanId(ospf.interlinkVlan)) {
    w.open(`vlan ${ospf.interlinkVlan}`)
    w.add('name Ospf-Link')
    w.add('quit')
    w.close()

    w.open(`interface Vlanif${ospf.interlinkVlan}`)
    w.add('description Ospf-Link')
    w.add(`ip address ${ph(ospf.interlinkIp, 'interlinkIp')} ${prefixToMask(ospf.interlinkPrefix, 'interlinkMask')}`)
    w.add('ospf network-type p2p')
    w.add('commit')
    w.add('quit')
    w.close()
  } else {
    // 禁止猜 VLAN：互联 VLAN 是项目级参数，猜错会把 OSPF 建到别人的 VLAN 上
    w.open(`vlan ${ph(undefined, 'interlinkVlan')}`)
    w.add('name Ospf-Link')
    w.add('quit')
    w.close()

    w.open(`interface Vlanif${ph(undefined, 'interlinkVlan')}`)
    w.add('description Ospf-Link')
    w.add(`ip address ${ph(ospf.interlinkIp, 'interlinkIp')} ${prefixToMask(ospf.interlinkPrefix, 'interlinkMask')}`)
    w.add('ospf network-type p2p')
    w.add('commit')
    w.add('quit')
    w.close()
  }

  w.add(SEP)
  w.open(`ospf ${ospf.processId} router-id ${ph(ospf.routerId, 'loopbackIp')}`)
  w.add('silent-interface all')
  if (isValidVlanId(ospf.interlinkVlan)) w.add(`undo silent-interface Vlanif${ospf.interlinkVlan}`)
  else w.add(`undo silent-interface Vlanif${ph(undefined, 'interlinkVlan')}`)
  w.add('spf-schedule-interval 10')
  w.add('bandwidth-reference 100000')
  w.add(`area ${ospf.area}`)
  if (ospf.networks.length === 0) {
    w.add(`network ${ph(undefined, 'ospfNetwork')} ${ph(undefined, 'ospfWildcard')}`)
  } else {
    for (const n of ospf.networks) {
      w.add(`network ${n.ip} ${prefixToWildcard(n.prefix) ?? ph(undefined, 'ospfWildcard')}`)
    }
  }
  w.add('quit')
  w.add('quit')
  w.close()

  w.add(SEP)
  w.comment('BGP：横向 iBGP 经 loopback（同一 AS），上行 eBGP 走直连口')
  w.open(`bgp ${ph(bgp.as, 'bgpAs')}`)
  w.add(`router-id ${ph(bgp.routerId, 'loopbackIp')}`)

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
      w.add(`peer ${p.address} connect-interface ${p.updateSource ?? interfaceToward(intent, p.address) ?? ph(undefined, 'bgpUpdateSource')}`)
    }
  }
  const noPeers = bgp.ibgp.length === 0 && bgp.ebgp.length === 0
  if (noPeers) {
    // 骨架：组必须先定义，family 视图里才能 peer <地址> group PEER-IBGP；
    // 缺 group 行会得到一条设备拒绝执行的邻居配置，看着配好了其实没建起来
    w.comment('骨架：横向 iBGP 组（上行 eBGP 换成 group PEER-EBGP external + connect-interface <直连口>）')
    w.add('group PEER-IBGP internal')
    w.add('peer PEER-IBGP connect-interface LoopBack0')
    w.add(`peer ${ph(undefined, 'bgpPeerIp')} as-number ${ph(undefined, 'bgpPeerAs')}`)
  }

  w.enter('ipv4-family unicast')
  if (bgp.ibgp.length > 0) {
    w.add('peer PEER-IBGP enable')
    w.add('peer PEER-IBGP next-hop-local')
    if (bgp.ibgp.some((p) => p.defaultRouteAdvertise)) w.add('peer PEER-IBGP default-route-advertise')
  }
  if (bgp.ebgp.length > 0) {
    w.add('peer PEER-EBGP enable')
    if (bgp.ebgp.some((p) => p.defaultRouteAdvertise)) w.add('peer PEER-EBGP default-route-advertise')
  }
  if (noPeers) {
    w.add('peer PEER-IBGP enable')
    w.add(`peer ${ph(undefined, 'bgpPeerIp')} group PEER-IBGP`)
    w.add(`peer ${ph(undefined, 'bgpPeerIp')} enable`)
  }
  for (const p of [...bgp.ibgp, ...bgp.ebgp]) w.add(`peer ${p.address} enable`)
  w.add('maximum load-balancing 32')
  for (const n of bgp.networks) w.add(`network ${n.ip} ${prefixToMask(n.prefix)}`)
  w.leave('quit')
  w.add('quit')
  w.close()
}

function writeHuaweiGateways(w: CfgWriter, intent: SwitchIntent): void {
  const gateways = planGateways(intent)
  w.blank()
  w.section('VLAN-IF 业务网关')
  if (gateways.length === 0) {
    w.comment('本机未提供需要终结网关的 VLAN，按标准骨架输出；不需要请整段删除')
    w.open(`interface Vlanif${ph(undefined, 'gatewayVlanId')}`)
    w.add(`description ${ph(undefined, 'gatewayName')}`)
    w.add(`ip address ${ph(undefined, 'gatewayIp')} ${ph(undefined, 'gatewayMask')}`)
    w.add('commit')
    w.add('quit')
    w.close()
    return
  }
  for (const gateway of gateways) {
    w.open(`interface Vlanif${gateway.id}`)
    w.add(`description ${gateway.name}`)
    if (gateway.mtu) w.add(`mtu ${gateway.mtu}`)
    w.add(`ip address ${ph(gateway.ip, 'gatewayIp')} ${prefixToMask(gateway.prefix, 'gatewayMask')}`)
    if (gateway.vrrpVirtualIp) {
      w.add(`vrrp vrid ${gateway.vrrpVrid} virtual-ip ${gateway.vrrpVirtualIp}`)
      if (gateway.vrrpPriority !== undefined) w.add(`vrrp vrid ${gateway.vrrpVrid} priority ${gateway.vrrpPriority}`)
    }
    if (gateway.dhcpServers?.length) {
      w.add('dhcp select relay')
      w.add('dhcp relay information enable')
      for (const server of gateway.dhcpServers) w.add(`dhcp relay server-ip ${server}`)
      if (gateway.ip) w.add(`dhcp relay source-ip ${gateway.ip}`)
    }
    w.add('commit')
    w.add('quit')
    w.close()
  }
}

function writeHuaweiUnusedPorts(w: CfgWriter, intent: SwitchIntent): void {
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
    w.add('commit')
    w.add('quit')
    w.close()
    return
  }
  const basis = panelBasis(intent)
  if (basis) w.comment(basis)
  for (const port of ports) {
    w.open(`interface ${port}`)
    w.add('description Unused-Shutdown')
    w.add('shutdown')
    w.add('commit')
    w.add('quit')
    w.close()
  }
}
