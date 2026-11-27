// 端口平面与路由平面 —— 行为测试
// 运行：npx tsx test/planes.test.ts
//
// 守三件事：
//  1. 端口/路由的“该生成什么”由 plan 层算，命令语法归各厂商；没给规划就不生成，不猜
//  2. 路由模型与参考配置一致：M-LAG 横连跑 OSPF 传 loopback → loopback 建 iBGP → 上行直连口 eBGP
//  3. 五家都要出这两节，且各自的聚合口/邻居命令不能互相串味

import assert from 'node:assert'
import { has, lacks, section, summary, test } from './harness'
import { createDefaultIntent } from '../src/switch/presets'
import {
  interfaceToward,
  parseCidr,
  planBgp,
  planBundles,
  planOspf,
  prefixToWildcard,
  sameSubnet,
} from '../src/switch/plan'
import { generateSwitchDefaults } from '../src/switch'
import { generateHuaweiDefaults } from '../src/switch/generators/huawei'
import type { SwitchIntent } from '../src/switch/types'

function baseIntent(extra: Partial<SwitchIntent> = {}): SwitchIntent {
  return createDefaultIntent({
    hostname: 'dc-ASW-1.1',
    vendor: 'huawei',
    model: 'CE6866',
    role: 'ASW',
    structure: 'triple-separated',
    plane: 'biz-inner',
    mgmt: { ip: '192.168.1.3', prefix: 24, gateway: '192.168.1.254', ntpServers: ['192.168.1.100'] },
    aaa: { users: [{ name: 'netadmin', role: 'admin', password: 'p1' }] },
    ssh: { consolePassword: 'c1' },
    snmp: { authPassword: 's1', privPassword: 's2' },
    mlag: {
      enabled: true,
      domainId: 3,
      priority: 120,
      keepAliveIp: '192.168.1.3',
      peerKeepAliveIp: '192.168.1.4',
      peerLinkPorts: ['100GE1/0/1', '100GE1/0/2'],
    },
    l2: { bridgeAddress: '00e0-fc12-fff4' },
    loopback: { ip: '44.0.84.9' },
    ports: {
      bundles: [
        {
          trunkId: 1,
          description: 'To-MasterNode1-T1',
          memberPorts: ['10GE1/0/1', '10GE1/0/2'],
          mlagId: 1,
          pvid: 92,
        },
      ],
      l3Links: [
        { interface: '100GE1/0/5', ip: '10.255.64.2', prefix: 31, peerHostname: 'PSW-1.1', plane: 'mgmt' },
        { interface: '100GE1/0/6', ip: '10.255.64.4', prefix: 31, peerHostname: 'PSW-1.2', plane: 'mgmt' },
      ],
    },
    routing: {
      ospf: {
        enabled: true,
        processId: 1,
        area: '0.0.0.0',
        interlinkVlan: 4063,
        interlinkIp: '169.254.255.254',
        interlinkPrefix: 31,
      },
      bgp: {
        enabled: true,
        as: 65100,
        peers: [
          { address: '44.0.84.10', as: 65100, name: 'ASW-1.2', internal: true },
          { address: '10.255.64.3', as: 65200, name: 'PSW-1.1' },
        ],
        networks: ['44.10.0.0/16'],
      },
    },
    ...extra,
  })
}

section('规划计算：聚合口与网段换算')

test('未给 allowVlans 时取本设备 VLAN 清单；pvid 原样保留', () => {
  const b = planBundles(baseIntent())[0]
  assert.deepStrictEqual(b.allowVlans, [92])
  assert.strictEqual(b.pvid, 92)
  assert.strictEqual(b.mlagId, 1)
})

test('设备 VLAN 清单与 allowVlans 里的非法值（负数 / 越界）被过滤', () => {
  const p = planBundles(
    baseIntent({
      vlans: [
        { id: 92, name: 'v92' },
        { id: -1, name: 'bad' },
        { id: 9999, name: 'bad' },
      ],
      ports: {
        bundles: [
          { trunkId: 1, mode: 'trunk', memberPorts: ['GE1/0/1'], allowVlans: [92, -5, 4095] },
        ],
      },
    }),
  )
  // 设备清单里的 -1 / 9999 被过滤，仅 92 保留；显式 allowVlans 里的 -5 / 4095 也被过滤
  assert.deepStrictEqual(p[0].allowVlans, [92])
})

