// 脱敏扫描测试 —— 每条规则都要有「该命中」与「不该命中」两类样例，
// 否则假阳性（普通 IP 被报成口令）会让整份报告失去可信度。

import assert from 'node:assert'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SECRET_RULES,
  countByKind,
  detectSensitiveColumns,
  isPlaceholderValue,
  parseCustomerWordlist,
  renderScanReport,
  scanRows,
  scanText,
  type SecretHit,
} from '../src/switch/sanitize'
import { section, summary, test } from './harness'

const kinds = (hits: SecretHit[]) => hits.map((h) => h.kind)
const rules = (hits: SecretHit[]) => hits.map((h) => h.ruleId)

section('占位符不算命中')

test('占位写法一律跳过', () => {
  for (const v of ['<待补充>', '******', '${DB_PASSWORD}', '{{ password }}', '', '   ', '待补充', 'none', 'xxx']) {
    assert.strictEqual(isPlaceholderValue(v), true, `应视为占位：${v}`)
  }
})

test('真实值不算占位', () => {
  for (const v of ['Netadmin@2023', '$1c$abc12345', 'sk-live-9f8e7d6c']) {
    assert.strictEqual(isPlaceholderValue(v), false, `不应视为占位：${v}`)
  }
})

section('设备密文')

test('华为 $1c$ 密文命中', () => {
  const hits = scanText('local-user netadmin password irreversible-cipher $1c$FAKEhashVALUE1234')
  assert.deepStrictEqual(rules(hits), ['huawei-cipher'])
  assert.strictEqual(hits[0].kind, 'cipher-hash')
  assert.strictEqual(hits[0].field, 'password')
  assert.strictEqual(hits[0].preview, 'password=$1c$****')
})

test('H3C %^%# 密文命中', () => {
  const hits = scanText('local-user admin class network\n password cipher %^%#FakeHashValue%^%#')
  assert.deepStrictEqual(rules(hits), ['h3c-cipher'])
})

test('Cisco 类型 9 密文命中', () => {
  const hits = scanText('username admin secret 9 $9$FakeFakeFake')
  assert.deepStrictEqual(rules(hits), ['cisco-secret'])
})

test('一行密文只报一条（通用 password 规则不重复报）', () => {
  const hits = scanText('password cipher $1c$FAKEhashVALUE1234')
  assert.strictEqual(hits.length, 1)
  assert.strictEqual(hits[0].ruleId, 'huawei-cipher')
})

section('口令与密钥')

test('明文口令命中，占位口令不命中', () => {
  assert.deepStrictEqual(rules(scanText('set authentication password simple Netadmin@2023')), ['cipher-keyword'])
  assert.deepStrictEqual(scanText('set authentication password simple <待补充>'), [])
  assert.deepStrictEqual(scanText('password: ******'), [])
})

test('中文「密码：值」命中，制度性说明不命中', () => {
  assert.strictEqual(scanText('页面密码：FakePass123').length, 1)
  assert.strictEqual(scanText('操作系统密码: root/FakePass1').length, 1)
  // 这是制度说明，不是口令值
  assert.deepStrictEqual(scanText('密码：必须 12 位以上，含大小写'), [])
})

test('token 与 Bearer 命中', () => {
  const hits = scanText('token: abcd1234efgh5678ijkl')
  assert.deepStrictEqual(kinds(hits), ['token'])
  const bearer = scanText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9')
  assert.strictEqual(bearer.length, 1)
})

test('AK/SK 命中，但裸露的「AK/SK」字样不命中', () => {
  assert.strictEqual(scanText('access_key_id = AKIAFAKEFAKEFAKE').length, 1)
  assert.strictEqual(scanText('secret_key: sk-fake-1234567890').length, 1)
  assert.deepStrictEqual(scanText('密钥分 AK/SK 两类，按规则丢弃'), [])
})

test('PEM 私钥块命中', () => {
  const hits = scanText('-----BEGIN RSA PRIVATE KEY-----\nMIIEfake\n-----END RSA PRIVATE KEY-----')
  assert.deepStrictEqual(kinds(hits), ['private-key'])
  // 结束行不重复报
  assert.strictEqual(hits.length, 1)
})

test('SNMPv2c 团体名命中，无值不命中', () => {
  assert.deepStrictEqual(rules(scanText('snmp-agent community read cipher Public@123')), ['snmp-community'])
  assert.deepStrictEqual(scanText('snmp-agent community read'), [])
})

