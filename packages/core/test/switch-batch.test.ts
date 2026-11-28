import assert from 'node:assert'
import {
  MLAG_NODE_ID,
  MLAG_PRIORITY_BY_ENTRY,
  MLAG_SYSTEM_NUMBER,
  VRRP_PRIORITY,
  createDefaultIntent,
  defaultBgpAs,
  expandSwitchBatchPlan,
  generateSwitchBatch,
  generateSwitchDefaults,
  pairedDefaults,
  parseSwitchBatchPlan,
  switchBatchPlanTemplate,
  withBestPracticeDefaults,
  type SwitchBatchPlan,
  type SwitchIntent,
} from '../src/switch'
import { has, lacks, section, summary, test } from './harness'

function plan(count = 2): SwitchBatchPlan {
  return {
    structure: 'triple-fused',
    managementGateway: '192.168.10.1',
    pools: {
      management: '192.168.10.0/24',
      loopback: '10.255.255.0/24',
      keepalive: '169.254.100.0/24',
      ospf: '169.254.255.0/24',
    },
    groups: [{
      vendor: 'huawei',
      role: 'ASW',
      model: 'CE6866',
      plane: 'mgmt',
      aswKind: 'compute',
      hostnamePrefix: 'dc-ASW-1.',
      count,
      routing: { ospf: true, bgp: true },
      mlag: { enabled: true, peerLinkPorts: ['100GE1/0/47'] },
      ports: {
        physicalPorts: ['10GE1/0/1', '10GE1/0/2', '100GE1/0/47'],
        bundles: [{ trunkId: 1, mlagId: 3, memberPorts: ['10GE1/0/1'] }],
      },
      vlans: [{
        id: 92,
        name: 'Cloud-Ovn',
        cidr: '10.10.92.0/26',
        ips: Array.from({ length: count }, (_, index) => `10.10.92.${index + 2}`),
        vrrpVirtualIp: '10.10.92.1',
        dhcpServers: ['10.10.91.10'],
      }],
    }],
  }
}

section('成对默认值单一事实源')
test('主备编号与 VRRP 优先级共用常量，M-LAG 优先级两入口按原行为分列', () => {
  assert.deepStrictEqual(pairedDefaults(true, 'batch'), {
    vrrpPriority: VRRP_PRIORITY.primary,
    mlagPriority: MLAG_PRIORITY_BY_ENTRY.batch.primary,
    systemNumber: MLAG_SYSTEM_NUMBER.primary,
    nodeId: MLAG_NODE_ID.primary,
  })
  assert.deepStrictEqual(pairedDefaults(false, 'derive'), {
    vrrpPriority: VRRP_PRIORITY.secondary,
    mlagPriority: MLAG_PRIORITY_BY_ENTRY.derive.secondary,
    systemNumber: MLAG_SYSTEM_NUMBER.secondary,
    nodeId: MLAG_NODE_ID.secondary,
  })
  assert.ok(
    MLAG_PRIORITY_BY_ENTRY.batch.primary !== MLAG_PRIORITY_BY_ENTRY.derive.primary,
    '两入口 M-LAG 优先级口径仍不同，待定方向；此处钉住现状，防止静默漂移',
  )
})

section('最佳实践可编辑默认值')
test('AS 按角色与平面预填，显式值不被覆盖', () => {
  assert.strictEqual(defaultBgpAs('ASW', 'mgmt'), 65100)
  assert.strictEqual(defaultBgpAs('PSW', 'mgmt'), 65200)
  assert.strictEqual(defaultBgpAs('PSW', 'biz-inner'), 65210)
  assert.strictEqual(defaultBgpAs('PSW', 'storage'), 65220)
  assert.strictEqual(defaultBgpAs('ISW', 'biz-outer'), 65300)
  const base: SwitchIntent = {
    hostname: 'dc-ASW-1.1', vendor: 'huawei', role: 'ASW', structure: 'triple-fused', plane: 'mgmt',
    routing: { ospf: { enabled: true }, bgp: { enabled: true, as: 64999 } },
  }
  const full = withBestPracticeDefaults(base)
  assert.strictEqual(full.routing?.bgp?.as, 64999)
  assert.strictEqual(full.routing?.ospf?.interlinkVlan, 4094)
  assert.strictEqual(base.routing?.ospf?.interlinkVlan, undefined)
})

