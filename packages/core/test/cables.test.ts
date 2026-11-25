// 线缆目录：介质 → 可采购规格、规格长度取档、速率与距离校验
//
// 这里测的都是「错了要到现场才发现」的规则：
// 线缆类型选错 → 领错料；长度不取档 → 采购单上出现 10.3m；100G 用双工 LC →
// 插上不通且看不出原因。所以断言写得比较死，宁可改测试时停下来想一遍。

import assert from 'node:assert/strict'
import { sampleProject } from '../src/model'
import type { Project } from '../src/model'
import {
  CABLES, cableById, cableOfMedia, resolveLinkCable, skuLengthOf,
} from '../src/cables'
import { speedOfPort } from '../src/switch/panel'
import { validateProject } from '../src/yaml'
import { section, summary, test } from './harness'

const P = sampleProject()

section('介质 → 线缆类型')

test('MPO 判在 LC 之前：MPO-OM3 是主干光缆，不是跳线', () => {
  assert.strictEqual(cableOfMedia('MPO-OM3')?.id, 'mpo-om3')
  assert.strictEqual(cableOfMedia('mpo')?.id, 'mpo-om3')
  assert.strictEqual(cableOfMedia('MMF-OM3')?.id, 'lc-lc-om3')
})

test('大小写、空格、连字符不敏感', () => {
  for (const m of ['MMF-OM3', 'mmf om3', 'MMF_OM3', 'OM3']) {
    assert.strictEqual(cableOfMedia(m)?.id, 'lc-lc-om3', `${m} 应归到 LC-LC 多模跳线`)
  }
  assert.strictEqual(cableOfMedia('cat6')?.id, 'cat6-blue')
  assert.strictEqual(cableOfMedia('DAC')?.id, 'dac-10g')
})

test('认不出的介质返回 undefined，不猜"最像的那个"', () => {
  // 超六类与六类在 10GBASE-T 上的可用距离不同，归错会让人按六类备料
  assert.strictEqual(cableOfMedia('CAT6A'), undefined)
  assert.strictEqual(cableOfMedia('超六类非屏蔽'), undefined)
  assert.strictEqual(cableOfMedia('神秘介质'), undefined)
  assert.strictEqual(cableOfMedia(''), undefined)
  assert.strictEqual(cableOfMedia(undefined), undefined)
})

test('目录里的每条线都有规格名、规格长度与距离上限', () => {
  for (const c of CABLES) {
    assert.ok(c.name.length > 6, `${c.id} 的规格名太短，没法当采购品名`)
    assert.ok(c.skuLengths.length > 0, `${c.id} 没有规格长度`)
    assert.ok(c.skuLengths.every((n, i) => i === 0 || n > c.skuLengths[i - 1]), `${c.id} 规格长度未升序`)
    assert.ok(Object.keys(c.maxRunM).length > 0, `${c.id} 没有距离上限，等于放弃了校验`)
  }
})

section('规格长度取档')

test('恰好是规格档时不加说明', () => {
  const c = cableById('lc-lc-om3')!
  assert.deepStrictEqual(skuLengthOf(c, 10), { meters: 10, custom: false })
})

test('非规格档向上取：预制成端不够长就是废线，多一米还能盘在柜里', () => {
  const c = cableById('lc-lc-om3')!
  const r = skuLengthOf(c, 10.3)
  assert.strictEqual(r.meters, 12)
  assert.match(String(r.note), /实测 10\.3m，按 12m 规格领料/)
})

test('超出最大预制档报定制，不给一个随便的数', () => {
  const c = cableById('lc-lc-om3')!
  const r = skuLengthOf(c, 80)
  assert.strictEqual(r.meters, undefined)
  assert.strictEqual(r.custom, true)
  assert.match(String(r.note), /需定制/)
})

test('没填长度不取档：未勘测就是未勘测', () => {
  assert.deepStrictEqual(skuLengthOf(cableById('cat6-blue'), undefined), { custom: false })
})

section('速率与距离')

test('端口名推速率：空格不敏感', () => {
  assert.strictEqual(speedOfPort('huawei', 'CE6881-48S6CQ', '100GE1/0/1'), '100G')
  assert.strictEqual(speedOfPort('huawei', 'CE6881-48S6CQ', '10GE 1/0/1'), '10G')
  // 面板未收录的设备不推断速率：服务器、防火墙的端口名里也可能带 GE
  assert.strictEqual(speedOfPort(undefined, undefined, 'NIC1'), undefined)
  assert.strictEqual(speedOfPort('huawei', '不存在的型号', '10GE1/0/1'), undefined)
})

test('双工 LC 带不了 100G：不是距离问题，是芯数不够', () => {
  const p = structuredClone(P)
  // 核心-接入改成 100G 两端 + 双工 LC 跳线：物理上插不进去
  const rc = resolveLinkCable(p, { device: 'sw-core-01', port: '100GE1/0/1' }, { device: 'sw-acc-01', port: '100GE1/0/1' }, 'MMF-OM3', 3)
  assert.match(String(rc.problem), /带不了 100G/)
  // 换 MPO 主干就没有问题
  const ok = resolveLinkCable(p, { device: 'sw-core-01', port: '100GE1/0/1' }, { device: 'sw-acc-01', port: '100GE1/0/1' }, 'MPO-OM3', 3)
  assert.strictEqual(ok.problem, undefined)
})

test('无源 DAC 超 7m 报超距', () => {
  const rc = resolveLinkCable(P, { device: 'srv-01', port: 'NIC1' }, { device: 'sw-acc-01', port: '10GE1/0/1' }, 'DAC', 10)
  // 服务器端口不在面板表里，速率推不出 → 只能靠长度上限拦
  assert.strictEqual(rc.problem, '实测 10m 超出 万兆 DAC 在 10G 下的 7m 上限')
})

test('铜缆超 100m 报超距（示例里没有，用构造数据）', () => {
  const rc = resolveLinkCable(P, { device: 'srv-01', port: 'NIC1' }, { device: 'sw-acc-01', port: '10GE1/0/1' }, 'CAT6', 120)
  assert.match(String(rc.problem), /超出 六类跳线 在 10G 下的 55m 上限/)
})

section('校验接入 yaml')

test('介质不在目录内：警告并指出去哪补，不阻断', () => {
  const p: Project = structuredClone(P)
  p.links[0].media = '神秘介质'
  const issues = validateProject(p)
  const hit = issues.filter((i) => i.message.includes('不在线缆目录内'))
  assert.strictEqual(hit.length, 1)
  assert.strictEqual(hit[0].level, 'warn')
})

test('两端速率不一致要警告（拆分链路合法，所以不拦）', () => {
  const p: Project = structuredClone(P)
  p.links[0].a.port = '10GE1/0/1' // 另一端仍是 100GE1/0/1
  const issues = validateProject(p)
  assert.ok(
    issues.some((i) => i.level === 'warn' && i.message.includes('两端端口速率不一致')),
    '10G 与 100G 之间没有这种线，必须提醒',
  )
})

test('示例项目本身是干净的：没有介质与速率类警告', () => {
  const issues = validateProject(P).filter((i) => /介质|速率|线缆/.test(i.message))
  assert.deepStrictEqual(issues, [], '示例项目是 golden 基准，不该带着这类问题')
})

summary()
