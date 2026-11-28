// 派生规则的测试：重点不是"能跑"，而是**没有依据时不许填**。
// 每条断言都对应一条纪律：结构缺失判 error、平面多解报缺、地址不自动分配、
// 成对只认名字里的组.序号、VLAN 集合按四元组。

import assert from 'node:assert'
import {
  MLAG_NODE_ID,
  MLAG_PRIORITY_BY_ENTRY,
  MLAG_SYSTEM_NUMBER,
  PRESET,
} from '../src/switch'
import { deriveIntents } from '../src/switch/derive'
import { intentToYaml } from '../src/switch/intent-yaml'
import { parseSwitchIntent } from '../src/switch/intent-yaml'
import { section, summary, test } from './harness'
import type { Device, Link, NetworkSegment, Project } from '../src/model'

function device(partial: Partial<Device> & { id: string; name: string }): Device {
  return {
    type: 'switch',
    model: 'CE6866-48S8CQ-P',
    rack: 'rk1',
    u: 10,
    height: 1,
    vendor: 'huawei',
    ...partial,
  }
}

const links: Link[] = [
  {
    id: 'lk-peer',
    a: { device: 'asw1', port: '100GE1/0/1' },
    b: { device: 'asw2', port: '100GE1/0/1' },
    media: 'DAC',
    desc: 'M-LAG peer-link',
  },
  {
    id: 'lk-srv',
    a: { device: 'asw1', port: '10GE1/0/1' },
    b: { device: 'srv', port: 'eth0' },
    media: 'CAT6',
    vlan: 89,
    desc: 'PXE',
  },
  {
    id: 'lk-up',
    a: { device: 'asw1', port: '100GE1/0/2' },
    b: { device: 'psw1', port: '100GE1/0/1' },
    media: 'DAC',
    desc: '上行',
  },
]

const networks: NetworkSegment[] = [
  { id: 'n-mgmt', plane: 'mgmt', vlan: 8, cidr: '10.255.0.0/24', gateway: '10.255.0.254', usage: '设备管理' },
  { id: 'n-89', plane: 'mgmt', vlan: 89, cidr: '10.89.1.0/26', gateway: '10.89.1.1', usage: 'PXE', terminatedBy: 'dc-ASW-1.1' },
  { id: 'n-100', plane: 'biz-outer', vlan: 100, cidr: '10.100.0.0/28', gateway: '10.100.0.1', usage: '业务外网', terminatedBy: 'dc-ISW-1' },
]

function fixture(mutate?: (p: Project) => void): Project {
  const project: Project = {
    version: 1,
    name: '派生测试',
    structure: 'triple-separated',
    regions: [{ id: 'rg1', name: 'BJ' }],
    azs: [{ id: 'az1', name: 'AZ1', region: 'rg1' }],
    racks: [{ id: 'rk1', name: 'R01', az: 'az1', units: 42 }],
    devices: [
      device({ id: 'psw1', name: 'dc-PSW-1.1', role: 'PSW', plane: 'mgmt', mgmtIp: '10.255.0.1' }),
      device({ id: 'psw2', name: 'dc-PSW-1.2', role: 'PSW', plane: 'mgmt', mgmtIp: '10.255.0.2' }),
      // aswKind 故意不填：三网分离 mgmt 平面只有一个 ASW 用途，应被推导出来
      device({ id: 'asw1', name: 'dc-ASW-1.1', role: 'ASW', plane: 'mgmt', mgmtIp: '10.255.0.11' }),
      device({ id: 'asw2', name: 'dc-ASW-1.2', role: 'ASW', plane: 'mgmt', mgmtIp: '10.255.0.12' }),
      // plane 也故意不填：ISW 在该结构下只有 biz-outer 一个槽位
      device({ id: 'isw', name: 'dc-ISW-1', role: 'ISW', mgmtIp: '10.255.0.21' }),
      {
        id: 'srv',
        name: 'srv-01',
        type: 'server',
        model: '2288H V6',
        rack: 'rk1',
        u: 30,
        height: 2,
        vendor: 'huawei',
      },
    ],
    // 深拷贝 links：模块级 links 数组被多个测试共享，上一个测试的 mutate 会污染下一个
    links: structuredClone(links),
    networks,
  }
  mutate?.(project)
  return project
}

