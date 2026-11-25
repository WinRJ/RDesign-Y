// 参考配置核对测试 —— 用真实上线配置的结构做夹具（只保留 VLAN/三层/路由行），
// 验证解析与归属比对；同时验证口令行不会被带进解析结果。

import assert from 'node:assert'
import {
  auditVlans,
  maskToPrefix,
  parseVrpConfig,
  renderVlanAudit,
  roleFromSysname,
} from '../src/switch/reference-config'
import { section, summary, test } from './harness'

/** 联试环境甲 ISW-Service1 的结构（节选自真实配置） */
const ISW_SERVICE = `#
sysname ISW-Service1
#
vlan batch 99 100 905 909 4063
#
interface Vlanif4063
 ip address 169.254.255.254 255.255.255.254
 ospf network-type p2p
#
ospf 1 router-id 10.20.84.9
 silent-interface all
 undo silent-interface Vlanif4063
 network 10.20.84.9 0.0.0.0
#
bgp 65220
 peer 10.20.84.10 as-number 65220
#
`

/** 融合网 ASW-1.1 的结构（节选自真实配置） */
const ASW_FUSED = `#
sysname dc-ASW-1.1
#
vlan batch 92 4063
#
vlan 92
 name Cloud-Ovn
#
interface Vlanif4063
 ip address 169.254.255.2 255.255.255.254
 ospf network-type p2p
#
bgp 65100
#
`

section('解析')

test('sysname / vlan batch / Vlanif / ospf / bgp 都能取出', () => {
  const p = parseVrpConfig(ISW_SERVICE)
  assert.strictEqual(p.sysname, 'ISW-Service1')
  assert.deepStrictEqual(p.vlanIds, [99, 100, 905, 909, 4063])
  assert.strictEqual(p.vlanifs.length, 1)
  assert.strictEqual(p.vlanifs[0].vlan, 4063)
  assert.strictEqual(p.vlanifs[0].ip, '169.254.255.254')
  assert.strictEqual(p.vlanifs[0].prefix, 31)
  assert.strictEqual(p.vlanifs[0].ospfP2p, true)
  assert.strictEqual(p.ospfPid, 1)
  assert.strictEqual(p.ospfRouterId, '10.20.84.9')
  assert.strictEqual(p.bgpAs, 65220)
})

test('vlan 块里的 name 能取出', () => {
  const p = parseVrpConfig(ASW_FUSED)
  assert.deepStrictEqual(p.vlanIds, [92, 4063])
  assert.deepStrictEqual(p.vlanNames, [{ id: 92, name: 'Cloud-Ovn' }])
})

test('vlan batch 支持 to 区间写法', () => {
  const p = parseVrpConfig('vlan batch 905 to 907 909\n')
  assert.deepStrictEqual(p.vlanIds, [905, 906, 907, 909])
})

test('掩码转前缀：连续才算，非连续返回 undefined', () => {
  assert.strictEqual(maskToPrefix('255.255.255.0'), 24)
  assert.strictEqual(maskToPrefix('255.255.255.254'), 31)
  assert.strictEqual(maskToPrefix('255.255.254.0'), 23)
  assert.strictEqual(maskToPrefix('255.255.0.255'), undefined)
  assert.strictEqual(maskToPrefix('255.255.255'), undefined)
  assert.strictEqual(maskToPrefix('abc'), undefined)
})

test('口令行不会被带进解析结果', () => {
  const text = [
    'sysname dc-ASW-1.1',
    'local-user netadmin password irreversible-cipher $1c$FAKEhashVALUE1234',
    'snmp-agent community read cipher Public@123',
    'vlan batch 92',
  ].join('\n')
  const p = parseVrpConfig(text)
  const serialized = JSON.stringify(p)
  assert.ok(!serialized.includes('$1c$'), '解析结果里出现了密文')
  assert.ok(!serialized.includes('Public@123'), '解析结果里出现了团体名')
  assert.deepStrictEqual(p.vlanIds, [92])
})