test('带凭据连接串命中，裸 URL 不命中', () => {
  const hits = scanText('url = mysql://root:FakePass123@10.0.0.5:3306/cloud')
  assert.deepStrictEqual(kinds(hits), ['connection-string'])
  // 带凭据的 URL 前面通常写 `url =`，字段名能取到就带上
  assert.strictEqual(hits[0].preview, 'url=<scheme>://****')
  assert.deepStrictEqual(scanText('url = mysql://10.0.0.5:3306/cloud'), [])
})

section('假阳性防护')

test('普通工程字段不命中：VLAN / IP / AS / 端口 / 型号', () => {
  const conf = [
    'vlan batch 92 99 100 905 909',
    'interface Vlanif4063',
    ' ip address 169.254.255.254 255.255.255.254',
    'bgp 65100',
    'peer 10.255.64.3 as-number 65200',
    'interface 100GE1/0/5',
    'model: CE6881-48S6CQ',
    'sysname dc-ASW-1.1',
  ].join('\n')
  assert.deepStrictEqual(scanText(conf), [])
})

test('中文说明里的「口令」「密钥」字样不命中', () => {
  const doc = [
    '口令原样进入意图，生成配置时明文输出。',
    '密钥材料与设备配置无关，不入结构。',
    '管理口掩码、NTP 服务器一律不给默认值，缺则 <待补充>。',
  ].join('\n')
  assert.deepStrictEqual(scanText(doc), [])
})

test('规则表里每条规则都配了中文说明与掩码', () => {
  for (const r of SECRET_RULES) {
    assert.ok(r.id && r.describe && r.mask, `规则 ${r.id} 缺少说明或掩码`)
    assert.ok(r.re instanceof RegExp)
  }
})

section('表格与报告')

test('表格扫描给出正确的行列号', () => {
  const hits = scanRows([
    { row: 1, cells: ['设备', '管理 IP', '口令'] },
    { row: 2, cells: ['dc-ASW-1.1', '10.20.8.3', ''] },
    { row: 3, cells: ['dc-ASW-1.2', '10.20.8.4', 'password cipher $1c$FAKEhashVALUE1234'] },
  ])
  assert.strictEqual(hits.length, 1)
  assert.strictEqual(hits[0].line, 3)
  assert.strictEqual(hits[0].column, 3)
})

test('按类别汇总', () => {
  const hits = [
    ...scanText('password cipher $1c$FAKEhashVALUE1234'),
    ...scanText('password cipher $1c$FAKEhashVALUE5678'),
    ...scanText('token: abcd1234efgh5678ijkl'),
  ]
  const counts = countByKind(hits)
  assert.deepStrictEqual(counts[0], { kind: 'cipher-hash', count: 2 })
  assert.strictEqual(counts.find((c) => c.kind === 'token')?.count, 1)
})

test('报告不含任何原值', () => {
  const secret = 'Netadmin@2023'
  const results = [
    { source: '网络设备信息表', hits: scanText(`password cipher ${secret}`) },
  ]
  const report = renderScanReport(results)
  assert.ok(!report.includes(secret), '报告泄露了原值')
  assert.ok(report.includes('第 1 行第 1 列'))
  // v2：报告说的是「不用脱敏，但别让它进仓库」，不是「整字段丢弃」
  assert.ok(report.includes('不用脱敏'))
  assert.ok(report.includes('不进仓库'))
})

test('无命中时报告明确写「未发现敏感值」', () => {
  const report = renderScanReport([{ source: 'ip-plan.csv', hits: [] }])
  assert.ok(report.includes('未发现敏感值'))
  assert.ok(report.includes('内容命中：0 处'))
  assert.ok(report.includes('敏感列：0 个'))
})

section('敏感列识别')

test('表头命中即整列标记，裸值列也能抓到', () => {
  const rows = [
    { row: 1, cells: ['序号', '名称', '存储管理地址', '操作系统用户名/密码', '带外账号/密码', '备注'] },
    { row: 2, cells: ['1', 'ebs1', '10.20.30.5', 'root/FakePass1', 'admin/FakePass2', ''] },
    { row: 3, cells: ['2', 'ebs2', '10.20.30.6', 'root/FakePass3', '', '无带外'] },
  ]
  const cols = detectSensitiveColumns(rows)
  assert.deepStrictEqual(
    cols.map((c) => c.column),
    [4, 5],
  )
  assert.deepStrictEqual(cols.map((c) => c.kind), ['plain-password', 'plain-password'])
  assert.strictEqual(cols[0].dataCells, 2)
  assert.deepStrictEqual(cols[0].sampleRows, [2, 3])
  assert.strictEqual(cols[1].dataCells, 1, '空单元格不计入数据格')
})

