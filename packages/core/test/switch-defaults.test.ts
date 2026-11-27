// 交换机默认配置 —— 生成器行为测试
// 运行：npx tsx test/switch-defaults.test.ts
//
// 关注三件事（其余为细节）：
//  1. 该有的骨架命令一个不少
//  2. 不该有的“编造值”一个不出现（口令、掩码、网关）
//  3. M-LAG 开关能正确影响 M-LAG / V-STP 两段

import assert from 'node:assert'
import { has, lacks, section, summary, test } from './harness'
import { TODO, collectMissing, createDefaultIntent } from '../src/switch/presets'
import { generateHuaweiDefaults } from '../src/switch/generators/huawei'
import type { SwitchIntent } from '../src/switch/types'

const fullIntent: SwitchIntent = createDefaultIntent({
  hostname: 'cloud-ASW1-1',
  vendor: 'huawei',
  model: 'CE6866',
  role: 'ASW',
  structure: 'triple-fused',
  mgmt: {
    ip: '192.168.1.3',
    prefix: 24,
    gateway: '192.168.1.254',
    ntpServers: ['192.168.1.100'],
  },
  aaa: {
    users: [
      { name: 'netadmin', role: 'admin', password: 'p1' },
      { name: 'operator', role: 'operator', password: 'p2' },
      { name: 'auditadmin', role: 'audit', password: 'p3' },
    ],
  },
  ssh: { consolePassword: 'c1' },
  snmp: { authPassword: 's1', privPassword: 's2' },
  mlag: {
    enabled: true,
    domainId: 3,
    keepAliveIp: '192.168.1.3',
    peerKeepAliveIp: '192.168.1.4',
    peerLinkPorts: ['100GE1/0/1', '100GE1/0/2'],
    layer3Enhanced: true,
  },
  l2: { bridgeAddress: '0000-0000-0003' },
  loopback: { ip: '192.168.3.3' },
})

section('华为 · 完整意图')
const huawei = generateHuaweiDefaults(fullIntent)

test('管理平面骨架完整', () => {
  has(huawei, 'system-view')
  has(huawei, 'sysname cloud-ASW1-1')
  has(huawei, 'ip vpn-instance MGMT')
  has(huawei, 'interface Meth0/0/0')
  has(huawei, 'ip binding vpn-instance MGMT')
  has(huawei, 'ip address 192.168.1.3 24')
  has(huawei, 'ip route-static vpn-instance MGMT 0.0.0.0 0.0.0.0 192.168.1.254')
})

test('AAA 三权分立与权限级别', () => {
  has(huawei, 'undo local-user policy password change')
  has(huawei, 'local-user netadmin password irreversible-cipher p1')
  has(huawei, 'local-user netadmin level 3')
  has(huawei, 'local-user operator level 2')
  has(huawei, 'local-user auditadmin level 1')
})

test('SSH / 用户线 / Telnet 关闭', () => {
  has(huawei, 'stelnet server enable')
  has(huawei, 'ssh server security-banner disable')
  has(huawei, 'user-interface vty 0 4')
  has(huawei, 'protocol inbound ssh')
  has(huawei, 'telnet server disable')
})

test('系统服务与 SNMPv3', () => {
  has(huawei, 'clock timezone BeiJing add 08:00:00')
  has(huawei, 'ntp unicast-server 192.168.1.100 vpn-instance MGMT')
  has(huawei, 'snmp-agent sys-info version v3')
  has(huawei, 'snmp-agent group v3 snmpv3_group privacy')
  has(huawei, 'snmp-agent usm-user v3 netadmin authentication-mode sha')
})

test('VLAN 平面按 id 升序', () => {
  const i89 = huawei.indexOf('vlan 89')
  const i951 = huawei.indexOf('vlan 951')
  assert.ok(i89 > 0 && i951 > i89, 'VLAN 未按升序输出')
  has(huawei, 'name Cloud-Pxe')
  has(huawei, 'name Cloud-Storage')
})

test('二层防护与 M-LAG 联动', () => {
  has(huawei, 'stp mode rstp')
  has(huawei, 'stp v-stp enable')
  has(huawei, 'stp bridge-address 0000-0000-0003')
  has(huawei, 'dfs-group 3')
  has(huawei, 'source ip 192.168.1.3 vpn-instance MGMT peer 192.168.1.4')
  has(huawei, 'interface Eth-Trunk 100')
  has(huawei, 'trunkport 100GE1/0/1')
  has(huawei, 'peer-link 1')
  // CE6866 属模板 A 组：写法是 undo ... disable（恢复默认即增强）
  has(huawei, 'undo m-lag forward layer-3 enhanced disable')
  lacks(huawei, 'm-lag forward layer-3 enhanced enable')
})

