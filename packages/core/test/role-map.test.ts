// 规划角色 → 配置角色映射 —— 插槽行为测试
// 运行：npx tsx test/role-map.test.ts
//
// 这个模块的价值全在“不该猜的时候坚决不猜”，所以测试重点不是能映射多少，
// 而是：没有表的角色必须报出来、ASW 缺 aswKind 必须报错、两条冲突必须报 ambiguous。

import assert from 'node:assert'
import { section, summary, test } from './harness'
import {
  BUILTIN_ROLE_MAP,
  mappingToIntentFields,
  parseRoleMapYaml,
  renderRoleMapReport,
  resolveConfigRole,
  roleMapTemplate,
} from '../src/switch/role-map'
import { vlansFor } from '../src/switch/best-practice'
import type { ConfigRoleMapping } from '../src/switch/role-map'

section('内置表')

test('内置表只收 1:1 同名的角色，且不含 ASW', () => {
  assert.ok(BUILTIN_ROLE_MAP.length > 0, '内置表不能为空')
  for (const m of BUILTIN_ROLE_MAP) {
    assert.strictEqual(m.deviceRole, m.role, `内置表不应改名：${m.deviceRole} → ${m.role}`)
    assert.strictEqual(m.plane, undefined, '内置表不推断平面')
    assert.notStrictEqual(m.role, 'ASW', 'ASW 的 VLAN 集合取决于 aswKind，不能进内置表')
  }
})

test('同名角色可直接解析', () => {
  const r = resolveConfigRole('ISW', 'triple-separated')
  assert.ok(r.ok, `ISW 应可解析，实际：${r.ok ? '' : r.message}`)
  if (r.ok) assert.strictEqual(r.from, 'builtin')
})

test('角色名大小写不敏感', () => {
  assert.ok(resolveConfigRole('isw', 'triple-fused').ok)
})

section('不猜')

test('ASW 不给 aswKind 就报 needs-asw-kind', () => {
  const table: ConfigRoleMapping[] = [{ deviceRole: 'VASW', role: 'ASW', plane: 'biz-inner' }]
  const r = resolveConfigRole('VASW', 'triple-separated', table)
  assert.ok(!r.ok, '缺 aswKind 不该通过')
  if (!r.ok) assert.strictEqual(r.reason, 'needs-asw-kind')
})

test('规划层角色没映射时报 unmapped，且说明不猜的原因', () => {
  const r = resolveConfigRole('StorSASW', 'triple-separated')
  assert.ok(!r.ok)
  if (!r.ok) {
    assert.strictEqual(r.reason, 'not-a-config-role')
    assert.ok(r.message.includes('映射表'), '提示里要说明需要一张映射表')
  }
})

test('目录里没有的角色报 unknown-role', () => {
  const r = resolveConfigRole('NOT-A-ROLE', 'triple-fused')
  assert.ok(!r.ok)
  if (!r.ok) assert.strictEqual(r.reason, 'unknown-role')
})

test('两条同时生效的映射报 ambiguous，不按顺序取第一条', () => {
  const table: ConfigRoleMapping[] = [
    { deviceRole: 'VASW', role: 'ASW', plane: 'biz-inner', aswKind: 'compute' },
    { deviceRole: 'VASW', role: 'ASW', plane: 'mgmt', aswKind: 'compute' },
  ]
  const r = resolveConfigRole('VASW', 'triple-separated', table)
  assert.ok(!r.ok)
  if (!r.ok) {
    assert.strictEqual(r.reason, 'ambiguous')
    assert.strictEqual(r.candidates?.length, 2)
  }
})

test('该结构里没有该角色槽位时不按 1:1 放行', () => {
  // OGSW 只在带外/分离结构里有槽位；融合结构不该凭名字直接生成
  const anywhere = (['triple-fused', 'dual-separated', 'triple-separated'] as const).find(
    (s) => !vlansFor(s, 'OGSW').length,
  )
  if (!anywhere) return // 三种结构都有槽位时本用例不适用
  const r = resolveConfigRole('OGSW', anywhere)
  assert.ok(!r.ok, `结构 ${anywhere} 下 OGSW 无槽位，不该放行`)
})

section('自定义表生效')

