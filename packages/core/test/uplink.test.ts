// 设备上联归属：一台设备属于哪几台交换机 → 设备侧端口按类型推导 → 派生接线表里的线
//
// 这一组的重点是「推导出来的端口是不是行业口径」与「派生不能盖掉人工数据」：
// 端口写错不会报错，只会让施工按 T1 去找一个不存在的口；派生覆盖手工链路，
// 用户填的介质与长度会静默消失。两类都必须按反例钉住。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import type { Device, Project } from '../src/model'
import {
  addUplink, effectiveLinks, isAccessSwitch, isOobSwitch, removeUplink, resolveUplinkPorts, syncUplinkLinks, uplinkIssues, updateUplink,
} from '../src/uplink'
import { roomOf, setDatacenterRoom } from '../src/site'
import { validateProject } from '../src/yaml'

function dev(id: string, type: Device['type'], extra: Partial<Device> = {}): Device {
  return { id, name: id, type, model: 'M', rack: 'k1', u: 1, height: 1, ...extra }
}

function proj(devices: Device[]): Project {
  return {
    name: 'T',
    regions: [{ id: 'r1', name: 'R' }],
    azs: [{ id: 'a1', name: 'AZ1', region: 'r1' }],
    racks: [{ id: 'k1', name: 'K1', units: 42, az: 'a1' }],
    devices,
    links: [],
  }
}

section('交换机类型判定')

test('ASW 族与 ISW 是接入交换机；PSW/CSW/OSW 不是', () => {
  assert.strictEqual(isAccessSwitch(dev('a', 'switch', { role: 'ASW' })), true)
  assert.strictEqual(isAccessSwitch(dev('b', 'switch', { role: 'VASW' })), true)
  assert.strictEqual(isAccessSwitch(dev('c', 'switch', { role: 'ISW' })), true)
  assert.strictEqual(isAccessSwitch(dev('d', 'switch', { role: 'PSW' })), false)
  assert.strictEqual(isAccessSwitch(dev('e', 'switch', { role: 'CSW' })), false)
  assert.strictEqual(isAccessSwitch(dev('f', 'server', { role: 'ASW' })), false)
  // OASW 名字里也带 ASW，但它是带外接入：接 IPMI，不占业务口的 T 序号
  assert.strictEqual(isAccessSwitch(dev('g', 'switch', { role: 'OASW' })), false)
  assert.strictEqual(isAccessSwitch(dev('h', 'switch', { role: 'ASW', plane: 'oob' })), false)
})

test('带外：标了 oob 平面或角色 OSW/OASW/OGSW', () => {
  assert.strictEqual(isOobSwitch(dev('a', 'switch', { role: 'OSW' })), true)
  assert.strictEqual(isOobSwitch(dev('b', 'switch', { role: 'ASW', plane: 'oob' })), true)
  assert.strictEqual(isOobSwitch(dev('c', 'switch', { role: 'ASW', plane: 'mgmt' })), false)
  assert.strictEqual(isOobSwitch(dev('d', 'switch', { role: 'OASW' })), true)
})

section('设备侧端口推导')

test('带外交换机 → IPMI，接入交换机 → T1/T2，且带外不占 T 序号', () => {
  const p = proj([
    dev('sw-oob', 'switch', { role: 'OASW', plane: 'oob' }),
    dev('sw-a1', 'switch', { role: 'ASW', plane: 'mgmt' }),
    dev('sw-a2', 'switch', { role: 'ASW', plane: 'mgmt' }),
    dev('srv', 'server', {
      uplinks: [{ switch: 'sw-oob' }, { switch: 'sw-a1' }, { switch: 'sw-a2' }],
    }),
  ])
  const srv = p.devices.find((d) => d.id === 'srv')!
  assert.deepStrictEqual(resolveUplinkPorts(p, srv), ['IPMI', 'T1', 'T2'])
})

test('显式端口优先，且仍占接入序号（后面的不跳到 T1）', () => {
  const p = proj([
    dev('sw-a1', 'switch', { role: 'ASW' }),
    dev('sw-a2', 'switch', { role: 'ASW' }),
    dev('srv', 'server', { uplinks: [{ switch: 'sw-a1', port: 'T9' }, { switch: 'sw-a2' }] }),
  ])
  const srv = p.devices.find((d) => d.id === 'srv')!
  assert.deepStrictEqual(resolveUplinkPorts(p, srv), ['T9', 'T2'])
})

test('汇聚/核心推不出端口：留空，不编 T1', () => {
  const p = proj([
    dev('sw-psw', 'switch', { role: 'PSW' }),
    dev('srv', 'server', { uplinks: [{ switch: 'sw-psw' }] }),
  ])
  const srv = p.devices.find((d) => d.id === 'srv')!
  assert.deepStrictEqual(resolveUplinkPorts(p, srv), [''])
})

