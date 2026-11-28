// 规划数值的输入边界：60U 上限、渲染兜底、以及同类「一个大数把页面拖死」的回归。
//
// 起因（2026-11-26）：上架图按 U 位逐格渲染，机柜 U 数没有上限，
// 表单里手输一个很大的数字就生成几十万个 SVG 节点 / Excel 行，浏览器直接卡死。
// 本组用例卡三件事：录入侧有上限、脏数据渲染有兜底、兜底不偷偷改数据。

import assert from 'node:assert'
import ExcelJS from 'exceljs'
import { section, summary, test, has, lacks } from './harness'
import type { Device, Project } from '../src/model'
import { sampleProject } from '../src/model'
import {
  MAX_BATCH_COUNT,
  MAX_CABLE_LENGTH_M,
  MAX_RACK_UNITS,
  MAX_VLAN_ID,
  MIN_RACK_UNITS,
  MIN_VLAN_ID,
  DEFAULT_RACK_UNITS,
  clampRackUnits,
  isValidBatchCount,
  isValidCableLength,
  isValidMacAgingSeconds,
  isValidOspfProcessId,
  isValidTrunkId,
  isValidVrrpPriority,
  isValidVrrpVrid,
  isValidVtyRange,
  isValidBgpAs,
  isValidRackUnits,
  isValidVlanId,
  rackUnitsOf,
} from '../src/limits'
import { validateProject } from '../src/yaml'
import { deviceFitsRack, placeDevice, resolveDrop } from '../src/rack-slot'
import { fillRackSheet, renderRackSvg } from '../src/renderers/rack'
import { parseVrpConfig } from '../src/switch/reference-config'
import { parseSwitchIntent } from '../src/switch/intent-yaml'
import { planBgp, planOspf } from '../src/switch/plan'
import type { SwitchIntent } from '../src/switch/types'
import { expandSwitchBatchPlan, type SwitchBatchPlan } from '../src/switch'

function dev(id: string, rack: string, u: number, height = 1): Device {
  return { id, name: id, type: 'server', model: 'M', rack, u, height }
}

/** 单机柜的最小项目；units 故意允许传脏值 */
function proj(devices: Device[], units = 42): Project {
  return {
    name: 'T',
    regions: [{ id: 'r1', name: 'R' }],
    azs: [{ id: 'a1', name: 'A', region: 'r1' }],
    racks: [{ id: 'k1', name: 'K1', units, az: 'a1' }],
    devices,
    links: [],
  }
}

const msgs = (p: Project): string[] => validateProject(p).map((i) => i.message)

/** 最小交换机意图：只填 plan* 函数需要的字段，供 REQ-096 生成侧兜底测试构造脏值用 */
function sampleSwitchIntent(): SwitchIntent {
  return {
    hostname: 'dc-ASW-1.1',
    vendor: 'huawei',
    role: 'ASW',
    structure: 'triple-fused',
    plane: 'mgmt',
    aswKind: 'compute',
  }
}

section('上限常量')

test('机柜 60U / 默认 42U / VLAN 4094 / 长度 10000 / 批量 256', () => {
  assert.strictEqual(MAX_RACK_UNITS, 60)
  assert.strictEqual(DEFAULT_RACK_UNITS, 42)
  assert.strictEqual(MIN_RACK_UNITS, 1)
  assert.strictEqual(MIN_VLAN_ID, 1)
  assert.strictEqual(MAX_VLAN_ID, 4094)
  assert.strictEqual(MAX_CABLE_LENGTH_M, 10_000)
  assert.strictEqual(MAX_BATCH_COUNT, 256)
})

test('合法 U 数：1 / 42 / 60 都通过，越界与非法类型都拦', () => {
  for (const n of [1, 42, 60]) assert.ok(isValidRackUnits(n), `${n} 应合法`)
  for (const n of [0, -1, 61, 999999, 42.5, NaN, Infinity, '42', undefined, null]) {
    assert.ok(!isValidRackUnits(n), `${String(n)} 应非法`)
  }
})

test('clamp：合法值原样，超限夹到 60，非正数夹到 1', () => {
  assert.strictEqual(clampRackUnits(1), 1)
  assert.strictEqual(clampRackUnits(42), 42)
  assert.strictEqual(clampRackUnits(60), 60)
  assert.strictEqual(clampRackUnits(61), 60)
  assert.strictEqual(clampRackUnits(999999), 60)
  assert.strictEqual(clampRackUnits(1e9), 60)
  assert.strictEqual(clampRackUnits(0), 1)
  assert.strictEqual(clampRackUnits(-5), 1)
})

