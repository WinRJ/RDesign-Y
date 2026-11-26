// 型号公开规格默认值：只补缺失、显式优先、查不到不猜
//
// 这里守的是边界，不是把表再抄一遍：
//  1. 已有事实源优先（catalog 的高度、panel 的端口），规格表只补空白；
//  2. 厂商 id 与中文名 interchangeable，但撞名时不能猜厂商；
//  3. 每条预填都能说出出处，未收录返回 undefined 而不是 1U / 48 口。

import assert from 'node:assert'
import { has, section, summary, test } from './harness'
import { defaultHeightOf, defaultPortsOf, findModelSpec } from '../src/model-specs'
import { deviceSpan, placeDevice, rackConflicts } from '../src/rack-slot'
import type { Project } from '../src/model'

section('U 位默认值')

test('catalog 已有高度优先，中英文厂商名等价', () => {
  assert.strictEqual(defaultHeightOf('huawei', '2288H V6'), 2)
  assert.strictEqual(defaultHeightOf('华为', '2288H V6'), 2)
  assert.strictEqual(defaultHeightOf('h3c', 'UniServer R4900 G5'), 2)
})

test('catalog 未收录的型号按公开规格补高度', () => {
  assert.strictEqual(defaultHeightOf('紫光恒越', 'R3810 G6'), 2)
  assert.strictEqual(defaultHeightOf('中科可控', 'R6250H0'), 2)
  assert.strictEqual(defaultHeightOf('融智通', 'RZL8000-M6'), 2)
})

test('机框高度取官方机箱尺寸，不按槽位数猜', () => {
  assert.strictEqual(defaultHeightOf('新华三', 'S9825-8C-G'), 3)
  assert.strictEqual(defaultHeightOf('新华三', 'S9825-64DH-G'), 2)
})

test('第二批新增型号按公开规格给高度', () => {
  assert.strictEqual(defaultHeightOf('浪潮', 'CS5280H3'), 2)
  assert.strictEqual(defaultHeightOf('中科可控', 'R8450H0'), 4)
  assert.strictEqual(defaultHeightOf('深信服', 'AF-1000-L2200'), 1)
  assert.strictEqual(defaultHeightOf('联想开天', 'KR744h G3-s'), 4)
})

test('安全设备高度按厂商规格修正，不再沿用 LLD 抄录的 1U', () => {
  assert.strictEqual(defaultHeightOf('奇安信', 'NSG4300-FT10'), 2)
  assert.strictEqual(defaultHeightOf('奇安信', 'NSG6300-HG20'), 2)
  assert.strictEqual(defaultHeightOf('奇安信', 'NSG6300-HG25'), 1, '无 2U 依据的不改')
})

test('型号大小写与连续空格不影响查表，缺厂商时型号唯一也能查', () => {
  assert.strictEqual(defaultHeightOf('紫光恒越', '  r3810  g6  '), 2)
  assert.strictEqual(defaultHeightOf(undefined, 'R3911 G6'), 4)
})

test('未收录型号与空型号返回 undefined，不落到 1U', () => {
  assert.strictEqual(defaultHeightOf('某厂商', 'NOT-A-MODEL'), undefined)
  assert.strictEqual(defaultHeightOf('华为', ''), undefined)
  assert.strictEqual(defaultHeightOf(undefined, undefined), undefined)
})

section('端口数默认值')

test('有整块面板时走 panel，返回物理端口总数', () => {
  assert.strictEqual(defaultPortsOf('huawei', 'CE6885-48YS8CQ'), 56)
  assert.strictEqual(defaultPortsOf('h3c', 'S6850-56HF'), 56)
})

test('面板未收录但公开规格写明端口数时给总数，不给端口名', () => {
  assert.strictEqual(defaultPortsOf('融智通', 'RZ2805-48YS8CQ'), 56)
  assert.strictEqual(defaultPortsOf('紫光恒越', 'S6600XP-54XG-EI-G'), 54)
})

test('迈普 NSS 系列按具体型号给端口数，不套用同系列其他型号', () => {
  assert.strictEqual(defaultPortsOf('迈普', 'NSS5830-56XQFP'), 56)
  assert.strictEqual(defaultPortsOf('迈普', 'NSS5830-32XQFP'), 32)
  assert.strictEqual(defaultPortsOf('迈普', 'NSS3530-30TXF'), 30)
  assert.strictEqual(defaultPortsOf('迈普', 'NSS4330-60GXF'), 52)
  assert.strictEqual(defaultPortsOf('迈普', 'NSS5830'), undefined, '系列名不是型号')
})