test('空文本与截断文本不抛异常', () => {
  assert.deepStrictEqual(parseVrpConfig('').vlanIds, [])
  assert.deepStrictEqual(parseVrpConfig('interface Vlanif').vlanifs, [])
  assert.deepStrictEqual(parseVrpConfig('vlan batch\n').vlanIds, [])
})

section('角色推断')

test('能从 sysname 取角色，取不到就返回 undefined', () => {
  assert.strictEqual(roleFromSysname('dc-ASW-1.1'), 'ASW')
  assert.strictEqual(roleFromSysname('ISW-MGMT-1-M01-42U'), 'ISW')
  assert.strictEqual(roleFromSysname('dc-PSW-1.1'), 'PSW')
  assert.strictEqual(roleFromSysname('OGSW-1-O01-33U'), 'OGSW')
  assert.strictEqual(roleFromSysname('随便一个名字'), undefined)
  assert.strictEqual(roleFromSysname(undefined), undefined)
})

section('归属比对')

test('业务外网 ISW 配 99/100/905/909 与规则一致，4063 归入目录外', () => {
  const audit = auditVlans(parseVrpConfig(ISW_SERVICE), {
    structure: 'triple-separated',
    role: 'ISW',
    plane: 'biz-outer',
  })
  assert.deepStrictEqual(audit.expected, [99, 100, 905, 909])
  assert.deepStrictEqual(audit.missing, [])
  assert.deepStrictEqual(audit.extra, [])
  assert.deepStrictEqual(audit.unknown, [4063])
})

test('业务内网 ASW 配 92 与规则一致', () => {
  const p = { ...parseVrpConfig(ASW_FUSED), vlanIds: [92] }
  const audit = auditVlans(p, { structure: 'triple-separated', role: 'ASW', plane: 'biz-inner' })
  assert.deepStrictEqual(audit.expected, [92])
  assert.deepStrictEqual(audit.missing, [])
  assert.deepStrictEqual(audit.extra, [])
})

test('三网分离的管理网 ASW 多配 92/951 会被判为多出', () => {
  const p = { ...parseVrpConfig('vlan batch 89 91 92 951'), vlanIds: [89, 91, 92, 951] }
  const audit = auditVlans(p, { structure: 'triple-separated', role: 'ASW', plane: 'mgmt' })
  assert.deepStrictEqual(audit.expected, [89, 91])
  assert.deepStrictEqual(audit.extra, [92, 951])
  assert.deepStrictEqual(audit.missing, [])
})

