// 机柜 U 位占用：冲突判定、找位置、无机柜设备点名
//
// 这一组是全项目最容易被「看起来没问题」掩盖的逻辑：
// 上架图按 rack id 取设备、按 u 画方块，重叠了画布上只是两块叠在一起，
// 少一台设备只是「这块空着」——没有报错、没有日志，用户只能靠肉眼发现。
// 所以每条都按「边界值 + 反例」写，宁可多几条，也不靠肉眼验收。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import type { Device, Project } from '../src/model'
import { deviceSpan, findOccupant, placeDevice, rackConflicts, resolveDrop, spanOverlap, unplacedDevices } from '../src/rack-slot'

function dev(id: string, rack: string, u: number, height = 1, name = id): Device {
  return { id, name, type: 'server', model: 'M', rack, u, height }
}

/** 单机柜 42U 的最小项目；devices 直接给 */
function proj(devices: Device[], units = 42): Project {
  return {
    name: 'T',
    regions: [{ id: 'r1', name: 'R' }],
    azs: [{ id: 'a1', name: 'A', region: 'r1' }],
    racks: [
      { id: 'k1', name: 'K1', units, az: 'a1' },
      { id: 'k2', name: 'K2', units, az: 'a1' },
    ],
    devices,
    links: [],
  }
}

section('区间与交集')

test('闭区间：U10 高 2 占 U10~U11', () => {
  assert.deepStrictEqual(deviceSpan({ u: 10, height: 2 }), { from: 10, to: 11 })
})

test('非法 u/height 不产出区间（由校验单独报）', () => {
  assert.strictEqual(deviceSpan({ u: 0, height: 1 }), undefined)
  assert.strictEqual(deviceSpan({ u: 1, height: 0 }), undefined)
  assert.strictEqual(deviceSpan({ u: 1.5, height: 1 }), undefined)
})

test('相邻不算重叠：U1~U2 与 U3~U4 并排', () => {
  assert.strictEqual(spanOverlap({ from: 1, to: 2 }, { from: 3, to: 4 }), undefined)
})

test('共享一个 U 也算重叠：U1~U3 与 U3~U5 交于 U3', () => {
  assert.deepStrictEqual(spanOverlap({ from: 1, to: 3 }, { from: 3, to: 5 }), { from: 3, to: 3 })
})

test('完全包含：大设备的整个区间被报出来的是交集，不是它的全长', () => {
  assert.deepStrictEqual(spanOverlap({ from: 1, to: 6 }, { from: 3, to: 4 }), { from: 3, to: 4 })
})

section('同柜冲突枚举')

test('同 U 同高：一对冲突，区间就是那一 U', () => {
  const c = rackConflicts(proj([dev('a', 'k1', 10), dev('b', 'k1', 10)]))
  assert.strictEqual(c.length, 1)
  assert.deepStrictEqual([c[0].a, c[0].b, c[0].from, c[0].to], ['a', 'b', 10, 10])
})

test('不同机柜同 U 不算冲突', () => {
  assert.deepStrictEqual(rackConflicts(proj([dev('a', 'k1', 10), dev('b', 'k2', 10)])), [])
})

test('非相邻重叠也要报：A U1~U3 / B U2 / C U3 里 A 与 C 交于 U3', () => {
  const c = rackConflicts(proj([dev('a', 'k1', 1, 3), dev('b', 'k1', 2), dev('c', 'k1', 3)]))
  const pairs = c.map((x) => `${x.a}-${x.b}@${x.from}~${x.to}`).sort()
  // 按 u 排序只比相邻两台的写法只会报 a-b，漏掉 a-c —— 这条就是那个回归钉子。
  // b（U2）与 c（U3）相邻但不重叠，不该出现在结果里：相邻 ≠ 重叠，两边都要钉。
  assert.deepStrictEqual(pairs, ['a-b@2~2', 'a-c@3~3'])
})

test('三台同 U：组合数三对，不是一对', () => {
  assert.strictEqual(rackConflicts(proj([dev('a', 'k1', 5), dev('b', 'k1', 5), dev('c', 'k1', 5)])).length, 3)
})

test('u/height 非法的设备不参与配对（不静默当成 0U 去撞别人）', () => {
  const c = rackConflicts(proj([dev('a', 'k1', 0), dev('b', 'k1', 10)]))
  assert.deepStrictEqual(c, [])
})

section('查找占用与排除自己')

test('找得到占用者', () => {
  const p = proj([dev('a', 'k1', 10, 2)])
  assert.strictEqual(findOccupant(p, 'k1', 11, 1)?.id, 'a')
})