test('前缀通配符换算（OSPF network 用）', () => {
  assert.strictEqual(prefixToWildcard(24), '0.0.0.255')
  assert.strictEqual(prefixToWildcard(31), '0.0.0.1')
  assert.strictEqual(prefixToWildcard(32), '0.0.0.0')
  assert.strictEqual(prefixToWildcard(33), undefined)
})

test('CIDR 解析：合法才返回，非法不猜', () => {
  assert.deepStrictEqual(parseCidr('44.0.68.0/26'), { ip: '44.0.68.0', prefix: 26 })
  assert.strictEqual(parseCidr('44.0.68.0'), undefined)
  assert.strictEqual(parseCidr('44.0.68.0/33'), undefined)
})

test('同网段判定与“邻居走哪个直连口”', () => {
  assert.ok(sameSubnet('10.255.64.2', '10.255.64.3', 31))
  assert.ok(!sameSubnet('10.255.64.2', '10.255.64.1', 31), '/31 只有一对地址：.2/.3 与 .0/.1 不同网段')
  assert.strictEqual(interfaceToward(baseIntent(), '10.255.64.3'), '100GE1/0/5')
  assert.strictEqual(interfaceToward(baseIntent(), '10.255.64.5'), '100GE1/0/6')
  assert.strictEqual(interfaceToward(baseIntent(), '192.0.2.1'), undefined)
})

section('规划计算：OSPF 与 BGP')

test('OSPF 默认不启用（是否跑路由是项目决策）', () => {
  const i = baseIntent()
  i.routing = undefined
  assert.strictEqual(planOspf(i).enabled, false)
})

test('OSPF 宣告网段 = loopback + 互联地址 + 额外网段', () => {
  const p = planOspf(baseIntent())
  assert.strictEqual(p.enabled, true)
  assert.strictEqual(p.processId, 1)
  assert.strictEqual(p.interlinkVlan, 4063)
  assert.deepStrictEqual(
    p.networks.map((n) => `${n.ip}/${n.prefix}`),
    ['44.0.84.9/32', '169.254.255.254/31'],
  )
})

test('BGP 按“对端 AS 是否等于本机 AS”分 iBGP / eBGP', () => {
  const p = planBgp(baseIntent())
  assert.strictEqual(p.as, 65100)
  assert.deepStrictEqual(p.ibgp.map((x) => x.address), ['44.0.84.10'])
  assert.deepStrictEqual(p.ebgp.map((x) => x.address), ['10.255.64.3'])
  // VLAN 网段来自 vlans[].cidr；本用例未给 cidr，故只有 loopback 与显式网段
  assert.deepStrictEqual(
    p.networks.map((n) => `${n.ip}/${n.prefix}`),
    ['44.0.84.9/32', '44.10.0.0/16'],
  )
})

test('BGP network 取 VLAN 的 cidr', () => {
  const i = baseIntent()
  i.vlans = [{ id: 92, name: 'Cloud-Ovn', plane: 'ovn', cidr: '44.0.68.0/26' }]
  assert.deepStrictEqual(
    planBgp(i).networks.map((n) => `${n.ip}/${n.prefix}`),
    ['44.0.68.0/26', '44.0.84.9/32', '44.10.0.0/16'],
  )
})

section('华为生成结果：端口平面')

test('聚合口：成员口、M-LAG 双归、trunk 允许 VLAN 与 pvid', () => {
  const t = generateHuaweiDefaults(baseIntent())
  has(t, 'interface Eth-Trunk 1')
  has(t, 'trunkport 10GE1/0/1')
  has(t, 'dfs-group 3 m-lag 1')
  has(t, 'port trunk allow-pass vlan 92')
  has(t, 'port trunk pvid vlan 92')
  has(t, 'undo port trunk allow-pass vlan 1')
})

