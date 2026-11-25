// v1 网络域 golden 测试 —— 模型、校验、布局、四渲染器、厂商配置
// 运行：npx tsx packages/core/test/golden.test.ts
//
// 基准输入用 model.ts 的 sampleProject()（其注释即约定：示例项目同时是 golden test 基准）。

import assert from 'node:assert'
import { has, lacks, section, summary, test, testAsync } from './harness'
import { sampleProject, type Project } from '../src/model'
import { parseProject, projectToYaml, validateProject } from '../src/yaml'
import { layoutTopology } from '../src/layout'
import { renderTopologySvg } from '../src/renderers/topology'
import { renderRackSvg, renderRackXlsx } from '../src/renderers/rack'
import { renderLinksCsv, renderLinksMarkdown, renderLinksXlsx } from '../src/renderers/links'
import { SWITCH_CENTRIC_COLUMNS, buildCableBom, buildSwitchWiring, buildWiringTables } from '../src/renderers/lld'
import { buildContext, getProfile, registeredVendors } from '../src/vendors'

const sample = sampleProject()

/** 构造最小可校验项目；overrides 覆盖顶层字段 */
function mini(overrides: Partial<Project> = {}): Project {
  return {
    name: 'T',
    regions: [{ id: 'r1', name: 'R' }],
    azs: [{ id: 'a1', name: 'A', region: 'r1' }],
    racks: [{ id: 'k1', name: 'K1', units: 42, az: 'a1' }],
    devices: [
      { id: 'd1', name: 'd1', type: 'server', model: 'M', rack: 'k1', u: 10, height: 1 },
    ],
    links: [],
    ...overrides,
  }
}

// ---------------- 模型与校验 ----------------
section('模型与校验')

test('示例项目通过全量校验，无任何 issue', () => {
  const issues = validateProject(sample)
  assert.deepStrictEqual(issues, [], `意外 issue: ${JSON.stringify(issues)}`)
})

test('YAML 往返：序列化后可完整解析回来', () => {
  const text = projectToYaml(sample)
  const { project, issues } = parseProject(text)
  assert.deepStrictEqual(issues, [])
  assert.ok(project, '往返后 project 丢失')
  assert.strictEqual(project!.name, sample.name)
  assert.strictEqual(project!.devices.length, sample.devices.length)
  assert.strictEqual(project!.links.length, sample.links.length)
  assert.deepStrictEqual(project!.regions, sample.regions)
})

test('缺 name 阻断', () => {
  const { project, issues } = parseProject('regions: []\nazs: []\nracks: []\ndevices: []\nlinks: []\n')
  assert.strictEqual(project, undefined)
  assert.ok(issues.some((i) => i.message.includes('缺少 name')))
})

test('缺 regions 数组阻断', () => {
  const { issues } = parseProject('name: x\nazs: []\nracks: []\ndevices: []\nlinks: []\n')
  assert.ok(issues.some((i) => i.message.includes('缺少 regions 数组')))
})

test('YAML 语法错误给出明确提示', () => {
  const { project, issues } = parseProject('name: [未闭合\n')
  assert.strictEqual(project, undefined)
  assert.ok(issues[0].message.startsWith('YAML 语法错误'))
})

test('schema 版本高于支持值时阻断', () => {
  const { project, issues } = parseProject('version: 99\nname: x\nregions: []\nazs: []\nracks: []\ndevices: []\nlinks: []\n')
  assert.strictEqual(project, undefined)
  assert.ok(issues.some((i) => i.message.includes('高于当前支持的')))
})

test('引用不存在机柜阻断', () => {
  const p = mini({ devices: [{ id: 'd1', name: 'd1', type: 'server', model: 'M', rack: 'nope', u: 1, height: 1 }] })
  const issues = validateProject(p)
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('不存在的机柜')))
})

test('U 位越界阻断（error）', () => {
  const p = mini({ devices: [{ id: 'd1', name: 'd1', type: 'server', model: 'M', rack: 'k1', u: 42, height: 2 }] })
  const issues = validateProject(p)
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('超出机柜')))
})

test('同柜 U 位重叠阻断（error）：同一 U 装不下两台', () => {
  const p = mini({
    devices: [
      { id: 'd1', name: 'd1', type: 'server', model: 'M', rack: 'k1', u: 10, height: 1 },
      { id: 'd2', name: 'd2', type: 'server', model: 'M', rack: 'k1', u: 10, height: 1 },
    ],
  })
  const issues = validateProject(p)
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('同时分配给了 d1 与 d2')))
  // 重叠必须能阻断 parseProject：否则导入一份叠画的规划，上架图照画、施工照装不上
  const { project } = parseProject(projectToYaml(p))
  assert.strictEqual(project, undefined)
})