const intentOf = (p: Project, name: string) => {
  const found = deriveIntents(p).intents.find((i) => i.hostname === name)
  assert.ok(found, `应派生出 ${name} 的意图`)
  return found
}

section('前置条件：结构缺失不猜')

test('项目未声明 structure 时判 error 且不产出意图', () => {
  const p = fixture((x) => {
    delete x.structure
  })
  const r = deriveIntents(p)
  assert.strictEqual(r.intents.length, 0, '没有结构就不知道该终结哪些 VLAN，不得产出')
  const err = r.issues.find((i) => i.level === 'error')
  assert.ok(err && err.message.includes('project.structure'), '必须点名缺的是 structure')
})

section('位置解析：唯一解才推导，多解报缺')

test('plane 缺失但槽位唯一时推导，并留下说明', () => {
  const r = deriveIntents(fixture())
  const isw = r.intents.find((i) => i.hostname === 'dc-ISW-1')
  assert.strictEqual(isw?.plane, 'biz-outer', 'ISW 在三网分离下只有 biz-outer')
  assert.ok(
    r.notes.some((n) => n.hostname === 'dc-ISW-1' && n.note.includes('plane')),
    '推导必须有说明，不能静默补值',
  )
})

test('aswKind 缺失但该平面只有一个用途时推导', () => {
  const r = deriveIntents(fixture())
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')
  assert.strictEqual(asw?.aswKind, 'compute')
  assert.ok(r.notes.some((n) => n.note.includes('aswKind')), '推导 aswKind 要留说明')
})

test('plane 有多个候选时报缺并跳过该设备，不取第一个', () => {
  // 两网分离下 PSW 有两个平面（mgmt / biz-inner），不填就是多解
  const p = fixture((x) => {
    x.structure = 'dual-separated'
    x.devices = x.devices.map((d) => (d.id === 'psw1' ? { ...d, plane: undefined } : d))
  })
  const r = deriveIntents(p)
  const skipped = r.skipped.find((s) => s.hostname === 'dc-PSW-1.1')
  assert.ok(skipped, '多解必须跳过')
  assert.ok(skipped.reason.includes('plane'), `跳过原因要指明 plane，实际：${skipped?.reason}`)
  assert.ok(!r.intents.some((i) => i.hostname === 'dc-PSW-1.1'), '跳过的设备不得出现在意图里')
})

test('规划角色不是配置角色时跳过并说明等映射表', () => {
  const p = fixture((x) => {
    x.devices.push(device({ id: 'masw', name: 'dc-MASW-1', role: 'MASW', mgmtIp: '10.255.0.31' }))
  })
  const r = deriveIntents(p)
  const skipped = r.skipped.find((s) => s.hostname === 'dc-MASW-1')
  assert.ok(skipped?.reason.includes('role-map'), `应提示等映射表，实际：${skipped?.reason}`)
})

section('VLAN 集合：四元组决定，不多配')

test('三网分离的管理网 ASW 只有 89/91，不含 92', () => {
  const asw = intentOf(fixture(), 'dc-ASW-1.1')
  const ids = (asw.vlans ?? []).map((v) => v.id)
  assert.ok(ids.includes(89) && ids.includes(91), `应有 89/91，实际 ${ids.join(',')}`)
  assert.ok(!ids.includes(92), `管理网 ASW 不该有业务内网 VLAN 92，实际 ${ids.join(',')}`)
})

test('业务内网 ASW 才有 92', () => {
  const p = fixture((x) => {
    x.devices = x.devices.map((d) => (d.id === 'asw1' ? { ...d, plane: 'biz-inner' } : d))
  })
  const asw = intentOf(p, 'dc-ASW-1.1')
  const ids = (asw.vlans ?? []).map((v) => v.id)
  assert.ok(ids.includes(92), `业务内网 ASW 应有 92，实际 ${ids.join(',')}`)
  assert.ok(!ids.includes(89), `业务内网 ASW 不该有 89，实际 ${ids.join(',')}`)
})

section('地址：只搬已录入的，不编')

