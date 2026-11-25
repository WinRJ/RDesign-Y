// 交换机为主体的接线表：一块一台交换机，对端可以是服务器、存储、防火墙或另一台交换机
//
// 重点钉住两件事：①去掉「服务器接线表」后服务器不能凭空消失（它是对端列里的值）；
// ②交换机之间的链路在两端各列一次是有意的，必须能被计数解释清楚，否则现场会当成重复统计。
// 另有一条容易被忽略的：按交换机分块后，一台线都没有的交换机会整台从页面消失，必须点名。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import { sampleProject, type Device, type Project } from '../src/model'
import { SWITCH_CENTRIC_COLUMNS, buildSwitchWiring, buildSwitchWiringRows, buildWiringTables } from '../src/renderers/lld'
import { addUplink } from '../src/uplink'

const sample = sampleProject()
const view = buildSwitchWiring(sample)
const blockOf = (name: string) => {
  const b = view.blocks.find((x) => x.name === name)
  assert.ok(b, `缺 ${name} 块`)
  return b!
}
/** 对端设备列索引；列定义在这里再写一遍就是为了把「服务器去哪了」钉死 */
const PEER = 2

function dev(id: string, type: Device['type'], extra: Partial<Device> = {}): Device {
  return { id, name: id, type, role: 'compute', model: 'M', rack: 'k1', u: 1, height: 1, ...extra }
}
function proj(devices: Device[], links: Project['links'] = []): Project {
  return {
    name: 'T',
    regions: [{ id: 'r1', name: 'R' }],
    azs: [{ id: 'a1', name: 'AZ1', region: 'r1' }],
    racks: [{ id: 'k1', name: 'K1', units: 42, az: 'a1' }],
    devices,
    links,
  }
}

section('交换机分块')

test('一台交换机一块，块名就是交换机名，列固定', () => {
  assert.strictEqual(view.blocks.length, 4)
  assert.deepStrictEqual(view.blocks.map((b) => b.name).sort(),
    ['SW-ACC-01', 'SW-ACC-02', 'SW-CORE-01', 'SW-CORE-02'])
  for (const b of view.blocks) {
    assert.deepStrictEqual(b.columns, SWITCH_CENTRIC_COLUMNS)
    assert.strictEqual(b.links, b.rows.length)
  }
})

test('服务器没有丢：它是交换机块里的对端设备，不再是独立的一张表', () => {
  const peers = view.blocks.flatMap((b) => b.rows.map((r) => String(r[PEER])))
  for (const id of ['srv-01', 'srv-02', 'srv-03', 'srv-04']) {
    assert.ok(peers.includes(id), `${id} 没出现在任何交换机块的对端列`)
  }
  assert.ok(!view.blocks.some((b) => b.name.includes('服务器接线表')), '还留着服务器接线表')
  // 双上联的服务器在两台交换机下都出现（srv-01 → ACC-01 / ACC-02）
  assert.ok(blockOf('SW-ACC-01').rows.some((r) => r[PEER] === 'srv-01'))
  assert.ok(blockOf('SW-ACC-02').rows.some((r) => r[PEER] === 'srv-01'))
})

test('交换机之间的链路两端各列一次，且本端端口取各自的口', () => {
  const a = blockOf('SW-CORE-01').rows.find((r) => r[PEER] === 'SW-ACC-01')
  const b = blockOf('SW-ACC-01').rows.find((r) => r[PEER] === 'SW-CORE-01')
  assert.ok(a && b, '互联链路没有在两端各出现一次')
  assert.strictEqual(a[1], '100GE1/0/1', '核心侧本端端口')
  assert.strictEqual(b[1], '100GE1/0/1', '接入侧本端端口')
  assert.strictEqual(view.switchToSwitch, 4)
  assert.strictEqual(view.lines, view.total - view.dangling + view.switchToSwitch)
  assert.strictEqual(view.total, 10)
})

test('非服务器也非交换机的对端（防火墙）照样进交换机块', () => {
  const row = blockOf('SW-CORE-01').rows.find((r) => r[PEER] === 'FW-01')
  assert.ok(row, 'FW-01 丢了：按交换机分块不等于只收服务器链路')
  assert.strictEqual(row[1], '10GE1/0/24')
  assert.strictEqual(row[6], 'GE1/0/0')
})