test('clamp：NaN / Infinity / 非数回落到默认 42，小数向下取整', () => {
  assert.strictEqual(clampRackUnits(NaN), DEFAULT_RACK_UNITS)
  assert.strictEqual(clampRackUnits(Infinity), DEFAULT_RACK_UNITS)
  assert.strictEqual(clampRackUnits('42'), DEFAULT_RACK_UNITS)
  assert.strictEqual(clampRackUnits(undefined), DEFAULT_RACK_UNITS)
  assert.strictEqual(clampRackUnits(42.9), 42)
})

test('rackUnitsOf 与 clampRackUnits 同源', () => {
  assert.strictEqual(rackUnitsOf({ units: 999999 }), 60)
  assert.strictEqual(rackUnitsOf({ units: 47 }), 47)
  assert.strictEqual(rackUnitsOf(undefined), DEFAULT_RACK_UNITS)
})

test('VLAN / 长度 / 批量数量的合法范围', () => {
  assert.ok(isValidVlanId(1) && isValidVlanId(4094))
  assert.ok(!isValidVlanId(0) && !isValidVlanId(4095) && !isValidVlanId(1.5))
  assert.ok(isValidCableLength(3) && isValidCableLength(MAX_CABLE_LENGTH_M))
  assert.ok(!isValidCableLength(0) && !isValidCableLength(-1) && !isValidCableLength(10001))
  assert.ok(isValidBatchCount(1) && isValidBatchCount(256))
  assert.ok(!isValidBatchCount(0) && !isValidBatchCount(257))
})

section('校验：越界必须报 error')

test('合法示例项目不产生「总 U 数」类 error', () => {
  const errors = validateProject(sampleProject()).filter((i) => i.level === 'error')
  assert.deepStrictEqual(errors.filter((i) => i.message.includes('总 U 数')), [])
})

test('机柜 U 数 61 / 999999 / 0 / 小数都报「总 U 数」error', () => {
  for (const units of [61, 999999, 0, 42.5]) {
    assert.ok(msgs(proj([], units)).some((m) => m.includes('总 U 数')), `${units} 应被拦`)
  }
  assert.ok(!msgs(proj([], 60)).some((m) => m.includes('总 U 数')), '60U 应放行')
})

test('机柜 U 数越界的报错说明「逐 U 渲染会卡死」，不是只说数字不对', () => {
  has(msgs(proj([], 999999)).find((m) => m.includes('总 U 数')) ?? '', '逐 U 渲染')
})

test('设备 U 位超过物理上限：即使机柜 U 数也写成大数（看着自洽）仍报 error', () => {
  const p = proj([dev('bad', 'k1', 999998, 2)], 999999)
  assert.ok(msgs(p).some((m) => m.includes('物理上限')), '两者都大时也必须点名')
  assert.ok(msgs(p).some((m) => m.includes('总 U 数')), '机柜自身的越界也要报')
})

test('设备超出正常机柜仍报原有的「超出机柜」error（回归）', () => {
  has(msgs(proj([dev('bad', 'k1', 100)])).find((m) => m.includes('超出机柜')) ?? '', '共 42U')
})

test('链路 access VLAN 越界报 error，4094 放行', () => {
  const mk = (vlan: number): Project => {
    const p = proj([dev('a', 'k1', 1), dev('b', 'k1', 2)])
    p.links = [{ id: 'l1', a: { device: 'a', port: 'eth0' }, b: { device: 'b', port: 'eth0' }, media: 'DAC', vlan }]
    return p
  }
  assert.ok(msgs(mk(99999)).some((m) => m.includes('access VLAN 越界')))
  assert.ok(!msgs(mk(4094)).some((m) => m.includes('access VLAN 越界')))
})

test('链路长度超上限报 error（回归，文案带上上限值）', () => {
  const p = proj([dev('a', 'k1', 1), dev('b', 'k1', 2)])
  p.links = [{ id: 'l1', a: { device: 'a', port: 'eth0' }, b: { device: 'b', port: 'eth0' }, media: 'DAC', lengthM: 10001 }]
  const hit = msgs(p).find((m) => m.includes('长度必须是'))
  has(hit ?? '', String(MAX_CABLE_LENGTH_M))
})

test('REQ-109：链路 role 非法报 error，合法值放行', () => {
  const mk = (role: string | undefined): Project => {
    const p = proj([dev('a', 'k1', 1), dev('b', 'k1', 2)])
    p.links = [{ id: 'l1', a: { device: 'a', port: 'eth0' }, b: { device: 'b', port: 'eth0' }, media: 'DAC', role }]
    return p
  }
  assert.ok(msgs(mk('bogus-role')).some((m) => m.includes('role 非法')), '非法 role 应报 error')
  // 合法 role 不报 role 非法
  for (const ok of ['server-access', 'trunk-uplink', 'l3-interconnect', 'fw-transit', 'peer-link']) {
    assert.ok(!msgs(mk(ok)).some((m) => m.includes('role 非法')), `role=${ok} 不应报错`)
  }
})

