// 工作簿结构探测 —— 行为测试
// 运行：npx tsx test/inspect-xlsx.test.ts
//
// 重点不是“猜得准不准”，而是三件事：
//  1. 敏感列的样例值绝不能出现在输出里；
//  2. 表头与取值冲突时必须降级为 low 并写明冲突，不能默默按表头走；
//  3. 结构异常（标题行、分块表、合并单元格）要报出来，而不是假装没看见。

import assert from 'node:assert'
import ExcelJS from 'exceljs'
import { section, summary, testAsync } from './harness'
import { inspectWorkbook, renderInspection, type InspectedSheet } from '../src/switch/inspect-xlsx'

/** 造一份“像真实 LLD”的工作簿：标题行 + 单层表头 + 含敏感列 + 一块额外列 */
async function buildWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()

  const ws = wb.addWorksheet('管理网IP规划')
  ws.addRow(['XX 云平台管理网 IP 规划（v1.0）'])
  ws.addRow(['设备名', '管理IP', '掩码', 'VLAN', '机柜', 'U位', '型号', '操作系统密码'])
  ws.addRow(['dc-ASW-1.1', '10.20.8.11', '255.255.255.0', '99', 'M01', '42', 'S6850-56HF', 'xxxxxx'])
  ws.addRow(['dc-ASW-1.2', '10.20.8.12', '255.255.255.0', '99', 'M01', '41', 'S6850-56HF', 'xxxxxx'])
  ws.addRow(['dc-ISW-1.1', '10.20.8.21', '255.255.255.0', '100', 'M01', '40', 'S12580G-AF', 'xxxxxx'])
  ws.mergeCells('A1:H1')

  // 表头没写清、靠取值反推的表
  const ws2 = wb.addWorksheet('无线索表头')
  ws2.addRow(['列A', '列B', '列C'])
  ws2.addRow(['10.20.8.0/24', '10.20.8.254', 'abc'])
  ws2.addRow(['10.20.9.0/24', '10.20.9.254', 'def'])

  // 表头说 IP、取值却是别的东西 → 必须降级
  const ws3 = wb.addWorksheet('表头与取值冲突')
  ws3.addRow(['管理IP'])
  ws3.addRow(['不得为空的说明文字'])
  ws3.addRow(['另一段说明'])

  return new Uint8Array(await wb.xlsx.writeBuffer())
}

const run = async (): Promise<void> => {
  const data = await buildWorkbook()
  const sheets = await inspectWorkbook(data)
  const byName = (n: string): InspectedSheet => {
    const s = sheets.find((x) => x.name === n)
    assert.ok(s, `缺少工作表 ${n}`)
    return s
  }

  section('结构识别')

  await testAsync('工作表数量与名称', async () => {
    assert.deepStrictEqual(
      sheets.map((s) => s.name),
      ['管理网IP规划', '无线索表头', '表头与取值冲突'],
    )
  })

  await testAsync('标题行不会被当成表头', async () => {
    const s = byName('管理网IP规划')
    assert.strictEqual(s.headerRow, 2, `表头应识别为第 2 行，实际 ${s.headerRow}`)
    assert.ok(
      s.notes.some((n) => n.includes('疑似大标题')),
      '第 1 行只有 1 格，应提示这是标题行',
    )
  })

  await testAsync('合并单元格数被统计', async () => {
    assert.strictEqual(byName('管理网IP规划').mergedCells, 1)
  })

  section('字段猜测')

  await testAsync('表头关键词命中且取值吻合 → high', async () => {
    const s = byName('管理网IP规划')
    const ip = s.columns.find((c) => c.header === '管理IP')!
    assert.strictEqual(ip.guess, 'IPv4 地址')
    assert.strictEqual(ip.confidence, 'high')
    const rack = s.columns.find((c) => c.header === '机柜')!
    assert.strictEqual(rack.guess, '机柜')
  })

  await testAsync('无表头线索时按取值反推', async () => {
    const s = byName('无线索表头')
    assert.strictEqual(s.columns[0].guess, '网段 CIDR')
    assert.strictEqual(s.columns[1].guess, 'IPv4 地址')
    assert.strictEqual(s.columns[0].confidence, 'low', '推断出来的必须标 low')
  })

  await testAsync('表头与取值冲突 → 以表头为准但降级并写明冲突', async () => {
    const s = byName('表头与取值冲突')
    const col = s.columns[0]
    assert.strictEqual(col.guess, 'IPv4 地址')
    assert.strictEqual(col.confidence, 'low')
    assert.ok(col.basis.includes('需确认'), `依据要写明冲突：${col.basis}`)
  })

  section('敏感列')

  await testAsync('敏感列只报列名，样例值不显示', async () => {
    const s = byName('管理网IP规划')
    const pwd = s.columns.find((c) => c.header === '操作系统密码')!
    assert.strictEqual(pwd.sensitive, true)
    assert.deepStrictEqual(pwd.samples, ['（敏感列，不显示样例）'])
    assert.ok(s.notes.some((n) => n.includes('敏感列')))
  })

  await testAsync('整个报告里不出现任何口令原文', async () => {
    const md = renderInspection(sheets, '测试表.xlsx')
    // 造表时口令位置写的是 xxxxxx，报告里不应出现列值（只有列名与非空数）
    assert.ok(!md.includes('xxxxxx'), '报告泄露了口令原文')
    assert.ok(md.includes('操作系统密码'), '列名本身要保留（否则不知道哪列敏感）')
  })

  section('报告')

  await testAsync('报告含表头、来源与免责说明', async () => {
    const md = renderInspection(sheets, '测试表.xlsx')
    assert.ok(md.includes('测试表.xlsx'))
    assert.ok(md.includes('只读探测'))
    assert.ok(md.includes('| 列 | 表头 | 有值 | 去重 | 猜测 | 置信度 | 依据 | 样例 |'))
    assert.ok(md.includes('置信度低'), '有 low 列时要在 notes 里提示')
  })

  summary()
}

await run()
