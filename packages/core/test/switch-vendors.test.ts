// 五厂商默认配置生成器 —— 骨架与数据诚实测试
// 运行：npx tsx test/switch-vendors.test.ts
//
// 覆盖两类断言：
//  1. 每家该有的骨架命令必须在（进入配置、主机名、管理口、AAA、SSH、VLAN、M-LAG、收尾）
//  2. 参考模板里的示例口令/示例地址不得出现在生成结果中；缺项必须显式标注

import assert from 'node:assert'
import { has, lacks, section, summary, test } from './harness'
import { collectMissing, createDefaultIntent } from '../src/switch/presets'
import {
  generateSwitchDefaults,
  getSwitchGenerator,
  parseSwitchIntent,
  registeredSwitchVendors,
  switchIntentTemplate,
} from '../src/switch/index'
import type { SwitchIntent, VendorId } from '../src/switch/types'

/** 构造“参数齐全”的意图：用于验证骨架，不代表任何真实项目 */
function fullIntent(vendor: VendorId, extra: Partial<SwitchIntent> = {}): SwitchIntent {
  return createDefaultIntent({
    hostname: `lab-ASW1-1-${vendor}`,
    vendor,
    model: 'CE6866',
    role: 'ASW',
    structure: 'triple-fused',
    mgmt: { ip: '192.168.1.3', prefix: 24, gateway: '192.168.1.254', ntpServers: ['192.168.1.100'] },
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
      domainId: 1,
      enabled: true,
      keepAliveIp: '192.168.1.3',
      peerKeepAliveIp: '192.168.1.4',
      keepAliveInterface: 'XGE1/0/48',
      peerLinkPorts: ['100GE1/0/1', '100GE1/0/2'],
      priority: 150,
      systemMac: '0000-0000-0003',
      systemNumber: 1,
    },
    l2: { bridgeAddress: '0000-0000-0003' },
    loopback: { ip: '192.168.3.3' },
    ...extra,
  })
}

const out = {} as Record<VendorId, string>
for (const v of registeredSwitchVendors()) out[v] = generateSwitchDefaults(fullIntent(v))

section('注册表')

test('五厂商全部注册，未知厂商抛错而非静默回退', () => {
  assert.deepStrictEqual(registeredSwitchVendors(), ['huawei', 'h3c', 'maipu', 'ruijie', 'zte'])
  assert.strictEqual(getSwitchGenerator('H3C')?.id, 'h3c', '厂商名应大小写不敏感')
  assert.strictEqual(getSwitchGenerator('nokia'), undefined)
  assert.throws(() => generateSwitchDefaults(fullIntent('nokia' as VendorId)), /未注册的交换机厂商/)
})

section('华为 VRP/CE')
test('骨架完整', () => {
  const t = out.huawei
  has(t, 'system-view')
  has(t, 'sysname lab-ASW1-1-huawei')
  has(t, 'ip vpn-instance MGMT')
  has(t, 'interface Meth0/0/0')
  has(t, 'local-user netadmin password irreversible-cipher p1')
  has(t, 'stelnet server enable')
  has(t, 'snmp-agent usm-user v3 netadmin')
  has(t, 'vlan 89')
  has(t, 'stp v-stp enable')
  has(t, 'dfs-group 1')
  has(t, 'undo m-lag forward layer-3 enhanced disable')
  has(t, 'return')
})

section('H3C Comware')
test('骨架完整（独立心跳 VRF + user-role + Bridge-Aggregation）', () => {
  const t = out.h3c
  has(t, 'system-view')
  has(t, 'sysname lab-ASW1-1-h3c')
  has(t, 'ip vpn-instance MGMT')
  has(t, 'ip vpn-instance Mlag-KeepAliveLink')
  has(t, 'interface M-Gi0/0/0')
  has(t, 'local-user netadmin class manage')
  has(t, 'authorization-attribute user-role network-admin')
  has(t, 'public-key local create rsa')
  has(t, 'ssh server enable')
  has(t, 'line class aux')
  has(t, 'stp global enable')
  has(t, 'm-lag system-mac 0000-0000-0003')
  has(t, 'm-lag system-number 1')
  has(t, 'interface Bridge-Aggregation 100')
  has(t, 'port m-lag peer-link 1')
  has(t, 'return')
})