section('派生链路')

test('归属派生出链路：设备侧端口已填，交换机侧留空、介质不猜', () => {
  const p = proj([
    dev('sw-a1', 'switch', { role: 'ASW', plane: 'mgmt' }),
    dev('srv', 'server', { uplinks: [{ switch: 'sw-a1', switchPort: '10GE1/0/5' }] }),
  ])
  const links = effectiveLinks(p)
  assert.strictEqual(links.length, 1)
  assert.strictEqual(links[0].id, 'lk-up-srv-sw-a1')
  assert.strictEqual(links[0].a.port, 'T1')
  assert.strictEqual(links[0].b.port, '10GE1/0/5')
  assert.strictEqual(links[0].media, '', '介质不得编造')
})

test('同一对设备已有手工链路时以手工为准，不重复建线', () => {
  const p = proj([
    dev('sw-a1', 'switch', { role: 'ASW' }),
    dev('srv', 'server', { uplinks: [{ switch: 'sw-a1' }] }),
  ])
  p.links = [
    {
      id: 'lk-1',
      a: { device: 'srv', port: 'NIC1' },
      b: { device: 'sw-a1', port: '10GE1/0/1' },
      media: 'DAC',
      lengthM: 3,
    },
  ]
  const links = effectiveLinks(p)
  assert.strictEqual(links.length, 1, '手工链路在，派生不应再加一条')
  assert.strictEqual(links[0].id, 'lk-1')
  assert.strictEqual(links[0].a.port, 'NIC1', '人工端口不被推导覆盖')
})

test('指向不存在设备或非交换机的归属不合成链路（校验会单独报）', () => {
  const p = proj([
    dev('srv-a', 'server', { uplinks: [{ switch: 'nope' }, { switch: 'srv-b' }] }),
    dev('srv-b', 'server'),
  ])
  assert.strictEqual(effectiveLinks(p).length, 0)
})

test('同一台交换机被归属两次：只出一条线', () => {
  const p = proj([
    dev('sw-a1', 'switch', { role: 'ASW' }),
    dev('srv', 'server', { uplinks: [{ switch: 'sw-a1' }, { switch: 'sw-a1' }] }),
  ])
  assert.strictEqual(effectiveLinks(p).length, 1)
})

section('归属写入即落链路')

test('addUplink 建出带默认端口的链路（带外 IPMI），再加一条得到 T1', () => {
  const p0 = proj([
    dev('sw-oob', 'switch', { role: 'OASW', plane: 'oob' }),
    dev('sw-a1', 'switch', { role: 'ASW' }),
    dev('srv', 'server'),
  ])
  const p1 = addUplink(p0, 'srv', { switch: 'sw-oob' })
  assert.strictEqual(p1.links.length, 1)
  assert.strictEqual(p1.links[0].id, 'lk-up-srv-sw-oob')
  assert.strictEqual(p1.links[0].a.port, 'IPMI')
  const p2 = addUplink(p1, 'srv', { switch: 'sw-a1' })
  assert.strictEqual(p2.links.length, 2)
  assert.strictEqual(p2.links[1].a.port, 'T1', '带外不占 T 序号')
})

test('removeUplink 把派生链路一并删掉，不留孤儿线', () => {
  const p0 = proj([dev('sw-a1', 'switch', { role: 'ASW' }), dev('srv', 'server')])
  const p1 = addUplink(p0, 'srv', { switch: 'sw-a1' })
  const p2 = removeUplink(p1, 'srv', 0)
  assert.deepStrictEqual(p2.links, [])
  assert.strictEqual(p2.devices.find((d) => d.id === 'srv')!.uplinks, undefined, '归属清空后不留空数组')
})

test('updateUplink 换交换机：旧链路消失、新链路按新类型取端口', () => {
  const p0 = proj([
    dev('sw-a1', 'switch', { role: 'ASW' }),
    dev('sw-oob', 'switch', { role: 'OASW', plane: 'oob' }),
    dev('srv', 'server'),
  ])
  const p1 = addUplink(p0, 'srv', { switch: 'sw-a1' })
  const p2 = updateUplink(p1, 'srv', 0, { switch: 'sw-oob' })
  assert.strictEqual(p2.links.length, 1)
  assert.strictEqual(p2.links[0].id, 'lk-up-srv-sw-oob')
  assert.strictEqual(p2.links[0].a.port, 'IPMI')
})

