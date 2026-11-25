// 生成 docs/测试用例.md
//
// 用法：npm run test:cases
// 什么时候要跑：新增/改名/删除任何 test(...) 之后。忘了跑也不要紧——
// docs-consistency.test.ts 会比对文件内容与当前源码，不一致时 npm test 直接失败并提示跑这条命令。
//
// 生成物进 git：测试清单要在不开终端、不跑测试的情况下能读、能 diff，
// 「只有生成器、产物不进库」会让评审看不到清单变化。

import { writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectTestCases, renderTestCasesDoc } from '../packages/core/test/test-cases'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const files = collectTestCases(ROOT)
const target = join(ROOT, 'docs/测试用例.md')
const doc = renderTestCasesDoc(files)
writeFileSync(target, doc, 'utf-8')

const count = (prefix: string) => {
  const xs = files.filter((f) => f.file.startsWith(prefix))
  return `${xs.length} 个文件 / ${xs.reduce((n, f) => n + f.testCount, 0)} 条`
}
console.log(`已写入 docs/测试用例.md`)
console.log(`  core：${count('packages/core/')}`)
console.log(`  web ：${count('apps/web/')}`)
