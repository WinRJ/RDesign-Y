// LLD 渲染器测试
//
// 重点不是"能生成文件"，而是三件容易悄悄坏掉的事：
//  1. 列名漂移 —— 甲方按列取数，改一个列名就错位；
//  2. 缺值伪装 —— 没有数据源却填了看起来合理的值；
//  3. 条目数对不上 —— LLD 写 48 台而配置只有 46 份。

import assert from 'node:assert'
import ExcelJS from 'exceljs'
import { sampleProject } from '../src/model'
import type { Project } from '../src/model'
import {
  assertLldConsistent,
  buildCableBom,
  buildLldManifest,
  buildLldTables,
  buildWiringTables,
  renderLldXlsx,
  LLD_COLUMNS,
  LLD_MODEL_GAPS,
  LLD_SHEET_NAMES,
  type LldTable,
} from '../src/renderers/lld'
import { TODO } from '../src/switch/presets'
import type { SwitchIntent } from '../src/switch/types'
import { has, section, summary, test, testAsync } from './harness'

const NA = '—'

/** 两台核心 + 一台接入的意图，够覆盖 OSPF 互通、eBGP 直连、缺省项三种情形 */
function intents(): SwitchIntent[] {
  return [
    {
      hostname: 'SW-CORE-01',
      vendor: 'huawei',
      role: 'PSW',
      structure: 'triple-fused',
      plane: 'mgmt',
      mgmt: { ip: '10.255.0.11', prefix: 24, gateway: '10.255.0.254' },
      vlans: [
        { id: 10, name: 'biz' },
        { id: 20, name: 'biz2' },
      ],
      aaa: { users: [{ name: 'netadmin', role: 'admin', password: 'Admin@2026' }] },
      ssh: { consolePassword: 'Console@2026' },
      loopback: { ip: '10.255.255.1' },
      ports: { l3Links: [{ interface: '10GE1/0/1', ip: '169.254.255.4', prefix: 31, peerHostname: 'SW-ACC-01' }] },
      routing: {
        ospf: { enabled: true, processId: 1, interlinkVlan: 4063, interlinkIp: '169.254.255.1', interlinkPrefix: 31 },
        bgp: { enabled: true, as: 65001, peers: [{ address: '169.254.255.5', as: 65002, name: 'SW-ACC-01' }] },
      },
    },
    {
      hostname: 'SW-CORE-02',
      vendor: 'huawei',
      role: 'PSW',
      structure: 'triple-fused',
      plane: 'mgmt',
      mgmt: { ip: '10.255.0.12', prefix: 24, gateway: '10.255.0.254' },
      loopback: { ip: '10.255.255.2' },
      routing: {
        ospf: { enabled: true, processId: 1, interlinkVlan: 4063, interlinkIp: '169.254.255.0', interlinkPrefix: 31 },
      },
    },
  ]
}

const P = sampleProject()
const I = intents()
const TABLES = buildLldTables(P, I)
const tableOf = (name: string): LldTable => {
  const t = TABLES.find((x) => x.name === name)
  assert.ok(t, `没有表：${name}`)
  return t!
}
const colIndex = (t: LldTable, name: string): number => {
  const i = t.columns.indexOf(name)
  assert.notStrictEqual(i, -1, `${t.name} 缺列「${name}」`)
  return i
}
const column = (t: LldTable, name: string) => {
  const i = colIndex(t, name)
  return t.rows.map((r) => r[i])
}

// ———————————————— 表结构 ————————————————

section('表结构')

test('十张 sheet：说明 + 上架规划 + 八张数据表', () => {
  assert.strictEqual(TABLES.length, 8, `数据表应为 8 张，实际 ${TABLES.length}`)
  assert.deepStrictEqual(
    TABLES.map((t) => t.name),
    ['设备命名规范', '服务器接线表', '交换机接线表', '辅材汇总', '服务器信息表', '网络设备信息表', '互联地址表', '按角色设备明细'],
    '数据表顺序即交付阅读顺序，不应随意调整',
  )
  assert.strictEqual(LLD_SHEET_NAMES.notes, '说明')
  assert.strictEqual(LLD_SHEET_NAMES.rackPlan, '设备上架规划')
})

