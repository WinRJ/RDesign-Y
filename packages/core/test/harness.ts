// 极简测试脚手架（不引入测试框架，保持 core 依赖干净）
// 用法：import { test, testAsync, has, lacks, summary } from './harness'
// 约定：每个测试文件末尾调用 summary()，失败时以非零码退出

import assert from 'node:assert'

let passed = 0
let failed = 0
const failures: string[] = []
let currentSection = ''

/** 分节标题（只影响输出可读性） */
export function section(title: string): void {
  currentSection = title
  console.log(`\n[${title}]`)
}

export function test(name: string, fn: () => void): void {
  try {
    fn()
    passed++
    console.log(`  ok   ${name}`)
  } catch (err) {
    record(name, err)
  }
}

/** 异步用例（如 ExcelJS 产物） */
export async function testAsync(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
    passed++
    console.log(`  ok   ${name}`)
  } catch (err) {
    record(name, err)
  }
}

function record(name: string, err: unknown): void {
  failed++
  const msg = err instanceof Error ? err.message : String(err)
  const label = currentSection ? `${currentSection} / ${name}` : name
  failures.push(`${label}: ${msg}`)
  console.log(`  FAIL ${name}\n       ${msg.split('\n').join('\n       ')}`)
}

/** 断言文本包含片段 */
export function has(text: string, frag: string): void {
  assert.ok(text.includes(frag), `缺少片段: ${frag}`)
}

/** 断言文本不含片段 */
export function lacks(text: string, frag: string): void {
  assert.ok(!text.includes(frag), `不应出现: ${frag}`)
}

/** 打印汇总并按需退出 */
export function summary(): void {
  console.log(`\n结果：${passed} 通过，${failed} 失败`)
  if (failed > 0) {
    console.error('\n失败详情：\n' + failures.map((f) => ' - ' + f).join('\n'))
    process.exit(1)
  }
}