test('三层互联口：undo portswitch + 点分掩码', () => {
  const t = generateHuaweiDefaults(baseIntent())
  has(t, 'interface 100GE1/0/5')
  has(t, 'undo portswitch')
  has(t, 'ip address 10.255.64.2 255.255.255.254')
  has(t, 'description To_PSW-1.1')
})

test('成员口未提供时写占位符，不猜端口名', () => {
  const i = baseIntent()
  i.ports = { bundles: [{ trunkId: 9, memberPorts: [] }] }
  const t = generateHuaweiDefaults(i)
  has(t, 'trunkport {memberPorts}')
})

section('华为生成结果：路由平面')

test('OSPF：互联 VLAN 走 p2p，进程只放开该 VLAN', () => {
  const t = generateHuaweiDefaults(baseIntent())
  has(t, 'vlan 4063')
  has(t, 'interface Vlanif4063')
  has(t, 'ip address 169.254.255.254 255.255.255.254')
  has(t, 'ospf network-type p2p')
  has(t, 'ospf 1 router-id 44.0.84.9')
  has(t, 'silent-interface all')
  has(t, 'undo silent-interface Vlanif4063')
  has(t, 'network 44.0.84.9 0.0.0.0')
  has(t, 'network 169.254.255.254 0.0.0.1')
})

test('BGP：iBGP 经 loopback、eBGP 绑直连口', () => {
  const t = generateHuaweiDefaults(baseIntent())
  has(t, 'bgp 65100')
  has(t, 'peer PEER-IBGP connect-interface LoopBack0')
  has(t, 'peer 44.0.84.10 group PEER-IBGP')
  has(t, 'peer 10.255.64.3 connect-interface 100GE1/0/5')
  has(t, 'peer PEER-IBGP next-hop-local')
  has(t, 'network 44.10.0.0 255.255.0.0')
})

test('未提供 OSPF 互联 VLAN 时写占位符并列入清单', () => {
  const i = baseIntent()
  i.routing!.ospf!.interlinkVlan = undefined
  const t = generateHuaweiDefaults(i)
  has(t, 'vlan {interlinkVlan}')
  has(t, 'interface Vlanif{interlinkVlan}')
  has(t, 'undo silent-interface Vlanif{interlinkVlan}')
  has(t, 'routing.ospf.interlinkVlan')
})

test('OSPF 互联 VLAN 越界（99999）被过滤，不进 vlan / Vlanif 命令', () => {
  // interlinkVlan 是 VLAN 语义（1-4094），此前只判 undefined 不判范围：填 99999 会一路拼出
  // 「interface Vlanif99999」非法命令。生成兜底改用 isValidVlanId 判定，越界走未提供分支。
  const i = baseIntent()
  i.routing!.ospf!.interlinkVlan = 99999
  const t = generateHuaweiDefaults(i)
  lacks(t, 'vlan 99999')
  lacks(t, 'interface Vlanif99999')
  lacks(t, 'undo silent-interface Vlanif99999')
  // 越界与未提供走同一分支：都写占位符，不猜
  has(t, 'interface Vlanif{interlinkVlan}')
  has(t, 'undo silent-interface Vlanif{interlinkVlan}')
})

test('VLAN-IF 网关 MTU 越界被过滤，不进 mtu 命令', () => {
  // 网关 MTU 此前无任何防线：填 999999 会原样进「mtu 999999」命令。planGateways 兜底过滤非法值。
  const i = baseIntent({
    vlans: [{ id: 92, name: 'v92', cidr: '10.0.0.0/24', ip: '10.0.0.1', gatewayEnabled: true, mtu: 999999 }],
  })
  const t = generateHuaweiDefaults(i)
  has(t, 'interface Vlanif92') // 网关本身照常生成
  lacks(t, 'mtu 999999')
})

test('未启用路由时输出骨架并说明，不臆造邻居与 AS', () => {
  const i = baseIntent()
  i.routing = undefined
  const t = generateHuaweiDefaults(i)
  // 骨架形态下路由段照样出现，但每个项目级取值都是占位符，不能出现具体邻居
  has(t, '# ---- 路由平面 ----')
  has(t, '本机未规划动态路由')
  has(t, 'bgp {bgpAs}')
  lacks(t, 'peer 44.0.84.10')
  lacks(t, 'bgp 65100')
})