test('列定义是快照：改列名必须同时改测试', () => {
  // 甲方按列取数。列名一改就错位，所以这里把当前列钉死——改动必须经过一次显式审阅。
  assert.deepStrictEqual(LLD_COLUMNS.netDevices, [
    '序号',
    '机房',
    '房间号',
    '主机名',
    '设备类型',
    '机柜',
    'U位',
    '区域',
    '设备角色',
    '角色说明',
    '厂商',
    '型号',
    'SN号',
    '管理地址',
    'console密码',
    '管理员账号',
    '管理员密码',
    '备注',
  ])
  assert.deepStrictEqual(LLD_COLUMNS.servers, [
    '序号',
    '机房',
    '房间号',
    '区域',
    '主机名',
    '机柜',
    'U位',
    'node机型',
    '角色',
    '厂商',
    '型号',
    'CPU',
    '内存',
    '系统盘',
    '数据盘',
    '管理IP/存储管理',
    '业务内网IP/存储业务',
    '存储网IP/存储内部',
    '业务外网IP',
    'SN号',
    'IPMI',
    'IPMI用户',
    'IPMI密码',
    'BIOS密码',
    '备注',
  ])
})

test('对齐 LLD-C 真实列名（除说明页登记的差异）', () => {
  // 取自 LLD-C「网络设备信息表」「服务器信息表」的实际表头
  const BJ_NET = [
    '序号',
    '机房',
    '房间号',
    '主机名',
    '机柜',
    'U位',
    '区域',
    '设备角色',
    '设备角色',
    '厂商',
    '型号',
    'SN号',
    '备注',
    '管理地址',
    'console密码',
    '管理员账号',
    '管理员密码-原始',
    '管理员密码-修改后',
  ]
  const BJ_SERVER = [
    '序号',
    '机房',
    '房间号',
    '区域',
    '主机名',
    '机柜',
    'U位',
    'node机型',
    '角色',
    '厂商',
    '型号',
    'CPU',
    '内存',
    '系统盘',
    '数据盘',
    '管理IP/存储管理',
    '业务内网IP/存储业务',
    '存储网IP/存储内部',
    '业务外网IP',
    'SN号',
    'IPMI',
    'IPMI用户',
    'IPMI密码',
    'BIOS密码',
    '设备厂商',
    '设备型号',
    '备注',
  ]
  // 差异必须已在「说明」页第三节登记，否则就是悄悄改了甲方模板
  const REGISTERED_DIFF: Record<string, string[]> = {
    netDevices: ['管理员密码-原始', '管理员密码-修改后'],
    servers: ['设备厂商', '设备型号'],
  }

  for (const name of new Set(BJ_NET)) {
    if (REGISTERED_DIFF.netDevices.includes(name)) continue
    assert.ok(LLD_COLUMNS.netDevices.includes(name), `网络设备信息表缺原表列「${name}」，且未在说明页登记差异`)
  }
  for (const name of new Set(BJ_SERVER)) {
    if (REGISTERED_DIFF.servers.includes(name)) continue
    assert.ok(LLD_COLUMNS.servers.includes(name), `服务器信息表缺原表列「${name}」，且未在说明页登记差异`)
  }
})

test('每行单元格数等于列数', () => {
  for (const t of TABLES) {
    t.rows.forEach((row, ri) => {
      assert.strictEqual(row.length, t.columns.length, `${t.name} 第 ${ri + 2} 行有 ${row.length} 格，应为 ${t.columns.length}`)
    })
  }
})

// ———————————————— 条目数与自检 ————————————————

section('条目数与自检')