test('ISW 未复用时配了 92 判为多出，标 collapsed 后消失', () => {
  const p = { ...parseVrpConfig('vlan batch 92 99 100 905 909') }
  const plain = auditVlans(p, { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  assert.deepStrictEqual(plain.extra, [92])
  const collapsed = auditVlans(p, { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer', collapsed: true })
  assert.deepStrictEqual(collapsed.extra, [])
  assert.deepStrictEqual(collapsed.expected, [92, 99, 100, 905, 909])
})

test('Vlanif 的 VLAN 没进 vlan batch 会被单独指出', () => {
  // 真实配置里 Vlanif 前一定先建 VLAN；这里故意漏掉 4063，模拟截断或漏配
  const p = parseVrpConfig('sysname ISW-X\ninterface Vlanif4063\n ip address 169.254.255.254 255.255.255.254\n')
  const audit = auditVlans(p, { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  assert.deepStrictEqual(audit.undeclaredVlanif, [4063])
})

test('Vlanif1 不算未声明（默认 VLAN 无需 vlan 声明）', () => {
  const p = parseVrpConfig('sysname PSW1\ninterface Vlanif1\n ip address 10.20.8.1 255.255.255.0\n')
  assert.deepStrictEqual(auditVlans(p, { structure: 'triple-separated', role: 'PSW' }).undeclaredVlanif, [])
})

test('漏配会被判为缺失', () => {
  const p = parseVrpConfig('vlan batch 99 100')
  const audit = auditVlans(p, { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  assert.deepStrictEqual(audit.missing, [905, 909])
})

section('报告')

test('报告含表头、设备名与不一致标记', () => {
  const rows = [
    { source: 'ISW-Service1.txt', sysname: 'ISW-Service1', role: 'ISW', audit: auditVlans(parseVrpConfig(ISW_SERVICE), { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' }) },
    { source: 'ASW-bad.txt', sysname: 'ASW-bad', role: 'ASW', audit: auditVlans(parseVrpConfig('vlan batch 89 91 92 951'), { structure: 'triple-separated', role: 'ASW', plane: 'mgmt' }) },
  ]
  const text = renderVlanAudit(rows, { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  assert.ok(text.includes('| 配置 | 设备 | 角色 | 应终结 | 实际 |'))
  assert.ok(text.includes('角色按设备名逐份推断'))
  assert.ok(text.includes('ISW-Service1'))
  assert.ok(text.includes('⚠'))
  assert.ok(text.includes('结论：2 处不一致'))
})

test('全部一致时结论写明一致', () => {
  const audit = auditVlans(parseVrpConfig(ISW_SERVICE), { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  const text = renderVlanAudit([{ source: 'a.txt', sysname: 'ISW-Service1', role: 'ISW', audit }], {
    structure: 'triple-separated',
    role: 'ISW',
    plane: 'biz-outer',
  })
  assert.ok(text.includes('全部配置与最佳实践归属规则一致'))
})

section('零交集 = 规则可能没覆盖该平面')

// 实证：ISW-MGMT-1/2 实配只有 4001（管理）/4063（OSPF 互联），一个业务 VLAN 都没有。
// 若按“缺失 99/100/905/909”报，会让人去补一堆本不该存在于管理平面的 VLAN。
const ISW_MGMT = `#
sysname ISW-MGMT-1-M01-42U
#
vlan batch 4001 4063
#
interface Vlanif4001
 ip address 10.20.8.1 255.255.255.0
#
interface Vlanif4063
 ip address 169.254.255.254 255.255.255.254
 ospf network-type p2p
`

test('一个目录内 VLAN 都没终结时判为 noOverlap', () => {
  const audit = auditVlans(parseVrpConfig(ISW_MGMT), { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  assert.deepStrictEqual(audit.expected, [99, 100, 905, 909])
  assert.strictEqual(audit.noOverlap, true, '应终结集合与实际集合完全不交叠')
  assert.deepStrictEqual(audit.unknown, [4001, 4063], '4001/4063 是项目自定义，属目录外')
})

test('只漏两三个 VLAN 时不算 noOverlap（那是真漏配）', () => {
  const p = parseVrpConfig('vlan batch 99 100')
  const audit = auditVlans(p, { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  assert.strictEqual(audit.noOverlap, false, '有交集就不该判为零交集')
  assert.deepStrictEqual(audit.missing, [905, 909])
})

test('该角色本就不终结目录内 VLAN 时不算 noOverlap', () => {
  // expected 为空属于“规则明确说它不终结”，不是“规则没覆盖”，不该进人工判定节
  const audit = auditVlans(parseVrpConfig('vlan batch 4001'), { structure: 'triple-separated', role: 'CSW' })
  if (audit.expected.length === 0) assert.strictEqual(audit.noOverlap, false)
})

test('报告把零交集设备单列，且不计入不一致数', () => {
  const rows = [
    { source: 'ISW-Service1.txt', sysname: 'ISW-Service1', role: 'ISW' as const, audit: auditVlans(parseVrpConfig(ISW_SERVICE), { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' }) },
    { source: 'ISW-MGMT-1.txt', sysname: 'ISW-MGMT-1-M01-42U', role: 'ISW' as const, audit: auditVlans(parseVrpConfig(ISW_MGMT), { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' }) },
  ]
  const text = renderVlanAudit(rows, { structure: 'triple-separated', role: 'ISW', plane: 'biz-outer' })
  assert.ok(text.includes('需人工判定：该设备一个目录内 VLAN 都没终结'))
  assert.ok(text.includes('ISW-MGMT-1-M01-42U'))
  // ISW-Service1 与规则一致，零交集设备不进主表 → 结论应为“一致”，不是“4 处缺失”
  assert.ok(text.includes('全部配置与最佳实践归属规则一致'), '零交集设备不该把结论拉成不一致')
  assert.ok(!/结论：\d+ 处不一致/.test(text))
})

summary()