section('设备组与地址池展开')
test('双机自动配对、地址分配、iBGP 与 VRRP 优先级', () => {
  const expanded = expandSwitchBatchPlan(plan())
  assert.deepStrictEqual(expanded.issues, [])
  assert.strictEqual(expanded.intents.length, 2)
  const [first, second] = expanded.intents
  assert.strictEqual(first.mgmt?.ip, '192.168.10.2')
  assert.strictEqual(second.mgmt?.ip, '192.168.10.3')
  assert.strictEqual(first.mlag?.peerKeepAliveIp, second.mlag?.keepAliveIp)
  assert.strictEqual(first.routing?.bgp?.peers?.[0]?.address, second.loopback?.ip)
  assert.strictEqual(first.routing?.bgp?.as, 65100)
  assert.strictEqual(first.routing?.ospf?.interlinkVlan, 4094)
  assert.strictEqual(first.vlans?.[0]?.vrrpPriority, VRRP_PRIORITY.primary)
  assert.strictEqual(second.vlans?.[0]?.vrrpPriority, VRRP_PRIORITY.secondary)
  assert.strictEqual(first.mlag?.priority, MLAG_PRIORITY_BY_ENTRY.batch.primary)
  assert.strictEqual(second.mlag?.priority, MLAG_PRIORITY_BY_ENTRY.batch.secondary)
  assert.strictEqual(first.mlag?.systemNumber, MLAG_SYSTEM_NUMBER.primary)
  assert.strictEqual(second.mlag?.systemNumber, MLAG_SYSTEM_NUMBER.secondary)
  assert.strictEqual(first.mlag?.nodeId, MLAG_NODE_ID.primary)
  assert.strictEqual(second.mlag?.nodeId, MLAG_NODE_ID.secondary)
})

test('奇数最后一台独立，多对域号递增', () => {
  const expanded = expandSwitchBatchPlan(plan(5))
  assert.deepStrictEqual(expanded.issues, [])
  assert.strictEqual(expanded.intents.length, 5)
  assert.strictEqual(expanded.intents[0].mlag?.domainId, 1)
  assert.strictEqual(expanded.intents[2].mlag?.domainId, 2)
  assert.strictEqual(expanded.intents[4].mlag?.enabled, false)
  assert.strictEqual(expanded.intents[4].routing?.ospf?.enabled, false)
})

test('显式 AS、OSPF VLAN 与域号优先', () => {
  const input = plan()
  input.groups[0].bgpAs = 64001
  input.groups[0].mlag = { ...input.groups[0].mlag, domainId: 20 }
  input.groups[0].routing = { ospf: { enabled: true, interlinkVlan: 4063 }, bgp: true }
  const expanded = expandSwitchBatchPlan(input)
  assert.deepStrictEqual(expanded.issues, [])
  assert.strictEqual(expanded.intents[0].routing?.bgp?.as, 64001)
  assert.strictEqual(expanded.intents[0].routing?.ospf?.interlinkVlan, 4063)
  assert.strictEqual(expanded.intents[0].mlag?.domainId, 20)
})

test('地址池耗尽与显式 IP 冲突阻断生成', () => {
  const small = plan()
  small.pools.management = '192.168.10.0/30'
  small.managementGateway = '192.168.10.1'
  const exhausted = generateSwitchBatch(small)
  assert.strictEqual(exhausted.configs.length, 0)
  assert.ok(exhausted.issues.some((item) => item.message.includes('容量不足')))

  const duplicate = plan()
  duplicate.groups[0].nodes = [{ mgmt: { ip: '192.168.10.2' } }, { mgmt: { ip: '192.168.10.2' } }]
  const result = generateSwitchBatch(duplicate)
  assert.strictEqual(result.configs.length, 0)
  assert.ok(result.issues.some((item) => item.message.includes('同时分配')))
})