test('型号分档查表：B 组型号用显式 enable 写法', () => {
  const intent: SwitchIntent = createDefaultIntent({
    hostname: 'cloud-ASW9-1',
    vendor: 'huawei',
    model: 'CE6881H',
    role: 'ASW',
    structure: 'triple-fused',
    mlag: { enabled: true, keepAliveIp: '10.0.0.1', peerKeepAliveIp: '10.0.0.2', peerLinkPorts: ['100GE1/0/1'] },
  })
  const text = generateHuaweiDefaults(intent)
  has(text, 'm-lag forward layer-3 enhanced enable')
  lacks(text, 'undo m-lag forward layer-3 enhanced disable')
})

test('型号未收录：不猜写法，输出待补充', () => {
  const intent: SwitchIntent = createDefaultIntent({
    hostname: 'cloud-ASW9-2',
    vendor: 'huawei',
    model: 'XX-9999',
    role: 'ASW',
    structure: 'triple-fused',
    mlag: { enabled: true, keepAliveIp: '10.0.0.1', peerKeepAliveIp: '10.0.0.2', peerLinkPorts: ['100GE1/0/1'] },
  })
  const text = generateHuaweiDefaults(intent)
  has(text, '未收录于参考型号表')
})

section('华为 · 数据诚实（不得编造）')

test('未提供的口令/掩码/网关一律占位，不出现示例值', () => {
  const bare: SwitchIntent = createDefaultIntent({
    hostname: 'cloud-ASW1-2',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-fused',
  })
  const text = generateHuaweiDefaults(bare)
  has(text, 'ip address {mgmtIp} {mgmtPrefix}')
  has(text, '{mgmtIp}')
  // 参考模板里的示例口令绝不能出现在生成结果中
  lacks(text, 'Project@2024')
  lacks(text, 'Project@2025')
  lacks(text, 'PROject@2024')
  // 旧实现曾硬编码 /24 掩码，必须已消除
  lacks(text, '255.255.255.0')
  // 未提供 M-LAG 心跳 → 骨架段照写，但域号只取最佳实践默认值、心跳地址留占位，
  // 不能凭空编一个对端地址出来
  has(text, 'dfs-group {mlagDomainId}')
  has(text, 'peer {peerKeepAliveIp}')
  has(text, '本机未提供心跳参数')
})

test('文件头与末尾都给出待补充提示与清单', () => {
  const bare: SwitchIntent = createDefaultIntent({
    hostname: 'cloud-ASW1-2',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-fused',
  })
  const text = generateHuaweiDefaults(bare)
  has(text, '待补充（必备）')
  has(text, '骨架可选')
  has(text, 'mgmt.ip')
  has(text, 'snmp.authPassword')
})

test('collectMissing 覆盖管理/AAA/SNMP/心跳/环回', () => {
  // 给上路由：loopback 是路由 ID，只在规划了 OSPF/BGP 时才属必备项（见下一条测试）
  const bare: SwitchIntent = createDefaultIntent({
    hostname: 'x',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-fused',
    routing: { ospf: { enabled: true } },
  })
  const fields = collectMissing(bare).map((m) => m.field)
  for (const f of [
    'mgmt.ip',
    'mgmt.prefix',
    'mgmt.gateway',
    'mgmt.ntpServers',
    'aaa.users.netadmin.password',
    'ssh.consolePassword',
    'snmp.authPassword',
    'snmp.privPassword',
    'loopback.ip',
  ]) {
    assert.ok(fields.includes(f), `缺少缺项: ${f}`)
  }
  assert.ok(!fields.some((f) => f.startsWith('mlag.')), '未启用 M-LAG 时不应报 MLAG 缺项')
})

test('不规划路由时不点名要 loopback（否则与被裁掉的路由平面矛盾）', () => {
  const bare = createDefaultIntent({ hostname: 'x', vendor: 'huawei', role: 'ASW', structure: 'triple-fused' })
  const fields = collectMissing(bare).map((m) => m.field)
  assert.ok(!fields.includes('loopback.ip'), '没有路由平面却要求 loopback 地址：清单与正文自相矛盾')
})

