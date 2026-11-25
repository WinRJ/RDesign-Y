// 测试用例清单的抽取与渲染 —— 供 `npm run test:cases` 生成 docs/测试用例.md，
// 也供 docs-consistency.test.ts 校验「文档与源码一致」。
//
// 为什么静态抽取而不是运行时收集：运行时收集要真跑两套测试（约两分钟），
// 而校验动作会落在测试里——测试里再跑测试，既慢又可能递归。
// 静态抽取是纯字符串处理，毫秒级，能塞进每次 `npm test`。
// 代价是循环里生成的用例（`test(`${vendor} 口令明文…`)`）只能按模板原样列出一条，
// 实际运行时会按循环变量展开成五条——文档开头写明这一点，不假装清单是逐条实例。

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export interface CaseEntry {
  kind: 'section' | 'test'
  name: string
  /** 名字里含 `${...}`：写在循环里的模板用例，运行时按循环变量展开成多条 */
  template: boolean
}

export interface FileCases {
  /** 相对仓库根的路径，用于在文档里定位 */
  file: string
  entries: CaseEntry[]
  testCount: number
}

// 只认行首的调用（含缩进），不匹配注释里的同名文本；
// 不支持跨行调用与转义引号——测试里目前没有这种写法，遇到时这条正则抽不到，
// 表现为文档缺条目、一致性校验报错，而不是静默生成一份错的清单。
const CALL = /^\s*(test|testAsync|section)\(\s*(?:'([^'`]*)'|`([^`]*)`)/

function parseFile(absPath: string, relPath: string): FileCases {
  const entries: CaseEntry[] = []
  for (const line of readFileSync(absPath, 'utf-8').split(/\r?\n/)) {
    const m = CALL.exec(line)
    if (!m) continue
    const [, fn, single, template] = m
    const name = (single ?? template ?? '').trim()
    if (!name) continue
    entries.push({ kind: fn === 'section' ? 'section' : 'test', name, template: name.includes('${') })
  }
  return { file: relPath, entries, testCount: entries.filter((e) => e.kind === 'test').length }
}

/** 按固定顺序收集：core 在前（文件名字典序），web 在后 */
export function collectTestCases(root: string): FileCases[] {
  const groups = [
    { dir: join(root, 'packages/core/test'), prefix: 'packages/core/test' },
    { dir: join(root, 'apps/web/test'), prefix: 'apps/web/test' },
  ]
  const out: FileCases[] = []
  for (const g of groups) {
    const files = readdirSync(g.dir)
      .filter((f) => f.endsWith('.test.ts'))
      .sort()
    for (const f of files) out.push(parseFile(join(g.dir, f), `${g.prefix}/${f}`))
  }
  return out
}

/** 渲染成 Markdown。改动这里必须重跑 `npm run test:cases`，否则一致性校验会失败 */
export function renderTestCasesDoc(files: FileCases[]): string {
  const core = files.filter((f) => f.file.startsWith('packages/core/'))
  const web = files.filter((f) => f.file.startsWith('apps/web/'))
  const sum = (xs: FileCases[]) => ({
    files: xs.length,
    cases: xs.reduce((n, f) => n + f.testCount, 0),
    templates: xs.reduce((n, f) => n + f.entries.filter((e) => e.kind === 'test' && e.template).length, 0),
  })
  const c = sum(core)
  const w = sum(web)

  const lines: string[] = []
  lines.push('# 测试用例清单')
  lines.push('')
  lines.push('> 本文件由 `npm run test:cases` 从测试源码生成，**不要手工编辑**。')
  lines.push('> 改了测试就重跑该命令；`docs-consistency.test.ts` 会校验本文件与源码一致，不一致直接失败。')
  lines.push('>')
  lines.push(`> 条数是「源码里写了多少条断言」。其中 core 有 ${c.templates} 条写在循环里（名字带 \`\${…}\`），`)
  lines.push('> 运行时按循环变量展开成多条（五厂商各一条等），所以 `npm test` 输出的项数更大。')
  lines.push('> 两者都对，口径不同：本清单用于查「测了什么」，跑测试的项数用于看「执行了多少次」。')
  lines.push('')
  lines.push(`合计 core ${c.files} 个文件 / ${c.cases} 条，web ${w.files} 个文件 / ${w.cases} 条。`)
  lines.push('')

  for (const [title, group] of [
    ['core（`packages/core/test`）', core],
    ['web 纯函数（`apps/web/test`）', web],
  ] as const) {
    lines.push(`## ${title}`)
    lines.push('')
    for (const f of group) {
      lines.push(`### ${f.file}（${f.testCount} 条）`)
      lines.push('')
      for (const e of f.entries) {
        if (e.kind === 'section') lines.push(`- **${e.name}**`)
        else lines.push(`- ${e.name}`)
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}
