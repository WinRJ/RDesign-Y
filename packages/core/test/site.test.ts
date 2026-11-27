// 机房层级：Region → AZ → 机房 → 机柜 → 设备
//
// 这一组的重点是「界面上看不出异常」那类边界：空机房、未分配机房的机柜、AZ 写错的机柜，
// 任何一类被分组逻辑丢掉，界面上都只是少一块，没有任何报错。所以逐条按「边界 + 反例」写。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import type { Project, Rack } from '../src/model'
import { DEFAULT_AZ_ID, DEFAULT_REGION_ID, datacenterGroups, datacentersOfAz, defaultSite, ensureDatacenter, rackTree, removeAz, removeDatacenter, renameDatacenter } from '../src/site'
import { validateProject } from '../src/yaml'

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

section('AZ 树（AZ → 机房 → 机柜）')

test('AZ 为第一层：机房顺序与分组视图一致，机柜落在自己机房下', () => {
  const p = proj(
    [rack('K1', 'a1', 'A 楼'), rack('K2', 'a1', 'B 楼'), rack('K3', 'a2', 'A 楼'), rack('K4', 'a1')],
    [{ name: 'A 楼', az: 'a1' }, { name: 'B 楼', az: 'a1' }, { name: 'A 楼', az: 'a2' }],
  )
  const t = rackTree(p)
  assert.deepStrictEqual(t.map((b) => b.azName), ['AZ1', 'AZ2'])
  assert.deepStrictEqual(
    t[0].datacenters.map((d) => `${d.name || '未分配'}=${d.racks.map((r) => r.id).join(',')}`),
    ['A 楼=K1', 'B 楼=K2', '未分配=K4'],
  )
  // 计数用本 AZ 全部机柜（含未分配机房的），否则「4 柜」会显示成 3
  assert.deepStrictEqual(t[0].racks.map((r) => r.id), ['K1', 'K2', 'K4'])
  assert.deepStrictEqual(t[1].racks.map((r) => r.id), ['K3'])
})

test('没有机房的空 AZ 也要成节点（否则新建的 AZ 一刷新就像没存上）', () => {
  const p = proj([], [])
  const t = rackTree(p)
  assert.strictEqual(t.length, 2)
  assert.deepStrictEqual(t[0].datacenters, [])
  assert.deepStrictEqual(t[0].racks, [])
})

test('机柜的 AZ 已不存在：AZ 树末尾给一个「未知 AZ」组，机柜不消失', () => {
  const p = proj([rack('K9', 'az-typo', 'A 楼')])
  const t = rackTree(p)
  assert.strictEqual(t.length, 3)
  assert.strictEqual(t[2].az, '')
  assert.deepStrictEqual(t[2].racks.map((r) => r.id), ['K9'])
  assert.deepStrictEqual(t[2].datacenters.map((d) => d.name), ['A 楼'])
})

section('删 AZ')

test('删 AZ 同时移除机房目录，机柜与设备都留着等重新指定', () => {
  const p = proj(
    [rack('K1', 'a1', 'A 楼'), rack('K2', 'a2', 'A 楼')],
    [{ name: 'A 楼', az: 'a1' }, { name: 'A 楼', az: 'a2' }],
  )
  const { project: next, datacenters, racks } = removeAz(p, 'a1')
  assert.deepStrictEqual(next.azs.map((a) => a.id), ['a2'])
  assert.deepStrictEqual(next.datacenters, [{ name: 'A 楼', az: 'a2' }])
  assert.deepStrictEqual(next.racks.map((r) => r.id), ['K1', 'K2'])
  assert.strictEqual(datacenters, 1)
  assert.deepStrictEqual(racks.map((r) => r.id), ['K1'])
  // 被留下的机柜进「未知 AZ」组，界面看得见、校验报 error
  assert.strictEqual(rackTree(next).at(-1)?.az, '')
})

test('删不存在的 AZ：原样返回，不误伤别的 AZ 的机柜', () => {
  const p = proj([rack('K1', 'a1', 'A 楼')], [{ name: 'A 楼', az: 'a1' }])
  const r = removeAz(p, '')
  assert.strictEqual(r.project, p)
  assert.deepStrictEqual(r.racks, [])
  const missing = removeAz(p, 'nope')
  assert.deepStrictEqual(missing.project.racks.map((x) => x.id), ['K1'])
  assert.deepStrictEqual(missing.project.datacenters, [{ name: 'A 楼', az: 'a1' }])
})

section('新建项目的默认层级')

test('默认预置 Region0 → AZ0，AZ 挂在 Region0 下', () => {
  const s = defaultSite()
  assert.deepStrictEqual(s.regions, [{ id: DEFAULT_REGION_ID, name: 'Region0' }])
  assert.strictEqual(s.azs.length, 1)
  assert.strictEqual(s.azs[0].name, 'AZ0')
  assert.strictEqual(s.azs[0].id, DEFAULT_AZ_ID)
  assert.strictEqual(s.azs[0].region, s.regions[0].id)
})

test('两次调用互不影响：调用方往数组里 push 不会串项目', () => {
  const a = defaultSite()
  a.regions.push({ id: 'r-x', name: 'X' })
  a.azs[0].name = '被改了'
  const b = defaultSite()
  assert.strictEqual(b.regions.length, 1)
  assert.strictEqual(b.azs[0].name, 'AZ0')
})

test('默认名可直接进 LLD 命名规范：ASCII、无空白', () => {
  // 占位名一旦带中文或空格，`<Region>-AZ<序号>` 与主机名的区域段就得先改名才能用
  const s = defaultSite()
  for (const n of [s.regions[0].name, s.azs[0].name]) {
    assert.match(n, /^[A-Za-z0-9-]+$/)
  }
})

test('只有默认层级的空项目通过校验：默认值不能自己就是非法数据', () => {
  const p: Project = {
    version: 1,
    name: '新项目',
    ...defaultSite(),
    racks: [],
    devices: [],
    links: [],
    networks: [],
  }
  const issues = validateProject(p)
  assert.deepStrictEqual(issues.filter((i) => i.level === 'error'), [])
  assert.deepStrictEqual(issues.filter((i) => i.message.includes('Region')), [])
})

summary()
