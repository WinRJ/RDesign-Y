// 文档一致性测试 —— 文档会漂移，漂移的文档比没有文档更坏
//
// 六类断言，全部为机械校验（不靠人读）：
//  1. 测试文件都串进了 `npm test` 脚本（新增测试忘记接线 = 等于没写）——core 与 web 两边都查；
//  2. `docs/测试用例.md` 与测试源码一致（生成物不重跑 = 清单缺条目却看着很全）；
//  3. 文档里反引号引用的仓库路径真实存在（改目录不改文档 = 读者被误导）；
//  4. `PROJECT_LEVEL_PARAMS` 的字段名是真实意图路径（否则清单在骗人）；
//  5. README 里出现的子命令都存在于 CLI 用法里（写了不存在的命令 = 直接报错）；
//  6. 真正执行 README 的示例校验命令，覆盖 npm workspace 下的相对路径解析。

import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROJECT_LEVEL_PARAMS } from '../src/switch/best-practice'
import { switchIntentTemplate } from '../src/switch/intent-yaml'
import { section, summary, test } from './harness'
import { collectTestCases, renderTestCasesDoc } from './test-cases'

const HERE = dirname(fileURLToPath(import.meta.url))
const CORE = resolve(HERE, '..')
const ROOT = resolve(CORE, '../..')

const read = (p: string): string => readFileSync(p, 'utf-8')

section('测试接线')

test('每个测试文件都出现在 npm test 脚本里', () => {
  const pkg = JSON.parse(read(join(CORE, 'package.json'))) as { scripts: { test: string } }
  const script = pkg.scripts.test
  const files = readdirSync(join(CORE, 'test'))
    .filter((f) => f.endsWith('.test.ts'))
    .sort()
  assert.ok(files.length >= 8, `测试文件只有 ${files.length} 个，路径可能读错了`)
  const missing = files.filter((f) => !script.includes(`test/${f}`))
  assert.deepStrictEqual(missing, [], `这些测试文件没串进 npm test：${missing.join(', ')}`)
})

test('web 的测试也串进 npm test，且根脚本 core / web 都跑', () => {
  // web 侧只有纯函数测试（React 组件仍靠 CDP 实跑验），但「写了没接线」的坑与 core 一样
  const webDir = join(ROOT, 'apps/web')
  const webTest = join(webDir, 'test')
  assert.ok(existsSync(webTest), 'apps/web/test 目录不存在，web 测试可能被挪走了')
  const files = readdirSync(webTest).filter((f) => f.endsWith('.test.ts')).sort()
  assert.ok(files.length >= 1, 'apps/web/test 下没有测试文件')
  const webPkg = JSON.parse(read(join(webDir, 'package.json'))) as { scripts: { test?: string } }
  const webScript = webPkg.scripts.test ?? ''
  const wired = webScript.includes('test/*.test.ts') || files.every((f) => webScript.includes(f))
  assert.ok(wired, `web 的测试文件没串进 web 的 npm test 脚本：${webScript || '(无 test 脚本)'}`)
  const rootPkg = JSON.parse(read(join(ROOT, 'package.json'))) as { scripts: { test: string } }
  assert.match(rootPkg.scripts.test, /@rdesign\/core/, '根 npm test 没带上 core')
  assert.match(rootPkg.scripts.test, /@rdesign\/web/, '根 npm test 没带上 web')
})

test('docs/测试用例.md 与测试源码一致', () => {
  // 用例清单是生成物：改了 test(...) 却忘了跑 `npm run test:cases`，文档就成了一份
  // 「看着很全、实际缺几条」的清单——比没有文档更坏，因为它会被当成可信依据。
  const expected = renderTestCasesDoc(collectTestCases(ROOT))
  const actual = read(join(ROOT, 'docs/测试用例.md'))
  if (expected !== actual) {
    const expLines = expected.split('\n')
    const actLines = actual.split('\n')
    const at = expLines.findIndex((l, i) => l !== actLines[i])
    assert.fail(
      `docs/测试用例.md 落后于测试源码（首个差异在第 ${at + 1} 行附近：\n` +
        `  期望：${expLines[at] ?? '(文件已结束)'}\n` +
        `  实际：${actLines[at] ?? '(文件已结束)'}\n` +
        `重跑 npm run test:cases 即可）`,
    )
  }
})