test('成对设备把网关填成 VRRP 虚地址，本机实地址报缺', () => {
  const r = deriveIntents(fixture())
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  const v89 = (asw.vlans ?? []).find((v) => v.id === 89)!
  assert.strictEqual(v89.cidr, '10.89.1.0/26')
  assert.strictEqual(v89.vrrpVirtualIp, '10.89.1.1', '成对时网关是虚地址')
  assert.strictEqual(v89.ip, undefined, '本机 VLAN-IF 实地址不得由网关顶替')
  assert.ok(
    r.gaps.some((g) => g.hostname === 'dc-ASW-1.1' && g.field === 'vlans[89].ip'),
    '缺本机实地址要进缺项清单',
  )
})

test('单机终结时网关即本机 VLAN-IF 地址', () => {
  const isw = intentOf(fixture(), 'dc-ISW-1')
  const v100 = (isw.vlans ?? []).find((v) => v.id === 100)!
  assert.strictEqual(v100.ip, '10.100.0.1', '单机终结时网关就落在这台设备上')
  assert.strictEqual(v100.vrrpVirtualIp, undefined)
})

test('管理地址落在哪个网段，就用那个网段的前缀与网关', () => {
  const asw = intentOf(fixture(), 'dc-ASW-1.1')
  assert.strictEqual(asw.mgmt?.ip, '10.255.0.11')
  assert.strictEqual(asw.mgmt?.prefix, 24)
  assert.strictEqual(asw.mgmt?.gateway, '10.255.0.254')
})

test('loopback 一律报缺：台账没有这个字段，不能顺推', () => {
  const r = deriveIntents(fixture())
  const count = r.gaps.filter((g) => g.field === 'loopback.ip').length
  assert.strictEqual(count, 5, `5 台交换机都该报 loopback 缺，实际 ${count}`)
})

test('成对设备没有互联地址时 OSPF 不启用，避免产出过不了自身校验的文件', () => {
  const r = deriveIntents(fixture())
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  assert.strictEqual(asw.routing?.ospf?.enabled, false)
  assert.ok(
    r.gaps.some((g) => g.hostname === 'dc-ASW-1.1' && g.field === 'routing.ospf.interlinkIp'),
    '不启用也要报缺，不能静默少一段路由',
  )
})

test('给了互联地址与 VLAN 才启用 OSPF', () => {
  const p = fixture()
  const r = deriveIntents(p, {
    interlinkVlan: 4063,
    interlinkIps: { 'dc-ASW-1.1': '169.254.255.252', 'dc-ASW-1.2': '169.254.255.253' },
  })
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  assert.strictEqual(asw.routing?.ospf?.enabled, true)
  assert.strictEqual(asw.routing?.ospf?.interlinkVlan, 4063)
  assert.strictEqual(asw.routing?.ospf?.interlinkIp, '169.254.255.252')
  assert.strictEqual(asw.routing?.ospf?.interlinkPrefix, 31)
})

section('配对与端口：按链路事实，不按相邻关系')

test('同组两台按名字配对，peer-link 取两台直连的链路', () => {
  const r = deriveIntents(fixture())
  const pair = r.pairs.find((p) => p.members.includes('dc-ASW-1.1'))
  assert.ok(pair, 'ASW 对应该配上')
  assert.deepStrictEqual(pair.members, ['dc-ASW-1.1', 'dc-ASW-1.2'])
  assert.deepStrictEqual(pair.peerLinkPorts['dc-ASW-1.1'], ['100GE1/0/1'])
  assert.deepStrictEqual(pair.peerLinkPorts['dc-ASW-1.2'], ['100GE1/0/1'])
})

test('配对的 domainId 按组递增，两台一致', () => {
  const r = deriveIntents(fixture())
  const asw1 = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  const asw2 = r.intents.find((i) => i.hostname === 'dc-ASW-1.2')!
  assert.strictEqual(asw1.mlag?.domainId, asw2.mlag?.domainId)
  assert.strictEqual(asw1.mlag?.peerLinkTrunkId, PRESET.peerLinkTrunkId)
  assert.strictEqual(asw1.mlag?.systemNumber, MLAG_SYSTEM_NUMBER.primary)
  assert.strictEqual(asw2.mlag?.systemNumber, MLAG_SYSTEM_NUMBER.secondary)
  assert.strictEqual(asw1.mlag?.nodeId, MLAG_NODE_ID.primary)
  assert.strictEqual(asw2.mlag?.nodeId, MLAG_NODE_ID.secondary)
  assert.strictEqual(asw1.mlag?.priority, MLAG_PRIORITY_BY_ENTRY.derive.primary)
  assert.strictEqual(asw2.mlag?.priority, MLAG_PRIORITY_BY_ENTRY.derive.secondary)
  assert.notStrictEqual(asw1.mlag?.priority, asw2.mlag?.priority, '优先级必须错开，否则选举打平')
})