test('U 位相邻不算重叠：U10~U11 与 U12 并排', () => {
  const p = mini({
    devices: [
      { id: 'd1', name: 'd1', type: 'server', model: 'M', rack: 'k1', u: 10, height: 2 },
      { id: 'd2', name: 'd2', type: 'server', model: 'M', rack: 'k1', u: 12, height: 1 },
    ],
  })
  assert.ok(!validateProject(p).some((i) => i.message.includes('同时分配给')))
})

test('未指定机柜阻断，且文案与「引用了不存在的机柜」区分开', () => {
  const p = mini({ devices: [{ id: 'd1', name: 'd1', type: 'server', model: 'M', rack: '', u: 1, height: 1 }] })
  const issues = validateProject(p)
  assert.ok(issues.some((i) => i.level === 'error' && i.message.includes('未指定机柜')))
  assert.ok(!issues.some((i) => i.message.includes('不存在的机柜')))
})

// ---------------- 布局 ----------------
section('布局')

const topo = layoutTopology(sample)

test('节点与边数量与模型一致', () => {
  assert.strictEqual(topo.nodes.length, sample.devices.length)
  assert.strictEqual(topo.edges.length, sample.links.length)
})

test('分层顺序：防火墙/路由器在上，交换机居中，服务器/存储在下', () => {
  const yOf = (name: string) => topo.nodes.find((n) => n.device.name === name)!.y
  assert.ok(yOf('FW-01') < yOf('SW-CORE-01'), '防火墙应位于交换机之上')
  assert.ok(yOf('SW-CORE-01') < yOf('srv-01'), '交换机应位于服务器之上')
})

test('同层按设备名排序，输出稳定', () => {
  const switches = topo.nodes.filter((n) => n.device.type === 'switch').map((n) => n.device.name)
  assert.deepStrictEqual(switches, ['SW-ACC-01', 'SW-ACC-02', 'SW-CORE-01', 'SW-CORE-02'])
})

test('device.pos 存在时优先使用手动坐标', () => {
  const p = sampleProject()
  p.devices[0].pos = { x: 999, y: 777 }
  const node = layoutTopology(p).nodes.find((n) => n.device.id === p.devices[0].id)!
  assert.strictEqual(node.x, 999)
  assert.strictEqual(node.y, 777)
  assert.strictEqual(node.manual, true)
})

// ---------------- 渲染器 ----------------
section('渲染器')

test('拓扑 SVG：设备块与连线数量正确', () => {
  const svg = renderTopologySvg(sample)
  has(svg, '<svg xmlns=')
  has(svg, `${sample.name} · 网络拓扑图`)
  const groups = svg.match(/<g transform=/g)?.length ?? 0
  const paths = svg.match(/<path d=/g)?.length ?? 0
  assert.strictEqual(groups, sample.devices.length, '设备块数量不符')
  assert.strictEqual(paths, sample.links.length, '连线数量不符')
  has(svg, 'SW-CORE-01')
})