section('文档引用的路径')

test('三份文档（README / 交接文档 / 设计文档）引用的仓库路径都真实存在', () => {
  const docs = ['README.md', 'RDesign-交接文档.md', 'docs/软件设计文档.md'].map((f) => ({ file: f, text: read(join(ROOT, f)) }))
  const missing: string[] = []
  for (const { file, text } of docs) {
    // 只认反引号里的具体路径，跳过目录通配与示例路径
    for (const line of text.split(/\r?\n/)) {
      // 「新建 xxx.ts」是待创建路径，「renderers/xxx.ts」是占位示例，都不是既有文件引用
      if (/新建|待建|示例路径/.test(line)) continue
      for (const m of line.matchAll(/`((?:packages|apps|docs)\/[A-Za-z0-9_./-]+)`/g)) {
        const p = m[1]
        if (p.includes('*') || p.endsWith('/') || /xxx/i.test(p)) continue
        if (!existsSync(join(ROOT, p))) missing.push(`${file}: ${p}`)
      }
    }
  }
  assert.deepStrictEqual(missing, [], `文档引用了不存在的路径：\n${missing.join('\n')}`)
})

section('项目级参数清单')

test('PROJECT_LEVEL_PARAMS 的字段名是真实意图路径', () => {
  const template = switchIntentTemplate()
  for (const p of PROJECT_LEVEL_PARAMS) {
    const leaf = p.field.split('.').pop()!
    assert.ok(template.includes(leaf), `参数 ${p.field} 的字段 ${leaf} 不在意图模板里，清单与实际模型不一致`)
    assert.ok(p.hint.length > 4, `参数 ${p.field} 缺中文说明`)
  }
})

section('CLI 命令')

test('README 里写到的 rdesign 子命令都存在于 CLI 用法中', () => {
  const readme = read(join(ROOT, 'README.md'))
  const cli = read(join(ROOT, 'packages/cli/src/cli.ts'))
  // CLI 用法里既有 `rdesign switch` 也有 `rdesign <cmd>` 的说明行，统一抽出子命令
  const usage = new Set([...cli.matchAll(/rdesign\s+([a-z][a-z-]*)/g)].map((m) => m[1]))
  // README 用 `npm run cli -- <cmd>` 的写法调用，两种写法都要认
  const mentioned = new Set([
    ...[...readme.matchAll(/rdesign\s+([a-z][a-z-]*)/g)].map((m) => m[1]),
    ...[...readme.matchAll(/npm run cli -- ([a-z][a-z-]*)/g)].map((m) => m[1]),
  ])
  const unknown = [...mentioned].filter((c) => !usage.has(c))
  assert.deepStrictEqual(unknown, [], `README 写了 CLI 里不存在的命令：${unknown.join(', ')}`)
  assert.ok(mentioned.size >= 3, 'README 里的命令少得可疑，可能正则没匹配到')
})

test('README 的示例校验命令可以在仓库根目录直接执行', () => {
  const readme = read(join(ROOT, 'README.md'))
  const command = readme.match(/^npm run cli -- validate examples\/sample\.yaml$/m)?.[0]
  assert.ok(command, 'README 缺少示例校验命令')
  const result = spawnSync(command, {
    cwd: ROOT,
    env: { ...process.env, INIT_CWD: ROOT },
    encoding: 'utf-8',
    shell: true,
    timeout: 30_000,
  })
  assert.strictEqual(
    result.status,
    0,
    `README 命令执行失败：${result.error?.message ?? ''}\n${result.stdout}${result.stderr}`,
  )
  assert.match(result.stdout, /校验通过：/)
})

summary()
