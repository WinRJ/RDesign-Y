// 机房层级：Region → AZ → 机房 → 机柜 → 设备
//
// 这一组的重点是「界面上看不出异常」那类边界：空机房、未分配机房的机柜、AZ 写错的机柜，
// 任何一类被分组逻辑丢掉，界面上都只是少一块，没有任何报错。所以逐条按「边界 + 反例」写。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import type { Project, Rack } from '../src/model'
import { datacenterGroups, datacentersOfAz, ensureDatacenter, removeDatacenter, renameDatacenter } from '../src/site'

function rack(id: string, az: string, datacenter?: string): Rack {
  return { id, name: id, units: 42, az, datacenter }
}

function proj(racks: Rack[], datacenters?: { name: string; az: string }[]): Project {
  return {
    name: 'T',
    regions: [{ id: 'r1', name: 'R' }],
    azs: [
      { id: 'a1', name: 'AZ1', region: 'r1' },
      { id: 'a2', name: 'AZ2', region: 'r1' },
    ],
    datacenters,
    racks,
    devices: [],
    links: [],
  }
}

section('机房名清单')

test('目录声明的机房保持用户定义顺序，机柜上多出来的接在后面', () => {
  const p = proj([rack('K1', 'a1', 'B 楼'), rack('K2', 'a1', 'A 楼')], [{ name: 'A 楼', az: 'a1' }])
  assert.deepStrictEqual(datacentersOfAz(p, 'a1'), ['A 楼', 'B 楼'])
})

test('没有目录时按机柜上的名字推出清单（老项目不丢机房）', () => {
  const p = proj([rack('K1', 'a1', 'A 楼'), rack('K2', 'a1', 'A 楼')])
  assert.deepStrictEqual(datacentersOfAz(p, 'a1'), ['A 楼'])
})

test('空字符串与纯空格不算机房', () => {
  const p = proj([rack('K1', 'a1', '   '), rack('K2', 'a1', '')])
  assert.deepStrictEqual(datacentersOfAz(p, 'a1'), [])
})

section('分组视图')

test('按 AZ → 机房的顺序分组，机柜落在自己机房下', () => {
  const p = proj(
    [rack('K1', 'a1', 'A 楼'), rack('K2', 'a1', 'B 楼'), rack('K3', 'a2', 'A 楼')],
    [{ name: 'A 楼', az: 'a1' }, { name: 'B 楼', az: 'a1' }, { name: 'A 楼', az: 'a2' }],
  )
  const g = datacenterGroups(p).map((x) => `${x.azName}/${x.datacenter}=${x.racks.map((r) => r.id).join(',')}`)
  assert.deepStrictEqual(g, ['AZ1/A 楼=K1', 'AZ1/B 楼=K2', 'AZ2/A 楼=K3'])
})

test('目录里有、还没机柜的空机房也要出现（否则新建后一刷新就像没存上）', () => {
  const p = proj([], [{ name: '空机房', az: 'a1' }])
  const g = datacenterGroups(p)
  assert.strictEqual(g.length, 1)
  assert.strictEqual(g[0].datacenter, '空机房')
  assert.deepStrictEqual(g[0].racks, [])
})

test('未指定机房的机柜单独成组，不能因为取不到分组键就不画', () => {
  const p = proj([rack('K1', 'a1', 'A 楼'), rack('K2', 'a1')], [{ name: 'A 楼', az: 'a1' }])
  const g = datacenterGroups(p)
  assert.deepStrictEqual(g.map((x) => x.datacenter), ['A 楼', ''])
  assert.deepStrictEqual(g[1].racks.map((r) => r.id), ['K2'])
})

test('机柜的 AZ 不存在时收进「未知 AZ」组，不从界面消失', () => {
  const p = proj([rack('K9', 'az-typo', 'A 楼')])
  const g = datacenterGroups(p)
  assert.strictEqual(g.length, 1)
  assert.strictEqual(g[0].azName, '（未知 AZ）')
  assert.deepStrictEqual(g[0].racks.map((r) => r.id), ['K9'])
})

section('改名 / 删除 / 登记')

test('改名同时改目录与机柜，且不碰其他 AZ 的同名机房', () => {
  const p = proj(
    [rack('K1', 'a1', 'A 楼'), rack('K2', 'a2', 'A 楼')],
    [{ name: 'A 楼', az: 'a1' }, { name: 'A 楼', az: 'a2' }],
  )
  const next = renameDatacenter(p, 'a1', 'A 楼', 'A 栋')
  assert.deepStrictEqual(next.racks.map((r) => r.datacenter), ['A 栋', 'A 楼'])
  assert.deepStrictEqual(next.datacenters, [{ name: 'A 栋', az: 'a1' }, { name: 'A 楼', az: 'a2' }])
})

test('改成已存在的机房名 = 合并，不产生两条同名条目', () => {
  const p = proj(
    [rack('K1', 'a1', 'A 楼'), rack('K2', 'a1', 'B 楼')],
    [{ name: 'A 楼', az: 'a1' }, { name: 'B 楼', az: 'a1' }],
  )
  const next = renameDatacenter(p, 'a1', 'B 楼', 'A 楼')
  assert.deepStrictEqual(next.datacenters, [{ name: 'A 楼', az: 'a1' }])
  assert.deepStrictEqual(next.racks.map((r) => r.datacenter), ['A 楼', 'A 楼'])
})

test('改成空名或原名：原样返回，不制造脏数据', () => {
  const p = proj([rack('K1', 'a1', 'A 楼')], [{ name: 'A 楼', az: 'a1' }])
  assert.strictEqual(renameDatacenter(p, 'a1', 'A 楼', '  '), p)
  assert.strictEqual(renameDatacenter(p, 'a1', 'A 楼', 'A 楼'), p)
})

test('删机房只清本 AZ 该机房的机柜，并报清清了几台柜', () => {
  const p = proj(
    [rack('K1', 'a1', 'A 楼'), rack('K2', 'a1', 'A 楼'), rack('K3', 'a2', 'A 楼')],
    [{ name: 'A 楼', az: 'a1' }, { name: 'A 楼', az: 'a2' }],
  )
  const { project: next, cleared } = removeDatacenter(p, 'a1', 'A 楼')
  assert.strictEqual(cleared, 2)
  assert.deepStrictEqual(next.racks.map((r) => r.datacenter), [undefined, undefined, 'A 楼'])
  assert.deepStrictEqual(next.datacenters, [{ name: 'A 楼', az: 'a2' }])
})

test('登记机房幂等：重复登记不产生第二条', () => {
  const p = proj([], [{ name: 'A 楼', az: 'a1' }])
  assert.strictEqual(ensureDatacenter(p, 'a1', 'A 楼'), p)
  const next = ensureDatacenter(p, 'a1', 'B 楼')
  assert.deepStrictEqual(next.datacenters?.map((d) => d.name), ['A 楼', 'B 楼'])
})

summary()
