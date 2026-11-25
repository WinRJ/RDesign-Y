// 最佳实践数据化 + 命名规范 —— 行为测试
// 运行：npx tsx test/best-practice.test.ts
//
// 守两件事：
//  1. VLAN 归属按“结构 + 角色 + 平面 + 用途”推导，分离结构下不得把存储 VLAN 配到管理网 ASW
//  2. 设备名解析能认出参考规划里的历史写法，并对偏离给出建议而不静默改名

import assert from 'node:assert'
import { has, lacks, section, summary, test } from './harness'
import { isSlotValid, unexpectedVlans, vlanScopeHint, vlansFor } from '../src/switch/best-practice'
import { buildHostname, hostnameExamples, parseHostname } from '../src/switch/naming'
import { createDefaultIntent } from '../src/switch/presets'
import { generateHuaweiDefaults } from '../src/switch/generators/huawei'
import { parseSwitchIntent } from '../src/switch/intent-yaml'
import type { VlanDef } from '../src/switch/types'

const ids = (v: VlanDef[]): number[] => v.map((x) => x.id)

section('VLAN 归属：按结构 + 角色 + 平面 + 用途推导')

test('三网融合：计算节点 ASW 终结 89/91/92/951', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-fused', 'ASW', 'mgmt', 'compute')), [89, 91, 92, 951])
})

test('三网分离：管理网 ASW 只有 89/91，不含 92/951', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-separated', 'ASW', 'mgmt', 'compute')), [89, 91])
})

test('三网分离：业务内网 ASW 只有 92', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-separated', 'ASW', 'biz-inner')), [92])
})

test('两网分离：管理网 ASW 含 951（管理网含存储）', () => {
  assert.deepStrictEqual(ids(vlansFor('dual-separated', 'ASW', 'mgmt', 'compute')), [89, 91, 951])
})

test('存储接入组与存储内部组 VLAN 集合不同', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-fused', 'ASW', 'mgmt', 'stor-mgmt')), [891, 892, 893, 894, 902, 904, 906])
  assert.deepStrictEqual(ids(vlansFor('triple-fused', 'ASW', 'mgmt', 'stor-service')), [901, 903, 910])
})

test('三网分离的存储组落在 storage 平面', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-separated', 'ASW', 'storage', 'stor-mgmt')), [891, 892, 893, 894, 902, 904, 906])
  assert.deepStrictEqual(ids(vlansFor('triple-separated', 'ASW', 'storage', 'compute')), [951])
})

test('业务外网 ISW 默认不含 92（ASW 与 ISW 独立部署）', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-fused', 'ISW', 'biz-outer')), [99, 100, 905, 909])
})

test('ASW 与 ISW 复用（collapsed）时 ISW 才终结 92', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-fused', 'ISW', 'biz-outer', undefined, { collapsed: true })), [
    92, 99, 100, 905, 909,
  ])
})

test('909 属于业务外网，由 ISW 终结（对象存储网关业务外网 IP）', () => {
  const spec = vlansFor('triple-separated', 'ISW', 'biz-outer').find((v) => v.id === 909)
  assert.strictEqual(spec?.plane, 'biz-outer')
  assert.deepStrictEqual(ids(vlansFor('triple-separated', 'ASW', 'mgmt', 'compute')), [89, 91])
})

test('PSW 不终结业务 VLAN（只做二层透传）', () => {
  assert.deepStrictEqual(vlansFor('triple-fused', 'PSW', 'mgmt'), [])
})

test('带外核心 OGSW 终结 8/10/103', () => {
  assert.deepStrictEqual(ids(vlansFor('triple-fused', 'OGSW', 'oob')), [8, 10, 103])
})

test('908 未指明终结角色：任何角色都不默认生成', () => {
  for (const role of ['ASW', 'ISW', 'PSW', 'OGSW'] as const) {
    assert.ok(!ids(vlansFor('triple-fused', role)).includes(908), `${role} 不应默认包含 908`)
  }
})

test('结构—角色—平面组合矩阵', () => {
  assert.ok(isSlotValid('triple-separated', 'ASW', 'storage', 'stor-mgmt'))
  assert.ok(!isSlotValid('dual-separated', 'ASW', 'storage', 'stor-mgmt'), '两网分离没有独立存储平面')
  assert.ok(!isSlotValid('triple-fused', 'PSW', 'biz-inner'), '融合结构没有独立业务内网 PSW')
  assert.ok(isSlotValid('triple-fused', 'OSW', 'oob'))
})

section('VLAN 归属校验与说明')

test('不该出现的 VLAN 会被指出（融合 ASW 给了 891）', () => {
  const extra = unexpectedVlans('triple-fused', 'ASW', 'mgmt', 'compute', [
    { id: 89, name: 'Cloud-Pxe' },
    { id: 891, name: 'OSS-Mgmt' },
    { id: 4063, name: 'Ospf-Link' },
  ])
  // 4063 不在目录内，属于项目级 VLAN，不当成违规
  assert.deepStrictEqual(ids(extra), [891])
})

test('说明行交代“应终结哪些”与“清单外的多出来什么”', () => {
  const lines = vlanScopeHint('triple-separated', 'ASW', 'mgmt', 'compute', [
    { id: 89, name: 'Cloud-Pxe' },
    { id: 951, name: 'Cloud-Storage' },
  ])
  assert.ok(lines[0].includes('89 / 91'))
  assert.ok(lines.some((l) => l.includes('951')), '应提示 951 不属于该角色')
})

section('设备命名：解析历史写法')

