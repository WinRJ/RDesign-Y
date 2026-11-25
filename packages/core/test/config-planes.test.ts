// 配置平面的装配层：目录一致性、组合规则、以及“说到的段落必须真的在文里”
//
// 这组测试盯的是三类静默出错：
//  1. **新增段落没登记**——生成器里新写一个 w.section('xxx')，但平面目录没这个标题，
//     装配层认不出，该段就永远无条件输出（角色裁剪对它失效），且没有任何报错。
//     所以有一条测试直接读五个生成器源码，抽出全部 section 标题逐个比对目录。
//  2. **头部说一套、正文另一套**——“覆盖”写了某段，正文里却没有；或反过来丢了段却不说明。
//     所以既有“声明裁剪后正文无该标题”的断言，也有“头部覆盖清单与实际段落一致”的断言。
//  3. **依赖断开**——只要端口平面（trunk 允许列表引用 VLAN），不要 VLAN 平面，
//     产出的配置在设备上直接报错。所以依赖必须被自动补回并留痕。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONFIG_PLANES,
  composePlanes,
  planeOfSectionTitle,
  sectionTitleOf,
} from '../src/switch/config-planes'
import { CONFIG_PLANE_IDS, type SwitchIntent } from '../src/switch/types'
import { collectMissing, createDefaultIntent, defaultVlansFor } from '../src/switch/presets'
import { generateSwitchDefaults, parseSwitchIntent } from '../src/switch/index'

const here = dirname(fileURLToPath(import.meta.url))
const GEN_DIR = resolve(here, '../src/switch/generators')
const VENDORS = ['huawei', 'h3c', 'ruijie', 'maipu', 'zte'] as const

/** 只给四要素的意图：不预设路由、M-LAG、网关 */
function minimal(over: Partial<SwitchIntent> = {}): SwitchIntent {
  return { ...createDefaultIntent({ hostname: 'dc-ASW-1.1', vendor: 'huawei', role: 'ASW', structure: 'triple-fused' }), ...over }
}