test('设备清单条数 = Project.devices', () => {
  const m = buildLldManifest(P, I, '2026-11-23T00:00:00.000Z')
  assert.strictEqual(m.counts.devices, P.devices.length)
  assert.strictEqual(m.counts.netDevices + m.counts.servers, P.devices.length)
  assert.strictEqual(tableOf('网络设备信息表').rows.length, m.counts.netDevices)
  assert.strictEqual(tableOf('服务器信息表').rows.length, m.counts.servers)
})

test('接线表不重不漏：两表合计 = 有效链路数', () => {
  const m = buildLldManifest(P, I, '2026-11-23T00:00:00.000Z')
  assert.deepStrictEqual(m.danglingLinks, [])
  assert.strictEqual(m.counts.serverLinks + m.counts.switchLinks, P.links.length)
  assert.strictEqual(tableOf('服务器接线表').rows.length, m.counts.serverLinks)
  assert.strictEqual(tableOf('交换机接线表').rows.length, m.counts.switchLinks)
})

test('连线表视图与 LLD 接线表同源：web、导出、交付三处不许各写一份', () => {
  const wiring = buildWiringTables(P)
  assert.deepStrictEqual(wiring.map((t) => t.key), ['serverWiring', 'switchWiring'])
  const lld = buildLldTables(P, I)
  for (const t of wiring) {
    const same = lld.find((x) => x.key === t.key)
    assert.ok(same, `LLD 里缺 ${t.key} 表`)
    assert.deepStrictEqual(t.columns, same.columns, `${t.key} 列定义与 LLD 不一致`)
    // 传了意图也不该影响接线表：接线只依赖设备、机柜、链路
    assert.deepStrictEqual(t.rows, same.rows, `${t.key} 行数据与 LLD 不一致`)
  }
})

test('悬空链路不写进接线表，且计入清单', () => {
  const broken: Project = {
    ...P,
    links: [...P.links, { id: 'lk-x', a: { device: 'sw-core-01', port: 'GE1/0/9' }, b: { device: 'ghost', port: 'GE1/0/9' }, media: 'DAC' }],
  }
  const m = buildLldManifest(broken, I, '2026-11-23T00:00:00.000Z')
  assert.deepStrictEqual(m.danglingLinks, ['lk-x'])
  assert.strictEqual(m.counts.serverLinks + m.counts.switchLinks, broken.links.length - 1)
  // 自检用"有效链路"算，所以这里不应抛错
  assertLldConsistent(broken, m)
})

test('自检会拦住条目数对不上的情况', () => {
  const m = buildLldManifest(P, I, '2026-11-23T00:00:00.000Z')
  assert.throws(
    () => assertLldConsistent(P, { ...m, counts: { ...m.counts, servers: 99 } }),
    /设备清单条目数与项目不一致/,
  )
  assert.throws(
    () => assertLldConsistent(P, { ...m, counts: { ...m.counts, serverLinks: 1 } }),
    /接线表条目数与链路不一致/,
  )
})

// ———————————————— 缺口诚实 ————————————————

section('缺口诚实')

test('模型无字段的列，每一格都是 <待补充>', () => {
  for (const [key, cols] of Object.entries(LLD_MODEL_GAPS)) {
    const t = tableOf(LLD_SHEET_NAMES[key as keyof typeof LLD_SHEET_NAMES])
    for (const c of cols ?? []) {
      for (const v of column(t, c)) {
        assert.strictEqual(v, TODO, `${t.name}「${c}」出现了 ${String(v)}：模型没有该字段，填值就是编造`)
      }
    }
  }
})

test('缺值不被写成空白格（空白看不出是"没填"还是"不需要"）', () => {
  for (const t of TABLES) {
    for (const row of t.rows) {
      row.forEach((v, ci) => {
        // 备注是自由文本列，留空是合法状态（施工方还要往里写东西），不算缺口
        if (t.columns[ci] === '备注') return
        assert.notStrictEqual(v, '', `${t.name}「${t.columns[ci]}」出现空串；缺值应写 ${TODO} 或 ${NA}`)
      })
    }
  }
})