test('新华三 S9825-64DH-G 固定端口有总数，插卡式 S9825-8C-G 不给端口数', () => {
  assert.strictEqual(defaultPortsOf('新华三', 'S9825-64DH-G'), 66)
  assert.strictEqual(defaultPortsOf('新华三', 'S9825-8C-G'), undefined)
})

test('未写端口数的型号返回 undefined', () => {
  assert.strictEqual(defaultPortsOf('华为', 'CE8850-SAN'), undefined)
  assert.strictEqual(defaultPortsOf('融智通', 'RZ18001'), undefined)
})

test('公开规格条目带可核对出处，不含客户或项目编号', () => {
  const spec = findModelSpec('融智通', 'RZ0803-H24T4XCA')
  assert.ok(spec)
  assert.strictEqual(spec?.height, 1)
  assert.strictEqual(spec?.ports, 28)
  has(spec?.source ?? '', '1U')
  assert.ok(!/项目|采购编号|中标单位/.test(spec?.source ?? ''))
})

section('端到端：选型号 → 填高度 → 落位 → 上架图占用')

/**
 * 钉住 RJ 问的整条链路：表单里给设备选一个型号，高度按公开规格补上，
 * 若原位放不下则退到连续空位，最终上架图按 span 画出对应 U 区间且不与邻机重叠。
 * 这里只测 core 的纯逻辑部分；UI 接线（applyModel → commitSlot）在 EditorPanel。
 */
function rackProject(devices: Project['devices']): Project {
  return {
    name: '落位验证',
    regions: [{ id: 'r1', name: '华北' }],
    azs: [{ id: 'az1', name: 'AZ1', region: 'r1' }],
    racks: [{ id: 'R01', name: 'R01', units: 42, az: 'az1' }],
    devices,
    links: [],
  }
}

test('新增空型号设备按 1U 落最低空位，选 3U 型号后原位仍放得下就原地扩到 3U', () => {
  const base = rackProject([
    { id: 'd1', name: 'd1', type: 'switch', rack: 'R01', u: 10, height: 1 },
  ])
  const added = placeDevice(base, 'R01', 1)
  assert.ok(added.ok)
  assert.strictEqual(added.u, 1, '新设备落在最低空位')

  const height = defaultHeightOf(undefined, 'S9825-8C-G')!
  assert.strictEqual(height, 3)
  const span = deviceSpan({ u: added.u, height })
  assert.deepStrictEqual(span, { from: 1, to: 3 }, '上架图按 U1~U3 画 3U 块')
  assert.strictEqual(rackConflicts(rackProject([
    ...base.devices,
    { id: 'new', name: 'new', type: 'switch', rack: 'R01', u: added.u, height },
  ])).length, 0)
})

test('原位放不下新型号高度时退到最低连续空位，不静默重叠', () => {
  // U1~U3 与 U5 被别的设备占：新设备 1U 在 U4，换成 4U 型号后 U4~U7 含 U5，必须退位。
  // placeDevice 排除设备自身，所以「自己原来占的 U4」不算障碍——这一点由本用例钉住。
  const base = rackProject([
    { id: 'a', name: 'a', type: 'server', rack: 'R01', u: 1, height: 3 },
    { id: 'b', name: 'b', type: 'server', rack: 'R01', u: 5, height: 1 },
    { id: 'new', name: 'new', type: 'server', rack: 'R01', u: 4, height: 1 },
  ])
  const height = defaultHeightOf('中科可控', 'R8450H0')!
  assert.strictEqual(height, 4)
  const res = placeDevice(base, 'R01', height, 'new', 4)
  assert.ok(res.ok)
  assert.strictEqual(res.u, 6, 'U1~U5 各区间都被占，退到第一个放得下 4U 的 U6')
  assert.strictEqual(res.moved, true, '必须让界面说明挪了位')
  assert.deepStrictEqual(deviceSpan({ u: res.u, height }), { from: 6, to: 9 })
  const moved = rackProject(base.devices.map((d) => d.id === 'new' ? { ...d, u: res.u, height } : d))
  assert.strictEqual(rackConflicts(moved).length, 0, '挪位后不能与原有设备重叠')
})

test('型号查不到高度时不编造，保持原高度', () => {
  assert.strictEqual(defaultHeightOf('未知厂商', 'UNLISTED-X'), undefined)
  // 表单侧收到 undefined 时保留原 height，这里钉住「不落 1U 的猜测分支」的判据
  const originalHeight = 2
  const resolved = defaultHeightOf('未知厂商', 'UNLISTED-X') ?? originalHeight
  assert.strictEqual(resolved, 2)
})

summary()
