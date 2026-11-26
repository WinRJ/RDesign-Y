// 导入模板与工作簿级导入：模板列定义与解析必须同源，否则用户填的表导不进来
//
// 这里守三件事：
//  1. 模板生成后能被自己导入识别（四张 sheet 齐全、空模板零数据）；
//  2. 表头按文字定位，列序变化与表头不在 A 列都能识别；
//  3. 设备/连线合并进项目不丢原有数据，错误数据不静默进项目。

import assert from 'node:assert'
import ExcelJS from 'exceljs'
import { section, summary, test, testAsync } from './harness'
import {
  IMPORT_SHEETS, SERVER_TEMPLATE_COLUMNS, NETWORK_TEMPLATE_COLUMNS,
  WIRING_TEMPLATE_COLUMNS, headerToFields, renderImportTemplateXlsx,
} from '../src/import-template'
import { importWorkbook, mergeWorkbookIntoProject } from '../src/import-workbook'
import { sampleProject } from '../src/model'

async function templateWorkbook(): Promise<ExcelJS.Workbook> {
  const buf = await renderImportTemplateXlsx()
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buf as unknown as Parameters<ExcelJS.Workbook['xlsx']['load']>[0])
  return wb
}

function fillRow(ws: ExcelJS.Worksheet, row: number, data: Record<string, string>): void {
  for (let c = 1; c <= ws.columnCount; c++) {
    const h = String(ws.getRow(1).getCell(c).value ?? '')
    ws.getRow(row).getCell(c).value = data[h] ?? ''
  }
}

section('模板生成')

testAsync('模板含四张数据 sheet + 填写说明，表头与列定义一致', async () => {
  const wb = await templateWorkbook()
  assert.deepStrictEqual(
    wb.worksheets.map((s) => s.name),
    [IMPORT_SHEETS.servers, IMPORT_SHEETS.netDevices, IMPORT_SHEETS.switchWiring, IMPORT_SHEETS.oobWiring, '填写说明'],
  )
  const actual = (wb.getWorksheet(IMPORT_SHEETS.servers).getRow(1).values as unknown[])
    .slice(1).map(String)
  assert.deepStrictEqual(actual, SERVER_TEMPLATE_COLUMNS.map((c) => c.header))
  const wiring = (wb.getWorksheet(IMPORT_SHEETS.switchWiring).getRow(1).values as unknown[])
    .slice(1).map(String)
  assert.deepStrictEqual(wiring, WIRING_TEMPLATE_COLUMNS.map((c) => c.header))
})

testAsync('数据区没有示例行：空模板导入零设备零连线', async () => {
  const buf = await renderImportTemplateXlsx()
  const r = await importWorkbook(buf)
  assert.strictEqual(r.rows.length, 0)
  assert.strictEqual(r.links.length, 0)
  assert.ok(r.issues.some((i) => i.message.includes('没有识别到设备或连线')))
})

section('表头识别')

test('表头按文字定位，可换列序', () => {
  assert.deepStrictEqual(headerToFields(IMPORT_SHEETS.servers, ['主机名', 'U位', '机柜']), {
    name: 1, u: 2, rack: 3,
  })
  assert.deepStrictEqual(headerToFields(IMPORT_SHEETS.switchWiring, ['本端设备', '本端端口']), {
    a: 1, aPort: 2,
  })
  assert.deepStrictEqual(headerToFields('不存在的表', ['主机名']), {})
})

section('工作簿导入')

testAsync('填表后导入：设备与连线都解析，零错误', async () => {
  const wb = await templateWorkbook()
  fillRow(wb.getWorksheet(IMPORT_SHEETS.servers), 2, {
    主机名: 'srv-new-01', 类型: '服务器', 角色: 'compute', 机柜: 'R01', U位: '10',
    高度: '2', 厂商: 'huawei', 型号: '2288H V6', 管理IP: '10.0.0.9', SN号: 'SN9',
  })
  fillRow(wb.getWorksheet(IMPORT_SHEETS.switchWiring), 2, {
    本端设备: 'SW-CORE-01', 本端端口: '10GE1/0/1', 对端设备: 'srv-new-01',
    对端端口: 'T1', 介质: 'DAC', '长度(m)': '3',
  })
  const r = await importWorkbook(await wb.xlsx.writeBuffer() as unknown as Uint8Array)
  assert.deepStrictEqual(r.issues, [])
  assert.strictEqual(r.rows.length, 1)
  assert.strictEqual(r.rows[0].name, 'srv-new-01')
  assert.strictEqual(r.rows[0].height, 2)
  assert.strictEqual(r.links.length, 1)
  assert.strictEqual(r.links[0].a.device, 'SW-CORE-01')
  assert.strictEqual(r.links[0].b.device, 'srv-new-01')
  assert.strictEqual(r.links[0].lengthM, 3)
})

