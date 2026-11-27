// 配置骨架 —— “每个平面都落地、缺值都是可检索的占位符”
//
// 为什么单列一组：骨架形态的核心承诺有两条，任一条破了产物都不能当底稿用。
//  1. **11 个平面一个都不能少**——少一段时现场分不清“本机不需要”与“生成器没做”，
//     只能回去改意图再生成一遍；
//  2. **缺值必须是 `{字段名}` 且能在文件尾清单里找到同名项**——占位符写得再漂亮，
//     清单里没有对应说明，现场就不知道这一处该填 IP 还是填口令。
// 这两条都是“看得见但没人会逐台检查”的形态，只能靠测试兜住。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import { CONFIG_PLANES, composePlanes, planeOfSectionTitle, sectionTitleOf } from '../src/switch/config-planes'
import { collectMissing, createDefaultIntent } from '../src/switch/presets'
import { collectSkeletonGaps } from '../src/switch/skeleton-gaps'
import { generateSwitchDefaults, registeredSwitchVendors } from '../src/switch'
import type { SwitchIntent, VendorId } from '../src/switch/types'

const VENDORS = registeredSwitchVendors()

/** 只给四要素的最小意图：所有可选参数都缺，正好用来看骨架 */
function minimal(vendor: VendorId, over: Partial<SwitchIntent> = {}): SwitchIntent {
  return {
    ...createDefaultIntent({ hostname: 'dc-ASW-1.1', vendor, role: 'ASW', structure: 'triple-fused' }),
    ...over,
  }
}

/** 正文里实际出现的段落标题（按出现顺序） */
function sectionTitles(text: string): string[] {
  return [...text.matchAll(/^# ---- (.+) ----$/gm)].map((m) => m[1])
}

/** 命令行的占位符名（不含注释；注释里的示例不算生成出来） */
function placeholdersInCommands(text: string): string[] {
  const names: string[] = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    for (const m of t.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)) names.push(m[1])
  }
  return [...new Set(names)]
}

section('骨架落地')

test('最小意图下 11 个平面全部出现（一个都不能少）', () => {
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal(vendor))
    const titles = sectionTitles(text).map((t) => planeOfSectionTitle(t))
    for (const meta of CONFIG_PLANES) {
      assert.ok(
        titles.includes(meta.id),
        `${vendor} 缺「${sectionTitleOf(meta.id, vendor)}」段：骨架形态下每段都要落地，用不到的由读者删`,
      )
    }
  }
})

test('段落顺序与平面目录一致', () => {
  // 顺序不一致会让「按目录跳转」和读者的预期错位：目录写 M-LAG 在端口之前，正文却在之后
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal(vendor))
    const ids = sectionTitles(text).map((t) => planeOfSectionTitle(t)!)
    const expected = CONFIG_PLANES.map((p) => p.id).filter((id) => ids.includes(id))
    assert.deepStrictEqual(ids, expected, `${vendor} 的段落顺序与 CONFIG_PLANES 不一致`)
  }
})

test('每个平面段落都不为空（只有标题没有内容等于没做）', () => {
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal(vendor))
    const lines = text.split('\n')
    const starts = lines
      .map((l, i) => (/^# ---- .+ ----$/.test(l) ? i : -1))
      .filter((i) => i >= 0)
    for (const [n, start] of starts.entries()) {
      const end = starts[n + 1] ?? lines.length
      const body = lines
        .slice(start + 1, end)
        .filter((l) => l.trim() && l.trim() !== '#' && !l.startsWith('# ===='))
      assert.ok(body.length > 0, `${vendor} 的「${lines[start]}」段只有标题，没有内容`)
    }
  }
})

section('占位符与清单一一对应')