test('拓扑 SVG：同对设备多连线做扇形偏移', () => {
  const p = sampleProject()
  // 追加第二条 SW-CORE-01 ↔ SW-ACC-01 链路
  p.links.push({ id: 'lk-x', a: { device: 'sw-core-01', port: 'GE1/0/3' }, b: { device: 'sw-acc-01', port: 'GE1/0/51' }, media: 'DAC' })
  const svg = renderTopologySvg(p)
  const ys = [...svg.matchAll(/<path d="M [\d.]+ [\d.]+ C [\d.]+ ([\d.]+),/g)].map((m) => Number(m[1]))
  assert.ok(ys.length >= 2, '未生成曲线')
  // 偏移后中控 Y 不应全部相同
  assert.ok(new Set(ys).size > 1, '多条连线的控制点完全重合，扇形偏移未生效')
})

test('上架图 SVG：机柜名、设备、U 位刻度齐全', () => {
  const svg = renderRackSvg(sample, sample.racks[0])
  has(svg, 'R01 机柜上架图')
  has(svg, 'SW-CORE-01')
  has(svg, 'srv-01')
  has(svg, 'U10')
})

test('连线表 CSV：带 BOM、以交换机分块、行数与 core 分块结果一致', () => {
  const csv = renderLinksCsv(sample)
  assert.ok(csv.startsWith('\ufeff'), '缺少 UTF-8 BOM，Excel 会乱码')
  const lines = csv.slice(1).split('\r\n')
  const view = buildSwitchWiring(sample)
  // 平铺文件里注释行会被 Excel 丢掉，所以 CSV 多一列「交换机」标明每行归属
  assert.ok(lines.includes(['交换机', ...SWITCH_CENTRIC_COLUMNS].join(',')), 'CSV 表头与交换机接线列不一致')
  for (const b of view.blocks) assert.ok(lines.includes(`# ${b.name}`) || lines.some((l) => l.startsWith(`# ${b.name} ·`)), `缺 ${b.name} 块`)
  const dataLines = lines.filter((l) => l && !l.startsWith('#') && !l.startsWith('交换机,序号'))
  // 数据行 = 各交换机块行数 + 辅材汇总表头一行 + 辅材数据行
  const bom = buildCableBom(sample)
  assert.strictEqual(dataLines.length, view.lines + 1 + bom.rows.length)
  assert.strictEqual(lines.filter((l) => l.startsWith(`${view.blocks[0].name},`)).length, view.blocks[0].links)
  assert.ok(lines.some((l) => l.includes('核心-接入互联')), '链路说明没进表')
})

test('连线表 Markdown：以交换机分块，块内行数合计等于 core 的 lines', () => {
  const md = renderLinksMarkdown(sample)
  has(md, `# ${sample.name} - 交换机接线表`)
  const view = buildSwitchWiring(sample)
  for (const b of view.blocks) {
    has(md, `## ${b.name} · ${b.switchRole} · ${b.rack}-${b.u}U · ${b.links} 条`)
    has(md, `| ${b.columns.join(' | ')} |`)
  }
  // 数据行首格是序号（数字）；按「## 辅材汇总」切段，切段之前必须正好是块内行数合计
  const [wiringPart, bomPart = ''] = md.split(/^## 辅材汇总/m)
  const countRows = (t: string): number => t.split('\n').filter((l) => /^\| \d+ \|/.test(l)).length
  assert.strictEqual(countRows(wiringPart), view.lines)
  const bom = buildCableBom(sample)
  assert.strictEqual(countRows(bomPart), bom.rows.length)
  // 汇总里各规格数量之和 = 链路条数：少一根，现场就少一根线
  assert.strictEqual(bom.rows.reduce((n, r) => n + Number(r[3] ?? 0), 0), sample.links.length)
})

test('LLD 仍按甲方模板分两张接线表，只有页面与导出改成按交换机分块', () => {
  const wiring = buildWiringTables(sample)
  assert.deepStrictEqual(wiring.map((t) => t.key), ['serverWiring', 'switchWiring'])
  const view = buildSwitchWiring(sample)
  assert.ok(view.blocks.length > 0)
  // 服务器没有丢：它是交换机块里的「对端设备」
  const allPeers = view.blocks.flatMap((b) => b.rows.map((r) => String(r[2])))
  for (const id of ['srv-01', 'srv-02', 'srv-03', 'srv-04']) {
    assert.ok(allPeers.includes(id), `${id} 在交换机接线表里找不到`)
  }
})

await testAsync('连线表 XLSX 与上架图 XLSX 是合法 zip 容器（非空）', async () => {
  for (const [label, buf] of [
    ['连线表', await renderLinksXlsx(sample)],
    ['上架图', await renderRackXlsx(sample)],
  ] as const) {
    assert.ok(buf.length > 2000, `${label} xlsx 体积异常：${buf.length}`)
    assert.strictEqual(buf[0], 0x50, `${label} 缺少 PK 魔数`)
    assert.strictEqual(buf[1], 0x4b, `${label} 缺少 PK 魔数`)
  }
})

// ---------------- 厂商配置 ----------------
section('厂商配置')

test('厂商注册表只登记已实现的厂商', () => {
  assert.ok(registeredVendors().includes('huawei'))
  assert.strictEqual(getProfile('huawei')?.id, 'huawei')
  assert.strictEqual(getProfile('nokia'), undefined)
  // 未指定厂商时缺省华为（模型约定 vendor 缺省 huawei）
  assert.strictEqual(getProfile(undefined)?.id, 'huawei')
})

test('华为配置：接入交换机按对端类型区分 trunk / access', () => {
  const dev = sample.devices.find((d) => d.id === 'sw-acc-01')!
  const text = getProfile('huawei')!.generate(buildContext(sample, dev))
  has(text, 'sysname SW-ACC-01')
  has(text, 'vlan batch 10 20')
  // 对端 SW-CORE-01 是交换机 → trunk
  has(text, 'port link-type trunk')
  has(text, 'port trunk allow-pass vlan 10 20')
  // 对端 srv-01 是服务器 → access，VLAN 取链路标注
  has(text, 'port link-type access')
  has(text, 'port default vlan 10')
  has(text, 'description To-srv-01:NIC1')
})

test('华为配置：端口自然序（GE1/0/2 在 GE1/0/10 之前）', () => {
  const p = sampleProject()
  p.links.push(
    { id: 'n1', a: { device: 'sw-acc-01', port: 'GE1/0/10' }, b: { device: 'srv-01', port: 'NIC9' }, media: 'DAC', vlan: 10 },
    { id: 'n2', a: { device: 'sw-acc-01', port: 'GE1/0/2' }, b: { device: 'srv-02', port: 'NIC9' }, media: 'DAC', vlan: 20 },
  )
  const dev = p.devices.find((d) => d.id === 'sw-acc-01')!
  const text = getProfile('huawei')!.generate(buildContext(p, dev))
  const i2 = text.indexOf('interface GE1/0/2\n')
  const i10 = text.indexOf('interface GE1/0/10\n')
  assert.ok(i2 > 0 && i10 > 0, '端口配置缺失')
  assert.ok(i2 < i10, '端口未按自然序输出')
})

test('华为配置：设备与链路的非法 VLAN（负数 / 越界）不进 vlan batch 与 allow-pass', () => {
  const p = mini({
    devices: [
      { id: 's1', name: 'SW1', type: 'switch', model: 'CE', rack: 'k1', u: 40, height: 1, vlans: [10, -1, 9999] },
      { id: 'd1', name: 'd1', type: 'server', model: 'M', rack: 'k1', u: 10, height: 1 },
    ],
    links: [{ id: 'l1', a: { device: 's1', port: 'GE1/0/1' }, b: { device: 'd1', port: 'NIC1' }, media: 'DAC', vlan: -5 }],
  })
  const dev = p.devices[0]
  const text = getProfile('huawei')!.generate(buildContext(p, dev))
  // 合法 VLAN 10 进命令
  has(text, 'vlan batch 10')
  // 非法值（-1 / 9999 / -5）不得出现在任何 vlan 命令
  lacks(text, 'vlan batch -1')
  lacks(text, 'vlan batch 9999')
  lacks(text, 'vlan batch -5')
  lacks(text, 'allow-pass vlan -1')
  lacks(text, 'allow-pass vlan 9999')
  lacks(text, 'allow-pass vlan -5')
})

test('华为配置：缺 VLAN 标注的链路输出待补充而非编造', () => {
  const p = mini({
    devices: [
      { id: 's1', name: 'SW1', type: 'switch', model: 'CE', rack: 'k1', u: 40, height: 1 },
      { id: 'd1', name: 'd1', type: 'server', model: 'M', rack: 'k1', u: 10, height: 1 },
    ],
    links: [{ id: 'l1', a: { device: 's1', port: 'GE1/0/1' }, b: { device: 'd1', port: 'NIC1' }, media: 'DAC' }],
  })
  const dev = p.devices[0]
  const text = getProfile('huawei')!.generate(buildContext(p, dev))
  has(text, '链路未标注 VLAN') // 注释形式提示
  lacks(text, 'port default vlan 1')
})

test('华为配置：管理地址只给 IP 时掩码标注待补充，不硬编码 /24', () => {
  const p = mini({
    devices: [{ id: 's1', name: 'SW1', type: 'switch', model: 'CE', rack: 'k1', u: 40, height: 1, mgmtIp: '10.0.0.1' }],
  })
  const text = getProfile('huawei')!.generate(buildContext(p, p.devices[0]))
  has(text, '掩码待补充')
  // 数据诚实：模型没有掩码字段，因此不得出现任何具体掩码值，只留占位符
  has(text, '#  ip address 10.0.0.1 <待补充>')
  lacks(text, '255.255.255.0')
})

summary()
