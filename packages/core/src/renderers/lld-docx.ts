// LLD 的 Word 版 —— 甲方评审、盖章、走签批走的是 docx，Excel 版给施工与筛选
//
// 与 xlsx 版的关系（三条，改动前必读）：
//  1. 数据同源：表内容一律来自 buildLldTables / buildLldManifest，说明页文字来自 buildNotesBlocks，
//     docx 这里只决定「怎么排」。在 docx 里另写一段说明或另算一次行数，两份交付物就会互相矛盾。
//  2. 版式按 Word 的特性重算：Excel 用字符宽度、Word 要绝对 twips，所以列宽另算，
//     但列顺序与列名必须逐字等于 LLD_COLUMNS —— 甲方按列取数，改一个字就错位。
//  3. 上架图不在 docx 里：U 位矩阵在 Word 里只能变成长短不一的格子，一柜一列对不齐；
//     与其给一张看起来像、实际对不上的图，不如在说明里明确「上架图见同名 xlsx」。
//
// 本文件不导出到 @rdesign/core 的根入口：docx 体积大，Web 端用不到，
// 走子路径 `@rdesign/core/lld-docx` 引，浏览器包里就不会多出几十万字节。

import {
  AlignmentType, BorderStyle, Document, Footer, PageNumber, PageOrientation, Packer,
  Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
  convertMillimetersToTwip,
} from 'docx'
import type { Project } from '../model'
import { TODO } from '../switch/presets'
import type { SwitchIntent } from '../switch/types'
import {
  assertLldConsistent, buildLldManifest, buildLldTables, buildNotesBlocks,
  type LldNoteBlock, type LldTable,
} from './lld'

/** 纸张尺寸（twips）。横向排版时 width 取长边 */
const MM = convertMillimetersToTwip(1)
const MARGIN = convertMillimetersToTwip(12)
const PAGE = {
  A4_W: 210 * MM,
  A4_H: 297 * MM,
  A3_W: 297 * MM,
  A3_H: 420 * MM,
}

/**
 * 换纸判据：这张表**需要多宽**，而不是数它有几列。
 *
 * 数漏了一种情况：服务器接线表是 13 列，看着不宽，但「线缆类型」要写采购品名
 * （「MPO-MPO预制主干OM3多模万兆12芯/8芯光缆，B极性」），A4 横向 273mm 分给 13 列后
 * 这列只剩约 49mm，品名要折三行。折行的品名现场照着念都会念错，报料时更对不上。
 * 反过来 5 列的辅材汇总也含这一列，但它只需要 90 个单位宽，A4 完全放得下——
 * 按列数一刀切会让它白换一张 A3。
 *
 * 所以按「表头与内容的视觉长度之和」估算所需宽度，超过 A4 横向可用宽度才换 A3。
 * 为什么不是「一律 A4 横向 + 缩小字号」：服务器信息表有 25 列，A4 横向每列只有约 10mm，
 * `10.10.0.11` 这种地址会在中间折成两行——施工方照着一张折行表抄地址，抄错一位就是一次排障。
 */
export function needsWidePaper(t: { columns: readonly string[]; rows: readonly (readonly (string | number)[])[] }): boolean {
  return neededTwips(t) > PAGE.A4_H - MARGIN * 2
}

/** 7.5pt 字号下一个视觉单位的宽度（twips）：拉丁字符半宽约 3.75pt，visualLen 把中文计为 2 个单位 */
const UNIT_TWIPS = 75

/**
 * 每列的相对宽度（视觉单位）：表头与内容取最大，下限 6 保证「序号」这类短列可读，
 * 上限 42 防止一列独占半页把其余列挤成竖排字。抽样前 80 行：
 * 50 台设备的表里靠后的行不会让某列明显更宽，全量算只是白费。
 */
function columnWeights(t: { columns: readonly string[]; rows: readonly (readonly (string | number)[])[] }): number[] {
  return t.columns.map((col, i) => {
    let w = Math.max(visualLen(col), 6)
    for (const row of t.rows.slice(0, 80)) w = Math.max(w, visualLen(row[i] ?? ''))
    return Math.min(Math.max(w, 6), 42)
  })
}

const neededTwips = (t: Parameters<typeof columnWeights>[0]): number =>
  columnWeights(t).reduce((a, b) => a + b, 0) * UNIT_TWIPS