testAsync('网络设备 sheet 导入，类型中文别名生效', async () => {
  const wb = await templateWorkbook()
  fillRow(wb.getWorksheet(IMPORT_SHEETS.netDevices), 2, {
    主机名: 'fw-new-01', 类型: '防火墙', 角色: 'egress-fw', 机柜: 'R01', U位: '38',
    高度: '1', 厂商: 'huawei', 型号: 'USG6625F', 管理IP: '10.0.0.1',
  })
  const r = await importWorkbook(await wb.xlsx.writeBuffer() as unknown as Uint8Array)
  assert.deepStrictEqual(r.issues, [])
  assert.strictEqual(r.rows.length, 1)
  assert.strictEqual(r.rows[0].type, 'firewall')
  assert.strictEqual(r.rows[0].role, 'egress-fw')
})

testAsync('示例前缀行被跳过，不会变成设备', async () => {
  const wb = await templateWorkbook()
  fillRow(wb.getWorksheet(IMPORT_SHEETS.servers), 2, {
    主机名: '示例：srv-demo', 类型: '服务器', 机柜: 'R01', U位: '1',
  })
  const r = await importWorkbook(await wb.xlsx.writeBuffer() as unknown as Uint8Array)
  assert.strictEqual(r.rows.length, 0)
})

async function importWithWiring(data: Record<string, string>) {
  const wb = await templateWorkbook()
  fillRow(wb.getWorksheet(IMPORT_SHEETS.switchWiring), 2, {
    本端设备: 'SW-CORE-01', 本端端口: '10GE1/0/1', 对端设备: 'srv-01', 对端端口: 'T1', ...data,
  })
  return importWorkbook(await wb.xlsx.writeBuffer() as unknown as Uint8Array)
}

testAsync('非法 VLAN 与长度分别被拦，不带病进项目', async () => {
  const vlan = await importWithWiring({ VLAN: '9999' })
  assert.ok(vlan.issues.some((i) => i.message.includes('VLAN')))
  assert.strictEqual(vlan.links.length, 0)

  const length = await importWithWiring({ '长度(m)': '-3' })
  assert.ok(length.issues.some((i) => i.message.includes('长度')))
  assert.strictEqual(length.links.length, 0)
})

testAsync('合并进项目：保留原有设备与链路，追加导入项', async () => {
  const wb = await templateWorkbook()
  fillRow(wb.getWorksheet(IMPORT_SHEETS.servers), 2, {
    主机名: 'srv-new-01', 类型: '服务器', 机柜: 'R01', U位: '10', 高度: '2',
  })
  fillRow(wb.getWorksheet(IMPORT_SHEETS.switchWiring), 2, {
    本端设备: 'SW-CORE-01', 本端端口: '10GE1/0/1', 对端设备: 'srv-new-01', 对端端口: 'T1',
  })
  const r = await importWorkbook(await wb.xlsx.writeBuffer() as unknown as Uint8Array)
  const base = sampleProject()
  const merged = mergeWorkbookIntoProject(base, r)
  assert.strictEqual(merged.project.devices.length, base.devices.length + 1)
  assert.strictEqual(merged.project.links.length, base.links.length + 1)
  assert.ok(merged.project.devices.some((d) => d.name === 'srv-new-01'))
  assert.ok(merged.project.links.some((l) => l.a.device === 'SW-CORE-01'))
  assert.strictEqual(base.devices.length, 9, '原项目不被原地修改')
})

summary()