test('序号每块从 1 重编；行序按对端机柜 → U 位 → 设备 → 端口', () => {
  const b = blockOf('SW-ACC-01')
  assert.deepStrictEqual(b.rows.map((r) => r[0]), [1, 2, 3, 4])
  // R01 的 srv-01(U10) / srv-02(U12) 在 R01 的 CORE-01(U40) 之前，R02 的 CORE-02 最后
  assert.deepStrictEqual(b.rows.map((r) => r[PEER]), ['srv-01', 'srv-02', 'SW-CORE-01', 'SW-CORE-02'])
  assert.deepStrictEqual(b.rows.map((r) => r[4]), ['R01', 'R01', 'R01', 'R02'])
})

test('行内的线缆结论与 LLD 同源，不另算一遍', () => {
  const [server] = buildWiringTables(sample)
  const lldRow = server.rows.find((r) => r[1] === 'srv-01' && r[4] === 'SW-ACC-01')
  const blockRow = blockOf('SW-ACC-01').rows.find((r) => r[PEER] === 'srv-01')
  assert.ok(lldRow && blockRow)
  assert.strictEqual(blockRow[7], lldRow[8], '线缆类型与 LLD 服务器接线表不一致')
  assert.strictEqual(blockRow[8], lldRow[9], '长度与 LLD 不一致')
  // 方向是反的：本块站在交换机侧，LLD 服务器接线表站在服务器侧
  assert.strictEqual(blockRow[10], lldRow[12], '本端标签与 LLD「标签-交换机侧」不一致')
  assert.strictEqual(blockRow[11], lldRow[11], '对端标签与 LLD「标签-服务器侧」不一致')
})

section('缺口与派生')

test('没有任何链路的交换机被点名，且不出空块', () => {
  const p = proj([
    dev('sw-a', 'switch', { role: 'ASW' }),
    dev('sw-b', 'switch', { role: 'ASW' }),
    dev('srv-a', 'server'),
  ], [{ id: 'l1', a: { device: 'sw-a', port: 'T1' }, b: { device: 'srv-a', port: 'NIC1' } }])
  const v = buildSwitchWiring(p)
  assert.deepStrictEqual(v.blocks.map((b) => b.name), ['sw-a'])
  assert.deepStrictEqual(v.switchesWithoutLink, ['sw-b'])
  assert.strictEqual(v.lines, 1)
})

test('一条线都没有时块是空的，不能假装成有交换机', () => {
  const v = buildSwitchWiring(proj([dev('sw-a', 'switch')]))
  assert.deepStrictEqual(v.blocks, [])
  assert.deepStrictEqual(v.switchesWithoutLink, ['sw-a'])
  assert.strictEqual(v.lines, 0)
})

test('两端都不是交换机的链路不进块，也不算悬空', () => {
  const p = proj([dev('srv-a', 'server'), dev('srv-b', 'server')],
    [{ id: 'l1', a: { device: 'srv-a', port: 'NIC1' }, b: { device: 'srv-b', port: 'NIC1' } }])
  const v = buildSwitchWiring(p)
  assert.deepStrictEqual(v.blocks, [])
  assert.strictEqual(v.total, 1)
  assert.strictEqual(v.dangling, 0)
})

test('端点设备不存在的链路计入 dangling，任何块都不收', () => {
  const p = proj([dev('sw-a', 'switch'), dev('srv-a', 'server')], [
    { id: 'l1', a: { device: 'sw-a', port: 'T1' }, b: { device: 'srv-a', port: 'NIC1' } },
    { id: 'l2', a: { device: 'sw-a', port: 'T2' }, b: { device: 'ghost', port: 'NIC1' } },
  ])
  const v = buildSwitchWiring(p)
  assert.strictEqual(v.total, 2)
  assert.strictEqual(v.dangling, 1)
  assert.strictEqual(v.lines, 1)
})

test('上联归属派生的链路也进交换机块（读路径与 effectiveLinks 一致）', () => {
  const p = proj([
    dev('sw-a', 'switch', { role: 'ASW' }),
    dev('srv-a', 'server'),
  ])
  const withUplink = addUplink(p, 'srv-a', { switch: 'sw-a' })
  const v = buildSwitchWiring(withUplink)
  assert.strictEqual(v.total, 1)
  assert.strictEqual(v.lines, 1)
  const row = v.blocks[0].rows[0]
  assert.strictEqual(row[PEER], 'srv-a')
  assert.strictEqual(row[6], 'T1', '派生端口没落到设备侧')
})

section('按交换机查行（右侧表单与只读表同源）')

