// 型号面板与端口号推导：型号确定后端口就确定，未使用口不该再由人列全量
//
// 这些用例守的是三件事：
//  1. 面板数据只对“有出处”的型号生效，查不到就报未收录，不返回空面板蒙混；
//  2. 端口名按厂商命名生成，跨厂商不串味（华为 100GE / H3C HundredGigE）；
//  3. 已占用端口若不在面板上（写错型号或写错编号），必须在校验阶段拦下，
//     不能等到粘贴到设备上才被拒绝。

import assert from 'node:assert'
import { has, section, summary, test } from './harness'
import { describePanel, panelPortCount, resolvePanel } from '../src/switch/panel'
import { panelBasis, planUnusedPorts, validatePortPlan } from '../src/switch/plan'
import { collectMissing } from '../src/switch/presets'
import { generateSwitchDefaults } from '../src/switch'
import type { SwitchIntent } from '../src/switch/types'

function intent(patch: Partial<SwitchIntent>): SwitchIntent {
  return {
    hostname: 'dc-ASW-1.1',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-fused',
    ...patch,
  }
}

section('面板查表')

test('华为 CE6866-48S8CQ-P 是 48×25G + 8×100G', () => {
  const r = resolvePanel('huawei', 'CE6866-48S8CQ-P')
  assert.ok(r.ok, '该型号应已收录')
  assert.strictEqual(r.panel.ports.length, 56)
  assert.strictEqual(r.panel.ports[0], '25GE1/0/1')
  assert.strictEqual(r.panel.ports[47], '25GE1/0/48')
  assert.strictEqual(r.panel.ports[48], '100GE1/0/1')
  // 只有 8 个 100G 口：第 9 个不存在，写成 47 的一定是错的
  assert.strictEqual(r.panel.ports[55], '100GE1/0/8')
  assert.strictEqual(describePanel(r.panel.groups), '48×25G + 8×100G')
})

test('H3C S6850-56HF 用 Comware 命名', () => {
  const r = resolvePanel('h3c', 'S6850-56HF')
  assert.ok(r.ok, '该型号应已收录')
  assert.strictEqual(r.panel.ports[0], 'Twenty-FiveGigE1/0/1')
  assert.strictEqual(r.panel.ports[47], 'Twenty-FiveGigE1/0/48')
  assert.strictEqual(r.panel.ports[55], 'HundredGigE1/0/8')
  assert.ok(!r.panel.ports.some((p) => p.startsWith('25GE')), 'H3C 不应出现华为写法')
})

test('型号大小写与空格不敏感', () => {
  const a = resolvePanel('huawei', 'ce6881-48s6cq')
  const b = resolvePanel('huawei', 'CE6881-48S6CQ')
  assert.ok(a.ok && b.ok)
  const upper = a.ok ? a.panel.model : ''
  assert.strictEqual(upper, 'CE6881-48S6CQ', '返回的应是表内规范写法')
  assert.deepStrictEqual(a.ok && a.panel.ports, b.ok && b.panel.ports)
})

test('短型号不等同于完整型号，报未收录而不是猜', () => {
  const r = resolvePanel('huawei', 'CE6866')
  assert.ok(!r.ok, 'CE6866 未单独收录，不能自动补成 48S8CQ-P')
  if (!r.ok) has(r.reason, 'CE6866')
  assert.strictEqual(panelPortCount('huawei', 'CE6866'), undefined)
})

test('迈普/锐捷/中兴暂无整块面板，报未收录', () => {
  for (const vendor of ['maipu', 'ruijie', 'zte'] as const) {
    const r = resolvePanel(vendor, 'S5830-56XQFP')
    assert.ok(!r.ok, `${vendor} 不应返回面板`)
    if (!r.ok) has(r.reason, '面板未收录')
  }
})

test('不给型号时说明原因', () => {
  const r = resolvePanel('huawei', undefined)
  assert.ok(!r.ok)
  if (!r.ok) has(r.reason, '型号')
})

section('未使用端口')

test('型号已知时按面板减去已占用', () => {
  const i = intent({
    model: 'CE6866-48S8CQ-P',
    mlag: { enabled: true, peerLinkPorts: ['100GE1/0/7'] },
    ports: {
      bundles: [{ trunkId: 1, memberPorts: ['25GE1/0/1'] }],
      l3Links: [{ interface: '100GE1/0/8', ip: '169.254.255.2', prefix: 31 }],
    },
  })
  const unused = planUnusedPorts(i)
  assert.strictEqual(unused.length, 56 - 3, `应剩 53 口，实际 ${unused.length}`)
  assert.ok(!unused.includes('25GE1/0/1'), '聚合成员口不能出现在未使用清单里')
  assert.ok(!unused.includes('100GE1/0/7'), 'peer-link 口不能出现在未使用清单里')
  assert.ok(unused.includes('25GE1/0/2'), '相邻未用口应被 shutdown')
})

