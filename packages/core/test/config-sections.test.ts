// 配置分段：页面按「配置平面 / 其他配置」导航的数据来源
//
// 这组测试只盯一件事：**切分不能改产物**。
// 段文本会被原样贴给用户看，少一行、多一行空行，都会让人以为「页面上的」就是「设备上的」。
// 所以最硬的一条断言是「各段拼回 == 原文」，其余断言都是分组与识别的兜底。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONFIG_HEAD_TITLE,
  CONFIG_MISSING_TITLE,
  DEVICE_MGMT_PLANES,
  buildConfigOutline,
  groupOfPlane,
  planOfSectionTitleLoose,
  splitConfigSections,
} from '../src/switch/config-sections'
import { CONFIG_PLANES } from '../src/switch/config-planes'
import { createDefaultIntent } from '../src/switch/presets'
import { generateSwitchDefaults } from '../src/switch/index'

const here = dirname(fileURLToPath(import.meta.url))
const golden = readFileSync(resolve(here, 'golden-switch/huawei.cfg'), 'utf8').replace(/\r\n/g, '\n')

/** 拼回检验：段间用 \n 连接，去掉尾部因过滤空段而丢的换行 */
function joinBack(text: string): string {
  return splitConfigSections(text)
    .map((s) => s.text)
    .join('\n')
}

section('切分不改产物')

test('整机默认配置：各段拼回与原文逐字一致', () => {
  assert.strictEqual(joinBack(golden), golden)
})

test('带待补充清单的配置：拼回同样逐字一致', () => {
  const intent = createDefaultIntent({ hostname: 'dc-ASW-1.1', vendor: 'huawei', role: 'ASW', structure: 'triple-fused' })
  const text = generateSwitchDefaults(intent)
  assert.ok(text.includes('待补充（必备）'), '夹具应含待补充清单，否则这条断言测不到文末切分')
  assert.strictEqual(joinBack(text), text)
})