function layoutFor(table: LldTable): { width: number; height: number; usable: number; paper: string } {
  const wide = needsWidePaper(table)
  const width = wide ? PAGE.A3_W : PAGE.A4_W
  const height = wide ? PAGE.A3_H : PAGE.A4_H
  return { width, height, usable: height - MARGIN * 2, paper: wide ? 'A3' : 'A4' }
}

/** 正文半磅值：7.5pt = 15。表格 10 列还要塞下 30 字的主机名，字号再大就换行到看不清 */
const CELL_SIZE = 15
const HEAD_SIZE = 16

const THIN = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' } as const
const CELL_BORDERS = { top: THIN, bottom: THIN, left: THIN, right: THIN }

/** 中文按 2 个宽度计：只数字符数会让「主机名」比「Hostname」窄一半 */
function visualLen(v: string | number): number {
  const s = String(v)
  let n = 0
  for (const ch of s) n += /[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1
  return n
}

/**
 * 列宽（twips）：按表头与内容的最大视觉长度分配，再等比缩放到可用页宽。
 *
 * 不直接复用 Excel 的字符宽度：那是「字符数」，Word 要「绝对长度」，单位不同；
 * 但两边的相对比例应当一致，否则同一个表在 Excel 与 Word 里换行位置差得很远。
 * 抽样前 80 行：50 台设备的表里，靠后的行不会让某列明显更宽，全量算只是白费。
 */
function columnWidths(t: LldTable, usable: number): number[] {
  const raw = columnWeights(t)
  const sum = raw.reduce((a, b) => a + b, 0)
  return raw.map((w) => Math.round((w / sum) * usable))
}

function cellText(v: string | number, opts: { bold?: boolean; size?: number } = {}): TextRun {
  return new TextRun({ text: String(v), bold: opts.bold, size: opts.size ?? CELL_SIZE })
}

/**
 * 一张 LldTable → Word 表格。
 *
 * 表头标 tableHeader：跨页时 Word 会自动重复表头。接线表常有四十多行，
 * 第二页没有表头就只能靠记忆数第几列是「端口」。
 */
function tableOf(t: LldTable, usable: number): Table {
  const header = new TableRow({
    tableHeader: true,
    children: t.columns.map(
      (c) =>
        new TableCell({
          shading: { type: ShadingType.CLEAR, fill: 'F1F5F9' },
          borders: CELL_BORDERS,
          margins: { top: 40, bottom: 40, left: 60, right: 60 },
          children: [new Paragraph({ children: [cellText(c, { bold: true, size: HEAD_SIZE })] })],
        }),
    ),
  })

  const body = t.rows.map(
    (cells) =>
      new TableRow({
        children: cells.map((v) => {
          // 与 xlsx 一致：缺值底色，让人一眼扫出哪些格还要补
          const todo = v === TODO
          return new TableCell({
            shading: todo ? { type: ShadingType.CLEAR, fill: 'FEF3C7' } : undefined,
            borders: CELL_BORDERS,
            margins: { top: 20, bottom: 20, left: 60, right: 60 },
            children: [new Paragraph({ children: [cellText(v)] })],
          })
        }),
      }),
  )

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: columnWidths(t, usable),
    layout: TableLayoutType.FIXED,
    rows: [header, ...body],
  })
}

function kvParagraph(key: string, value: string): Paragraph {
  return new Paragraph({
    spacing: { after: 40 },
    children: [
      new TextRun({ text: `${key}：`, bold: true, size: 18 }),
      new TextRun({ text: value, size: 18 }),
    ],
  })
}