test('排除自己：把 1U 改成 2U 不该和自己撞', () => {
  const p = proj([dev('a', 'k1', 10, 1)])
  assert.strictEqual(findOccupant(p, 'k1', 10, 2, 'a'), undefined)
})

test('别的机柜占着同 U 不影响本柜', () => {
  const p = proj([dev('a', 'k2', 10)])
  assert.strictEqual(findOccupant(p, 'k1', 10, 1), undefined)
})

section('找位置（placeDevice）')

test('期望 U 空着：原地不动', () => {
  const r = placeDevice(proj([dev('a', 'k1', 10)]), 'k1', 1, undefined, 20)
  assert.deepStrictEqual(r, { ok: true, u: 20, moved: false })
})

test('期望 U 被占：退到最低可用 U，并说明被谁占', () => {
  const r = placeDevice(proj([dev('a', 'k1', 1)]), 'k1', 1, undefined, 1)
  assert.ok(r.ok)
  assert.strictEqual(r.u, 2)
  assert.strictEqual(r.moved, true)
  assert.strictEqual(r.occupant, 'a')
})

test('跳过被占区间找连续空位：U1~U2 被占则 2U 设备落 U3', () => {
  const r = placeDevice(proj([dev('a', 'k1', 1, 2)]), 'k1', 2)
  assert.ok(r.ok)
  assert.strictEqual(r.u, 3)
})

test('期望 U 越界（顶到机柜外）视为放不下，改低处', () => {
  const r = placeDevice(proj([]), 'k1', 2, undefined, 42)
  assert.ok(r.ok)
  assert.strictEqual(r.u, 1)
})

test('整柜放不下：报 no-room 并给出机柜名', () => {
  const p = proj([dev('a', 'k1', 1, 42)], 42)
  const r = placeDevice(p, 'k1', 2)
  assert.ok(!r.ok)
  assert.strictEqual(r.reason, 'no-room')
  assert.strictEqual(r.rackName, 'K1')
})

test('机柜不存在：报 no-rack，不凭空返回一个 U', () => {
  const r = placeDevice(proj([]), 'nope', 1)
  assert.ok(!r.ok)
  assert.strictEqual(r.reason, 'no-rack')
})

section('拖动落点（resolveDrop）')

test('空位：落点原样生效，u = 顶部 U - 高度 + 1', () => {
  assert.deepStrictEqual(resolveDrop(proj([]), 'k1', 11, 2), { ok: true, u: 10 })
})

test('被占就拒绝，并说出是谁占的（不静默挪到别处）', () => {
  const r = resolveDrop(proj([dev('a', 'k1', 10, 2)]), 'k1', 11, 1)
  assert.ok(!r.ok)
  assert.strictEqual(r.reason, 'occupied')
  assert.strictEqual(r.occupant, 'a')
  assert.strictEqual(r.u, 11)
})

test('拖自己：排除自身后同 U 仍然可落（否则拖回原位就被拦）', () => {
  assert.deepStrictEqual(resolveDrop(proj([dev('a', 'k1', 10, 2)]), 'k1', 11, 2, 'a'), { ok: true, u: 10 })
})

test('落点超出柜顶/柜底：夹回柜内，不是拒绝', () => {
  assert.deepStrictEqual(resolveDrop(proj([]), 'k1', 99, 2), { ok: true, u: 41 })
  assert.deepStrictEqual(resolveDrop(proj([]), 'k1', -3, 2), { ok: true, u: 1 })
})

test('设备比机柜还高：报 no-room，不产出负 U', () => {
  const r = resolveDrop(proj([]), 'k1', 42, 43)
  assert.ok(!r.ok)
  assert.strictEqual(r.reason, 'no-room')
})

test('拖到不存在的机柜：报 no-rack', () => {
  const r = resolveDrop(proj([]), 'gone', 10, 1)
  assert.ok(!r.ok)
  assert.strictEqual(r.reason, 'no-rack')
})

section('没着落的设备')

test('rack 为空与 rack 指向已删机柜，都要被点名', () => {
  const p = proj([dev('a', 'k1', 1), dev('b', '', 1), dev('c', 'gone', 1)])
  assert.deepStrictEqual(unplacedDevices(p).map((d) => d.id), ['b', 'c'])
})

test('正常设备不误报', () => {
  assert.deepStrictEqual(unplacedDevices(proj([dev('a', 'k1', 1)])), [])
})

summary()