test('缺口分类：模型缺口 / 意图缺口 / 本项目未填，三者分开计数', () => {
  const m = buildLldManifest(P, I, '2026-11-23T00:00:00.000Z')
  const byKind = (k: string) => m.gaps.filter((g) => g.kind === k)
  // 第 2 步已补齐台账字段：示例项目不该再报 model 类缺口。
  // 这条断言防止有人图省事把新列直接写 TODO 并塞进 LLD_MODEL_GAPS 蒙混过去。
  assert.strictEqual(byKind('model').length, 0, '模型缺口已补齐，示例项目不应再报 model 类')
  assert.strictEqual(Object.keys(LLD_MODEL_GAPS).length, 0, '模型缺口清单应为空')
  // 本项目未填仍是 honest 的：srv-03 没填硬件规格与 SN，属 project 类而非模型类
  assert.ok(byKind('project').some((g) => g.sheet === '服务器信息表' && g.column === 'SN号'))
  // 意图缺口：SW-ACC-01/02 与 FW-01 没有意图，console 密码只能是 <待补充>
  assert.ok(byKind('intent').some((g) => g.column === 'console密码'), '缺意图应单列为 intent 类')
})

// ———————————————— 取值正确性 ————————————————

section('取值正确性')

test('第 2 步：台账字段真正填进表，而不是仍在缺口清单里', () => {
  const srv = tableOf('服务器信息表')
  const col = (name: string) => srv.columns.indexOf(name)
  const row = srv.rows.find((r) => r[col('主机名')] === 'srv-01')!
  assert.strictEqual(row[col('机房')], '中卫 A 楼', '机房应从所属机柜推导')
  assert.strictEqual(row[col('房间号')], 'A-201')
  assert.match(String(row[col('CPU')]), /鲲鹏920/)
  assert.strictEqual(row[col('内存')], '16×32GB')
  assert.strictEqual(row[col('业务内网IP/存储业务')], '192.168.10.11')
  assert.strictEqual(row[col('存储网IP/存储内部')], '192.168.30.11')
  assert.strictEqual(row[col('SN号')], '2102312XYZ0101')
  assert.strictEqual(row[col('IPMI')], '10.10.1.11')
  assert.strictEqual(row[col('IPMI用户')], 'Administrator')

  // 没填的仍必须是 <待补充>，不能因为同型号就照抄邻机
  const sparse = srv.rows.find((r) => r[col('主机名')] === 'srv-03')!
  assert.strictEqual(sparse[col('SN号')], TODO, '未填的台账不得从同型号设备抄')

  const net = tableOf('网络设备信息表')
  const ncol = (name: string) => net.columns.indexOf(name)
  const sw = net.rows.find((r) => r[ncol('主机名')] === 'SW-CORE-01')!
  assert.strictEqual(sw[ncol('机房')], '中卫 A 楼')
  assert.strictEqual(sw[ncol('SN号')], '2102312XYZ0001')
})

test('角色与厂商取目录中文名，目录外角色带标记', () => {
  const t = tableOf('网络设备信息表')
  const byHost = (h: string) => {
    const row = t.rows.find((r) => r[colIndex(t, '主机名')] === h)
    assert.ok(row, `没有设备 ${h}`)
    return row!
  }
  assert.strictEqual(byHost('SW-CORE-01')[colIndex(t, '角色说明')], '汇聚交换机（Spine）')
  assert.strictEqual(byHost('FW-01')[colIndex(t, '角色说明')], '业务边界防火墙')
  assert.strictEqual(byHost('SW-CORE-01')[colIndex(t, '厂商')], '华为')

  // 目录外角色不能静默留空，必须标出来
  const weird: Project = { ...P, devices: [{ ...P.devices[0], role: 'XYZSW' }] }
  const t2 = buildLldTables(weird, []).find((x) => x.name === '网络设备信息表')!
  assert.strictEqual(t2.rows[0][t2.columns.indexOf('角色说明')], 'XYZSW（目录外）')
})