test('命令行里的每个占位符都能在待补充清单里找到同名项', () => {
  for (const vendor of VENDORS) {
    const intent = minimal(vendor)
    const text = generateSwitchDefaults(intent)
    const footer = text.slice(text.search(/^# 待补充（必备）/m))
    const listed = new Set<string>()
    for (const item of [...collectMissing(intent), ...collectSkeletonGaps(intent)]) {
      const p = item.placeholder
      if (p === undefined) continue
      for (const n of Array.isArray(p) ? p : [p]) listed.add(n)
    }
    for (const name of placeholdersInCommands(text)) {
      assert.ok(listed.has(name), `${vendor} 命令里的 {${name}} 在待补充清单里找不到：现场不知道该填什么`)
      assert.ok(footer.includes(name), `${vendor} 的清单正文里没有 ${name}`)
    }
  }
})

test('占位符形态统一为 {小驼峰}：不含中文、空格、下划线与连字符', () => {
  for (const vendor of VENDORS) {
    const text = generateSwitchDefaults(minimal(vendor))
    for (const line of text.split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      for (const m of t.matchAll(/\{([^}]*)\}/g)) {
        assert.match(
          m[1],
          /^[a-z][A-Za-z0-9]*$/,
          `${vendor} 的占位符 {${m[1]}} 不合规：要能被编辑器批量替换，统一小驼峰、不带分隔符`,
        )
      }
    }
  }
})

test('参数给齐时一处占位符都不留（只允许面板未收录的 {unusedPort}）', () => {
  // 这条是反向护栏：给齐参数还出现 {mgmtIp} 这类，说明生成器没读到意图字段
  const full = createDefaultIntent({
    hostname: 'dc-ASW-1.1',
    vendor: 'huawei',
    model: 'CE6866',
    role: 'ASW',
    structure: 'triple-fused',
    mgmt: { ip: '10.0.0.1', prefix: 24, gateway: '10.0.0.254', ntpServers: ['10.0.0.100'] },
    aaa: { users: [{ name: 'netadmin', role: 'admin', password: 'p' }] },
    ssh: { consolePassword: 'p' },
    snmp: { authPassword: 'p', privPassword: 'p' },
    mlag: {
      enabled: true,
      domainId: 3,
      keepAliveIp: '10.0.0.1',
      peerKeepAliveIp: '10.0.0.2',
      keepAliveInterface: '100GE1/0/7',
      peerLinkPorts: ['100GE1/0/1', '100GE1/0/2'],
      priority: 100,
    },
    l2: { bridgeAddress: '0000-0000-0003' },
    vlans: [{ id: 951, name: 'Cloud-Storage', ip: '10.20.95.11', cidr: '10.20.95.0/24', gatewayEnabled: true }],
    loopback: { ip: '10.255.0.1' },
    ports: {
      bundles: [{ trunkId: 1, memberPorts: ['100GE1/0/3'], mode: 'trunk', allowVlans: [89] }],
      l3Links: [{ interface: '100GE1/0/5', ip: '169.254.255.2', prefix: 31, peerHostname: 'dc-ISW-1.1' }],
      physicalPorts: ['100GE1/0/3', '100GE1/0/5'],
    },
    routing: {
      ospf: { enabled: true, interlinkVlan: 4063, interlinkIp: '169.254.255.10', interlinkPrefix: 31 },
      bgp: { enabled: true, as: 65001, peers: [{ address: '10.255.0.2', as: 65001, internal: true }] },
    },
  })
  const text = generateSwitchDefaults(full)
  const bad = placeholdersInCommands(text).filter((n) => n !== 'unusedPort')
  assert.deepStrictEqual(bad, [], `参数已给齐却仍有占位：${bad.join(', ')}`)
})

section('显式裁剪')

test('显式 planes 裁剪时只输出指定段，且头部写明形态', () => {
  const intent = minimal('huawei', { planes: ['mgmt', 'vlan'] })
  const comp = composePlanes(intent)
  assert.strictEqual(comp.mode, 'explicit')
  const text = generateSwitchDefaults(intent)
  const titles = sectionTitles(text)
  assert.deepStrictEqual(titles, ['管理平面', 'VLAN 平面'], '显式裁剪应只留指定段')
  assert.match(text, /形态：按意图 planes 裁剪/)
})

summary()