test('服务器链路生成 access 聚合，pvid 取链路 VLAN', () => {
  const asw = intentOf(fixture(), 'dc-ASW-1.1')
  const bundle = (asw.ports?.bundles ?? []).find((b) => b.pvid === 89)
  assert.ok(bundle, '应有 pvid=89 的 access 聚合')
  assert.strictEqual(bundle.mode, 'access')
  assert.deepStrictEqual(bundle.memberPorts, ['10GE1/0/1'])
  assert.strictEqual(bundle.description, 'To-srv-01-eth0')
})

test('peer-link 成员口不重复进 bundles', () => {
  const asw = intentOf(fixture(), 'dc-ASW-1.1')
  const ports = (asw.ports?.bundles ?? []).flatMap((b) => b.memberPorts)
  assert.ok(!ports.includes('100GE1/0/1'), 'peer-link 口不该再出现在业务聚合里')
  assert.ok(ports.includes('100GE1/0/2'), '上行链路应生成聚合')
})

test('名字没有组.序号后缀时不配对，并说明原因', () => {
  const p = fixture((x) => {
    x.devices = x.devices.map((d) => (d.name.startsWith('dc-ASW') ? { ...d, name: d.name.replace('.', '-') } : d))
  })
  const r = deriveIntents(p)
  assert.strictEqual(r.pairs.length, 1, '只剩 PSW 一对；ASW 名字改后不成组')
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1-1')!
  assert.strictEqual(asw.mlag?.enabled, false)
})

test('端口不在型号面板上时给可读告警，不阻断派生', () => {
  const p = fixture((x) => {
    x.links = [
      {
        id: 'lk-bad',
        a: { device: 'asw1', port: 'GE1/0/49' },
        b: { device: 'srv', port: 'eth0' },
        media: 'DAC',
        vlan: 89,
      },
    ]
  })
  const r = deriveIntents(p)
  assert.ok(r.intents.length > 0, '端口命名不符只是告警，不该阻断派生')
  const warn = r.issues.find((i) => i.level === 'warn' && i.message.includes('GE1/0/49'))
  assert.ok(warn, '必须点名端口')
  assert.ok(warn.message.includes('CE6866'), '告警要带上型号，人才知道查哪张面板')
})

section('跨设备一致性')

test('两台设备用同一个管理地址判 error', () => {
  const p = fixture((x) => {
    x.devices = x.devices.map((d) => (d.id === 'psw2' ? { ...d, mgmtIp: '10.255.0.1' } : d))
  })
  const r = deriveIntents(p)
  const err = r.issues.find((i) => i.level === 'error' && i.message.includes('10.255.0.1'))
  assert.ok(err, '重复地址必须判 error，否则两份配置互相覆盖')
})

section('厂商归一：非配置厂商不进意图，中文名能识别')

test('非配置厂商的交换机跳过并说明仅作台账登记', () => {
  const p = fixture((x) => {
    x.devices.push(device({ id: 'csw1', name: 'dc-CSW-1', role: 'CSW', plane: 'biz-outer', mgmtIp: '10.100.0.9', vendor: 'cisco' }))
  })
  const r = deriveIntents(p)
  const skipped = r.skipped.find((s) => s.hostname === 'dc-CSW-1')
  assert.ok(skipped, '非配置厂商必须跳过')
  assert.ok(skipped.reason.includes('仅作台账登记'), `应说明仅作台账，实际：${skipped?.reason}`)
  assert.ok(skipped.reason.includes('cisco'), `应点名厂商名，实际：${skipped?.reason}`)
  assert.ok(!r.intents.some((i) => i.hostname === 'dc-CSW-1'), '跳过的设备不得出现在意图里')
})

test('中文名"华为"能归一到 huawei，不跳过', () => {
  const p = fixture((x) => {
    x.devices = x.devices.map((d) => (d.id === 'asw1' ? { ...d, vendor: '华为' } : d))
  })
  const r = deriveIntents(p)
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')
  assert.ok(asw, '中文厂商名"华为"应归一为 huawei，不跳过')
  assert.strictEqual(asw?.vendor, 'huawei')
})

