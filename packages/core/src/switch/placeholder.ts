// 配置正文的占位符名 —— 生成器与「待补充清单」共用同一份字面量类型
//
// 为什么要有这份类型：占位符出现在两处（命令行里的 `{mgmtIp}`、文件尾清单里的同名项），
// 两处各写各的字符串，改一处漏一处就会出现「清单让你搜 {mgmtIp}、正文写的却是 {mgmtIP}」，
// 批量替换落空、清单失去意义。这里用字面量联合把两处钉在一起：写错名字编译不过。
//
// 命名规则：
//  · 小驼峰，与意图字段同名（mgmt.ip → mgmtIp），去掉路径分隔符；
//  · 同类多值用后缀区分语义而不是序号（peerLinkPort 而不是 port1/port2），
//    序号会让「这台只有两个口、那台有四个」变成改生成器；
//  · 位置语义发生变化时必须换名（前缀 24 与掩码 255.255.255.0 不是同一个值，见 prefixToMask）。
//
// 不在这里登记的情况：口令按用户名生成 `{<用户名>Password}`，因为三个账号各有各的口令，
// 共用一个 `{password}` 会让清单只能列一次、现场分不清哪个没填。

export type PlaceholderKey =
  // 文件头
  | 'model'
  // 管理平面
  | 'mgmtIp'
  | 'mgmtPrefix'
  | 'mgmtMask'
  | 'mgmtGateway'
  | 'mgmtRouteNextHop'
  | 'mgmtMtu'
  | 'ntpServer'
  | 'loopbackIp'
  | 'timezoneOffset'
  // AAA / SSH
  | 'consolePassword'
  | 'enablePassword'
  | 'vtyRange'
  // SNMPv3
  | 'snmpAuthPassword'
  | 'snmpPrivPassword'
  | 'snmpContact'
  // VLAN 平面
  | 'vlanId'
  | 'vlanName'
  // 二层防护
  | 'bridgeAddress'
  // M-LAG
  | 'mlagDomainId'
  | 'mlagPriority'
  | 'peerKeepAliveIp'
  | 'peerLinkPorts'
  | 'peerHostname'
  | 'mlagKeepAliveInterface'
  | 'mlagSystemMac'
  | 'mlagSystemNumber'
  | 'mlagNodeId'
  // 端口平面
  | 'trunkId'
  | 'memberPorts'
  | 'bundleDescription'
  | 'allowVlans'
  | 'pvid'
  | 'l3Interface'
  | 'l3Ip'
  | 'l3Prefix'
  | 'l3Mask'
  | 'prefixMask'
  | 'unusedPort'
  // 路由平面
  | 'interlinkVlan'
  | 'interlinkIp'
  | 'interlinkPrefix'
  | 'interlinkMask'
  | 'ospfNetwork'
  | 'ospfWildcard'
  | 'bgpAs'
  | 'bgpPeerIp'
  | 'bgpPeerAs'
  | 'bgpUpdateSource'
  // VLAN-IF 业务网关
  | 'gatewayVlanId'
  | 'gatewayName'
  | 'gatewayIp'
  | 'gatewayMask'
  | 'gatewayPrefix'
  | 'vrrpVrid'
  | 'vrrpVirtualIp'
  | 'gatewayMtu'
  | 'anycastMac'
  | 'dhcpServer'

/**
 * 字段路径 → 正文占位符名。
 *
 * 单独一张表而不是按路径拼字符串：`ports.bundles[].memberPorts` 拼出来是
 * `portsBundlesMemberPorts`，正文里写的却是 `{memberPorts}`，清单让你搜的串根本搜不到。
 * 表里查不到（新增字段忘了登记）时返回 `undefined`，清单只显示意图字段、
 * 不编一个搜不到的占位符名——由 `switch-skeleton.test.ts` 反向兜底。
 */
const PLACEHOLDER_OF_FIELD: Record<string, string | string[]> = {
  'mgmt.ip': 'mgmtIp',
  'mgmt.prefix': ['mgmtPrefix', 'mgmtMask'],
  'mgmt.gateway': 'mgmtGateway',
  'mgmt.ntpServers': 'ntpServer',
  'ssh.consolePassword': 'consolePassword',
  'ssh.enablePassword': 'enablePassword',
  'snmp.authPassword': 'snmpAuthPassword',
  'snmp.privPassword': 'snmpPrivPassword',
  'snmp.contact': 'snmpContact',
  'mlag.keepAliveIp': 'mgmtIp',
  'mlag.peerKeepAliveIp': 'peerKeepAliveIp',
  'mlag.peerLinkPorts': 'peerLinkPorts',
  'mlag.domainId': 'mlagDomainId',
  'mlag.priority': 'mlagPriority',
  'mlag.keepAliveInterface': 'mlagKeepAliveInterface',
  'mlag.systemMac': 'mlagSystemMac',
  'mlag.systemNumber': 'mlagSystemNumber',
  'mlag.nodeId': 'mlagNodeId',
  'l2.bridgeAddress': 'bridgeAddress',
  vlans: 'vlanId',
  'loopback.ip': 'loopbackIp',
  'vlans[].ip': 'gatewayIp',
  'vlans[].cidr': ['gatewayMask', 'gatewayPrefix'],
  'vlans[].id': 'gatewayVlanId',
  'vlans[].name': 'gatewayName',
  'vlans[].anycastMac': 'anycastMac',
  'ports.bundles[].trunkId': 'trunkId',
  'ports.bundles[].memberPorts': 'memberPorts',
  'ports.bundles[].allowVlans': 'allowVlans',
  'ports.bundles[].description': 'bundleDescription',
  'ports.l3Links[].interface': 'l3Interface',
  'ports.l3Links[].peerHostname': 'peerHostname',
  'ports.l3Links[].ip': 'l3Ip',
  'ports.l3Links[].prefix': ['l3Prefix', 'l3Mask'],
  'ports.unusedPorts': 'unusedPort',
  'routing.ospf.interlinkVlan': 'interlinkVlan',
  'routing.ospf.interlinkIp': 'interlinkIp',
  'routing.ospf.interlinkPrefix': ['interlinkPrefix', 'interlinkMask'],
  'routing.ospf.networks': ['ospfNetwork', 'ospfWildcard'],
  'routing.bgp.as': 'bgpAs',
  'routing.bgp.peers': ['bgpPeerIp', 'bgpPeerAs'],
  'routing.bgp.peers[].as': 'bgpPeerAs',
}

export function placeholderOf(field: string): string | string[] | undefined {
  // 账号口令按用户名生成：三个账号各有各的口令，共用一个 {password} 现场分不清谁没填
  const userPassword = /^aaa\.users\.(.+)\.password$/.exec(field)
  if (userPassword) return `${userPassword[1]}Password`
  return PLACEHOLDER_OF_FIELD[field.replace(/\[\d+\]/g, '[]')]
}

/** 清单里一项占位符的全部写法（多数参数只有一种） */
export function placeholderNames(field: string): string[] {
  const p = placeholderOf(field)
  if (!p) return []
  return Array.isArray(p) ? p : [p]
}
