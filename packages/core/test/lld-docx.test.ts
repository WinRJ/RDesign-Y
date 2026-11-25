// LLD 的 Word 版测试
//
// 卡的不是"生成成功"，而是三件会直接毁掉交付物的事：
//  1. 行数对不上 —— Word 里少一行，现场就少装一台设备；
//  2. 列名漂移 —— 甲方按列取数，改一个字就错位（与 xlsx 同一份 LLD_COLUMNS，这里再核一次）；
//  3. 宽表折行 —— 25 列塞进 A4 会让 IP 在中间断行，必须换 A3。
//
// docx 是 zip：这里手解 local file header + zlib 解压，只为拿到 word/document.xml。
// 不引入解压库——测试里多一个依赖，就多一个将来没人升级的包。

import assert from 'node:assert'
import { inflateRawSync } from 'node:zlib'
import { sampleProject } from '../src/model'
import type { Project } from '../src/model'
import { buildLldManifest, buildLldTables, buildNotesBlocks, LLD_COLUMNS } from '../src/renderers/lld'
import { needsWidePaper, renderLldDocx } from '../src/renderers/lld-docx'
import { TODO } from '../src/switch/presets'
import { has, section, summary, test, testAsync } from './harness'

/** 解开 zip，返回 文件名 → 内容 */
function unzip(buf: Uint8Array): Map<string, Buffer> {
  const b = Buffer.from(buf)
  const out = new Map<string, Buffer>()
  let i = 0
  while (i < b.length - 4) {
    if (b.readUInt32LE(i) !== 0x04034b50) {
      i += 1
      continue
    }
    const method = b.readUInt16LE(i + 8)
    const csize = b.readUInt32LE(i + 18)
    const nameLen = b.readUInt16LE(i + 26)
    const extraLen = b.readUInt16LE(i + 28)
    const name = b.slice(i + 30, i + 30 + nameLen).toString('utf8')
    const dataStart = i + 30 + nameLen + extraLen
    assert.ok(csize !== 0xffffffff, `zip64 未支持，需要换解压方式：${name}`)
    const raw = b.slice(dataStart, dataStart + csize)
    out.set(name, method === 0 ? raw : inflateRawSync(raw))
    i = dataStart + csize
  }
  return out
}

const countOf = (xml: string, re: RegExp): number => (xml.match(re) ?? []).length

const P = sampleProject()

let xml = ''
let tables = buildLldTables(P, [])

await testAsync('生成的是合法 docx（zip + document.xml）', async () => {
  const buf = await renderLldDocx(P, [], { generatedAt: '2026-11-24T00:00:00.000Z' })
  assert.ok(buf.length > 5000, '产物太小，怀疑没写内容')
  assert.strictEqual(buf[0], 0x50, '缺少 PK 魔数')
  assert.strictEqual(buf[1], 0x4b, '缺少 PK 魔数')

  const files = unzip(buf)
  assert.ok(files.has('word/document.xml'), 'docx 里没有 document.xml')
  xml = files.get('word/document.xml')!.toString('utf8')
  assert.ok(xml.startsWith('<?xml'), 'document.xml 不是 XML')
})

section('内容与数据一致')

test('每张数据表各一节，说明页一节', () => {
  // 表格数 = 数据表数 + 说明页里的「列口径」差异表。
  // 不写死数字：数据表会随交付要求增减（辅材汇总就是这样加进来的），
  // 写死的结果是每加一张表就有一次假失败，然后有人把断言改大而不是查内容。
  assert.strictEqual(countOf(xml, /<w:tbl>/g), tables.length + 1, '表格数不等于数据表数 + 1 张差异表')
  assert.strictEqual(countOf(xml, /<w:sectPr/g), tables.length + 1, '节数应等于 1 说明页 + 每张数据表各一节')
})

test('每张表的行数与 buildLldTables 一致（少一行 = 现场少装一台）', () => {
  // 说明页里的表格行也要算进去——但不去数"固定 6 行"：口径差异表会随登记项增减，
  // 写死数字的结果是每加一条差异就有一次假失败，然后有人把断言改大而不是查行数。
  const noteRows = buildNotesBlocks(P, buildLldManifest(P, [])).reduce(
    (n, b) => n + (b.kind === 'table' ? 1 + b.rows.length : 0),
    0,
  )
  const expected = tables.reduce((n, t) => n + 1 + t.rows.length, 0) + noteRows
  assert.strictEqual(countOf(xml, /<w:tr>/g), expected, 'Word 里的行数与数据不符')
})

test('表头跨页重复（接线表常有四十多行）', () => {
  assert.strictEqual(countOf(xml, /<w:tblHeader\/>/g), tables.length + 1, '有表没有设置重复表头')
})

