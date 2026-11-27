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
  planeLabel,
  planeOfSectionTitle,
  sectionTitleOf,
} from '../src/switch/config-planes'
import { CONFIG_PLANE_IDS, type SwitchIntent } from '../src/switch/types'
import { collectMissing, createDefaultIntent, defaultVlansFor } from '../src/switch/presets'
import { collectSkeletonGaps } from '../src/switch/skeleton-gaps'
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

section('组合规则（默认全平面）')

test('默认全平面：11 个平面全部纳入，没有被裁掉的段', () => {
  // 骨架形态的判据：配置是交付底稿，缺参数的段写占位符等人填，
  // 而不是整段消失——消失时分不清“本机不需要”与“生成器没做”。
  const comp = composePlanes(minimal())
  assert.strictEqual(comp.mode, 'full')
  assert.deepStrictEqual(comp.included, [...CONFIG_PLANE_IDS], '默认应输出全部平面')
  assert.deepStrictEqual(comp.skipped, [], '默认形态不应有 skipped')
})

test('给了路由、M-LAG、网关数据也不改变平面集合（全平面恒真）', () => {
  const rich = composePlanes(minimal({ mlag: { enabled: true, peerLinkPorts: ['10GE1/0/1'] }, routing: { ospf: { enabled: true } } }))
  assert.deepStrictEqual(rich.included, [...CONFIG_PLANE_IDS])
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

test('显式裁剪的段落整段不出现，头部写明原因', () => {
  // 裁剪只在意图显式给了 planes 时发生：默认全平面，全平面下每段都在
  const defaultText = generateSwitchDefaults(minimal())
  const defaultTitles = sectionTitles(defaultText)
  for (const title of ['M-LAG', '路由平面', 'VLAN-IF 业务网关', '未使用端口（默认 shutdown）']) {
    assert.ok(defaultTitles.includes(title), `默认形态下缺「${title}」段：骨架没落地`)
  }

  const cut = generateSwitchDefaults(minimal({ planes: ['mgmt', 'vlan', 'l2guard'] }))
  const titles = sectionTitles(cut)
  assert.ok(!titles.includes('M-LAG'), '显式排除后不应出现 M-LAG 段')
  assert.ok(!titles.includes('路由平面'), '显式排除后不应出现路由段')
  assert.match(headerLine(cut, '不含'), /M-LAG/, '不含清单必须点名 M-LAG 及原因')
  assert.match(cut, /形态：按意图 planes 裁剪/, '裁剪形态要在文件头写明，不能与全平面骨架混同')
})

test('头部“覆盖”与实际段落一致：写了就一定有，没写就一定没有', () => {
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal({ vendor, model: 'CE6866' }))
    const scope = headerLine(text, '覆盖')
    assert.ok(scope, `${vendor} 缺“覆盖”行`)
    const titles = sectionTitles(text).map((t) => planeOfSectionTitle(t)!)
    for (const id of titles) {
      // 覆盖行用的是 planeLabel 的短名（“VLAN-IF 网关”），正文标题是 sectionTitleOf
      // 的长名（“VLAN-IF 业务网关”），两者本来就不同，比较必须按覆盖行的口径来
      const label = planeLabel(id, vendor)
      assert.ok(scope.includes(label), `${vendor} 正文有「${sectionTitleOf(id, vendor)}」但覆盖行没写「${label}」`)
    }
    // 反向：覆盖里写的每一段，正文都得真的存在
    const listed = scope.replace(/^# 覆盖：/, '').split(' / ')
    for (const item of listed) {
      const hit = titles.some((id) => planeLabel(id, vendor) === item)
      assert.ok(hit, `${vendor} 覆盖行写了「${item}」但正文没有该段`)
    }
  }
})

test('h3c / zte 的 SNMPv3 段只有说明、不含未经验证的命令', () => {
  // 骨架形态要求每个平面都出现，但这两家参考模板没有 SNMPv3 语法，
  // 不能为了“把段填满”就编一条没在设备上打过的命令
  for (const vendor of ['h3c', 'zte'] as const) {
    const text = generateSwitchDefaults(minimal({ vendor }))
    const start = text.indexOf('# ---- SNMPv3 ----')
    assert.ok(start >= 0, `${vendor} 缺 SNMPv3 段`)
    const nextSection = text.indexOf('# ---- ', start + 10)
    const body = text.slice(start, nextSection < 0 ? undefined : nextSection)
    const cmds = body.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'))
    assert.deepStrictEqual(cmds, [], `${vendor} 的 SNMPv3 段出现了未验证命令：${cmds.join(' / ')}`)
    assert.match(body, /模板未提供|未经验证/, `${vendor} 的 SNMPv3 段应说明为什么不生成命令`)
  }
})

test('裁剪不影响文件尾：待补充清单必须在（否则是“看起来完整”的假象）', () => {
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal({ vendor, model: 'CE6866' }))
    const missing = collectMissing(minimal({ vendor, model: 'CE6866' }))
    assert.ok(text.includes('待补充（必备）'), `${vendor} 文件尾的待补充清单被吞了`)
    const footer = text.slice(text.indexOf('待补充（必备）'))
    for (const item of missing) {
      assert.ok(footer.includes(item.field), `${vendor} 清单缺少 ${item.field}`)
    }
  }
})

test('未规划路由时 loopback 只算骨架可选，不进必备清单', () => {
  // 全平面下路由段总会输出，但“本机不跑路由”时 loopback 不是刷入前必须补的项；
  // 混进必备清单会把真正缺的管理地址淹掉
  const noRouting = minimal()
  assert.ok(
    !collectMissing(noRouting).some((m) => m.field === 'loopback.ip'),
    '没有规划路由却把 loopback 列进必备清单：清单与正文口径不一致',
  )
  assert.ok(
    collectSkeletonGaps(noRouting).some((m) => m.field === 'loopback.ip'),
    '骨架里有 loopback 占位，就必须在“骨架可选”里点名',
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