test('REQ-109：三层互联地址格式非法报 error，合法地址不报', () => {
  const mk = (aIp: string | undefined, aPrefix: number | undefined): Project => {
    const p = proj([dev('a', 'k1', 1), dev('b', 'k1', 2)])
    p.links = [{ id: 'l1', a: { device: 'a', port: 'eth0' }, b: { device: 'b', port: 'eth0' }, media: 'DAC',
      role: 'l3-interconnect', aIp, aPrefix }]
    return p
  }
  // 非法 IP
  assert.ok(msgs(mk('999.999.0.0', 31)).some((m) => m.includes('互联地址格式非法')), '非法 IP 应报 error')
  // 非法 prefix
  assert.ok(msgs(mk('10.0.0.0', 99)).some((m) => m.includes('互联掩码前缀非法')), 'prefix=99 应报 error')
  // 合法地址不报
  assert.ok(!msgs(mk('10.0.0.0', 31)).some((m) => m.includes('互联地址格式非法') || m.includes('互联掩码前缀非法')), '合法地址不应报错')
})

test('REQ-109：role=l3-interconnect 两端地址全空报 warn，不阻断', () => {
  const p = proj([dev('a', 'k1', 1), dev('b', 'k1', 2)])
  p.links = [{ id: 'l1', a: { device: 'a', port: 'eth0' }, b: { device: 'b', port: 'eth0' }, media: 'DAC',
    role: 'l3-interconnect' }]
  const warns = msgs(p).filter((m) => m.includes('两端互联地址都未填'))
  assert.ok(warns.length > 0, '三层语义两端地址全空应报 warn')
  assert.ok(msgs(p).every((m) => !m.includes('error')), 'warn 级别不应阻断，不应有 error')
})

test('网段 VLAN 4095 报「VLAN 越界」（回归）', () => {
  const p = proj([])
  p.networks = [{ id: 'n1', plane: 'mgmt', cidr: '10.0.0.0/24', vlan: 4095 }]
  assert.ok(msgs(p).some((m) => m.includes('VLAN 越界')))
})

test('设备 vlans 含非法值（负数 / 越界）报 error，合法值放行', () => {
  const mk = (vlans: number[]): Project => {
    const p = proj([dev('sw', 'k1', 5)])
    p.devices[0].type = 'switch'
    p.devices[0].vlans = vlans
    return p
  }
  assert.ok(msgs(mk([10, -1])).some((m) => m.includes('非法值 -1')), '负数须点名')
  assert.ok(msgs(mk([4095])).some((m) => m.includes('非法值 4095')), '越界须点名')
  // 合法值不产生 error（warn 如「机柜未指定机房」不算违规）
  assert.ok(!msgs(mk([1, 4094])).some((m) => m.includes('非法值')), '1-4094 合法值不报错')
})

test('设备拓扑坐标含非有限数（NaN / Infinity）报 error，合法有限数放行', () => {
  const mk = (pos: { x: number; y: number }): Project => {
    const p = proj([dev('sw', 'k1', 5)])
    p.devices[0].pos = pos
    return p
  }
  assert.ok(msgs(mk({ x: Number.NaN, y: 0 })).some((m) => m.includes('拓扑坐标非法')), 'NaN x 须点名')
  assert.ok(msgs(mk({ x: 0, y: Number.POSITIVE_INFINITY })).some((m) => m.includes('拓扑坐标非法')), 'Infinity y 须点名')
  assert.ok(!msgs(mk({ x: 120, y: 45 })).some((m) => m.includes('拓扑坐标非法')), '有限数合法坐标不报错')
})

section('渲染兜底：脏数据不产生海量节点')

test('SVG：units=999999 时行数与画布高度仍受 60U 约束，并写明越界', () => {
  const svg = renderRackSvg(proj([], 999999), { id: 'k1', name: 'K1', units: 999999, az: 'a1' })
  assert.ok(svg.split('\n').length < 400, '逐 U 节点数失控')
  assert.ok(!/height="\d{5,}"/.test(svg), '画布高度失控')
  has(svg, '越界，按 60U 显示')
  assert.ok((svg.match(/<line /g) ?? []).length <= MAX_RACK_UNITS + 2, '网格线数量超过 60U')
})