test('行序与方向与 buildSwitchWiring 逐格一致：表单里看哪块，表里就是哪块', () => {
  for (const b of view.blocks) {
    const rows = buildSwitchWiringRows(sample, b.switchId)
    assert.strictEqual(rows.length, b.links, `${b.name} 行数与块不一致`)
    rows.forEach((r, i) => {
      const cell = b.rows[i]
      // 序号列之后才是数据：本端端口 / 对端设备 / 对端角色 / 对端机柜 / 对端U位 / 对端端口
      assert.strictEqual(r.selfPort, cell[1], `${b.name} 第 ${i + 1} 行本端端口不一致`)
      assert.strictEqual(r.peerName, cell[2], `${b.name} 对端设备不一致`)
      assert.strictEqual(r.peerRole, cell[3], `${b.name} 对端角色不一致`)
      assert.strictEqual(r.peerRack, cell[4], `${b.name} 对端机柜不一致`)
      assert.strictEqual(r.peerU, cell[5], `${b.name} 对端U位不一致`)
      assert.strictEqual(r.peerPort, cell[6], `${b.name} 对端端口不一致`)
    })
  }
})

test('方向判定正确：本端永远是查的那台交换机，且两端端口不串', () => {
  const rows = buildSwitchWiringRows(sample, 'sw-acc-01')
  assert.ok(rows.length > 0)
  for (const r of rows) {
    assert.strictEqual(r.selfId, 'sw-acc-01', '本端不是被查询的那台交换机')
  }
  // 核心 ↔ 接入的互联：在接入侧看，对端是核心；在本端端口取的是核心侧填的那个口
  const toCore = rows.find((r) => r.peerId === 'sw-core-01')
  assert.ok(toCore, '没连到核心交换机')
  assert.strictEqual(toCore.peerPort, '100GE1/0/1', '核心侧端口取错：两端端口串了')
})

test('交换机互连在两端各返回一次，表单与表一样按「都要施工」处理', () => {
  const coreSide = buildSwitchWiringRows(sample, 'sw-core-01')
  const accSide = buildSwitchWiringRows(sample, 'sw-acc-01')
  const a = coreSide.find((r) => r.peerId === 'sw-acc-01')
  const b = accSide.find((r) => r.peerId === 'sw-core-01')
  assert.ok(a && b, '互连链路没有两端各一次')
  assert.strictEqual(a.linkId, b.linkId, '同一根线在两端必须指向同一个 linkId')
})

test('上联派生的行标记 derived，供表单只读并指向设备卡', () => {
  const p = proj([
    dev('sw-a', 'switch', { role: 'ASW' }),
    dev('srv-a', 'server'),
  ])
  const withUplink = addUplink(p, 'srv-a', { switch: 'sw-a' })
  const rows = buildSwitchWiringRows(withUplink, 'sw-a')
  assert.strictEqual(rows.length, 1)
  assert.strictEqual(rows[0].derived, true, '派生行未标记')
  assert.strictEqual(rows[0].peerPort, 'T1', '派生端口未落到设备侧')
  // 手工链路不标记
  const rows2 = buildSwitchWiringRows(sample, 'sw-acc-01')
  assert.ok(rows2.every((r) => r.derived === false), '手工链路被误标成派生')
})

test('非交换机与无链路的交换机返回空，表单据此显示引导', () => {
  assert.deepStrictEqual(buildSwitchWiringRows(sample, 'srv-01'), [])
  const p = proj([
    dev('sw-a', 'switch'),
    dev('sw-b', 'switch'),
    dev('srv-a', 'server'),
  ], [{ id: 'l1', a: { device: 'sw-a', port: 'T1' }, b: { device: 'srv-a', port: 'NIC1' } }])
  assert.deepStrictEqual(buildSwitchWiringRows(p, 'sw-b'), [])
  assert.deepStrictEqual(buildSwitchWiringRows(p, 'srv-a'), [])
})

test('悬空链路不进任何交换机的行，与只读表口径一致', () => {
  const p = proj([dev('sw-a', 'switch'), dev('srv-a', 'server')], [
    { id: 'l1', a: { device: 'sw-a', port: 'T1' }, b: { device: 'srv-a', port: 'NIC1' } },
    { id: 'l2', a: { device: 'sw-a', port: 'T2' }, b: { device: 'ghost', port: 'NIC1' } },
  ])
  assert.strictEqual(buildSwitchWiringRows(p, 'sw-a').length, 1)
})

summary()