section('五厂商：端口与路由都不串味')

for (const vendor of ['huawei', 'h3c', 'maipu', 'ruijie', 'zte'] as const) {
  test(`${vendor} 生成端口平面与路由平面`, () => {
    const t = generateSwitchDefaults(baseIntent({ vendor }))
    has(t, '端口平面')
    has(t, '路由平面')
    has(t, '4063')
    has(t, '169.254.255.254')
    has(t, '65100')
    has(t, '44.0.84.9')
  })
}

test('各厂商聚合口关键字', () => {
  const intent = (v: SwitchIntent['vendor']) => baseIntent({ vendor: v })
  has(generateSwitchDefaults(intent('huawei')), 'interface Eth-Trunk 1')
  has(generateSwitchDefaults(intent('h3c')), 'interface Bridge-Aggregation 1')
  has(generateSwitchDefaults(intent('maipu')), 'interface link-aggregation1')
  has(generateSwitchDefaults(intent('ruijie')), 'interface AggregatePort 1')
  has(generateSwitchDefaults(intent('zte')), 'interface smartgroup1')
})

test('各厂商 BGP 进程关键字', () => {
  has(generateSwitchDefaults(baseIntent({ vendor: 'huawei' })), 'bgp 65100')
  has(generateSwitchDefaults(baseIntent({ vendor: 'h3c' })), 'address-family ipv4 unicast')
  has(generateSwitchDefaults(baseIntent({ vendor: 'maipu' })), 'router bgp 65100')
  has(generateSwitchDefaults(baseIntent({ vendor: 'ruijie' })), 'router bgp 65100')
  has(generateSwitchDefaults(baseIntent({ vendor: 'zte' })), 'router bgp 65100')
})

section('VLAN 92 只在与 ASW 复用时进 ISW')

test('ISW 默认不生成 vlan 92，复用后才生成', () => {
  const plain = generateHuaweiDefaults(
    baseIntent({
      hostname: 'dc-ISW-1.1',
      role: 'ISW',
      plane: 'biz-outer',
      structure: 'triple-separated',
      aswKind: undefined,
      ports: undefined,
      routing: undefined,
    }),
  )
  lacks(plain, 'vlan 92\n')

  const collapsed = generateHuaweiDefaults(
    baseIntent({
      hostname: 'dc-ISW-1.1',
      role: 'ISW',
      plane: 'biz-outer',
      structure: 'triple-separated',
      aswKind: undefined,
      collapsed: true,
      ports: undefined,
      routing: undefined,
    }),
  )
  has(collapsed, 'vlan 92')
  // 归属提示只在非复用时出现
  has(plain, 'ASW 与 ISW 未复用')
  lacks(collapsed, 'ASW 与 ISW 未复用')
})

section('网段去重')

// loopback 与互联地址由 planOspf/planBgp 自动纳入，用户往往在 networks 里再写一遍。
// 不去重会输出两条相同的 `network` 行：设备不报错，但看配置的人会以为生成器算错了。
test('OSPF 重复网段只留一份', () => {
  const o = planOspf(
    baseIntent({
      loopback: { ip: '10.255.0.11' },
      routing: {
        ospf: {
          enabled: true,
          interlinkVlan: 4063,
          interlinkIp: '169.254.255.10',
          interlinkPrefix: 31,
          networks: ['10.255.0.11/32', '169.254.255.10/31', '10.255.0.11/32'],
        },
      },
    }),
  )
  assert.strictEqual(o.networks.length, 2, `去重后应只有 loopback 与互联两个网段，实际 ${o.networks.length}`)
})

test('BGP network 重复只留一份', () => {
  const b = planBgp(
    baseIntent({
      loopback: { ip: '10.255.0.11' },
      routing: { bgp: { enabled: true, as: 65001, networks: ['10.255.0.11/32', '44.10.0.0/16'] } },
    }),
  )
  const keys = b.networks.map((n) => `${n.ip}/${n.prefix}`)
  assert.strictEqual(new Set(keys).size, keys.length, `存在重复宣告：${keys.join(', ')}`)
})

summary()