test('SVG：越界设备不画，但写明「未绘制」而不是静默丢掉', () => {
  const p = proj([dev('GOOD', 'k1', 5), dev('BAD', 'k1', 999998, 2)], 999999)
  const svg = renderRackSvg(p, p.racks[0])
  lacks(svg, 'BAD')
  has(svg, 'GOOD')
  has(svg, '未绘制')
})

test('Excel：units=999999 不抛错、行数 ≤ 60+图例、写明越界', () => {
  const p = proj([], 999999)
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('上架图')
  fillRackSheet(ws, p)
  assert.ok(ws.rowCount <= MAX_RACK_UNITS + 10, `行数失控：${ws.rowCount}`)
  has(String(ws.getCell(1, 2).value), '越界按 60U 显示')
})

test('Excel：越界设备不产生巨量合并单元格，并在图例下方点名', () => {
  const p = proj([dev('GOOD', 'k1', 5), dev('BAD', 'k1', 999998, 2)], 999999)
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('上架图')
  fillRackSheet(ws, p)
  assert.ok(ws.rowCount <= MAX_RACK_UNITS + 10, `行数失控：${ws.rowCount}`)
  const all = [...Array(ws.rowCount + 1).keys()].map((r) => String(ws.getCell(r, 2).value ?? '')).join('\n')
  has(all, 'GOOD')
  lacks(all, 'BAD')
  has(all, '未绘制')
})

test('Excel：机柜数量多时用 reduce 求最大 U 数，不因 spread 爆栈', () => {
  const p = proj([])
  p.racks = Array.from({ length: 200 }, (_, i) => ({ id: `k${i}`, name: `K${i}`, units: i === 0 ? 999999 : 42, az: 'a1' }))
  const wb = new ExcelJS.Workbook()
  fillRackSheet(wb.addWorksheet('上架图'), p)
  assert.ok(wb.worksheets[0].rowCount <= MAX_RACK_UNITS + 10)
})

test('deviceFitsRack：相邻不算越界，超顶与非法 u/height 都过滤', () => {
  assert.ok(deviceFitsRack({ u: 59, height: 2 }, 60))
  assert.ok(!deviceFitsRack({ u: 60, height: 2 }, 60))
  assert.ok(!deviceFitsRack({ u: 0, height: 1 }, 60))
  assert.ok(!deviceFitsRack({ u: 1, height: 0 }, 60))
  assert.ok(!deviceFitsRack({ u: 999999, height: 1 }, 60))
})

test('placeDevice：机柜 U 数是脏值时扫描有界，结果不超过 60U', () => {
  const p = proj([], 999999)
  const res = placeDevice(p, 'k1', 1)
  assert.ok(res.ok && res.u <= MAX_RACK_UNITS)
})

test('resolveDrop：脏 U 数下落点被夹回 60U 以内', () => {
  const p = proj([], 999999)
  const res = resolveDrop(p, 'k1', 999999, 1)
  assert.ok(res.ok && res.u <= MAX_RACK_UNITS)
})

section('同类输入的既有防护（回归）')

test('参考配置里的 VLAN 区间展开有 4094 上限，不会展开出几十万个编号', () => {
  const parsed = parseVrpConfig('vlan batch 1 to 999999\n')
  assert.ok(parsed.vlanIds.length < 5000, `VLAN 编号失控：${parsed.vlanIds.length}`)
})

test('批量规划 count 越界在展开前就被拦，不会按大数循环生成意图', () => {
  const plan: SwitchBatchPlan = {
    structure: 'triple-fused',
    managementGateway: '192.168.10.1',
    pools: { management: '192.168.10.0/24', loopback: '10.255.255.0/24' },
    groups: [{
      vendor: 'huawei', role: 'ASW', plane: 'mgmt', aswKind: 'compute',
      hostnamePrefix: 'dc-ASW-1.', count: 999999,
    }],
  }
  const out = expandSwitchBatchPlan(plan)
  assert.strictEqual(out.intents.length, 0)
  assert.ok(out.issues.some((i) => i.message.includes('count 必须是')))
})

// ---------- REQ-096：设备内部编号范围 ----------
section('设备内部编号（REQ-096）：范围函数')

