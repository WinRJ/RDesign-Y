// 五厂商默认配置 —— 全文快照（golden）
// 运行：npx tsx test/golden-switch.test.ts          → 比对
//      npx tsx test/golden-switch.test.ts --update → 重写快照
//
// 为什么需要它：switch-defaults.test.ts 只断言“某几个片段在不在”，
// 生成器里删掉一整段、把两条命令顺序调反、少一个 quit，片段断言全都是绿的。
// 全文快照把“现状”钉住，任何一行变动都会在 diff 里现形。
//
// 快照里的口令一律是 xxxxxx：快照要进 git，这里只能用假值——
// 不是因为产物要脱敏，而是“测试装置里不该出现可用的真口令”。
// 产物本身不脱敏（2026-11-23 决策）：口令按明文写进配置，见下面的断言。
//
// 快照文本是“当前实现的输出”，不是“正确配置”的证明。
// 改动生成器后必须逐行读 diff 再 --update，不能无脑刷新。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert'
import { has, section, summary, test } from './harness'
import { collectMissing, createDefaultIntent, defaultVlansFor } from '../src/switch/presets'
import { generateSwitchDefaults } from '../src/switch'
import { registeredSwitchVendors } from '../src/switch'
import { resolvePanel } from '../src/switch/panel'
import type { SwitchIntent, VendorId } from '../src/switch/types'

const HERE = dirname(fileURLToPath(import.meta.url))
const GOLDEN_DIR = join(HERE, 'golden-switch')
const UPDATE = process.argv.includes('--update')

/** 各厂商物理口写法不同，快照用各自原生写法，避免“语法对但端口名不合法”的快照 */
const PORT_STYLE: Record<VendorId, { speed: (i: number) => string }> = {
  huawei: { speed: (i) => `100GE1/0/${i}` },
  h3c: { speed: (i) => `HundredGigE1/0/${i}` },
  maipu: { speed: (i) => `TenGigabitEthernet 1/0/${i}` },
  ruijie: { speed: (i) => `TenGigabitEthernet 1/0/${i}` },
  zte: { speed: (i) => `gei-1/${i}` },
}

const MODEL: Record<VendorId, string> = {
  huawei: 'CE6866',
  h3c: 'S6850-56HF',
  maipu: 'S5830-56XQFP',
  ruijie: 'RG-S6510-48VS8CQ',
  zte: 'ZXR10 5960X-56QU',
}

/**
 * 参照意图：一台承接计算节点的 ASW，参数全部给齐（无一处留白）。
 * 全部给齐是刻意的——这样才能断言“参数齐了就不该有 <待补充>”，
 * 缺项占位由 switch-defaults.test.ts 单独覆盖。
 */
function referenceIntent(vendor: VendorId): SwitchIntent {
  const p = PORT_STYLE[vendor].speed
  const base = createDefaultIntent({
    hostname: 'dc-ASW-1.1',
    vendor,
    model: MODEL[vendor],
    role: 'ASW',
    structure: 'triple-fused',
    mgmt: {
      ip: '10.10.10.11',
      prefix: 24,
      gateway: '10.10.10.254',
      ntpServers: ['10.10.10.100', '10.10.10.101'],
    },
    aaa: {
      users: [
        { name: 'netadmin', role: 'admin', password: 'xxxxxx' },
        { name: 'operator', role: 'operator', password: 'xxxxxx' },
        { name: 'auditadmin', role: 'audit', password: 'xxxxxx' },
      ],
    },
    ssh: { consolePassword: 'xxxxxx', enablePassword: 'xxxxxx' },
    snmp: { authPassword: 'xxxxxx', privPassword: 'xxxxxx', contact: 'net-ops' },
    mlag: {
      enabled: true,
      domainId: 3,
      keepAliveIp: '10.10.10.11',
      peerKeepAliveIp: '10.10.10.12',
      keepAliveInterface: p(7),
      peerLinkTrunkId: 100,
      peerLinkPorts: [p(1), p(2)],
      priority: 100,
      systemMac: '0000-0000-0003',
      systemNumber: 1,
      nodeId: 0,
      systemPriority: 100,
      layer3Enhanced: true,
    },
    l2: { bridgeAddress: '0000-0000-0003' },
    loopback: { ip: '10.255.0.11' },
    ports: {
      bundles: [
        {
          trunkId: 1,
          memberPorts: [p(3), p(4)],
          description: 'To-Compute-Node1-T1',
          mlagId: 1,
          mode: 'trunk',
          // 不给 pvid：集群 trunk 口走 tagged，VLAN 1 已从允许列表里排除，
          // 再写 pvid 1 会自相矛盾（不带标打 VLAN 1，却不允许 VLAN 1）
        },
      ],
      l3Links: [
        { interface: p(5), ip: '169.254.255.2', prefix: 31, peerHostname: 'dc-ISW-1.1' },
        { interface: p(6), ip: '169.254.255.6', prefix: 31, peerHostname: 'dc-OASW-1.1' },
      ],
    },
    routing: {
      ospf: {
        enabled: true,
        processId: 1,
        area: '0.0.0.0',
        interlinkVlan: 4063,
        // 互联地址必须与任何 l3Link 的地址不同：Vlanif4063 走 peer-link，
        // 物理口地址走上行直连，写重了等于同一地址配两次（真机上直接起不来）
        interlinkIp: '169.254.255.10',
        interlinkPrefix: 31,
        networks: ['10.255.0.11/32'],
      },
      bgp: {
        enabled: true,
        as: 65001,
        peers: [
          { address: '10.255.0.12', as: 65001, name: 'dc-ISW-1.1', internal: true },
          // eBGP 邻居必须落在某条 l3Link 的网段内（169.254.255.6/31 → .6/.7），
          // 否则 connect-interface 推不出直连口，会正确地报 <待补充>
          { address: '169.254.255.7', as: 65002, name: 'dc-OASW-1.1', defaultRouteAdvertise: true },
        ],
      },
    },
  })
  // 骨架形态下 11 个平面全部落地，“参数给齐”就得把每一段都喂饱，否则断言只能放水：
  //  · 显式 physicalPorts → 未使用端口有真实端口名，不落 {unusedPort}
  //  · 给一个 VLAN 终结地址 → VLAN-IF 有真实接口，不落 {gatewayVlanId}
  const structural = defaultVlansFor(base)
  // 面板优先用型号表（这样“未使用端口”按真实面板全量展开，快照才覆盖得到逐口 shutdown）；
  // 型号未收录的厂商退到 8 口显式子集，此时配置里会留 {unusedPort} 占位——那是正确输出
  const panel = resolvePanel(vendor, MODEL[vendor])
  const physicalPorts = panel.ok ? panel.panel.ports : [1, 2, 3, 4, 5, 6, 7, 8].map(p)
  return {
    ...base,
    vlans: structural.map((v, i) =>
      // 首个 VLAN 终结网关：中兴 anycast MAC 是地址类必填项，齐全夹具给合成值，
      // 否则生成器落 {anycastMac} 占位（那是缺值时的正确兜底，但齐全场景要参数齐全）
      i === 0 ? { ...v, ip: '10.20.89.11', cidr: '10.20.89.0/24', gatewayEnabled: true, anycastMac: '0000-0000-0003' } : v,
    ),
    ports: { ...base.ports, physicalPorts },
  }
}