test('链路标签格式：<机柜>-<U位>U-<设备名>-<端口>', () => {
  const t = tableOf('交换机接线表')
  for (const v of column(t, '标签本端')) {
    // 设备名不限交换机：防火墙、路由器也在同一张接线表里
    // 端口前缀按型号真实面板：10GE / 100GE 是华为 CE 系写法，GE 是防火墙侧写法
    assert.match(String(v), /^R0[12]-\d+U-[A-Z0-9-]+-\d*GE\d\/\d\/\d+$/, `标签格式不对：${String(v)}`)
  }
  // 核心-接入是 100G 上行口对 100G 上行口：10G SFP+ 与 100G QSFP28 之间没有这种线
  assert.ok(column(t, '标签本端').includes('R01-40U-SW-CORE-01-100GE1/0/1'))
  assert.ok(column(t, '标签本端').includes('R01-38U-FW-01-GE1/0/0'))
})

test('意图里的口令/账号进表（产物明文，不脱敏）', () => {
  const t = tableOf('网络设备信息表')
  const core = t.rows.find((r) => r[colIndex(t, '主机名')] === 'SW-CORE-01')!
  assert.strictEqual(core[colIndex(t, 'console密码')], 'Console@2026')
  assert.strictEqual(core[colIndex(t, '管理员账号')], 'netadmin')
  assert.strictEqual(core[colIndex(t, '管理员密码')], 'Admin@2026')
  assert.strictEqual(core[colIndex(t, '管理地址')], '10.255.0.11')
})

test('无意图的交换机标出来，防火墙不误报', () => {
  const t = tableOf('网络设备信息表')
  const remark = (h: string) => String(t.rows.find((r) => r[colIndex(t, '主机名')] === h)![colIndex(t, '备注')])
  assert.strictEqual(remark('SW-ACC-01'), '无配置意图')
  assert.strictEqual(remark('FW-01'), '', '防火墙没有交换机意图是正常的，标出来是误报')
  assert.strictEqual(remark('SW-CORE-01'), '')

  const m = buildLldManifest(P, I, '2026-11-23T00:00:00.000Z')
  assert.deepStrictEqual(m.devicesWithoutIntent.sort(), ['SW-ACC-01', 'SW-ACC-02'])
})

test('OSPF 互联对端能互相配上（含只写 interlinkIp 不写 l3Links 的情形）', () => {
  const t = tableOf('互联地址表')
  const rows = t.rows.filter((r) => r[colIndex(t, '类别')] === 'OSPF 互联')
  assert.strictEqual(rows.length, 2, '两台都启用了 OSPF，应各出一行')
  const c1 = rows.find((r) => r[colIndex(t, '本端设备')] === 'SW-CORE-01')!
  assert.strictEqual(c1[colIndex(t, '对端设备')], 'SW-CORE-02')
  assert.strictEqual(c1[colIndex(t, '对端地址')], '169.254.255.0')
  assert.strictEqual(c1[colIndex(t, '网段')], '169.254.255.0/31')
  assert.strictEqual(c1[colIndex(t, '所属平面')], NA, 'OSPF 互联是 p2p 链路，不属业务平面')
})

test('eBGP 邻居能推出直连口；找不到直连口时报缺', () => {
  const t = tableOf('互联地址表')
  const bgp = t.rows.find((r) => String(r[colIndex(t, '类别')]).includes('eBGP'))!
  assert.strictEqual(bgp[colIndex(t, '本端接口')], '10GE1/0/1', '169.254.255.5 与 .4 同 /31，应能推出直连口')
  assert.strictEqual(bgp[colIndex(t, '网段')], '169.254.255.4/31')

  // 邻居不在任何已规划联网段内 → 网段与接口都应是 <待补充>（配置侧会报 connect-interface 缺失）
  const offLink: SwitchIntent[] = [
    { ...I[0], routing: { bgp: { enabled: true, as: 65001, peers: [{ address: '192.0.2.9', as: 65002 }] } } },
  ]
  const t2 = buildLldTables(P, offLink).find((x) => x.name === '互联地址表')!
  const row = t2.rows.find((r) => String(r[t2.columns.indexOf('类别')]).includes('eBGP'))!
  assert.strictEqual(row[t2.columns.indexOf('本端接口')], TODO)
  assert.strictEqual(row[t2.columns.indexOf('网段')], TODO)
})