test('h3c / zte 不要求 SNMP 口令（这两家没有可落地的 SNMP 段）', () => {
  for (const vendor of ['h3c', 'zte'] as const) {
    const bare = createDefaultIntent({ hostname: 'x', vendor, role: 'ASW', structure: 'triple-fused' })
    const fields = collectMissing(bare).map((m) => m.field)
    assert.ok(!fields.includes('snmp.authPassword'), `${vendor} 不应要求 SNMP 认证口令`)
    assert.ok(fields.includes('mgmt.ip'), `${vendor} 仍应报管理口缺项（不是整段失效）`)
  }
})

test('collectMissing 不要求本就不终结 VLAN 的角色交 VLAN 清单', () => {
  // PSW 在三网融合/三网分离下都是二层汇聚（VLAN 终结在 ASW/ISW），OSW 只管带外。
  // 无条件要求 vlans 会把这两类角色报成漏填，让人去补一堆本不该存在的 VLAN。
  for (const role of ['PSW', 'OSW'] as const) {
    const intent = createDefaultIntent({
      hostname: `dc-${role}-1`,
      vendor: 'huawei',
      role,
      structure: 'triple-fused',
      plane: role === 'OSW' ? 'oob' : 'mgmt',
    })
    const fields = collectMissing(intent).map((m) => m.field)
    assert.ok(!fields.includes('vlans'), `${role} 本就不终结业务 VLAN，不应要求 VLAN 清单`)
  }

  // 接入交换机正好相反：VLAN 是它存在的理由，缺了必须报。
  // 这里手写最小意图而不用 createDefaultIntent——后者会按结构自动带出 VLAN 清单。
  const asw: SwitchIntent = {
    hostname: 'dc-ASW-1.1',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-fused',
    plane: 'mgmt',
  }
  assert.ok(collectMissing(asw).map((m) => m.field).includes('vlans'), 'ASW 缺 VLAN 清单必须报出来')
})

test('createDefaultIntent 不预置任何口令', () => {
  const intent = createDefaultIntent({ hostname: 'x', vendor: 'huawei', role: 'ASW', structure: 'triple-fused' })
  assert.ok(intent.aaa?.users?.length === 3, '应带出参考三用户')
  for (const u of intent.aaa!.users!) {
    assert.strictEqual(u.password, undefined, `${u.name} 不应有默认口令`)
  }
  assert.strictEqual(intent.ssh?.consolePassword, undefined)
  assert.strictEqual(intent.snmp?.authPassword, undefined)
  assert.strictEqual(intent.snmp?.privPassword, undefined)
})

test('M-LAG 域号预填最佳实践默认值且显式值优先', () => {
  const input = {
    hostname: 'dc-ASW1-1',
    vendor: 'huawei' as const,
    role: 'ASW' as const,
    structure: 'triple-fused' as const,
    mlag: { enabled: true, keepAliveIp: '10.0.0.2', peerKeepAliveIp: '10.0.0.3', peerLinkPorts: ['100GE1/0/1'] },
  }
  has(generateHuaweiDefaults(createDefaultIntent(input)), 'dfs-group 1\n')
  const overridden = createDefaultIntent({ ...input, mlag: { ...input.mlag, domainId: 20 } })
  has(generateHuaweiDefaults(overridden), 'dfs-group 20\n')
})

test('显式关闭 M-LAG 时不生成 M-LAG 与 V-STP', () => {
  const intent: SwitchIntent = createDefaultIntent({
    hostname: 'cloud-ASW1-3',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-separated',
    mlag: { enabled: false },
  })
  const text = generateHuaweiDefaults(intent)
  // 只看命令行：骨架段的注释里会提到 dfs-group（“服务器侧双归时加 …”），
  // 那是给人看的说明，不是生成的配置。显式关闭 M-LAG 时真正要保证的是不落命令。
  const cmds = text
    .split('\n')
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
    .join('\n')
  lacks(cmds, 'dfs-group')
  lacks(text, 'stp v-stp enable')
  lacks(text, 'stp bridge-address')
  has(text, '意图里显式关闭 M-LAG')
})

test('SNMPv2c 走降级提示，不生成 v3 命令', () => {
  const intent: SwitchIntent = createDefaultIntent({
    hostname: 'cloud-ASW1-4',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-fused',
    snmp: { version: 'v2c' },
  })
  const text = generateHuaweiDefaults(intent)
  lacks(text, 'snmp-agent sys-info version v3')
  has(text, '首期仅提供 SNMPv3 模板')
})

summary()