/** 取生成结果里实际出现的段落标题 */
function sectionTitles(text: string): string[] {
  return [...text.matchAll(/^# ---- (.+) ----$/gm)].map((m) => m[1])
}

/** 取文件头里某一行（覆盖 / 不含） */
function headerLine(text: string, key: '覆盖' | '不含'): string {
  return text.split('\n').find((l) => l.startsWith(`# ${key}：`)) ?? ''
}

section('平面目录')

test('目录顺序与 CONFIG_PLANE_IDS 完全一致', () => {
  assert.deepStrictEqual(
    CONFIG_PLANES.map((p) => p.id),
    CONFIG_PLANE_IDS,
    '目录与 id 清单顺序不一致：输出顺序会随入口不同而漂移',
  )
})

test('每个平面都能按厂商取到段标题，且标题可反查回平面', () => {
  for (const meta of CONFIG_PLANES) {
    for (const vendor of VENDORS) {
      const title = sectionTitleOf(meta.id, vendor)
      assert.strictEqual(planeOfSectionTitle(title), meta.id, `${vendor} 的「${title}」反查不到平面 ${meta.id}`)
    }
  }
})

test('同厂商内段标题不重复（重复会让裁剪作用到错误的段）', () => {
  for (const vendor of VENDORS) {
    const titles = CONFIG_PLANES.map((m) => sectionTitleOf(m.id, vendor))
    assert.strictEqual(new Set(titles).size, titles.length, `${vendor} 存在重复段标题：${titles.join(' / ')}`)
  }
})

test('生成器里出现的每个 section 标题都已登记到平面目录', () => {
  // 读源码而不是读输出：输出只能覆盖被生成到的那几种意图，源码是全集
  for (const vendor of VENDORS) {
    const src = readFileSync(resolve(GEN_DIR, `${vendor}.ts`), 'utf8')
    const titles = [...src.matchAll(/w\.section\('([^']+)'\)/g)].map((m) => m[1])
    assert.ok(titles.length > 0, `${vendor} 生成器里没找到 section 调用，抽取逻辑可能失效`)
    for (const title of titles) {
      assert.ok(
        planeOfSectionTitle(title) !== undefined,
        `${vendor} 的段落「${title}」未登记到 CONFIG_PLANES：新增段必须登记，否则角色裁剪对它失效`,
      )
    }
  }
})

section('组合规则（按已录数据推断）')

test('未成对、未规划路由、无网关 VLAN 时对应三段不输出', () => {
  const comp = composePlanes(minimal())
  assert.ok(!comp.included.includes('mlag'), 'M-LAG 未成对却被纳入')
  assert.ok(!comp.included.includes('routing'), '未规划路由却被纳入')
  assert.ok(!comp.included.includes('gateway'), '无网关 VLAN 却被纳入')
  // 被裁掉的段必须给出原因，否则读者只能猜
  for (const id of ['mlag', 'routing', 'gateway'] as const) {
    const skip = comp.skipped.find((s) => s.id === id)
    assert.ok(skip && skip.reason.length > 0, `${id} 被裁掉但没写原因`)
  }
})

test('启用路由后路由平面被纳入', () => {
  const comp = composePlanes(minimal({ routing: { ospf: { enabled: true } } }))
  assert.ok(comp.included.includes('routing'))
})

test('显式启用 M-LAG 后该平面被纳入，并因 V-STP 桥 MAC 依赖二层防护而保持二层防护', () => {
  const comp = composePlanes(minimal({ mlag: { enabled: true, peerLinkPorts: ['10GE1/0/1'] } }))
  assert.ok(comp.included.includes('mlag'))
  assert.ok(comp.included.includes('l2guard'), 'M-LAG 依赖二层防护（V-STP 桥 MAC 在该段）')
})

section('显式 planes（自由组合）')

test('只选端口平面时，VLAN 平面被自动补回并写明原因', () => {
  const comp = composePlanes(minimal({ planes: ['ports'] }))
  assert.ok(comp.included.includes('ports'))
  assert.ok(comp.included.includes('vlan'), 'trunk 允许列表引用 VLAN，VLAN 平面必须补回')
  assert.ok(
    comp.notes.some((n) => n.includes('VLAN')),
    '自动补回必须留痕，否则用户会以为自己的选择没生效',
  )
})

test('显式清单里写错的平面名被忽略并提示，不静默丢', () => {
  const comp = composePlanes(minimal({ planes: ['ports', 'not-a-plane' as never] }))
  assert.ok(comp.notes.some((n) => n.includes('not-a-plane')), '未知平面名必须进说明')
  assert.ok(!comp.included.includes('not-a-plane' as never))
})

test('显式排除的段进“不含”，与数据推断的排除区分开', () => {
  const comp = composePlanes(minimal({ planes: ['mgmt', 'vlan'] }))
  const snmp = comp.skipped.find((s) => s.id === 'snmp')
  assert.ok(snmp, '显式排除的段应出现在 skipped 里')
  assert.match(snmp!.reason, /显式排除/)
})

section('输出行为')

test('被裁掉的段落整段不出现，头部写明原因', () => {
  const text = generateSwitchDefaults(minimal())
  const titles = sectionTitles(text)
  assert.ok(!titles.includes('M-LAG'), '未成对的设备不应出现 M-LAG 段（连空壳都不要）')
  assert.ok(!titles.includes('路由平面'), '未规划路由不应出现路由段')
  assert.match(headerLine(text, '不含'), /M-LAG/, '不含清单必须点名 M-LAG 及原因')
})

test('头部“覆盖”与实际段落一致：写了就一定有，没写就一定没有', () => {
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal({ vendor, model: 'CE6866' }))
    const scope = headerLine(text, '覆盖')
    assert.ok(scope, `${vendor} 缺“覆盖”行`)
    const titles = sectionTitles(text).map((t) => planeOfSectionTitle(t)!)
    for (const id of titles) {
      const label = sectionTitleOf(id, vendor)
      // 覆盖行用的是短名，包含判断按“短名去掉括号补充说明”的形态做
      const short = label.replace(/（.*?）/g, '')
      assert.ok(scope.includes(short), `${vendor} 正文有「${label}」但覆盖行没写`)
    }
    // 反向：覆盖里写的每一段，正文都得真的存在
    const listed = scope.replace(/^# 覆盖：/, '').split(' / ')
    for (const item of listed) {
      const short = item.replace(/（.*?）/g, '')
      const hit = titles.some((id) => sectionTitleOf(id, vendor).replace(/（.*?）/g, '') === short)
      assert.ok(hit, `${vendor} 覆盖行写了「${item}」但正文没有该段`)
    }
  }
})

test('h3c / zte 不再输出 SNMPv3 空壳段落，且原因写在不含里', () => {
  for (const vendor of ['h3c', 'zte'] as const) {
    const text = generateSwitchDefaults(minimal({ vendor }))
    assert.ok(!sectionTitles(text).includes('SNMPv3'), `${vendor} 不应有 SNMPv3 空壳段落`)
    assert.match(headerLine(text, '不含'), /SNMPv3.*模板未提供/, `${vendor} 的不含行应说明 SNMPv3 缺失原因`)
  }
})

test('裁剪不影响文件尾：待补充清单必须在（否则是“看起来完整”的假象）', () => {
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal({ vendor, model: 'CE6866' }))
    const missing = collectMissing(minimal({ vendor, model: 'CE6866' }))
    assert.ok(text.includes('待补充清单'), `${vendor} 文件尾的待补充清单被吞了`)
    for (const item of missing) {
      assert.ok(text.slice(text.indexOf('待补充清单')).includes(item.field), `${vendor} 清单缺少 ${item.field}`)
    }
  }
})

