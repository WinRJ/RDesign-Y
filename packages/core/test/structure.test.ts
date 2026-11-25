// 结构 / 平面 / ASW 用途的校验回归
//
// 这三项是 VLAN 集合的判据：填错值必须拦（配出来的 VLAN 会错），
// 填在错误的设备类型上只提示（服务器填 plane 是无效输入，不是致命错），
// 没填不算错（规划还没走到那一步），但要提醒派生时的后果。
//
// 同时钉住一件事：这三项从 switch 域上提到中立模块后，既有引用仍然通
// （`switch/types.ts` re-export），否则生成器会静默换一份枚举。

import assert from 'node:assert'
import { test, section, summary } from './harness'
import { sampleProject, type Project } from '../src/model'
import { validateProject, parseProject, projectToYaml } from '../src/yaml'
import { STRUCTURE_LABEL, NETWORK_STRUCTURES, ASW_KINDS, isAswKind, isNetworkStructure } from '../src/structure'
import { STRUCTURE_LABEL as FROM_SWITCH } from '../src/switch/types'

const all = (p: Project) => validateProject(p)
const errs = (p: Project) => all(p).filter((i) => i.level === 'error').map((i) => i.message)
const warns = (p: Project) => all(p).filter((i) => i.level === 'warn').map((i) => i.message)
const hasErr = (p: Project, frag: string) =>
  assert.ok(errs(p).some((m) => m.includes(frag)), `应报含「${frag}」的 error，实际：${errs(p).join(' | ') || '（无）'}`)
const hasWarn = (p: Project, frag: string) =>
  assert.ok(warns(p).some((m) => m.includes(frag)), `应报含「${frag}」的 warn，实际：${warns(p).join(' | ') || '（无）'}`)

/** 只改第一个字段，避免每条断言都写一遍完整项目 */
const withSwitch = (patch: (p: Project) => void): Project => {
  const p = sampleProject()
  patch(p)
  return p
}

section('词汇与 re-export')

test('结构与用途的枚举经 switch/types 与中立模块是同一份', () => {
  assert.strictEqual(FROM_SWITCH['triple-fused'], STRUCTURE_LABEL['triple-fused'])
  assert.strictEqual(NETWORK_STRUCTURES.length, 3)
  assert.deepStrictEqual(ASW_KINDS, ['compute', 'stor-mgmt', 'stor-service'])
  assert.strictEqual(isNetworkStructure('triple-separated'), true)
  assert.strictEqual(isNetworkStructure('dual'), false)
  assert.strictEqual(isAswKind('stor-service'), true)
  assert.strictEqual(isAswKind('storage'), false)
})

section('项目级：网络结构')

test('structure 取值非法判 error', () => {
  const p = withSwitch((x) => { (x as unknown as { structure: string }).structure = 'triple' })
  hasErr(p, '网络结构非法')
})

test('有交换机却没填 structure 只 warn，不阻断', () => {
  const p = withSwitch((x) => { delete x.structure })
  hasWarn(p, '未填网络结构')
  assert.deepStrictEqual(errs(p), [], '未填结构不该阻断：规划可能还没走到这一步')
})

test('没有交换机时不因缺 structure 报警', () => {
  const p = withSwitch((x) => {
    delete x.structure
    x.devices = x.devices.filter((d) => d.type !== 'switch')
    x.links = []
  })
  assert.ok(!warns(p).some((m) => m.includes('未填网络结构')), '纯服务器项目不该要求网络结构')
})

section('设备级：平面与 ASW 用途')

test('plane 取值非法判 error', () => {
  const p = withSwitch((x) => {
    const asw = x.devices.find((d) => d.role === 'ASW')!
    ;(asw as unknown as { plane: string }).plane = 'business'
  })
  hasErr(p, 'plane 非法')
})

test('服务器填 plane 只 warn，并指向 ips', () => {
  const p = withSwitch((x) => {
    const srv = x.devices.find((d) => d.type === 'server')!
    srv.plane = 'storage'
  })
  hasWarn(p, '不是交换机，plane 对它没有意义')
  assert.ok(warns(p).some((m) => m.includes('ips')), '提示要指出去哪里填才对')
})

test('aswKind 填在非 ASW 角色上 warn', () => {
  const p = withSwitch((x) => {
    const psw = x.devices.find((d) => d.role === 'PSW')!
    psw.aswKind = 'compute'
  })
  hasWarn(p, 'aswKind 只对接入交换机')
})

test('aswKind 取值非法判 error', () => {
  const p = withSwitch((x) => {
    const asw = x.devices.find((d) => d.role === 'ASW')!
    ;(asw as unknown as { aswKind: string }).aswKind = 'gpu'
  })
  hasErr(p, 'aswKind 非法')
})

section('示例与序列化')

test('示例项目自带结构与接入层平面，且零 error', () => {
  const p = sampleProject()
  assert.strictEqual(p.structure, 'triple-fused')
  const asw = p.devices.filter((d) => d.role === 'ASW')
  assert.strictEqual(asw.length, 2)
  for (const d of asw) {
    // 三网融合下 ASW 只有 mgmt 一个槽位（STRUCTURE_SLOTS）。早期示例写 biz-inner，
    // 与 structure: triple-fused 自相矛盾——deriveIntents 会直接判为无效组合并跳过。
    assert.strictEqual(d.plane, 'mgmt')
    assert.strictEqual(d.aswKind, 'compute')
  }
  assert.deepStrictEqual(errs(p), [])
})

test('三项字段经 YAML 往返不丢', () => {
  const p = sampleProject()
  // 先序列化再解析：新增字段必须是「模型里写了、YAML 里也在」，不能只在表单里有效
  const { project: back, issues } = parseProject(projectToYaml(p))
  assert.deepStrictEqual(issues.filter((i) => i.level === 'error'), [])
  assert.strictEqual(back?.structure, 'triple-fused')
  assert.strictEqual(back?.devices.find((d) => d.role === 'ASW')?.plane, 'mgmt')
  assert.strictEqual(back?.devices.find((d) => d.role === 'ASW')?.aswKind, 'compute')
})

summary()
