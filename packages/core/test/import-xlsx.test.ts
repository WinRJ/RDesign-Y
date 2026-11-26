// 规划表导入：列口径由人指定，导入器只做取值、拆分与校验
//
// 这些用例锁住四个容易出错的地方：
//  1. 纵向合并单元格必须向下填充，否则“同一机柜”只落在第一行；
//  2. 一格多地址（cidr / vrrp）要拆开，带标签的才当网关，裸地址只提示不猜；
//  3. 缺 U 位报错，缺高度按 1U 但要留说明 —— 两者性质不同；
//  4. 并进项目时只覆盖本次有值的字段，不把已有 SN 这类字段清空。

import assert from 'node:assert'
import ExcelJS from 'exceljs'
import { has, section, summary, test, testAsync } from './harness'
import {
  DEVICE_FIELDS,
  NETWORK_FIELDS,
  importDevices,
  importNetworks,
  labeledGateway,
  mappingTemplate,
  mergeIntoProject,
  normalizePlane,
  parseCidrCell,
} from '../src/import-xlsx'
import type { Project } from '../src/model'

type Row = Array<string | number | null>

/** 造一张表：给定表头与数据行，可选纵向合并某列若干行 */
async function sheet(headers: Row, rows: Row[], merges: string[] = []): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('规划表')
  ws.addRow(headers)
  for (const r of rows) ws.addRow(r)
  for (const ref of merges) ws.mergeCells(ref)
  const buf = await wb.xlsx.writeBuffer()
  return new Uint8Array(buf as ArrayBuffer)
}

const spec = (columns: Record<string, number>) => ({ sheet: '规划表', headerRow: 1, columns })

section('单元格解析')

test('一格多地址：取出 CIDR，其余地址单独列出', () => {
  const r = parseCidrCell('cidr=10.89.12.0/27 / vrrp=10.89.12.30')
  assert.strictEqual(r.cidr, '10.89.12.0/27')
  assert.deepStrictEqual(r.others, ['10.89.12.30'])
})

test('主机地址带前缀时规范化为网段地址', () => {
  const r = parseCidrCell('10.89.12.5/24')
  assert.strictEqual(r.cidr, '10.89.12.0/24')
  assert.strictEqual(r.normalizedFrom, '10.89.12.5/24')
})

test('网关只认带标签的地址，裸地址不猜', () => {
  assert.strictEqual(labeledGateway('vrrp=10.0.0.1'), '10.0.0.1')
  assert.strictEqual(labeledGateway('网关: 10.0.0.1'), '10.0.0.1')
  assert.strictEqual(labeledGateway('10.0.0.1'), undefined)
})

test('平面中文别名可识别', () => {
  assert.strictEqual(normalizePlane('管理'), 'mgmt')
  assert.strictEqual(normalizePlane('业务内网'), 'biz-inner')
  assert.strictEqual(normalizePlane('带外管理'), 'oob')
  assert.strictEqual(normalizePlane('随便什么'), undefined)
})

section('网段导入')

await testAsync('合并单元格向下填充，cidr 与网关按标签取值', async () => {
  const data = await sheet(
    ['平面', 'VLAN', '网段', '设备'],
    [
      ['管理', 89, 'cidr=10.89.0.0/24 / vrrp=10.89.0.1', 'ISW-1.1'],
      [null, 91, '10.91.0.0/24', 'ISW-1.1'],
      [null, 92, '10.92.0.0/24', 'ISW-1.1'],
    ],
    ['A2:A4'],
  )
  const r = await importNetworks(data, spec({ plane: 1, vlan: 2, cidr: 3, terminatedBy: 4 }))
  assert.deepStrictEqual(r.issues, [])
  assert.strictEqual(r.rows.length, 3)
  assert.deepStrictEqual(r.rows.map((n) => n.plane), ['mgmt', 'mgmt', 'mgmt'])
  assert.strictEqual(r.rows[0].cidr, '10.89.0.0/24')
  assert.strictEqual(r.rows[0].gateway, '10.89.0.1')
  assert.strictEqual(r.rows[1].gateway, undefined, '没有标签的地址不当网关')
  assert.ok(r.notes.some((n) => n.includes('合并单元格向下填充')))
})