test('接线表只列连线关系/线缆/长度/两端标签，VLAN 与平面都不进表', () => {
  // 甲方原表的 VLAN 写在平面表头（「管理网 bond（vlan 89,91）」），一条 bond 承载
  // 两三个 VLAN。链路级单值 VLAN 写不下，填一个就是编；平面同理，trunk 跨平面透传。
  // 施工需要的只有：连线关系、线缆类型、长度、两端标签。
  const s = tableOf('服务器接线表')
  const w = tableOf('交换机接线表')
  assert.deepStrictEqual([...s.columns], [
    '序号', '服务器', '角色', '服务器端口',
    '对端设备', '对端机柜', '对端U位', '对端端口',
    '线缆类型', '长度(m)', '备注', '标签-服务器侧', '标签-交换机侧',
  ])
  assert.deepStrictEqual([...w.columns], [
    '序号', '本端设备', '本端机柜', '本端U位', '本端端口',
    '对端设备', '对端机柜', '对端U位', '对端端口',
    '线缆类型', '长度(m)', '备注', '标签本端', '标签对端',
  ])
  for (const t of [s, w]) {
    assert.ok(!t.columns.includes('VLAN'), `${t.name} 不应有 VLAN 列`)
    assert.ok(!t.columns.includes('所属平面'), `${t.name} 不应有平面列`)
  }

  // 长度列写**规格长度**（向上取到有货档），不是实测值：
  // 预制成端只有 3/5/10/12… 这些档，施工按规格领料；实测差额进备注。
  // 示例 lk-6..10 同柜 3m / 跨柜 10m；lk-4 故意没填，必须报缺；
  // lk-5 实测 1m 的六类线没有 1m 档，向上取到 3m。
  assert.deepStrictEqual(column(s, '长度(m)'), [3, 10, 3, 3, 3])
  assert.deepStrictEqual(column(w, '长度(m)'), [3, 10, 10, TODO, 3])
  assert.ok(String(column(w, '备注')[4]).includes('实测 1m，按 3m 规格领料'), '取档差额必须写进备注')

  // 线缆类型写可采购的规格全称，不写「光纤 / DAC」这类简称（简称没法下单）
  assert.deepStrictEqual(column(s, '线缆类型'), [
    '万兆SFP+无源高速铜缆（DAC）',
    '抗弯曲LC-LC双工OM3多模万兆光纤跳线',
    '万兆SFP+无源高速铜缆（DAC）',
    '万兆SFP+无源高速铜缆（DAC）',
    '万兆SFP+无源高速铜缆（DAC）',
  ])
  assert.strictEqual(column(w, '线缆类型')[0], 'MPO-MPO预制主干OM3多模万兆12芯/8芯光缆，B极性')
  // 不按机柜位置估算：把长度删掉后不会冒出「按 U 位算出」的数
  const noLen = structuredClone(P)
  for (const lk of noLen.links) delete lk.lengthM
  const w2 = buildWiringTables(noLen).find((t) => t.key === 'switchWiring')!
  for (const v of w2.rows.map((r) => r[w2.columns.indexOf('长度(m)')])) {
    assert.strictEqual(v, TODO, '没有实测值就写 <待补充>，不能估一个')
  }
})

test('服务器接线表把服务器固定放左列', () => {
  const t = tableOf('服务器接线表')
  for (const r of t.rows) {
    const name = String(r[colIndex(t, '服务器')])
    assert.ok(!name.startsWith('SW-'), `${name} 不是服务器，方向反了`)
  }
})