test('自定义表优先于内置表', () => {
  const table: ConfigRoleMapping[] = [
    { deviceRole: 'ISW', role: 'ISW', plane: 'biz-outer', collapsed: true, source: '测试' },
  ]
  const r = resolveConfigRole('ISW', 'triple-separated', table)
  assert.ok(r.ok)
  if (r.ok) {
    assert.strictEqual(r.from, 'custom')
    assert.strictEqual(r.mapping.collapsed, true)
  }
})

test('structure 限定的映射只在对应结构生效', () => {
  const table: ConfigRoleMapping[] = [
    { deviceRole: 'VASW', role: 'ASW', plane: 'biz-inner', aswKind: 'compute', structure: 'triple-separated' },
  ]
  assert.ok(resolveConfigRole('VASW', 'triple-separated', table).ok)
  const wrong = resolveConfigRole('VASW', 'triple-fused', table)
  assert.ok(!wrong.ok, '换结构后该条不生效')
})

test('mappingToIntentFields 只吐四个字段，不带设备自身信息', () => {
  const fields = mappingToIntentFields({
    deviceRole: 'VASW',
    role: 'ASW',
    plane: 'biz-inner',
    aswKind: 'compute',
    source: '测试',
  })
  assert.deepStrictEqual(Object.keys(fields).sort(), ['aswKind', 'plane', 'role'])
  assert.strictEqual(fields.role, 'ASW')
})

section('YAML 映射表')

test('模板能被自己解析（空表）', () => {
  const parsed = parseRoleMapYaml(roleMapTemplate())
  assert.deepStrictEqual(parsed.issues.filter((i) => i.level === 'error'), [])
  assert.deepStrictEqual(parsed.mappings, [])
})

test('正常表能解析', () => {
  const parsed = parseRoleMapYaml(`mappings:
  - deviceRole: VASW
    role: ASW
    plane: biz-inner
    aswKind: compute
    source: 测试
`)
  assert.deepStrictEqual(parsed.issues.filter((i) => i.level === 'error'), [])
  assert.strictEqual(parsed.mappings?.length, 1)
})

test('ASW 缺 aswKind 判 error', () => {
  const parsed = parseRoleMapYaml(`mappings:
  - deviceRole: VASW
    role: ASW
    plane: biz-inner
`)
  assert.ok(parsed.issues.some((i) => i.level === 'error' && i.message.includes('aswKind')))
  assert.strictEqual(parsed.mappings, undefined, '有 error 时不返回半张表')
})

test('非法枚举判 error', () => {
  for (const bad of [
    `mappings:\n  - deviceRole: X\n    role: FOO\n`,
    `mappings:\n  - deviceRole: X\n    role: ISW\n    plane: nowhere\n`,
    `mappings:\n  - deviceRole: X\n    role: ASW\n    plane: mgmt\n    aswKind: nope\n`,
  ]) {
    assert.ok(parseRoleMapYaml(bad).issues.some((i) => i.level === 'error'), `应判 error：${bad}`)
  }
})

test('同角色同结构重复判 error', () => {
  const parsed = parseRoleMapYaml(`mappings:
  - deviceRole: VASW
    role: ASW
    plane: biz-inner
    aswKind: compute
  - deviceRole: VASW
    role: ASW
    plane: mgmt
    aswKind: compute
`)
  assert.ok(parsed.issues.some((i) => i.level === 'error' && i.message.includes('重复')))
})

test('平面不在任何结构槽位里只告警，不拦', () => {
  const parsed = parseRoleMapYaml(`mappings:
  - deviceRole: VASW
    role: PSW
    plane: oob
`)
  assert.deepStrictEqual(parsed.issues.filter((i) => i.level === 'error'), [])
  assert.ok(parsed.issues.some((i) => i.level === 'warn'))
})

section('报告')

test('报告把可生成与不可生成分开列', () => {
  const md = renderRoleMapReport('triple-separated')
  assert.ok(md.includes('## 已能直接生成配置'))
  assert.ok(md.includes('## 还不能生成'))
  assert.ok(md.includes('VASW'), '规划层角色必须出现在待补栏里')
  assert.ok(md.includes('needs-asw-kind'), 'ASW 类角色要标出缺 aswKind')
})

summary()