test('PSW1 解析为 PSW-1，并提示规范写法', () => {
  const r = parseHostname('PSW1')
  assert.strictEqual(r.parts?.role, 'PSW')
  assert.strictEqual(r.parts?.index, 1)
  assert.strictEqual(r.canonical, 'PSW-1')
  assert.strictEqual(r.deviations.length, 1)
})

test('ASW1-1 解析为 ASW-1.1（组号分隔符允许历史写法）', () => {
  const r = parseHostname('ASW1-1')
  assert.strictEqual(r.parts?.role, 'ASW')
  assert.strictEqual(r.parts?.group, 1)
  assert.strictEqual(r.parts?.index, 1)
  assert.strictEqual(r.canonical, 'ASW-1.1')
  assert.strictEqual(r.deviations.length, 1)
})

test('ASW-StorMgmt-1.1 认出块存储业务组', () => {
  const r = parseHostname('ASW-StorMgmt-1.1')
  assert.strictEqual(r.parts?.kind, 'stor-mgmt')
  assert.strictEqual(r.canonical, 'ASW-StorMgmt-1.1')
  assert.deepStrictEqual(r.deviations, [])
})

test('ASW-StorService-1.2 认出块存储内部组', () => {
  const r = parseHostname('ASW-StorService-1.2')
  assert.strictEqual(r.parts?.kind, 'stor-service')
  assert.strictEqual(r.canonical, 'ASW-StorService-1.2')
})

test('ASW-Storage-1.1 语义不明确时报错而非猜用途', () => {
  const r = parseHostname('ASW-Storage-1.1')
  assert.strictEqual(r.parts, undefined)
  assert.ok(r.error?.includes('StorMgmt'))
})

test('OSW-N / OSW-S 与 OGSW-1 分别解析', () => {
  const n = parseHostname('OSW-N')
  assert.strictEqual(n.parts?.segment, 'N')
  const o = parseHostname('OGSW-1')
  assert.strictEqual(o.parts?.role, 'OGSW')
  assert.strictEqual(o.canonical, 'OGSW-1')
})

test('无法识别角色时给出原因，不猜', () => {
  const r = parseHostname('SW-CORE-01')
  assert.strictEqual(r.parts, undefined)
  assert.ok(r.error?.includes('角色'))
})

test('规范写法示例自洽（构建后再解析仍为规范形式）', () => {
  for (const name of hostnameExamples()) {
    const r = parseHostname(name)
    assert.deepStrictEqual(r.deviations, [], `${name} 应已是规范写法：${r.error ?? ''}`)
    assert.strictEqual(r.canonical, name)
  }
})

section('结构一致性进入生成结果')

test('三网分离：管理网 ASW 不生成 92/951 的 vlan 配置', () => {
  const intent = createDefaultIntent({
    hostname: 'dc-ASW-1.1',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-separated',
    plane: 'mgmt',
    aswKind: 'compute',
  })
  const text = generateHuaweiDefaults(intent)
  has(text, 'vlan 89')
  has(text, 'vlan 91')
  lacks(text, 'vlan 92\n')
  lacks(text, 'vlan 951')
  has(text, '按最佳实践归属规则，该设备应终结 VLAN：89 / 91')
})

test('三网分离：业务内网 ASW 只生成 92', () => {
  const intent = createDefaultIntent({
    hostname: 'dc-ASW-2.1',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-separated',
    plane: 'biz-inner',
  })
  const text = generateHuaweiDefaults(intent)
  has(text, 'vlan 92')
  lacks(text, 'vlan 89\n')
  lacks(text, 'vlan 951')
})

test('PSW 不生成 VLAN 段内容，并说明原因', () => {
  const intent = createDefaultIntent({
    hostname: 'dc-PSW-1',
    vendor: 'huawei',
    role: 'PSW',
    structure: 'triple-fused',
  })
  const text = generateHuaweiDefaults(intent)
  has(text, '不终结业务 VLAN')
  lacks(text, 'vlan 89')
})

section('意图解析：结构一致性与命名提示')

test('设备名与 role 不一致时给出警告', () => {
  const { intent, issues } = parseSwitchIntent(`hostname: dc-PSW-1
vendor: huawei
role: ASW
structure: triple-fused
`)
  assert.ok(intent)
  assert.ok(issues.some((i) => i.level === 'warn' && i.message.includes('不一致')))
})

test('不存在的结构/角色/平面组合给出警告', () => {
  const { issues } = parseSwitchIntent(`hostname: dc-ASW-1.1
vendor: huawei
role: ASW
structure: dual-separated
plane: storage
`)
  assert.ok(issues.some((i) => i.level === 'warn' && i.message.includes('不存在')))
})

test('VLAN 清单含不该有的 VLAN 时给出警告', () => {
  const { issues } = parseSwitchIntent(`hostname: dc-ASW-1.1
vendor: huawei
role: ASW
structure: triple-separated
plane: mgmt
vlans:
  - { id: 89, name: Cloud-Pxe }
  - { id: 951, name: Cloud-Storage }
`)
  assert.ok(issues.some((i) => i.level === 'warn' && i.message.includes('951')))
})

test('合法意图不产生任何 issue', () => {
  const { issues } = parseSwitchIntent(`hostname: dc-ASW-StorMgmt-1.1
vendor: huawei
role: ASW
structure: triple-separated
plane: storage
aswKind: stor-mgmt
vlans:
  - { id: 891, name: OSS-Mgmt }
  - { id: 902, name: OSS-Cluster }
`)
  assert.deepStrictEqual(issues, [])
})

console.log('')
summary()