test('按角色明细：无意图设备也在表里，且不伪造结构/平面', () => {
  const t = tableOf('按角色设备明细')
  const names = column(t, '设备').map(String)
  assert.ok(names.includes('SW-ACC-01'), '项目里的交换机必须有行，否则甲方以为不用配')
  const row = t.rows.find((r) => r[colIndex(t, '设备')] === 'SW-ACC-01')!
  assert.strictEqual(row[colIndex(t, '结构')], NA)
  assert.strictEqual(row[colIndex(t, '待补充')], '未提供配置意图')

  const core = t.rows.find((r) => r[colIndex(t, '设备')] === 'SW-CORE-01')!
  assert.strictEqual(core[colIndex(t, '结构')], '三网融合')
  assert.strictEqual(core[colIndex(t, 'VLAN')], '10、20')
  assert.match(String(core[colIndex(t, '待补充')]), /项：/, '有意图时应列出缺项字段')
})

test('命名规范：规则来自代码与实证，示例取项目真实设备', () => {
  const t = tableOf('设备命名规范')
  const rule = (obj: string) => String(t.rows.find((r) => r[colIndex(t, '对象')] === obj)![colIndex(t, '规则')])
  has(rule('服务器'), '必须全小写')
  has(rule('交换机（成对）'), '<角色>-<序号>')
  has(rule('端口标签'), '<机柜>-<U位>U-')
  const server = t.rows.find((r) => r[colIndex(t, '对象')] === '服务器')!
  assert.strictEqual(server[colIndex(t, '示例')], 'srv-01')
})

// ———————————————— xlsx 产物 ————————————————

section('xlsx 产物')

await testAsync('生成 10 张 sheet，且表头逐格与列定义一致', async () => {
  const buf = await renderLldXlsx(P, I, { generatedAt: '2026-11-23T00:00:00.000Z' })
  assert.ok(buf.length > 5000, `体积异常：${buf.length}`)
  assert.strictEqual(buf[0], 0x50, '缺少 PK 魔数')
  assert.strictEqual(buf[1], 0x4b, '缺少 PK 魔数')

  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(buf))
  assert.deepStrictEqual(
    wb.worksheets.map((w) => w.name),
    ['说明', '设备上架规划', '设备命名规范', '服务器接线表', '交换机接线表', '辅材汇总', '服务器信息表', '网络设备信息表', '互联地址表', '按角色设备明细'],
  )

  for (const t of TABLES) {
    const ws = wb.getWorksheet(t.name)
    assert.ok(ws, `xlsx 里没有 sheet「${t.name}」`)
    const header = (ws!.getRow(1).values as unknown[]).slice(1).map(String)
    assert.deepStrictEqual(header, [...t.columns], `${t.name} 表头与列定义不一致`)
    assert.strictEqual(ws!.rowCount, t.rows.length + 1, `${t.name} 行数不对`)
  }
})

await testAsync('说明页写清口径、缺口与不做的内容', async () => {
  const buf = await renderLldXlsx(P, I, { generatedAt: '2026-11-23T00:00:00.000Z' })
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(buf))
  const ws = wb.getWorksheet('说明')!

  const text: string[] = []
  ws.eachRow((row) => {
    row.eachCell((c) => text.push(String(c.value ?? '')))
  })
  const all = text.join('\n')

  has(all, 'RDesign 规划文档（LLD）')
  has(all, '2026-11-23T00:00:00.000Z')
  has(all, '一致性自检')
  has(all, '列口径（与原 LLD 模板的差异）')
  has(all, '模型里还没有对应字段')
  has(all, '机房平面图')
  has(all, '云平台集群部署规划')
  has(all, '口令明文')
  // 缺口要能追溯到具体列，而不是一句"存在待补充"
  has(all, '服务器信息表 · SN号')
})

// ———————————————— 边界 ————————————————

section('边界')

