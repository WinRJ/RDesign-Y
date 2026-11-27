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
import { getCategoryByType } from '../src/catalog'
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

testAsync('模板含四张数据 sheet + 说明页 + 隐藏枚举页，表头与列定义一致', async () => {
  const wb = await templateWorkbook()
  const names = wb.worksheets.map((s) => s.name)
  // 四张业务表必须在前且顺序固定：导入器按 sheet 名识别，不看顺序
  assert.deepStrictEqual(names.slice(0, 4), [
    IMPORT_SHEETS.servers, IMPORT_SHEETS.netDevices, IMPORT_SHEETS.switchWiring, IMPORT_SHEETS.oobWiring,
  ])
  assert.ok(names.includes('填写说明'))
  assert.ok(names.includes('_枚举'), '下拉取值的枚举页')
  assert.strictEqual(wb.getWorksheet('_枚举')?.state, 'hidden', '枚举页要隐藏，避免用户改到它')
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

section('模板下拉约束')

/** 读某单元格上的数据验证（ExcelJS 重新加载后按单元格展开） */
function dvAt(wb: ExcelJS.Workbook, sheet: string, address: string): ExcelJS.DataValidation | undefined {
  const ws = wb.getWorksheet(sheet)
  if (!ws) return undefined
  const store = (ws as unknown as { dataValidations: { model: Record<string, ExcelJS.DataValidation | undefined> } })
    .dataValidations
  return store.model[address]
}

testAsync('台账的类型/厂商/角色/型号四列都挂了列表验证', async () => {
  const wb = await templateWorkbook()
  for (const sheet of [IMPORT_SHEETS.servers, IMPORT_SHEETS.netDevices]) {
    for (const addr of ['D5', 'E5', 'I5', 'J5']) {
      const dv = dvAt(wb, sheet, addr)
      assert.ok(dv, `${sheet} ${addr} 缺数据验证`)
      assert.strictEqual(dv.type, 'list')
    }
  }
})

testAsync('型号按厂商级联，且整列共用一条相对引用规则', async () => {
  const wb = await templateWorkbook()
  const dv = dvAt(wb, IMPORT_SHEETS.servers, 'J5')
  // 一条规则覆盖 J2:J200，行号是相对引用（Excel 按所在行解析成 $I5、$I6…）；
  // 若写成绝对行号，整列都会去取第 2 行的厂商，第二台设备起全部级联错。
  assert.strictEqual(dv?.formulae?.[0], 'INDIRECT("R_M_S"&MATCH($I2,R_VENDOR_S,0))')
})

testAsync('厂商下拉取自设备目录，清单外厂商不在其中', async () => {
  const wb = await templateWorkbook()
  const enumWs = wb.getWorksheet('_枚举')
  assert.ok(enumWs)
  const headers = (enumWs.getRow(1).values as unknown[]).slice(1).map(String)
  const col = headers.indexOf('服务器厂商') + 1
  assert.ok(col > 0, '枚举页缺「服务器厂商」列')
  const values: string[] = []
  for (let r = 2; r <= 40; r++) {
    const v = enumWs.getCell(r, col).value
    if (v === null || v === undefined || v === '') break
    values.push(String(v))
  }
  assert.ok(values.includes('华为'))
  assert.ok(values.includes('紫光恒越'), '信创厂商也要能选到')
  assert.ok(!values.includes('不存在的厂商'))
  // 与 catalog 的服务器类目逐条对齐，避免枚举页和目录各写一份
  const expected = getCategoryByType('server').vendors.map((v) => v.vendor)
  assert.deepStrictEqual(values, expected)
})

testAsync('验证强度是警告不是停止：清单外取值可以保留', async () => {
  const wb = await templateWorkbook()
  const dv = dvAt(wb, IMPORT_SHEETS.servers, 'I5')
  assert.strictEqual(dv?.errorStyle, 'warning')
  assert.strictEqual(dv?.showErrorMessage, true)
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


testAsync('目录外型号：warn 点名但不阻断导入', async () => {
  const wb = await templateWorkbook()
  fillRow(wb.getWorksheet(IMPORT_SHEETS.servers), 2, {
    主机名: 'srv-x-01', 类型: '服务器', 机柜: 'R01', U位: '10', 高度: '2',
    厂商: '华为', 型号: 'Z9-不存在-9000',
  })
  const r = await importWorkbook(await wb.xlsx.writeBuffer() as unknown as Uint8Array)
  assert.strictEqual(r.rows.length, 1, '目录外型号仍要进项目')
  assert.ok(!r.issues.some((i) => i.level === 'error'), '不能因为型号没录过就拒绝导入')
  const w = r.issues.find((i) => i.level === 'warn' && i.message.includes('不在设备目录'))
  assert.ok(w, '必须点名')
  assert.ok(w.message.includes('srv-x-01'), '要点名是哪台设备')
  assert.ok(w.message.includes('备注列'), '要说明后果落在 LLD 备注')
})

testAsync('目录内型号不产生未收录告警', async () => {
  const wb = await templateWorkbook()
  fillRow(wb.getWorksheet(IMPORT_SHEETS.servers), 2, {
    主机名: 'srv-y-01', 类型: '服务器', 机柜: 'R01', U位: '10', 高度: '2',
    厂商: '华为', 型号: '2288H V6',
  })
  const r = await importWorkbook(await wb.xlsx.writeBuffer() as unknown as Uint8Array)
  assert.ok(!r.issues.some((i) => i.message.includes('不在设备目录')))
})

summary()