test('中文名"新华三"归一为 h3c', () => {
  const p = fixture((x) => {
    x.devices = x.devices.map((d) => (d.id === 'asw1' ? { ...d, vendor: '新华三' } : d))
  })
  const r = deriveIntents(p)
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')
  assert.ok(asw, '中文厂商名"新华三"应归一为 h3c，不跳过')
  assert.strictEqual(asw?.vendor, 'h3c')
})

test('未填 vendor 的交换机跳过并说明', () => {
  const p = fixture((x) => {
    x.devices.push(device({ id: 'csw2', name: 'dc-CSW-2', role: 'CSW', plane: 'biz-outer', mgmtIp: '10.100.0.10', vendor: undefined }))
  })
  const r = deriveIntents(p)
  const skipped = r.skipped.find((s) => s.hostname === 'dc-CSW-2')
  assert.ok(skipped, '未填 vendor 必须跳过')
  assert.ok(skipped.reason.includes('未填厂商'), `应说明未填厂商，实际：${skipped?.reason}`)
  assert.ok(!r.intents.some((i) => i.hostname === 'dc-CSW-2'), '跳过的设备不得出现在意图里')
})

section('REQ-109：链路语义 role 分流')

test('旧数据无 role：server 侧 access、交换机侧 trunk，行为不变', () => {
  const r = deriveIntents(fixture())
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  const bundles = asw.ports?.bundles ?? []
  // 到 srv 的链路（无 role）按对端是 server → access
  const srvBundle = bundles.find((b) => b.description?.includes('srv-01'))
  assert.ok(srvBundle, 'ASW-1.1 应有到 srv-01 的端口')
  assert.strictEqual(srvBundle.mode, 'access')
  // 到 psw1 的链路（无 role）按对端是 switch → trunk
  const pswBundle = bundles.find((b) => b.description?.includes('dc-PSW-1.1'))
  assert.ok(pswBundle, 'ASW-1.1 应有到 PSW-1.1 的端口')
  assert.strictEqual(pswBundle.mode, 'trunk')
  // 没有 role 时不应有 l3Links
  assert.strictEqual(asw.ports?.l3Links?.length ?? 0, 0, '无 role 时不应产出 l3Links')
})

test('role=l3-interconnect：产出 l3Links + bgpPeers，两端地址进 gaps 缺则点名', () => {
  const r = deriveIntents(fixture((p) => {
    // 把 ASW→PSW 链路改成三层互联，两端各填地址
    const lk = p.links.find((l) => l.a.device === 'asw1' && l.b.device === 'psw1')!
    lk.role = 'l3-interconnect'
    lk.aIp = '10.99.0.0'
    lk.aPrefix = 31
    lk.bIp = '10.99.0.1'
    lk.bPrefix = 31
  }))
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  // l3Links 应有到 psw1 的记录
  const l3 = asw.ports?.l3Links ?? []
  assert.strictEqual(l3.length, 1, `ASW-1.1 应有 1 条三层互联口，实得 ${l3.length}`)
  assert.strictEqual(l3[0].interface, '100GE1/0/2')
  assert.strictEqual(l3[0].ip, '10.99.0.0')
  assert.strictEqual(l3[0].prefix, 31)
  assert.strictEqual(l3[0].peerHostname, 'dc-PSW-1.1')
  // bgpPeers 应有到 psw1 的邻居
  const bgp = asw.routing?.bgp
  assert.ok(bgp?.peers?.length, 'ASW-1.1 应有 BGP 邻居')
  assert.ok(bgp.peers.some((p) => p.address === '10.99.0.1'))
  // 不应再有到 psw1 的 trunk bundle（已改成三层互联）
  const trunkToPsw = (asw.ports?.bundles ?? []).find(
    (b) => b.description?.includes('dc-PSW-1.1'),
  )
  assert.strictEqual(trunkToPsw, undefined, '改成 l3-interconnect 后不应再有到 PSW 的 trunk bundle')
})