// 生成时间每次都变，且与配置内容无关——快照里必须掩掉，否则每天都“不一致”。
const normalize = (s: string): string =>
  s.replace(/\r\n/g, '\n').replace(/^(# 生成：RDesign ).*$/gm, '$1<生成时间>')

if (!existsSync(GOLDEN_DIR)) mkdirSync(GOLDEN_DIR, { recursive: true })

section('全文快照')
for (const vendor of registeredSwitchVendors()) {
  const intent = referenceIntent(vendor)
  const text = normalize(generateSwitchDefaults(intent))
  const file = join(GOLDEN_DIR, `${vendor}.cfg`)
  const name = `快照：${vendor}`

  test(name, () => {
    if (UPDATE) {
      writeFileSync(file, text, 'utf8')
      console.log(`       已写入 ${file}（${text.split('\n').length} 行）`)
      return
    }
    if (!existsSync(file)) {
      throw new Error(`缺少快照 ${file}，先跑 \`npm run test:update -w @rdesign/core\` 生成并逐行 review`)
    }
    const expected = normalize(readFileSync(file, 'utf8'))
    if (expected === text) return
    const a = expected.split('\n')
    const b = text.split('\n')
    const diff: string[] = []
    for (let i = 0; i < Math.max(a.length, b.length) && diff.length < 12; i++) {
      if (a[i] !== b[i]) diff.push(`  第 ${i + 1} 行\n    快照: ${JSON.stringify(a[i])}\n    当前: ${JSON.stringify(b[i])}`)
    }
    throw new Error(`生成结果与快照不一致（快照 ${a.length} 行 / 当前 ${b.length} 行）\n${diff.join('\n')}`)
  })

  // 占位符只允许出现在注释里（如“SNMPv3 模板未提供，需人工补”这类说明），
  // 命令行里出现 {字段名} 就说明“参数给齐了还生成不出来”——要么意图模型缺字段，要么生成器算错。
  test(`命令里不出现占位符：${vendor}`, () => {
    // {unusedPort} 是唯一允许的例外：型号面板未收录时无法展开逐口 shutdown，
    // 只能给出“按实际面板逐口复制”的骨架。其余参数缺失一律算失败。
    const bad = text
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('#'))
      .filter((l) => /\{[A-Za-z][A-Za-z0-9]*\}/.test(l))
      .filter((l) => !l.includes('{unusedPort}'))
    assert.strictEqual(
      bad.length,
      0,
      `参数已给齐，命令里仍有 ${bad.length} 处占位：\n  ${bad.slice(0, 5).join('\n  ')}\n` +
        '若是意图模型缺字段，补 types.ts；若是算不出（如接口不在任何 l3Link 网段内），修意图。',
    )
  })

  test(`该有的 VLAN 一个不少：${vendor}`, () => {
    const vlans = defaultVlansFor(intent)
    assert.ok(vlans.length > 0, '参照意图算不出 VLAN，说明归属规则被改坏')
    for (const v of vlans) assert.ok(text.includes(String(v.id)), `缺少 VLAN ${v.id}`)
  })

  test(`输出不像空壳：${vendor}`, () => {
    assert.ok(text.split('\n').length >= 40, `只有 ${text.split('\n').length} 行，疑似生成器提前返回`)
    has(text, 'dc-ASW-1.1')
  })

  // 产物不脱敏（2026-11-23 决策）：口令是配置的一部分，要能直接粘到设备上执行。
  // 这两条断言防的是“有人又出于好意把口令改成掩码/不回显”——那会让配置不可用。
  test(`口令明文进命令、不做掩码：${vendor}`, () => {
    const cmd = text
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('#'))
      .join('\n')
    assert.ok(cmd.includes('xxxxxx'), '命令行里找不到口令值：口令被掩掉了')
    assert.ok(!/不回显|避免口令落盘/.test(text), '仍在做“口令不回显”处理，与「产物明文」冲突')
  })
}