function notesChildren(blocks: LldNoteBlock[], projectName: string): Array<Paragraph | Table> {
  const out: Array<Paragraph | Table> = []
  // 说明页纵向 A4，两列版：表名一列、差异说明一列
  const notesUsable = PAGE.A4_W - MARGIN * 2
  for (const b of blocks) {
    switch (b.kind) {
      case 'title':
        out.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { after: 200 },
            children: [new TextRun({ text: b.text, bold: true, size: 40 })],
          }),
        )
        break
      case 'section':
        out.push(
          new Paragraph({
            spacing: { before: 240, after: 80 },
            border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'CBD5E1' } },
            children: [new TextRun({ text: b.text, bold: true, size: 22 })],
          }),
        )
        break
      case 'kv':
        out.push(kvParagraph(b.key, b.value))
        break
      case 'table':
        out.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            columnWidths: [Math.round(notesUsable * 0.18), Math.round(notesUsable * 0.82)],
            layout: TableLayoutType.FIXED,
            rows: [
              new TableRow({
                tableHeader: true,
                children: b.head.map(
                  (h) =>
                    new TableCell({
                      shading: { type: ShadingType.CLEAR, fill: 'F1F5F9' },
                      borders: CELL_BORDERS,
                      children: [new Paragraph({ children: [cellText(h, { bold: true })] })],
                    }),
                ),
              }),
              ...b.rows.map(
                (row) =>
                  new TableRow({
                    children: row.map(
                      (v) =>
                        new TableCell({
                          borders: CELL_BORDERS,
                          children: [new Paragraph({ children: [cellText(v)] })],
                        }),
                    ),
                  }),
              ),
            ],
          }),
        )
        out.push(new Paragraph({ text: '' }))
        break
      case 'spacer':
        out.push(new Paragraph({ text: '' }))
        break
    }
  }

  // docx 特有的边界说明：只在这里写，xlsx 版没有上架图缺口，写进去反而是错的
  out.push(
    new Paragraph({
      spacing: { before: 200 },
      children: [
        new TextRun({ text: '关于上架图：', bold: true, size: 18 }),
        new TextRun({
          text:
            `${projectName} 的设备上架规划（一柜一列、U 位矩阵）不在本文件内 —— ` +
            'U 位矩阵在 Word 里只能变成长短不一的格子，无法保证一柜一列对齐。' +
            '上架图请用同一份数据生成的 xlsx 版（`rdesign lld` 默认产物），两份内容同源。',
          size: 18,
        }),
      ],
    }),
  )
  return out
}

function footerOf(projectName: string): Footer {
  return new Footer({
    children: [
      new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [
          new TextRun({ text: `${projectName} · RDesign 生成 · 第 `, size: 16 }),
          new TextRun({ children: [PageNumber.CURRENT], size: 16 }),
          new TextRun({ text: ' 页 / 共 ', size: 16 }),
          new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16 }),
          new TextRun({ text: ' 页', size: 16 }),
        ],
      }),
    ],
  })
}

/**
 * 生成 LLD docx。
 *
 * @param intents 与 xlsx 版一致：按 hostname 精确匹配设备名，大小写不做容错。
 */
export async function renderLldDocx(
  project: Project,
  intents: SwitchIntent[] = [],
  opts: { generatedAt?: string } = {},
): Promise<Uint8Array> {
  const generatedAt = opts.generatedAt ?? new Date().toISOString()
  const manifest = buildLldManifest(project, intents, generatedAt)
  // 与 xlsx 同一条自检：宁可报错，也不给半份对不上的文档
  assertLldConsistent(project, manifest)

  const tables = buildLldTables(project, intents)

  const sections = [
    // 说明页：纵向 A4——读文字用竖排，横向长行反而难读
    {
      properties: {
        page: {
          size: { width: PAGE.A4_W, height: PAGE.A4_H },
          margin: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
        },
      },
      footers: { default: footerOf(project.name) },
      children: notesChildren(buildNotesBlocks(project, manifest), project.name),
    },
    // 每张数据表单独一节：一张表一种纸型，跨页时表头自动重复
    ...tables.map((t) => {
      const layout = layoutFor(t)
      return {
        properties: {
          page: {
            size: { width: layout.width, height: layout.height, orientation: PageOrientation.LANDSCAPE },
            margin: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
          },
        },
        footers: { default: footerOf(project.name) },
        children: [
          new Paragraph({
            spacing: { after: 120 },
            children: [
              new TextRun({ text: t.name, bold: true, size: 28 }),
              new TextRun({
                text: `　${t.rows.length} 行 × ${t.columns.length} 列 · ${layout.paper} 横向`,
                size: 18,
                color: '64748B',
              }),
            ],
          }),
          tableOf(t, layout.usable),
        ],
      }
    }),
  ]

  const doc = new Document({
    creator: 'RDesign',
    title: `${project.name} 规划文档（LLD）`,
    description: '由 RDesign 从项目台账与交换机意图生成，与 xlsx 版同源',
    styles: { default: { document: { run: { font: 'Microsoft YaHei', size: 18 } } } },
    sections,
  })

  // 用 base64 而不是 Packer.toBuffer()：core 不许碰 Node 内置模块（Buffer 只能靠全局），
  // atob 在 Node ≥16 与浏览器里都是全局函数，CLI 与将来的 Web 端可用同一份代码。
  const b64 = await Packer.toBase64String(doc)
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}