test('H3C 不输出未经验证的 SNMP 语法', () => {
  lacks(out.h3c, 'snmp-agent')
  has(out.h3c, '参考模板未提供 SNMPv3')
})

section('迈普 MPOS')
test('骨架完整（Cisco 风格 ip vrf + role + link-aggregation）', () => {
  const t = out.maipu
  has(t, 'config terminal')
  has(t, 'hostname lab-ASW1-1-maipu')
  has(t, 'ip vrf MGMT')
  has(t, 'interface dc0')
  has(t, 'ip vrf forwarding MGMT')
  has(t, 'role network-admin')
  has(t, 'local-user netadmin class manager')
  has(t, 'user-role network-admin')
  has(t, 'ip ssh server')
  has(t, 'snmp-server user netadmin')
  has(t, 'mlag domain 1')
  has(t, 'node id 1')
  has(t, 'mlag peer-link')
  has(t, 'interface link-aggregation100')
  has(t, 'spanning-tree enable')
})

section('锐捷 RGOS')
test('骨架完整（username privilege + vap domain + AggregatePort）', () => {
  const t = out.ruijie
  has(t, 'config terminal')
  has(t, 'hostname lab-ASW1-1-ruijie')
  has(t, 'ip vrf MGMT')
  has(t, 'interface Mgmt 0')
  has(t, 'aaa new-model')
  has(t, 'username netadmin privilege 15 password 0 p1')
  has(t, 'username operator privilege 4')
  has(t, 'username auditadmin privilege 1')
  has(t, 'enable service ssh-server')
  has(t, 'snmp-server user netadmin')
  has(t, 'vap domain 1')
  has(t, 'peer-keepalive local 192.168.1.3 peer 192.168.1.4')
  has(t, 'interface AggregatePort 100')
  has(t, 'peer-link')
  has(t, 'spanning-tree')
})

section('中兴 ZXROS')
test('骨架完整（模板化 AAA + smartgroup + MC-LAG）', () => {
  const t = out.zte
  has(t, 'configure terminal')
  has(t, 'hostname lab-ASW1-1-zte')
  has(t, 'interface mgmt_eth')
  has(t, 'ip route vrf mng 0.0.0.0 0.0.0.0 192.168.1.254')
  has(t, 'aaa-authentication-template 2001')
  has(t, 'aaa-authorization-template 2001')
  has(t, 'user-name netadmin')
  has(t, 'bind authorization-template 100')
  has(t, 'ssh server version 2')
  has(t, 'switchvlan-configuration')
  has(t, 'bridge-address 0000-0000-0003')
  has(t, 'interface smartgroup100')
  has(t, 'lacp peer-link smartgroup100')
  has(t, 'mc-lag priority 150')
})

test('中兴不输出未经验证的 SNMP 语法', () => {
  lacks(out.zte, 'snmp-agent')
  lacks(out.zte, 'snmp-server')
})

section('数据诚实（五家统一）')

test('参考模板的示例口令一个都不出现', () => {
  for (const [vendor, text] of Object.entries(out)) {
    for (const leaked of ['Project@2024', 'Project@2025', 'Project@2026', 'PROject@2024', 'Zzxcy@2025', 'xxxxxx']) {
      assert.ok(!text.includes(leaked), `${vendor} 泄露示例口令：${leaked}`)
    }
  }
})

test('缺参数时输出 {字段名} 占位与清单，不出现编造掩码', () => {
  for (const v of registeredSwitchVendors()) {
    const bare = createDefaultIntent({ hostname: 'x', vendor: v, role: 'ASW', structure: 'triple-fused' })
    const text = generateSwitchDefaults(bare)
    has(text, '{mgmtIp}')
    has(text, '待补充（必备）')
    lacks(text, '255.255.255.0')
  }
})