test('路由平面被裁掉时不要求 loopback 地址（否则清单与正文矛盾）', () => {
  const noRouting = minimal()
  assert.ok(!composePlanes(noRouting).included.includes('routing'))
  assert.ok(
    !collectMissing(noRouting).some((m) => m.field === 'loopback.ip'),
    '没有路由平面却点名要 loopback：清单与正文自相矛盾',
  )
  const withRouting = minimal({ routing: { ospf: { enabled: true } } })
  assert.ok(
    collectMissing(withRouting).some((m) => m.field === 'loopback.ip'),
    '有路由平面时必须点名要 loopback 地址',
  )
})

section('角色复用（VLAN 并集）')

test('roles 取并集：ASW + ISW 同时得到两侧各自的 VLAN', () => {
  const aswOnly = defaultVlansFor(minimal()).map((v) => v.id)
  const both = defaultVlansFor(minimal({ roles: ['ISW'] })).map((v) => v.id)
  const iswOnly = defaultVlansFor(minimal({ role: 'ISW' })).map((v) => v.id)
  for (const id of aswOnly) assert.ok(both.includes(id), `并集丢了主角色 VLAN ${id}`)
  // ISW 侧独有的 VLAN 必须出现，否则“复用”等于没生效
  const iswExtra = iswOnly.filter((id) => !aswOnly.includes(id))
  assert.ok(iswExtra.length > 0, 'ASW 与 ISW 的 VLAN 集合完全相同，这组断言失去意义')
  for (const id of iswExtra) assert.ok(both.includes(id), `并集丢了复用角色 VLAN ${id}`)
  assert.strictEqual(new Set(both).size, both.length, '并集出现重复 VLAN')
})

test('额外角色按各自的默认平面查规则：ASW 复用 ISW 时能拿到业务外网 VLAN', () => {
  // 这条盯的是一个具体失效形态：VLAN 归属规则的键里含平面，ISW 的规则挂在 biz-outer 上。
  // 若额外角色沿用主角色的平面（ASW 的 mgmt），查 ISW 规则命中为空——并集“跑过了”，
  // 但一个 VLAN 都没并进来，测试若只断言“不报错”就会全绿。
  const ids = defaultVlansFor(minimal({ roles: ['ISW'] })).map((v) => v.id)
  for (const id of [99, 100, 905, 909]) {
    assert.ok(ids.includes(id), `并集缺 ISW 侧 VLAN ${id}：额外角色没有用自己的默认平面去查规则`)
  }
})

section('意图文件校验')

test('planes 写错名字报 error 而不是静默忽略', () => {
  const r = parseSwitchIntent('hostname: dc-ASW-1.1\nvendor: huawei\nrole: ASW\nstructure: triple-fused\nplanes: [mgmt, nope]\n')
  assert.ok(r.issues.some((i) => i.level === 'error' && i.message.includes('nope')), '未知平面名必须报错')
})

test('roles 与 role 重复报 error（重复写等于没写，会掩盖漏项）', () => {
  const r = parseSwitchIntent(
    'hostname: dc-ASW-1.1\nvendor: huawei\nrole: ASW\nstructure: triple-fused\nroles: [ASW]\n',
  )
  assert.ok(r.issues.some((i) => i.level === 'error' && i.message.includes('重复')), 'roles 与 role 重复必须报错')
})

test('合法 roles / planes 能读回并生效', () => {
  const r = parseSwitchIntent(
    'hostname: dc-ASW-1.1\nvendor: huawei\nrole: ASW\nstructure: triple-fused\nroles: [ISW]\nplanes: [mgmt, vlan]\n',
  )
  assert.deepStrictEqual(r.issues.filter((i) => i.level === 'error'), [])
  assert.deepStrictEqual(r.intent?.roles, ['ISW'])
  assert.deepStrictEqual(r.intent?.planes, ['mgmt', 'vlan'])
})

summary()