section('快照目录清单')
test('快照与已注册厂商一一对应，无多余文件', async () => {
  const { readdirSync } = await import('node:fs')
  const files = readdirSync(GOLDEN_DIR)
    .filter((f) => f.endsWith('.cfg'))
    .map((f) => f.replace(/\.cfg$/, ''))
    .sort()
  const vendors = [...registeredSwitchVendors()].sort()
  assert.deepStrictEqual(files, vendors, '快照文件与已注册厂商不一致（新增厂商后需生成快照）')
})

section('缺项清单不漏报（最小意图）')

// 最小意图 = 只给四要素。用它反查“命令里写了占位符、清单里却没点名”的漏报：
// 清单是刷入前的唯一凭据，漏一条就等于让人带着占位符上线。
for (const vendor of registeredSwitchVendors()) {
  const minimal = createDefaultIntent({
    hostname: 'dc-ASW-9.9',
    vendor,
    role: 'ASW',
    structure: 'triple-fused',
  })

  test(`文件头条数与 collectMissing 一致：${vendor}`, () => {
    const text = normalize(generateSwitchDefaults(minimal))
    const missing = collectMissing(minimal)
    const m = /# 待补充：(\d+) 项/.exec(text)
    assert.ok(m, '文件头缺少“待补充：N 项”统计行')
    assert.strictEqual(Number(m[1]), missing.length, `文件头写 ${m[1]} 项，collectMissing 实际 ${missing.length} 项`)
    // 清单里点名的每个字段，都要能在正文找到对应占位（否则是虚报）
    const tail = text.slice(text.indexOf('待补充（必备）'))
    for (const item of missing) assert.ok(tail.includes(item.field), `清单缺少字段 ${item.field}`)
  })

  test(`特权口令 / SNMP 联系人进清单：${vendor}`, () => {
    const fields = collectMissing(minimal).map((x) => x.field)
    const text = normalize(generateSwitchDefaults(minimal))
    if (['maipu', 'ruijie', 'zte'].includes(vendor)) {
      assert.ok(fields.includes('ssh.enablePassword'), '该厂商生成 enable 口令命令，清单却没要求该项')
      assert.ok(text.includes('enable') && /enable (password|secret)/.test(text), '应有 enable 口令命令')
    }
    if (['maipu', 'ruijie'].includes(vendor)) {
      assert.ok(fields.includes('snmp.contact'), '该厂商生成 snmp-server contact，清单却没要求该项')
    }
  })

  // 骨架形态下缺口令就写 `cipher {snmpAuthPassword}`：占位符本身就是“这里待填”的标记，
  // 全文检索 “{” 能逐处定位，填完才刷。这与“产物不脱敏”并不冲突——占位不是脱敏，
  // 是缺失标记；真给了口令就原样明文写进命令。
  test(`未提供口令时写占位符：${vendor}`, () => {
    const text = normalize(generateSwitchDefaults(minimal))
    const cmds = text
      .split('\n')
      .filter((l) => l.trim() && !l.trim().startsWith('#'))
      .join('\n')
    if (vendor === 'h3c' || vendor === 'zte') {
      // 这两家参考模板没有 SNMPv3 语法，不生成命令，也就不该出现口令占位
      // 清单与注释里会提这两个名字（告诉现场要补什么），只断言命令行为空
      assert.ok(!cmds.includes('{snmpAuthPassword}'), '该厂商不生成 SNMPv3 命令，却出现了口令占位')
      return
    }
    assert.ok(cmds.includes('{snmpAuthPassword}'), '缺 SNMP 认证口令却没写占位符')
    assert.ok(cmds.includes('{snmpPrivPassword}'), '缺 SNMP 加密口令却没写占位符')
    // 不再保留「口令未提供，执行时按提示输入」这类替身注释：占位符已经说明了这件事
    assert.ok(!/口令未提供/.test(text), '仍留着“口令未提供”的替身注释，与占位符重复')
  })
}

summary()