await testAsync('平面不认识、VLAN 越界都报错并跳过该行', async () => {
  const data = await sheet(
    ['平面', 'VLAN', '网段'],
    [
      ['未知平面', 89, '10.89.0.0/24'],
      ['管理', 5000, '10.91.0.0/24'],
      ['管理', 92, '10.92.0.0/24'],
    ],
  )
  const r = await importNetworks(data, spec({ plane: 1, vlan: 2, cidr: 3 }))
  assert.strictEqual(r.rows.length, 1)
  assert.strictEqual(r.issues.filter((i) => i.level === 'error').length, 2)
  has(r.issues.map((i) => i.message).join('\n'), '不认识')
  has(r.issues.map((i) => i.message).join('\n'), '1-4094')
})

await testAsync('网段 id 重复时自动改名，不静默覆盖', async () => {
  const data = await sheet(
    ['平面', 'VLAN', '网段'],
    [
      ['存储', 908, '10.90.8.0/24'],
      ['存储', 908, '10.90.9.0/24'],
    ],
  )
  const r = await importNetworks(data, spec({ plane: 1, vlan: 2, cidr: 3 }))
  assert.deepStrictEqual(r.rows.map((n) => n.id), ['net-908', 'net-908-2'])
  assert.ok(r.notes.some((n) => n.includes('重复')))
})

await testAsync('找不到工作表时给出可用表名', async () => {
  const data = await sheet(['平面'], [['管理']])
  const r = await importNetworks(data, { sheet: '不存在', headerRow: 1, columns: { plane: 1 } })
  assert.strictEqual(r.rows.length, 0)
  has(r.issues[0].message, '规划表')
})

section('设备导入')

await testAsync('中文类型、BMC 与硬件按列组装', async () => {
  const data = await sheet(
    ['主机名', '类型', '型号', '机柜', 'U位', '高度', 'SN', '管理IP', 'BMC地址', 'BMC用户', 'CPU', '内存'],
    [
      ['srv-01', '服务器', '2288H V6', 'R01', 10, 2, 'SN001', '10.10.0.11', '10.255.0.11', 'root', '2×鲲鹏920', '512GB'],
      ['dc-ASW-1.1', '交换机', 'CE6866-48S8CQ-P', 'R01', 40, 1, 'SN002', '10.10.0.21', null, null, null, null],
    ],
  )
  const r = await importDevices(
    data,
    spec({ name: 1, type: 2, model: 3, rack: 4, u: 5, height: 6, sn: 7, mgmtIp: 8, bmcIp: 9, bmcUser: 10, cpu: 11, memory: 12 }),
  )
  assert.deepStrictEqual(r.issues, [])
  assert.strictEqual(r.rows[0].type, 'server')
  assert.strictEqual(r.rows[0].hardware?.cpu, '2×鲲鹏920')
  assert.strictEqual(r.rows[0].bmc?.ip, '10.255.0.11')
  assert.strictEqual(r.rows[0].bmc?.user, 'root')
  assert.strictEqual(r.rows[1].type, 'switch')
  assert.strictEqual(r.rows[1].bmc, undefined, '没填 BMC 的设备不应凭空造一个空对象')
})

await testAsync('缺 U 位报错，缺高度按 1U 并留说明', async () => {
  const data = await sheet(
    ['主机名', '类型', '机柜', 'U位'],
    [
      ['srv-01', '服务器', 'R01', 10],
      ['srv-02', '服务器', 'R01', null],
    ],
  )
  const r = await importDevices(data, spec({ name: 1, type: 2, rack: 3, u: 4 }))
  assert.strictEqual(r.rows.length, 1)
  assert.strictEqual(r.rows[0].height, 1)
  has(r.issues[0].message, 'U 位')
  assert.ok(r.notes.some((n) => n.includes('按 1U')))
})

await testAsync('缺高度时按型号公开规格预填，未收录仍按 1U 并分别说明', async () => {
  const data = await sheet(
    ['主机名', '类型', '型号', '机柜', 'U位'],
    [
      ['srv-01', '服务器', 'R3810 G6', 'R01', 10],
      ['srv-02', '服务器', 'NOT-A-MODEL', 'R01', 12],
    ],
  )
  const r = await importDevices(data, spec({ name: 1, type: 2, model: 3, rack: 4, u: 5 }))
  assert.strictEqual(r.issues.length, 0)
  assert.strictEqual(r.rows[0].height, 2, '公开规格写明 2U，应预填而非一律 1U')
  assert.strictEqual(r.rows[1].height, 1)
  assert.ok(r.notes.some((n) => n.includes('公开规格预填')))
  assert.ok(r.notes.some((n) => n.includes('型号未收录')))
})