test('编号类校验函数对合法值放行、对 null/undefined 视为未提供', () => {
  assert.ok(isValidTrunkId(1) && isValidTrunkId(100) && isValidTrunkId(65535))
  assert.ok(!isValidTrunkId(0) && !isValidTrunkId(-1) && !isValidTrunkId(65536))
  // null / undefined = 未提供，交给缺项收集，不算越界（意图模板里 `domainId:` 留空就是 null）
  assert.ok(isValidTrunkId(null) && isValidTrunkId(undefined))
  assert.ok(isValidBgpAs(1) && isValidBgpAs(65535) && isValidBgpAs(4294967295))
  assert.ok(!isValidBgpAs(0) && !isValidBgpAs(-5) && !isValidBgpAs(4294967296))
  assert.ok(isValidVrrpVrid(1) && isValidVrrpVrid(255))
  assert.ok(!isValidVrrpVrid(0) && !isValidVrrpVrid(256))
  assert.ok(isValidVrrpPriority(1) && isValidVrrpPriority(254))
  assert.ok(!isValidVrrpPriority(0) && !isValidVrrpPriority(255))
  assert.ok(isValidMacAgingSeconds(1) && isValidMacAgingSeconds(1800) && isValidMacAgingSeconds(65535))
  assert.ok(!isValidMacAgingSeconds(0) && !isValidMacAgingSeconds(-1) && !isValidMacAgingSeconds(65536))
})

test('SSH VTY 范围：合法写法放行，越界 / start>end 拦掉', () => {
  assert.ok(isValidVtyRange({ start: 0, end: 4 }))
  assert.ok(isValidVtyRange({ start: 0, end: 15 }))
  assert.ok(!isValidVtyRange({ start: 0, end: 99 }))
  assert.ok(!isValidVtyRange({ start: 5, end: 3 }))
})

section('设备内部编号（REQ-096）：意图录入侧拦截')

test('意图 YAML 里越界的编号被拦，合法值放行，留空（null）不算越界', () => {
  const bad = parseSwitchIntent(`hostname: dc-ASW-1.1
vendor: huawei
role: ASW
structure: triple-fused
mlag:
  domainId: 9999999
  priority: 0
routing:
  bgp:
    as: 99999999999
`)
  assert.ok(bad.issues.some((i) => i.level === 'error' && i.message.includes('mlag.domainId')), 'domainId 越界应报 error')
  assert.ok(bad.issues.some((i) => i.level === 'error' && i.message.includes('mlag.priority')), 'priority=0 应报 error')
  assert.ok(bad.issues.some((i) => i.level === 'error' && i.message.includes('routing.bgp.as')), 'AS 超界应报 error')
  // 合法值放行
  const good = parseSwitchIntent(`hostname: dc-ASW-1.1
vendor: huawei
role: ASW
structure: triple-fused
mlag:
  domainId: 3
  priority: 120
routing:
  bgp:
    as: 65100
`)
  assert.ok(good.intent !== undefined)
  assert.ok(!good.issues.some((i) => i.level === 'error'))
})

section('设备内部编号（REQ-096）：批量规划拦截')

test('批量规划组级 / 节点级越界的聚合口编号与 AS 号被拦', () => {
  const plan: SwitchBatchPlan = {
    structure: 'triple-fused',
    pools: { management: '192.168.10.0/24', loopback: '10.255.255.0/24' },
    groups: [{
      vendor: 'huawei', role: 'ASW', plane: 'mgmt', aswKind: 'compute',
      hostnamePrefix: 'dc-ASW-1.', count: 2,
      bgpAs: -5,
      mlag: { peerLinkTrunkId: 9999999 },
      ports: { bundles: [{ trunkId: 0, memberPorts: ['10GE1/0/1'] }] },
    }],
  }
  const out = expandSwitchBatchPlan(plan)
  assert.strictEqual(out.intents.length, 0, '有越界 error 时不出意图')
  const msgs = out.issues.map((i) => i.message).join(' | ')
  assert.ok(msgs.includes('bgpAs'), 'bgpAs 负数应报')
  assert.ok(msgs.includes('peerLinkTrunkId'), 'peerLinkTrunkId 越界应报')
  assert.ok(msgs.includes('trunkId'), '聚合口 trunkId=0 应报')
})

section('设备内部编号（REQ-096）：生成侧兜底不出非法命令')

test('脏数据绕过录入侧时，生成器仍不出非法命令（回落占位或默认值）', () => {
  // AS 号手工塞进一个越界值：planBgp 兜底后应回落 undefined（生成器写 {bgpAs} 占位）
  const intent = sampleSwitchIntent()
  intent.routing = { bgp: { enabled: true, as: -5, peers: [] } }
  const plan = planBgp(intent)
  assert.strictEqual(plan.as, undefined, '越界 AS 兜底为 undefined，不出 remote-as -5')
  // processId 越界回落 1
  intent.routing = { ospf: { enabled: true, processId: 99999999, interlinkIp: '169.254.255.1', interlinkPrefix: 31 } }
  const ospf = planOspf(intent)
  assert.strictEqual(ospf.processId, 1, '越界 processId 兜底回落 1')
})

summary()
