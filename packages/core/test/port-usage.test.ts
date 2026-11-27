// 端口使用与余量表测试
//
// 这张表最容易出的三种错，每种都会让现场多插一根线或少插一根：
//  1. 接了线却说未用（链路两侧设备 id / 名字解析不全）；
//  2. 未用口凭空编出来（面板查不到时按型号猜端口名）；
//  3. 汇总与明细对不上（总端口 ≠ 已用 + 剩余）。

import assert from 'node:assert'
import { sampleProject } from '../src/model'
import type { SwitchIntent } from '../src/switch/types'
import { buildPortUsage, PORT_USAGE_COLUMNS } from '../src/renderers/port-usage'
import { section, summary, test } from './harness'

const COL = Object.fromEntries(PORT_USAGE_COLUMNS.map((c, i) => [c, i])) as Record<string, number>

function rowsOf(table: ReturnType<typeof buildPortUsage>, device: string) {
  return table.rows.filter((r) => r[COL['交换机']] === device)
}

section('端口使用表')

test('真实链路占用的端口标已用，并带对端设备、对端端口与介质', () => {
  const table = buildPortUsage(sampleProject())
  const rows = rowsOf(table, 'SW-CORE-01')
  const used = rows.filter((r) => r[COL['状态']] === '已用')
  assert.ok(used.length > 0, '示例项目里核心交换机有连线')
  for (const r of used) {
    assert.notStrictEqual(r[COL['用途或对端']], '—', `${String(r[COL['端口']])} 已用但没写对端`)
    assert.notStrictEqual(r[COL['对端端口']], '—', `${String(r[COL['端口']])} 已用但没写对端端口`)
  }
})

test('面板里的空口标未用，且不与已用重复', () => {
  const table = buildPortUsage(sampleProject())
  const rows = rowsOf(table, 'SW-CORE-01')
  const ports = rows.map((r) => String(r[COL['端口']]))
  assert.strictEqual(new Set(ports).size, ports.length, '同一端口不能出现两行')
  assert.ok(rows.some((r) => r[COL['状态']] === '未用'))
})

test('型号未收录时不编端口名：只给一行未核对', () => {
  const p = structuredClone(sampleProject())
  const sw = p.devices.find((d) => d.type === 'switch')
  assert.ok(sw)
  sw.model = 'X9-未收录型号'
  const table = buildPortUsage(p)
  const rows = rowsOf(table, sw.name)
  const unverified = rows.filter((r) => r[COL['状态']] === '未核对')
  assert.strictEqual(unverified.length, 1, '未核对应只有一行说明，不是编一堆假端口')
  assert.strictEqual(unverified[0][COL['端口']], '—')
  assert.ok(String(unverified[0][COL['备注']]).includes('面板未收录'))
  // 真实链路的已用口照常列出：面板查不到不代表接线不存在
  assert.ok(rows.some((r) => r[COL['状态']] === '已用'))
})

test('汇总与明细一致：总端口 = 已用 + 剩余（面板已知时）', () => {
  const table = buildPortUsage(sampleProject())
  for (const s of table.summaries) {
    if (s.unverified) continue
    assert.strictEqual(s.total, s.used + s.unused, `${s.device} 汇总对不上`)
    const rows = rowsOf(table, s.device)
    assert.strictEqual(rows.filter((r) => r[COL['状态']] === '已用').length, s.used)
  }
})

test('意图里的逻辑占用（M-LAG / 聚合）即使没有链路也计入已用', () => {
  const p = structuredClone(sampleProject())
  const sw = p.devices.find((d) => d.type === 'switch')
  assert.ok(sw)
  const intent: SwitchIntent = {
    hostname: sw.name,
    vendor: 'huawei',
    role: 'PSW',
    structure: 'separated',
    mlag: { peerLinkPorts: ['100GE1/0/55', '100GE1/0/56'] },
  } as SwitchIntent
  const table = buildPortUsage(p, [intent])
  const rows = rowsOf(table, sw.name).filter((r) => r[COL['状态']] === '已用')
  const usage = rows.map((r) => String(r[COL['用途或对端']]))
  assert.ok(usage.some((u) => u.includes('peer-link')), 'peer-link 口要出现')
})

test('非交换机不列表：服务器端口由归属推导，逐台列只是噪音', () => {
  const p = sampleProject()
  const table = buildPortUsage(p)
  const switches = new Set(p.devices.filter((d) => d.type === 'switch').map((d) => d.name))
  for (const r of table.rows) assert.ok(switches.has(String(r[COL['交换机']])), '出现了非交换机')
})

summary()