test('辅材汇总：按线缆类型×规格长度统计，且总数等于接线表行数', () => {
  const bom = buildCableBom(P)
  assert.deepStrictEqual([...bom.columns], ['序号', '线缆类型', '规格长度(m)', '数量', '说明'])
  const total = bom.rows.reduce((n, r) => n + Number(r[3]), 0)
  const wired = buildWiringTables(P).reduce((n, t) => n + t.rows.length, 0)
  assert.strictEqual(total, wired, '汇总少一根，现场就少一根线')

  // 5 条 DAC 3m 必须聚成一行「数量 5」，而不是 5 行各 1 根
  const dac = bom.rows.find((r) => String(r[1]).includes('DAC'))!
  assert.strictEqual(dac[2], 3)
  assert.strictEqual(dac[3], 4, '示例 4 条 DAC 均 3m')

  // 长度未勘测的行不能从汇总里消失：它也要占一根，只是标 <待补充>
  const unmeasured = bom.rows.find((r) => r[2] === TODO)
  assert.ok(unmeasured, '未勘测长度的线也要进汇总，否则备料数少了还看不出来')
  assert.ok(String(unmeasured![4]).includes('未勘测'))
})

test('空项目不崩，且不产出假数据', () => {
  const empty: Project = { name: '空', regions: [], azs: [], racks: [], devices: [], links: [] }
  const tables = buildLldTables(empty, [])
  assert.strictEqual(tables.length, 8)
  for (const t of tables) {
    if (t.key === 'naming') {
      assert.ok(t.rows.length > 0, '命名规范是规则表，空项目也应输出规则')
      continue
    }
    assert.strictEqual(t.rows.length, 0, `${t.name} 空项目不应有数据行`)
  }
  const m = buildLldManifest(empty, [], '2026-11-23T00:00:00.000Z')
  assertLldConsistent(empty, m)
})

test('意图对不上设备时点名，不静默丢弃', () => {
  const ghost: SwitchIntent[] = [{ ...I[0], hostname: 'SW-CORE-99' }]
  const m = buildLldManifest(P, ghost, '2026-11-23T00:00:00.000Z')
  assert.deepStrictEqual(m.unmatchedIntents, ['SW-CORE-99'])
  assert.strictEqual(m.counts.matchedIntents, 0)
  // 对不上的意图仍会进按角色明细（否则配置脚本有、LLD 没有）
  const t = buildLldTables(P, ghost).find((x) => x.name === '按角色设备明细')!
  assert.ok(t.rows.some((r) => r[t.columns.indexOf('设备')] === 'SW-CORE-99'))
})

// ———————————————— 未收录标注 ————————————————
//
// 设备目录是取值边界。型号不在目录里不阻断生成，但 LLD 的备注列必须写出来：
// 甲方按型号采购，未收录意味着 U 位/端口是人工填的，评审查不出就会以为有出处。
test('未收录型号在服务器表备注列标注，正常型号不标', () => {
  const p = structuredClone(P)
  const d = p.devices.find((x) => x.type === 'server')
  assert.ok(d, '示例项目要有服务器')
  d.model = 'Z9-不存在-9000'
  const t = buildLldTables(p)
  const servers = t.find((x) => x.key === 'servers')
  assert.ok(servers)
  const row = servers.rows.find((r) => r.includes(d.name))
  assert.ok(row, '未收录型号的设备仍要出现在表里')
  assert.ok(String(row[row.length - 1]).includes('型号未收录'))
  // 其余设备不受影响
  const others = servers.rows.filter((r) => !r.includes(d.name))
  assert.ok(others.every((r) => !String(r[r.length - 1]).includes('未收录')))
})

test('未收录厂商在备注列标注为「厂商未收录」', () => {
  const p = structuredClone(P)
  const d = p.devices.find((x) => x.type === 'server')
  assert.ok(d, '示例项目要有服务器')
  d.vendor = '不存在的厂商'
  const servers = buildLldTables(p).find((x) => x.key === 'servers')
  assert.ok(servers)
  const row = servers.rows.find((r) => r.includes(d.name))
  assert.ok(row)
  assert.ok(String(row[row.length - 1]).includes('厂商未收录'))
})

summary()
