// 解析器健壮性测试（fuzz）——畸形输入只许出 issue，不许抛异常
//
// 为什么单独一组：解析器的调用方是 CLI 与网页表单，两处都拿不到栈信息，
// 一个抛出的 TypeError 会变成「页面空白」或「命令无输出」，比报错更难排查。

import assert from 'node:assert'
import { parseSwitchIntent, switchIntentTemplate } from '../src/switch/intent-yaml'
import { section, summary, test } from './harness'

/** 一份合法的意图，作为「只改一处」的基准 */
const GOOD = `hostname: dc-ASW-1.1
vendor: huawei
role: ASW
structure: triple-separated
plane: biz-inner
mgmt:
  ip: 10.20.8.3
  prefix: 24
`

/** 畸形输入集合；每条都要求「不抛 + 返回结构完整」 */
const BROKEN: Array<[string, string]> = [
  ['空字符串', ''],
  ['只有空白', '   \n\t\n  '],
  ['YAML 语法残缺', 'hostname: [unclosed\nvendor: {'],
  ['顶层不是对象', '- 1\n- 2\n'],
  ['顶层是标量', 'just-a-string'],
  ['字段类型全错', 'hostname: 123\nvendor: [huawei]\nrole: 42\nstructure: true'],
  ['中文值', 'hostname: 核心交换机\nvendor: 华为\nrole: 汇聚\nstructure: 三网分离'],
  ['未知厂商', GOOD.replace('huawei', 'nokia')],
  ['未知角色', GOOD.replace('role: ASW', 'role: SUPER-ASW')],
  ['未知结构', GOOD.replace('triple-separated', 'quad')],
  ['重复键', 'hostname: a\nhostname: b\nvendor: huawei\nrole: ASW\nstructure: triple-fused'],
  ['超长字符串', `hostname: ${'x'.repeat(20000)}\nvendor: huawei\nrole: ASW\nstructure: triple-fused`],
  ['原型污染尝试', '__proto__:\n  polluted: true\nhostname: a\nvendor: huawei\nrole: ASW\nstructure: triple-fused'],
  ['锚点与别名', 'hostname: &h dc-PSW-1.1\nvendor: huawei\nrole: PSW\nstructure: triple-fused\nmgmt: *h'],
  ['vlans 是字符串数组', `${GOOD}vlans:\n  - "92"\n  - {}`],
  ['vlans 的 id 越界', `${GOOD}vlans:\n  - { id: 99999, name: X }\n  - { id: -1 }`],
  ['mlag 是字符串', `${GOOD}mlag: yes\n`],
  ['ports 结构不对', `${GOOD}ports:\n  bundles: 单台\n`],
  ['routing 里 enabled 是字符串', `${GOOD}routing:\n  ospf:\n    enabled: "true"\n`],
  ['控制字符', `hostname: a\u0000b\nvendor: huawei\nrole: ASW\nstructure: triple-fused`],
  ['深层嵌套', `${GOOD}${'x:\n  '.repeat(200)}y: 1`],
]

section('畸形输入')

test('任何畸形输入都不抛异常，且返回 { intent?, issues[] }', () => {
  for (const [name, text] of BROKEN) {
    let result: ReturnType<typeof parseSwitchIntent>
    try {
      result = parseSwitchIntent(text)
    } catch (err) {
      throw new Error(`输入「${name}」导致抛异常：${(err as Error).message}`)
    }
    assert.ok(Array.isArray(result.issues), `输入「${name}」没有返回 issues 数组`)
    if (result.intent !== undefined) {
      assert.strictEqual(typeof result.intent.hostname, 'string', `输入「${name}」的 hostname 不是字符串`)
      assert.ok(Array.isArray(result.intent.vlans ?? []), `输入「${name}」的 vlans 不是数组`)
    }
  }
})

test('明显不合法的输入必须给 issue，不能静默返回空结果', () => {
  const cases: Array<[string, string]> = [
    ['YAML 语法残缺', 'hostname: [unclosed'],
    ['顶层不是对象', '- 1\n- 2\n'],
    ['未知厂商', GOOD.replace('huawei', 'nokia')],
    ['未知结构', GOOD.replace('triple-separated', 'quad')],
    ['vlans 的 id 越界', `${GOOD}vlans:\n  - { id: 99999, name: X }`],
    ['routing 启用但缺关键参数', `${GOOD}routing:\n  ospf:\n    enabled: true\n`],
  ]
  for (const [name, text] of cases) {
    const { issues } = parseSwitchIntent(text)
    assert.ok(issues.length > 0, `输入「${name}」没有产生任何 issue`)
    assert.ok(
      issues.some((i) => i.level === 'error'),
      `输入「${name}」只有警告没有错误：${issues.map((i) => i.level).join(',')}`,
    )
  }
})

test('原型污染不会挂到全局对象上', () => {
  parseSwitchIntent(BROKEN.find(([n]) => n === '原型污染尝试')![1])
  assert.strictEqual(({} as Record<string, unknown>).polluted, undefined)
})

section('正常路径')

test('模板本身能通过解析且无 error', () => {
  const { intent, issues } = parseSwitchIntent(switchIntentTemplate())
  assert.ok(intent, '模板解析不出意图')
  assert.deepStrictEqual(
    issues.filter((i) => i.level === 'error'),
    [],
    `模板自身有错误：${issues.filter((i) => i.level === 'error').map((i) => i.message).join('; ')}`,
  )
})

test('缺必填字段时报错而不是抛异常', () => {
  const { intent, issues } = parseSwitchIntent('vendor: huawei\n')
  assert.strictEqual(intent, undefined)
  assert.ok(issues.some((i) => i.level === 'error'))
})

summary()