test('内置批量模板可真实解析并生成两台配置', () => {
  const parsed = parseSwitchBatchPlan(switchBatchPlanTemplate())
  assert.deepStrictEqual(parsed.issues, [])
  const result = generateSwitchBatch(parsed.plan!)
  assert.deepStrictEqual(result.issues, [])
  assert.strictEqual(result.configs.length, 2)
  // 模板给的是 CE6866-48S8CQ-P（48×25G + 8×100G）：未使用口按型号面板展开，
  // 不再要求模板里手写 physicalPorts，所以第二口必然出现在 shutdown 段
  has(result.configs[0].config, 'interface 25GE1/0/2')
  has(result.configs[0].config, '面板来源：型号 CE6866-48S8CQ-P')
  has(result.configs[0].config, 'shutdown')
})

section('五厂商业务网关与未使用端口')
function gatewayIntent(vendor: SwitchIntent['vendor']): SwitchIntent {
  return createDefaultIntent({
    hostname: `dc-ASW-${vendor}`,
    vendor,
    role: 'ASW',
    structure: 'triple-fused',
    mlag: { enabled: false },
    mgmt: { ip: '192.168.1.2', prefix: 24, gateway: '192.168.1.1' },
    loopback: { ip: '10.255.255.2' },
    vlans: [{ id: 92, name: 'Cloud-Ovn', cidr: '10.10.92.0/26', ip: '10.10.92.2', vrrpVirtualIp: '10.10.92.1', vrrpPriority: 120, dhcpServers: ['10.10.91.10'] }],
    ports: {
      physicalPorts: ['GE1', 'GE2', 'GE3'],
      unusedPorts: ['GE4'],
      bundles: [{ trunkId: 1, memberPorts: ['GE1'] }],
      l3Links: [{ interface: 'GE2', ip: '10.255.64.2', prefix: 31 }],
    },
  })
}

const expectations: Record<SwitchIntent['vendor'], string[]> = {
  huawei: ['vrrp vrid 92 virtual-ip 10.10.92.1', 'dhcp select relay', 'dhcp relay server-ip 10.10.91.10'],
  h3c: ['vrrp vrid 92 virtual-ip 10.10.92.1', 'dhcp select relay', 'dhcp relay server-address 10.10.91.10'],
  maipu: ['vrrp 92 ip 10.10.92.1', 'vrrp 92 static', 'ip dhcp relay server-address 10.10.91.10'],
  ruijie: ['vrrp 92 ip 10.10.92.1', 'vrrp mode dual-active', 'ip helper-address 10.10.91.10'],
  // anycastMac 未提供：中兴走 {anycastMac} 占位，不凭 VLAN ID 编造（地址类不编造）
  zte: ['ip address 10.10.92.2 255.255.255.192 secondary extra-mc-lag', 'interface mac-address {anycastMac} anycast', 'relay server group 92'],
}

for (const vendor of Object.keys(expectations) as SwitchIntent['vendor'][]) {
  test(`${vendor} 网关、DHCP 与逐口 shutdown`, () => {
    const text = generateSwitchDefaults(gatewayIntent(vendor))
    for (const fragment of expectations[vendor]) has(text, fragment)
    assert.match(text, /interface GE3\n(?:.*\n)*?.*shutdown/)
    assert.match(text, /interface GE4\n(?:.*\n)*?.*shutdown/)
    assert.doesNotMatch(text, /interface GE1\n description Unused-Shutdown/)
  })
}

test('shutdownUnused false 关闭自动 shutdown，纯 BGP 网段不自动建网关', () => {
  const intent = gatewayIntent('huawei')
  intent.ports!.shutdownUnused = false
  intent.vlans = [{ id: 92, name: 'Cloud-Ovn', cidr: '10.10.92.0/26' }]
  const text = generateSwitchDefaults(intent)
  lacks(text, 'Unused-Shutdown')
  lacks(text, 'interface Vlanif92')
})

test('已占用端口列入 unusedPorts 时阻断生成', () => {
  const intent = gatewayIntent('huawei')
  intent.ports!.unusedPorts = ['GE1']
  assert.throws(() => generateSwitchDefaults(intent), /不能列入 unusedPorts/)
})

summary()