test('显式 physicalPorts 优先，不被整块面板覆盖', () => {
  const i = intent({
    model: 'CE6866-48S8CQ-P',
    ports: {
      physicalPorts: ['25GE1/0/1', '25GE1/0/2'],
      bundles: [{ trunkId: 1, memberPorts: ['25GE1/0/1'] }],
    },
  })
  assert.deepStrictEqual(planUnusedPorts(i), ['25GE1/0/2'], '只声明两口时，未使用口也只该有另一口')
})

test('显式关掉 shutdown 时不生成未使用口', () => {
  const i = intent({ model: 'CE6866-48S8CQ-P', ports: { shutdownUnused: false } })
  assert.deepStrictEqual(planUnusedPorts(i), [])
})

test('型号未收录且未给清单时不猜端口', () => {
  const i = intent({
    model: 'CE6866',
    ports: { bundles: [{ trunkId: 1, memberPorts: ['25GE1/0/1'] }] },
  })
  assert.deepStrictEqual(planUnusedPorts(i), [], '查不到面板就不该凭空生成 shutdown')
})

test('面板未收录不进缺失清单，避免把可选增强说成漏填', () => {
  const i = intent({
    model: 'CE6866',
    ports: { bundles: [{ trunkId: 1, memberPorts: ['25GE1/0/1'] }] },
  })
  const fields = collectMissing(i).map((m) => m.field)
  assert.ok(!fields.includes('ports.physicalPorts'), '面板是可选取值来源，不该报成缺项')
})

section('端口名校验')

test('面板外的端口名被拦下', () => {
  const i = intent({
    model: 'CE6866-48S8CQ-P',
    mlag: { enabled: true, peerLinkPorts: ['100GE1/0/47', '100GE1/0/48'] },
  })
  const problems = validatePortPlan(i)
  assert.ok(
    problems.some((p) => p.includes('100GE1/0/47') && p.includes('不在')),
    `应报“端口不在面板上”，实际：${problems.join(' | ')}`,
  )
})

test('面板内的端口不误报', () => {
  const i = intent({
    model: 'CE6866-48S8CQ-P',
    mlag: { enabled: true, peerLinkPorts: ['100GE1/0/7', '100GE1/0/8'] },
    ports: { bundles: [{ trunkId: 1, memberPorts: ['25GE1/0/1', '25GE1/0/2'] }] },
  })
  assert.deepStrictEqual(validatePortPlan(i), [])
})

test('聚合口成员口留空时报“成员口为空”，不报成端口冲突', () => {
  // 之前空串会被当成一个叫「」的端口参与重复判断，得到
  // 「端口  同时用于聚合口 5和聚合口 6」——看不出问题在哪，还会被当成端口冲突去查
  const i = intent({
    ports: {
      bundles: [
        { trunkId: 5, memberPorts: [''] },
        { trunkId: 6, memberPorts: [''] },
      ],
    },
  })
  const problems = validatePortPlan(i)
  assert.ok(problems.some((p) => p.includes('聚合口 5 的成员口为空')), `应报成员口为空，实际：${problems.join(' | ')}`)
  assert.ok(problems.some((p) => p.includes('聚合口 6 的成员口为空')))
  assert.ok(!problems.some((p) => p.includes('端口  同时用于')), '空端口名不该参与重复判断')
})

test('同一端口出现在两个聚合口仍报冲突（原有行为不变）', () => {
  const i = intent({
    ports: {
      bundles: [
        { trunkId: 2, memberPorts: ['25GE1/0/1'] },
        { trunkId: 4, memberPorts: ['25GE1/0/1'] },
      ],
    },
  })
  const problems = validatePortPlan(i)
  assert.ok(problems.some((p) => p.includes('端口 25GE1/0/1 同时用于聚合口 2和聚合口 4')), problems.join(' | '))
})

test('未收录型号不做面板校验', () => {
  const i = intent({
    model: 'CE6866',
    mlag: { enabled: true, peerLinkPorts: ['100GE1/0/47'] },
  })
  assert.deepStrictEqual(validatePortPlan(i), [], '没有面板就不能断言端口不存在')
})

section('生成器接入')

test('配置写明面板依据，并逐口 shutdown 未使用口', () => {
  const text = generateSwitchDefaults(intent({ model: 'CE6866-48S8CQ-P' }))
  has(text, '面板来源：型号 CE6866-48S8CQ-P（48×25G + 8×100G，共 56 口）')
  has(text, 'interface 25GE1/0/1')
  has(text, 'description Unused-Shutdown')
})

test('显式清单时依据写明来源是意图', () => {
  const text = generateSwitchDefaults(
    intent({ model: 'CE6866-48S8CQ-P', ports: { physicalPorts: ['25GE1/0/1'] } }),
  )
  has(text, '面板来源：意图显式 physicalPorts，共 1 口')
})

test('面板依据在型号未收录时不出注释', () => {
  const i = intent({ model: 'CE6866', ports: { physicalPorts: ['25GE1/0/1'] } })
  assert.strictEqual(panelBasis(i), '面板来源：意图显式 physicalPorts，共 1 口')
  assert.strictEqual(panelBasis(intent({ model: 'CE6866' })), undefined)
})

summary()