test('缺项清单按厂商差异化：各家 M-LAG 身份参数要求不同', () => {
  const bare = (v: VendorId) =>
    collectMissing(createDefaultIntent({ hostname: 'x', vendor: v, role: 'ASW', structure: 'triple-fused' }))
      .map((m) => m.field)

  // 未启用 M-LAG 时，五家都不应报 M-LAG 缺项
  for (const v of registeredSwitchVendors()) {
    assert.ok(!bare(v).some((f) => f.startsWith('mlag.')), `${v} 未启用 M-LAG 却报了缺项`)
  }

  const withMlag = (v: VendorId) =>
    collectMissing(
      createDefaultIntent({ hostname: 'x', vendor: v, role: 'ASW', structure: 'triple-fused', mlag: { enabled: true } }),
    ).map((m) => m.field)

  assert.ok(withMlag('h3c').includes('mlag.keepAliveInterface'))
  assert.ok(withMlag('h3c').includes('mlag.systemMac'))
  assert.ok(withMlag('h3c').includes('mlag.systemNumber'))
  assert.ok(withMlag('maipu').includes('mlag.systemNumber'))
  assert.ok(!withMlag('maipu').includes('mlag.systemMac'), '迈普不需要 systemMac')
  assert.ok(withMlag('zte').includes('mlag.keepAliveInterface'))
  assert.ok(withMlag('zte').includes('l2.bridgeAddress'))
  assert.ok(withMlag('huawei').includes('l2.bridgeAddress'))
  for (const v of registeredSwitchVendors()) {
    assert.ok(withMlag(v).includes('mlag.priority'), `${v} 未要求节点优先级`)
  }
})

test('优先级必须显式提供（禁止两台默认同值）', () => {
  for (const v of registeredSwitchVendors()) {
    const t = generateSwitchDefaults(
      createDefaultIntent({
        hostname: 'x',
        vendor: v,
        role: 'ASW',
        structure: 'triple-fused',
        mlag: { enabled: true, keepAliveIp: '10.0.0.1', peerKeepAliveIp: '10.0.0.2', peerLinkPorts: ['P1'] },
      }),
    )
    assert.ok(/priority[^\n]*\{mlagPriority\}/.test(t), `${v} 未把优先级标为占位符`)
  }
})

section('意图 YAML')

test('意图模板可直接解析并生成配置', () => {
  const { intent, issues } = parseSwitchIntent(switchIntentTemplate())
  assert.deepStrictEqual(issues, [])
  assert.ok(intent, '模板解析失败')
  const text = generateSwitchDefaults(intent!)
  has(text, 'sysname dc-ASW-1.1')
  has(text, '{mgmtIp}')
})

test('非法意图给出可定位的错误', () => {
  const bad = parseSwitchIntent('hostname: x\nvendor: nokia\nrole: ASW\nstructure: triple-fused\n')
  assert.ok(bad.issues.some((i) => i.message.includes('vendor 必须是')))

  const noHost = parseSwitchIntent('name: 项目\n')
  assert.strictEqual(noHost.intent, undefined)
  assert.ok(noHost.issues.some((i) => i.message.includes('缺少 hostname')))

  const brokenYaml = parseSwitchIntent('hostname: [')
  assert.ok(brokenYaml.issues[0].message.startsWith('YAML 语法错误'))
})

test('意图解析不补默认值（缺就是缺）', () => {
  const { intent } = parseSwitchIntent('hostname: x\nvendor: h3c\nrole: ASW\nstructure: triple-fused\n')
  assert.ok(intent)
  assert.strictEqual(intent!.mgmt, undefined)
  assert.strictEqual(intent!.vlans, undefined)
  assert.strictEqual(intent!.aaa, undefined)
})

console.log('')
summary()