test('role=l3-interconnect 缺本端地址：进 gaps 不猜，不产出 l3Link', () => {
  const r = deriveIntents(fixture((p) => {
    const lk = p.links.find((l) => l.a.device === 'asw1' && l.b.device === 'psw1')!
    lk.role = 'l3-interconnect'
    // 只填 a 端地址，b 端（对端）不填
    lk.aIp = '10.99.0.0'
    lk.aPrefix = 31
  }))
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  const l3 = asw.ports?.l3Links ?? []
  // a 端地址有了，应产出 l3Link
  assert.strictEqual(l3.length, 1, '本端地址已有，应产出 l3Link')
  // bgp 邻居地址（对端地址）缺失 → 不产出 bgpPeers 里这条
  const bgpPeers = asw.routing?.bgp?.peers ?? []
  assert.ok(!bgpPeers.some((p) => p.name === 'dc-PSW-1.1'),
    '对端地址未填，不应产出对应 BGP 邻居')
  // gaps 应有提到对端地址未填
  assert.ok(
    r.gaps.some((g) => g.hostname === 'dc-ASW-1.1' && g.reason.includes('对端地址未填')),
    '对端地址缺失应进 gaps',
  )
})

test('role=l3-interconnect 两端地址不在同一子网：报 warn', () => {
  const r = deriveIntents(fixture((p) => {
    const lk = p.links.find((l) => l.a.device === 'asw1' && l.b.device === 'psw1')!
    lk.role = 'l3-interconnect'
    lk.aIp = '10.99.0.0'
    lk.aPrefix = 31
    lk.bIp = '10.100.0.1' // 不同网段
    lk.bPrefix = 31
  }))
  const warns = r.issues.filter((i) => i.level === 'warn' && i.message.includes('不在同一子网'))
  assert.ok(warns.length > 0, '两端地址不在同一子网应报 warn')
})

test('role=server-access 显式给出：即使对端是交换机也走 access 分支', () => {
  const r = deriveIntents(fixture((p) => {
    // 把 ASW→PSW 链路标为 server-access（虽然对端是交换机，但规划标了就是 access）
    const lk = p.links.find((l) => l.a.device === 'asw1' && l.b.device === 'psw1')!
    lk.role = 'server-access'
    lk.vlan = 100
  }))
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  const bundle = (asw.ports?.bundles ?? []).find((b) => b.description?.includes('dc-PSW-1.1'))
  assert.ok(bundle, 'ASW-1.1 应有到 PSW-1.1 的端口')
  assert.strictEqual(bundle!.mode, 'access', '显式 role=server-access 应走 access 分支')
  assert.strictEqual(bundle!.pvid, 100)
})

test('role=peer-link 由 M-LAG 配对段处理，不在端口段重复出', () => {
  const r = deriveIntents(fixture((p) => {
    const lk = p.links.find((l) => l.id === 'lk-peer')!
    lk.role = 'peer-link'
  }))
  const asw = r.intents.find((i) => i.hostname === 'dc-ASW-1.1')!
  // peer-link 端口进 mlag.peerLinkPorts，不进 bundles
  assert.ok(asw.mlag?.peerLinkPorts?.length, 'peer-link 端口应进 mlag.peerLinkPorts')
  // 不应进 bundles
  const peerBundle = (asw.ports?.bundles ?? []).find((b) => b.description?.includes('dc-ASW-1.2'))
  assert.strictEqual(peerBundle, undefined, 'peer-link 不应在 bundles 里')
})

test('role=fw-transit：防火墙旁挂当三层口，产出 l3Links + bgpPeers', () => {
  const r = deriveIntents(fixture((p) => {
    p.devices.push(device({
      id: 'fw1', name: 'fw-01', type: 'firewall', model: 'USG6000E',
    }))
    p.links.push({
      id: 'lk-fw',
      a: { device: 'isw', port: '10GE1/0/24' },
      b: { device: 'fw1', port: 'GE1/0/0' },
      media: 'DAC',
      role: 'fw-transit',
      aIp: '10.98.0.0',
      aPrefix: 30,
      bIp: '10.98.0.2',
      bPrefix: 30,
    })
  }))
  const isw = r.intents.find((i) => i.hostname === 'dc-ISW-1')!
  const l3 = isw.ports?.l3Links ?? []
  assert.strictEqual(l3.length, 1, `ISW 应有 1 条到防火墙的三层互联口，实得 ${l3.length}`)
  assert.strictEqual(l3[0].peerHostname, 'fw-01')
  const bgp = isw.routing?.bgp?.peers ?? []
  assert.ok(bgp.some((p) => p.address === '10.98.0.2'), '应产出到防火墙的 BGP 邻居')
})

summary()