test('分块表格的重复表头以最后一块为准', () => {
  const rows = [
    { row: 1, cells: ['名称', '密码'] },
    { row: 2, cells: ['a', 'x1'] },
    { row: 5, cells: ['名称', '密码'] },
    { row: 6, cells: ['b', 'x2'] },
    { row: 7, cells: ['c', 'x3'] },
  ]
  const cols = detectSensitiveColumns(rows)
  assert.strictEqual(cols.length, 1)
  assert.strictEqual(cols[0].headerRow, 5)
  assert.strictEqual(cols[0].dataCells, 2)
})

test('普通列名不当成敏感列', () => {
  const rows = [{ row: 1, cells: ['序号', '名称', '存储管理地址', '机柜', '备注'] }]
  assert.deepStrictEqual(detectSensitiveColumns(rows), [])
})

test('报告把敏感列与内容命中共 2 类分别列出', () => {
  const report = renderScanReport([
    {
      source: '客户甲-IP规划#存储地址规划',
      hits: [],
      columns: [{ column: 10, header: '操作系统用户名/密码', headerRow: 1, kind: 'plain-password', dataCells: 3, sampleRows: [2, 3, 4] }],
    },
  ])
  assert.ok(report.includes('敏感列（按表头识别）'))
  assert.ok(report.includes('第 10 列'))
  assert.ok(report.includes('操作系统用户名/密码'))
  // v2：敏感列不再是「整列删除」，而是「保留原值 + 确认材料不进仓库」
  assert.ok(report.includes('保留原值'))
})

section('客户词表')

test('词表加载忽略注释、空行与重复项', () => {
  const words = parseCustomerWordlist('\n# 注释\n  测试客户甲  \n\n测试客户乙\n测试客户甲\n')
  assert.deepStrictEqual(words, ['测试客户甲', '测试客户乙'])
})

test('词表命中计数与位置正确，报告不回显原词', () => {
  const word = '测试客户甲'
  const hits = scanText(`第一行${word}\n第二行${word}`, [word])
  assert.strictEqual(hits.length, 2)
  assert.deepStrictEqual(hits.map((h) => [h.line, h.column, h.kind]), [
    [1, 4, 'customer-word'],
    [2, 4, 'customer-word'],
  ])
  const report = renderScanReport([{ source: '合成材料.md', hits }])
  assert.ok(report.includes('客户词表'))
  assert.ok(!report.includes(word), '报告泄露了词表原词')
  assert.deepStrictEqual(scanText('普通文本'), scanText('普通文本', []), '不传词表时行为必须不变')
})

test('表格词表命中沿用工作表行列位置', () => {
  const hits = scanRows([{ row: 7, cells: ['普通', '含测试客户甲'] }], ['测试客户甲'])
  assert.strictEqual(hits.length, 1)
  assert.strictEqual(hits[0].line, 7)
  assert.strictEqual(hits[0].column, 2)
})

test('CLI --strict 下词表命中退出 1，锁文件哈希不误报且输出不回显', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
  const dir = mkdtempSync(join(tmpdir(), 'rdesign-wordlist-'))
  const target = join(dir, 'target')
  const word = '测试客户甲'
  try {
    mkdirSync(target)
    writeFileSync(join(target, 'input.md'), `合成材料含${word}`, 'utf8')
    writeFileSync(join(target, 'package-lock.json'), JSON.stringify({ integrity: `sha512-${word}` }), 'utf8')
    const wordlist = join(dir, 'words.txt')
    writeFileSync(wordlist, `# 合成词表\n\n${word}\n`, 'utf8')
    const command = `npm run cli -- scan "${target}" --wordlist "${wordlist}" --strict -o -`
    const result = spawnSync(command, {
      cwd: root,
      env: { ...process.env, INIT_CWD: root },
      encoding: 'utf-8',
      shell: true,
      timeout: 30_000,
    })
    assert.strictEqual(result.status, 1, `${result.stdout}${result.stderr}`)
    assert.ok(result.stdout.includes('内容命中 1 处'), result.stdout)
    assert.ok(!result.stdout.includes(word) && !result.stderr.includes(word), 'CLI 输出泄露了词表原词')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

summary()