await testAsync('表内显式高度不被型号默认值覆盖', async () => {
  const data = await sheet(
    ['主机名', '类型', '型号', '机柜', 'U位', '高度'],
    [['srv-01', '服务器', 'R3810 G6', 'R01', 10, 3]],
  )
  const r = await importDevices(data, spec({ name: 1, type: 2, model: 3, rack: 4, u: 5, height: 6 }))
  assert.strictEqual(r.rows[0].height, 3)
})

await testAsync('表内设备名重复直接报错', async () => {
  const data = await sheet(
    ['主机名', '类型', '机柜', 'U位'],
    [
      ['srv-01', '服务器', 'R01', 10],
      ['srv-01', '服务器', 'R01', 20],
    ],
  )
  const r = await importDevices(data, spec({ name: 1, type: 2, rack: 3, u: 4 }))
  assert.strictEqual(r.rows.length, 1)
  has(r.issues[0].message, '重复')
})

section('并进项目')

const project: Project = {
  name: '导入验证',
  regions: [{ id: 'r1', name: '华北' }],
  azs: [{ id: 'az1', name: 'AZ1', region: 'r1' }],
  racks: [{ id: 'R01', name: '机柜01', units: 42, az: 'az1' }],
  devices: [
    { id: 'srv-01', name: 'srv-01', type: 'server', model: '2288H V6', rack: 'R01', u: 10, height: 2, sn: 'OLD-SN' },
  ],
  links: [],
}

test('已有设备只覆盖本次有值的字段，SN 不被清空', () => {
  const merged = mergeIntoProject(project, {
    devices: [
      { id: 'srv-01', name: 'srv-01', type: 'server', model: '', rack: 'R01', u: 10, height: 2, mgmtIp: '10.0.0.11' },
    ],
  })
  assert.strictEqual(merged.issues.length, 0)
  const dev = merged.project.devices[0]
  assert.strictEqual(dev.sn, 'OLD-SN', '表里没给 SN，不能把原值清掉')
  assert.strictEqual(dev.mgmtIp, '10.0.0.11')
  assert.strictEqual(dev.model, '2288H V6', '空型号不应覆盖原型号')
})

test('机柜按名称也能匹配', () => {
  const merged = mergeIntoProject(project, {
    devices: [{ id: 'srv-02', name: 'srv-02', type: 'server', model: '2288H V6', rack: '机柜01', u: 12, height: 2 }],
  })
  assert.deepStrictEqual(merged.issues, [])
  assert.strictEqual(merged.project.devices[1].rack, 'R01', '机柜名应解析成机柜 id')
})

test('机柜不存在时阻断，不凭空造机柜', () => {
  const merged = mergeIntoProject(project, {
    devices: [{ id: 'srv-03', name: 'srv-03', type: 'server', model: '2288H V6', rack: 'R99', u: 12, height: 2 }],
  })
  assert.strictEqual(merged.project.devices.length, 1, '机柜不存在的设备不能进项目')
  has(merged.issues[0].message, 'R99')
})

test('网段按 id 覆盖，同 id 不重复追加', () => {
  const merged = mergeIntoProject({ ...project, networks: [{ id: 'net-89', plane: 'mgmt', cidr: '10.89.0.0/24' }] }, {
    networks: [{ id: 'net-89', plane: 'mgmt', cidr: '10.89.1.0/24' }],
  })
  assert.strictEqual(merged.project.networks?.length, 1)
  assert.strictEqual(merged.project.networks?.[0].cidr, '10.89.1.0/24')
})

section('映射模板')

test('网段与设备的字段清单都出现在模板里', () => {
  const net = mappingTemplate('networks')
  for (const f of NETWORK_FIELDS) has(net, `${f}:`)
  const dev = mappingTemplate('devices')
  for (const f of DEVICE_FIELDS) has(dev, `${f}:`)
})

summary()