test('表名与列名逐字来自 LLD_COLUMNS', () => {
  // 从说明页之后开始找：说明页的「列口径」差异表本身就提到过表名，
  // 从文档头开始 indexOf 会命中说明页，顺序检查就假失败（第一次写就是这样翻的）
  let cursor = xml.indexOf('上架图请用同一份数据生成')
  assert.ok(cursor > 0, '没找到说明页结尾标记，说明页内容缺失')
  for (const t of tables) {
    const at = xml.indexOf(t.name, cursor)
    assert.ok(at > cursor, `表「${t.name}」缺失或顺序错乱（期望出现在第 ${tables.indexOf(t) + 1} 节）`)
    cursor = at
    for (const col of t.columns) {
      assert.ok(xml.includes(col), `表「${t.name}」缺列名「${col}」`)
    }
  }
  // 列名定义本身必须非空：空列名会让 Word 表格没有表头文字，却看不出哪里错
  for (const [key, cols] of Object.entries(LLD_COLUMNS)) {
    assert.ok(cols.length > 0, `${key} 没有列定义`)
  }
})

test('缺值底色跟着 <待补充> 走，不多不少', () => {
  const todoCells = tables.reduce(
    (n, t) => n + t.rows.reduce((m, row) => m + row.filter((v) => v === TODO).length, 0),
    0,
  )
  assert.ok(todoCells > 0, '示例项目本应有待补充格；为 0 说明测试数据退化，这条断言就空了')
  assert.strictEqual(countOf(xml, /FEF3C7/g), todoCells, '高亮格数与 <待补充> 格数不一致')
})

test('说明页文字与 xlsx 同源，并点明上架图不在 Word 里', () => {
  has(xml, 'RDesign 规划文档（LLD）')
  has(xml, '一致性自检')
  has(xml, '列口径（与原 LLD 模板的差异）')
  has(xml, '口令明文')
  has(xml, '上架图请用同一份数据生成')
})

section('版式：宽表换纸，不让地址折行')

test('列数 > 18 或含线缆类型列的表用 A3 横向，其余 A4 横向', () => {
  const pgSz = [...xml.matchAll(/<w:pgSz[^>]*>/g)].map((m) => m[0])
  assert.strictEqual(pgSz.length, tables.length + 1, '页尺寸节数与节数不一致')

  // 第一节是说明页：纵向
  assert.ok(pgSz[0].includes('w:orient="portrait"'), '说明页应纵向（长行文字横向更难读）')

  const wide = new Set(tables.filter((t) => needsWidePaper(t)).map((t) => t.name))
  assert.ok(wide.size > 0, '示例项目应有宽表（服务器信息表 25 列），否则这条断言测不到东西')

  tables.forEach((t, i) => {
    const tag = pgSz[i + 1]
    assert.ok(tag.includes('w:orient="landscape"'), `「${t.name}」应横向`)
    if (wide.has(t.name)) {
      // A3 横向：宽 23520 twips（420mm）
      assert.ok(tag.includes('w:w="23520"'), `「${t.name}」有 ${t.columns.length} 列，应换 A3，实际 ${tag}`)
    } else {
      assert.ok(tag.includes('w:w="16632"'), `「${t.name}」应为 A4 横向，实际 ${tag}`)
    }
  })
})

test('每张表的列宽合计不超过可用页宽', () => {
  const grids = [...xml.matchAll(/<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/g)].map((m) =>
    [...m[1].matchAll(/w:w="(\d+)"/g)].map((x) => Number(x[1])),
  )
  assert.strictEqual(grids.length, tables.length + 1)
  // tblGrid 的顺序与 tables 一致，最后一个是说明页的差异表（在文档流里排第一，
  // 但它不是 buildLldTables 的产物，故按名字对齐后再核）
  for (const t of tables) {
    const idx = grids.findIndex((g) => g.length === t.columns.length && g.length > 2)
    if (idx < 0) continue
    const usable = needsWidePaper(t) ? 23520 - 2 * 672 : 16632 - 2 * 672
    const sum = grids[idx].reduce((a, b) => a + b, 0)
    assert.ok(sum <= usable + 1, `「${t.name}」列宽合计 ${sum} 超出可用宽度 ${usable}`)
  }
})

section('边界')

await testAsync('空项目不崩，表还在', async () => {
  const empty: Project = { name: '空', regions: [], azs: [], racks: [], devices: [], links: [], networks: [] }
  const buf = await renderLldDocx(empty, [], { generatedAt: '2026-11-24T00:00:00.000Z' })
  const inner = unzip(buf).get('word/document.xml')!.toString('utf8')
  assert.strictEqual(countOf(inner, /<w:tbl>/g), buildLldTables(empty, []).length + 1, '空项目也应输出全部空表 + 差异表')
  has(inner, '设备命名规范')
})

await testAsync('生成时间进入正文（交付物要能追溯是哪一版数据）', async () => {
  const buf = await renderLldDocx(P, [], { generatedAt: '2026-11-24T08:30:00.000Z' })
  const inner = unzip(buf).get('word/document.xml')!.toString('utf8')
  has(inner, '2026-11-24T08:30:00.000Z')
})

summary()
