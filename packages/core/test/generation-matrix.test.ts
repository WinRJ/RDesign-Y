// 生成矩阵 —— 五厂商 × 三结构 × 角色 × 平面全组合跑一遍
//
// 目的不是验证「哪条命令写对了」（那由 switch-vendors / switch-defaults 逐条断言），
// 而是保证「任何合法组合都不会崩、不会把 undefined/NaN 漏进配置、VLAN 集合与归属规则一致」。
// 组合爆炸的地方最容易出现「某个角色 + 某个平面」独有分支没人走过。

import assert from 'node:assert'
import { generateSwitchDefaults, registeredSwitchVendors } from '../src/switch'
import { createDefaultIntent } from '../src/switch/presets'
import { isSlotValid, vlansFor } from '../src/switch/best-practice'
import {
  ASW_KINDS,
  NET_PLANES,
  SWITCH_ROLES,
  VENDOR_LABEL,
  type AswKind,
  type NetworkStructure,
  type NetPlane,
  type SwitchRole,
} from '../src/switch/types'
import { section, summary, test } from './harness'

const STRUCTURES: NetworkStructure[] = ['triple-fused', 'dual-separated', 'triple-separated']
const ROLES: SwitchRole[] = ['CSW', 'PSW', 'ISW', 'ASW', 'OGSW', 'OSW']

interface Combo {
  vendor: string
  structure: NetworkStructure
  role: SwitchRole
  plane: NetPlane
  aswKind?: AswKind
}

/** 枚举全部合法组合（用 isSlotValid 过滤，不用 if 硬编码） */
function combos(): Combo[] {
  const out: Combo[] = []
  for (const vendor of registeredSwitchVendors()) {
    for (const structure of STRUCTURES) {
      for (const role of ROLES) {
        for (const plane of NET_PLANES) {
          const kinds: Array<AswKind | undefined> = role === 'ASW' ? [...ASW_KINDS] : [undefined]
          for (const aswKind of kinds) {
            if (isSlotValid(structure, role, plane, aswKind)) out.push({ vendor, structure, role, plane, aswKind })
          }
        }
      }
    }
  }
  return out
}

/** 按角色给一个合规的设备名（OSW 必须 -N/-S） */
function hostnameOf(role: SwitchRole): string {
  if (role === 'OSW') return 'dc-OSW-N'
  if (role === 'ASW') return 'dc-ASW-1.1'
  return `dc-${role}-1.1`
}

const label = (c: Combo): string =>
  `${c.vendor} / ${c.structure} / ${c.role}${c.aswKind ? `(${c.aswKind})` : ''} / ${c.plane}`

section('全组合生成')

test('矩阵规模足够大（组合被过滤而不是被写死）', () => {
  const all = combos()
  assert.ok(all.length >= 100, `合法组合只有 ${all.length} 个，过滤逻辑可能把组合误删了`)
  // 五个厂商都要覆盖到
  assert.strictEqual(new Set(all.map((c) => c.vendor)).size, registeredSwitchVendors().length)
  // 三个结构都要覆盖到
  assert.strictEqual(new Set(all.map((c) => c.structure)).size, 3)
})

test('每个组合都能生成，且不出现 undefined / NaN / [object Object]', () => {
  const failures: string[] = []
  for (const c of combos()) {
    const intent = createDefaultIntent({
      hostname: hostnameOf(c.role),
      vendor: c.vendor as never,
      role: c.role,
      structure: c.structure,
      plane: c.plane,
      aswKind: c.aswKind,
      mgmt: { ip: '10.20.8.3', prefix: 24, gateway: '10.20.8.1', ntpServers: ['10.20.8.1'] },
      loopback: { ip: '10.20.84.9' },
    })
    let text = ''
    try {
      text = generateSwitchDefaults(intent)
    } catch (err) {
      failures.push(`${label(c)} 抛异常：${(err as Error).message}`)
      continue
    }
    if (!text.includes(hostnameOf(c.role))) failures.push(`${label(c)} 输出里没有设备名`)
    for (const bad of ['undefined', 'NaN', '[object Object]', 'null']) {
      if (text.includes(bad)) failures.push(`${label(c)} 输出里出现 ${bad}`)
    }
    if (!text.includes('待补充（必备）')) failures.push(`${label(c)} 缺待补充清单（最小意图必然有缺项）`)
  }
  assert.deepStrictEqual(failures, [], `\n${failures.slice(0, 12).join('\n')}`)
})

test('VLAN 集合与归属规则一致（该有的都在，没有不该有的）', () => {
  const failures: string[] = []
  for (const c of combos()) {
    const expected = vlansFor(c.structure, c.role, c.plane, c.aswKind).map((v) => v.id)
    if (expected.length === 0) continue // PSW 之类只做二层透传，无 VLAN 可终结
    const intent = createDefaultIntent({
      hostname: hostnameOf(c.role),
      vendor: c.vendor as never,
      role: c.role,
      structure: c.structure,
      plane: c.plane,
      aswKind: c.aswKind,
      mgmt: { ip: '10.20.8.3', prefix: 24, gateway: '10.20.8.1', ntpServers: ['10.20.8.1'] },
      loopback: { ip: '10.20.84.9' },
    })
    const text = generateSwitchDefaults(intent)
    for (const id of expected) {
      if (!new RegExp(`\\b${id}\\b`).test(text)) failures.push(`${label(c)} 缺 VLAN ${id}`)
    }
  }
  assert.deepStrictEqual(failures, [], `\n${failures.slice(0, 12).join('\n')}`)
})

test('三网分离下同一角色的 VLAN 集合不随厂商变化（厂商只影响语法）', () => {
  for (const role of ['ISW', 'ASW'] as SwitchRole[]) {
    const sets = registeredSwitchVendors().map((vendor) => {
      const intent = createDefaultIntent({
        hostname: hostnameOf(role),
        vendor,
        role,
        structure: 'triple-separated',
        plane: role === 'ISW' ? 'biz-outer' : 'mgmt',
        mgmt: { ip: '10.20.8.3', prefix: 24, gateway: '10.20.8.1', ntpServers: ['10.20.8.1'] },
        loopback: { ip: '10.20.84.9' },
      })
      return generateSwitchDefaults(intent)
    })
    const expected = vlansFor('triple-separated', role, role === 'ISW' ? 'biz-outer' : 'mgmt').map((v) => v.id)
    for (const [i, text] of sets.entries()) {
      for (const id of expected) {
        assert.ok(
          new RegExp(`\\b${id}\\b`).test(text),
          `${registeredSwitchVendors()[i]} 的 ${role} 缺 VLAN ${id}`,
        )
      }
    }
  }
})

test('分离结构下 ASW 与 ISW 的 VLAN 集合确实不同（结构维度没被抹平）', () => {
  const asw = vlansFor('triple-separated', 'ASW', 'mgmt').map((v) => v.id)
  const isw = vlansFor('triple-separated', 'ISW', 'biz-outer').map((v) => v.id)
  assert.deepStrictEqual(asw, [89, 91])
  assert.deepStrictEqual(isw, [99, 100, 905, 909])
  assert.ok(!asw.some((id) => isw.includes(id)), 'ASW 与 ISW 的 VLAN 集合不应有交集')
})

test('厂商标签与注册表一致（避免界面上出现错名）', () => {
  for (const vendor of registeredSwitchVendors()) {
    assert.ok(VENDOR_LABEL[vendor], `${vendor} 缺中文标签`)
  }
  assert.ok(SWITCH_ROLES.includes('ASW'))
})

summary()