test('已有手工链路时不重复建线', () => {
  const p0 = proj([dev('sw-a1', 'switch', { role: 'ASW' }), dev('srv', 'server')])
  p0.links = [{ id: 'lk-x', a: { device: 'srv', port: 'NIC1' }, b: { device: 'sw-a1', port: '10GE1/0/1' }, media: 'DAC' }]
  const p1 = addUplink(p0, 'srv', { switch: 'sw-a1' })
  assert.strictEqual(p1.links.length, 1)
  assert.strictEqual(p1.links[0].id, 'lk-x')
})

test('连线表里人工改过的端口不被后续同步冲掉（只有显式值才覆盖）', () => {
  const p0 = proj([dev('sw-a1', 'switch', { role: 'ASW' }), dev('sw-a2', 'switch', { role: 'ASW' }), dev('srv', 'server')])
  const p1 = addUplink(p0, 'srv', { switch: 'sw-a1' })
  // 模拟用户在连线表把端口改成 T5
  const edited = { ...p1, links: p1.links.map((l) => ({ ...l, a: { ...l.a, port: 'T5' } })) }
  // 再加一条归属会触发整体同步
  const p2 = addUplink(edited, 'srv', { switch: 'sw-a2' })
  const first = p2.links.find((l) => l.id === 'lk-up-srv-sw-a1')!
  assert.strictEqual(first.a.port, 'T5', '人工端口要留着')
  const second = p2.links.find((l) => l.id === 'lk-up-srv-sw-a2')!
  assert.strictEqual(second.a.port, 'T2', '新加的那条按顺序取 T2')
})

test('同步是幂等的：没有变化时返回同一个对象（避免每次写回都整树重渲染）', () => {
  const p0 = proj([dev('sw-a1', 'switch', { role: 'ASW' }), dev('srv', 'server')])
  const p1 = addUplink(p0, 'srv', { switch: 'sw-a1' })
  assert.strictEqual(syncUplinkLinks(p1), p1)
})

section('归属校验')
test('指向不存在的设备 / 非交换机 → error；交换机填归属 → warn', () => {
  const p = proj([
    dev('srv', 'server', { uplinks: [{ switch: 'nope' }, { switch: 'srv2' }] }),
    dev('srv2', 'server'),
    dev('sw', 'switch', { role: 'ASW', uplinks: [{ switch: 'srv' }] }),
  ])
  const issues = uplinkIssues(p)
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('不存在的交换机')))
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('不是交换机')))
  assert.ok(issues.some((i) => i.level === 'warn' && i.message.includes('交换机') && i.message.includes('上联归属')))
})

test('校验入口会带上归属问题（不是只写在表单里）', () => {
  const p = proj([dev('srv', 'server', { uplinks: [{ switch: 'nope' }] })])
  const issues = validateProject(p)
  assert.ok(issues.some((i) => i.message.includes('上联指向不存在的交换机')))
})

section('房间号在机房级')

test('机房房间号优先；机柜没有归属机房时回落到柜级旧字段', () => {
  const p = proj([])
  p.datacenters = [{ name: '中卫 A 楼', az: 'a1', room: 'A-201' }]
  p.racks = [
    { id: 'k1', name: 'K1', units: 42, az: 'a1', datacenter: '中卫 A 楼' },
    { id: 'k2', name: 'K2', units: 42, az: 'a1', room: 'B-101' },
  ]
  assert.strictEqual(roomOf(p, p.racks[0]), 'A-201')
  assert.strictEqual(roomOf(p, p.racks[1]), 'B-101', '没有机房的老机柜仍能取到柜级房间号')
})

test('机房里填了房间号就以机房为准，不被柜级旧值盖掉', () => {
  const p = proj([])
  p.datacenters = [{ name: '中卫 A 楼', az: 'a1', room: 'A-201' }]
  p.racks = [{ id: 'k1', name: 'K1', units: 42, az: 'a1', datacenter: '中卫 A 楼', room: 'A-999' }]
  assert.strictEqual(roomOf(p, p.racks[0]), 'A-201')
})

test('写机房房间号：目录里没有这个机房时顺手登记；空值即清除', () => {
  const p = proj([])
  p.racks = [{ id: 'k1', name: 'K1', units: 42, az: 'a1', datacenter: '中卫 A 楼' }]
  const withRoom = setDatacenterRoom(p, 'a1', '中卫 A 楼', 'A-201')
  assert.deepStrictEqual(withRoom.datacenters, [{ name: '中卫 A 楼', az: 'a1', room: 'A-201' }])
  const cleared = setDatacenterRoom(withRoom, 'a1', '中卫 A 楼', '')
  assert.strictEqual(cleared.datacenters?.[0].room, undefined)
  assert.ok(!('room' in (cleared.datacenters?.[0] ?? {})), '清空后不留空字符串')
})

summary()