test('段数与段头数对得上，没有段落被并进隔壁', () => {
  const heads = [...golden.matchAll(/^# ---- (.+) ----$/gm)].map((m) => m[1])
  const titles = splitConfigSections(golden).map((s) => s.title)
  for (const h of heads) assert.ok(titles.includes(h), `段头「${h}」没有独立成段`)
  assert.strictEqual(titles[0], '设备信息', '首个段头之前的内容应归「设备信息」')
})

test('段内行数不含空行，且段头三行算在段内', () => {
  const mgmt = splitConfigSections(golden).find((s) => s.title === '管理平面')
  assert.ok(mgmt, 'golden 里应有管理平面')
  assert.ok(mgmt.text.startsWith('#\n# ---- 管理平面 ----\n#'), '段头三行应完整落在段内')
  assert.strictEqual(mgmt.lines, mgmt.text.split('\n').filter((l) => l.trim() !== '').length)
})

section('分组：平面 vs 其他配置')

test('网络/转发相关段落归「配置平面」', () => {
  const secs = splitConfigSections(golden)
  const planeIds = secs.filter((s) => s.group === 'plane').map((s) => s.plane)
  // 这份 golden 只覆盖到路由平面；VLAN-IF 网关与未使用端口不一定出现，
  // 那两个标题的识别由下面「目录全覆盖」一条兜住
  for (const id of ['mgmt', 'vlan', 'l2guard', 'mlag', 'ports', 'routing'] as const) {
    assert.ok(planeIds.includes(id), `「${id}」应识别为配置平面`)
  }
})

test('平面目录里每个段标题都能被切分器认回自己（含厂商叫法）', () => {
  for (const meta of CONFIG_PLANES) {
    assert.strictEqual(planOfSectionTitleLoose(meta.title), meta.id, `「${meta.title}」认不回 ${meta.id}`)
    for (const t of Object.values(meta.vendorTitle ?? {})) {
      if (t) assert.strictEqual(planOfSectionTitleLoose(t), meta.id, `厂商标题「${t}」认不回 ${meta.id}`)
    }
  }
})

test('AAA / 系统服务 / SNMPv3 归「其他配置」', () => {
  assert.deepStrictEqual([...DEVICE_MGMT_PLANES].sort(), ['aaa', 'service', 'snmp'])
  for (const title of ['AAA 与 SSH', '系统服务']) {
    const s = splitConfigSections(golden).find((x) => x.title === title)
    assert.ok(s, `golden 里应出现「${title}」`)
    assert.strictEqual(s.group, 'other', `「${title}」是设备自身管理，应归其他配置`)
  }
})

test('设备目录里每个平面都被分到某一组，没有漏网的', () => {
  for (const meta of CONFIG_PLANES) {
    const g = groupOfPlane(meta.id)
    assert.ok(g === 'plane' || g === 'other', `${meta.id} 未分组`)
  }
  assert.strictEqual(groupOfPlane(undefined), 'other', '认不出的段应兜底到其他配置')
})

test('文件头与待补充清单都归「其他配置」', () => {
  const secs = splitConfigSections(golden)
  assert.strictEqual(secs[0].group, 'other')
  assert.strictEqual(secs[0].plane, undefined)
  const intent = createDefaultIntent({ hostname: 'dc-ASW-1.1', vendor: 'huawei', role: 'ASW', structure: 'triple-fused' })
  const tail = splitConfigSections(generateSwitchDefaults(intent)).pop()
  assert.strictEqual(tail?.title, '待补充清单')
  assert.strictEqual(tail?.group, 'other')
})

test('段头尾部无空格的写法也认（链路模板的「管理地址（…）----」）', () => {
  const text = ['# ---- 管理地址（网段/网关待补充，按实际管理网规划调整）----', '# interface MEth0/0/0'].join('\n')
  const secs = splitConfigSections(text)
  assert.strictEqual(secs.length, 1)
  assert.strictEqual(secs[0].plane, 'mgmt')
  assert.strictEqual(secs[0].group, 'plane')
})

section('导航目录：平面全集常显')

test('目录列出全部平面，不管这份配置里有没有生成', () => {
  // 全平面骨架下 golden 每段都有，置灰分支要另造一份裁剪过的配置才测得到
  const cut = generateSwitchDefaults(
    createDefaultIntent({
      hostname: 'dc-ASW-1.1',
      vendor: 'huawei',
      role: 'ASW',
      structure: 'triple-fused',
      planes: ['mgmt', 'vlan'],
    }),
  )
  const outline = buildConfigOutline(splitConfigSections(cut))
  const ids = outline.filter((e) => e.plane).map((e) => e.plane)
  // 裁剪后仍要列出全部平面：导航必须能回答「这份配置少了哪几段」
  for (const meta of CONFIG_PLANES) assert.ok(ids.includes(meta.id), `目录缺少 ${meta.id}`)
  const absent = outline.filter((e) => e.plane && !e.present)
  assert.ok(absent.length > 0, '裁剪后的配置应存在未生成的平面，否则测不到置灰分支')

  // 反过来：全平面骨架一项都不该置灰，否则“每段都有”这个承诺是假的
  const full = buildConfigOutline(splitConfigSections(golden))
  assert.strictEqual(
    full.filter((e) => e.plane && !e.present).length,
    0,
    '全平面骨架不应有置灰项',
  )
  for (const e of absent) {
    assert.strictEqual(e.index, -1, `${e.key} 未生成时不应有定位下标`)
    assert.strictEqual(e.lines, 0, `${e.key} 未生成时行数应为 0`)
  }
})

test('目录顺序：平面组按目录顺序，其他配置从文件头到待补充清单', () => {
  const secs = splitConfigSections(golden)
  const outline = buildConfigOutline(secs)
  const planeIds = outline.filter((e) => e.plane && e.group === 'plane').map((e) => e.plane)
  const expect = CONFIG_PLANES.filter((m) => groupOfPlane(m.id) === 'plane').map((m) => m.id)
  assert.deepStrictEqual(planeIds, expect, '配置平面组应按 CONFIG_PLANES 顺序排列')

  // 数组顺序允许文件头排在最前（它就是正文第一段），但组内次序必须是
  // 文件头 → 设备管理平面 → 认不出的段 → 待补充清单
  const others = outline.filter((e) => e.group === 'other')
  assert.strictEqual(others[0].label, CONFIG_HEAD_TITLE, '文件头应是其他配置的第一项')
  const mgmtIds = others.filter((e) => e.plane).map((e) => e.plane)
  const expectMgmt = CONFIG_PLANES.filter((m) => groupOfPlane(m.id) === 'other').map((m) => m.id)
  assert.deepStrictEqual(mgmtIds, expectMgmt, '设备管理平面应按 CONFIG_PLANES 顺序排列')
  // golden 没有待补充清单，这条只在它存在时成立（另一份夹具覆盖生成态）
  if (others.some((e) => e.key === 'missing')) {
    assert.strictEqual(others[others.length - 1].key, 'missing', '待补充清单应排在最后')
  }
})

test('目录下标能定位到对应段，跳过项与文末清单都在位', () => {
  const intent = createDefaultIntent({ hostname: 'dc-ASW-1.1', vendor: 'huawei', role: 'ASW', structure: 'triple-fused' })
  const secs = splitConfigSections(generateSwitchDefaults(intent))
  const outline = buildConfigOutline(secs)
  for (const e of outline) {
    if (!e.present) continue
    assert.ok(secs[e.index], `${e.key} 的下标越界`)
    if (e.plane) assert.strictEqual(secs[e.index].plane, e.plane, `${e.key} 指到了别的段`)
    else assert.strictEqual(secs[e.index].title, e.label, `${e.key} 指到了别的段`)
  }
  const missing = outline.find((e) => e.key === 'missing')
  assert.ok(missing?.present, '待补充清单应出现在目录里')
  assert.strictEqual(missing?.label, CONFIG_MISSING_TITLE)
})

test('认不出的段也进目录（不静默丢失）', () => {
  const text = ['# ---- 厂商私货 ----', 'do something', '# ---- 管理平面 ----', 'ip route-static 0.0.0.0'].join('\n')
  const outline = buildConfigOutline(splitConfigSections(text))
  const extra = outline.find((e) => e.label === '厂商私货')
  assert.ok(extra, '未识别的段应出现在目录')
  assert.strictEqual(extra?.group, 'other')
  assert.strictEqual(extra?.present, true)
})

section('标题识别兜底')

test('认不出的段标题不丢弃，归「其他配置」并保留全文', () => {
  const text = ['# ---- 厂商私货 ----', 'do something', '# ---- 管理平面 ----', 'ip route-static 0.0.0.0'].join('\n')
  const secs = splitConfigSections(text)
  assert.strictEqual(secs.length, 2)
  assert.strictEqual(secs[0].title, '厂商私货')
  assert.strictEqual(secs[0].group, 'other')
  assert.ok(secs[0].text.includes('do something'))
})

test('链路模板的旧标题按前缀认到平面', () => {
  assert.strictEqual(planOfSectionTitleLoose('VLAN'), 'vlan')
  assert.strictEqual(planOfSectionTitleLoose('端口'), 'ports')
  assert.strictEqual(planOfSectionTitleLoose('端口 1/0/1'), 'ports')
  assert.strictEqual(planOfSectionTitleLoose('管理地址（网段/网关待补充，按实际管理网规划调整）'), 'mgmt')
  assert.strictEqual(planOfSectionTitleLoose('收尾'), undefined)
})

test('空输入与无段头文本都不炸', () => {
  assert.deepStrictEqual(splitConfigSections(''), [])
  const plain = '# 生成失败：意图不合法'
  const secs = splitConfigSections(plain)
  assert.strictEqual(secs.length, 1)
  assert.strictEqual(secs[0].title, '设备信息')
  assert.strictEqual(secs[0].text, plain)
})

summary()
