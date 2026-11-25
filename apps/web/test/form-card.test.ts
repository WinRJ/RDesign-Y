// 表单容器视觉语言的制度性兜底。
//
// 背景：分区 / 资源卡 / 卡内子区块原先都用同一个 1px #D6E4FF 实线框，右栏也是白底，
// 卡片与输入框同色同粗细——资源一多就是几十个同色框叠在一起，分不出层级。
// 现在收敛成三个类（.form-section / .form-card / .form-sub）加五个类型修饰类，
// 色条按资源类型着色，实现在 src/index.css。
//
// 这个测试挡两类不会报错的漂移：
//  1. JSX 写了 `form-card--foo` 但 CSS 没定义 → 卡片照常渲染，只是没色条，
//     看起来就是「忘了加」，没有报错也没有红线，靠人眼 review 一定会漏；
//  2. CSS 定义了修饰类但没人用 → 死代码，下次有人照它加新卡片，色条语义就乱了。
//
// 另外钉住「同一元素不能既是一级/二级/三级」：`form-card form-sub` 这种组合会让
// 缩进与卡片框互相抵消，视觉上比不加还乱。

import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const WEB_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const CSS = readFileSync(join(WEB_ROOT, 'src/index.css'), 'utf8')

/** 递归收集 src 下的 ts/tsx 源码 */
function sources(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) sources(path, acc)
    else if (/\.tsx?$/.test(entry.name)) acc.push(path)
  }
  return acc
}

const FILES = sources(join(WEB_ROOT, 'src'))

function matches(pattern: RegExp): Set<string> {
  const found = new Set<string>()
  for (const file of FILES) {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(pattern)) found.add(m[1])
  }
  return found
}

const definedKinds = new Set([...CSS.matchAll(/\.form-card--([a-z-]+)\s*\{/g)].map((m) => m[1]))
const usedKinds = matches(/form-card--([a-z-]+)/g)

test('每个用到的 form-card 修饰类都在 index.css 里有定义', () => {
  const missing = [...usedKinds].filter((k) => !definedKinds.has(k))
  assert.deepEqual(
    missing,
    [],
    `这些修饰类在 JSX 里用了但 CSS 没定义（卡片会没有左色条）：${missing.join(', ')}`,
  )
})

test('每个定义了的修饰类都有使用，不留死代码', () => {
  const unused = [...definedKinds].filter((k) => !usedKinds.has(k))
  assert.deepEqual(unused, [], `这些修饰类只在 CSS 里存在、没有卡片在用：${unused.join(', ')}`)
})

test('三个层级类都存在，且卡片左色条是 2px 起（1px 在浅底上分辨不出颜色）', () => {
  for (const cls of ['.form-section', '.form-card', '.form-sub']) {
    assert.ok(CSS.includes(cls), `index.css 缺少层级类 ${cls}`)
  }
  const card = CSS.slice(CSS.indexOf('.form-card {'), CSS.indexOf('.form-card--struct'))
  assert.match(card, /border-left:\s*2px solid transparent/, 'form-card 需要用 2px 的左色条占位')
})

test('同一处不能既是卡片又是子区块', () => {
  const mixed: string[] = []
  for (const file of FILES) {
    const text = readFileSync(file, 'utf8')
    // 只扫 className 字符串里同时出现 form-card 与 form-sub 的组合
    for (const m of text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
      const cls = (m[1] ?? m[2] ?? '').replace(/\$\{[^}]*\}/g, ' ')
      if (/\bform-card\b/.test(cls) && /\bform-sub\b/.test(cls)) mixed.push(`${file}: ${cls.trim()}`)
    }
  }
  assert.deepEqual(mixed, [], `form-card 与 form-sub 互斥，不能同时加在一个容器上：\n${mixed.join('\n')}`)
})

test('页面里不再出现「同色实线小卡片」的旧写法', () => {
  // border-border + rounded + border 是最早那一版卡片的写法，视觉上与右栏底色无差。
  // 两类例外是刻意留的：
  //  · overflow-x-auto：表格容器（连线表视图），表头与斑马纹已经承担了分组，不需要类型色条；
  //  · absolute：画布上的浮层（拓扑里选中链路的编辑框），它是覆盖层，不是流水线上的同级资源。
  // 这两类都以 <div> 为单位且只有一处，不为它们引入新的层级类。
  const legacy: string[] = []
  for (const file of FILES) {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/className="([^"]*\bborder-border\b[^"]*)"/g)) {
      const cls = m[1]
      const isCard = /\brounded(-md)?\b/.test(cls) && /\bborder\b/.test(cls)
      const isException = /\bbg-panel\b/.test(cls) || /\boverflow-x-auto\b/.test(cls) || /\babsolute\b/.test(cls)
      if (isCard && !isException) legacy.push(`${file}: ${cls}`)
    }
  }
  assert.deepEqual(legacy, [], `请改用 form-card / form-sub，不要再手拼边框卡片：\n${legacy.join('\n')}`)
})
