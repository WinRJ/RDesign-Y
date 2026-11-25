// 主机名规则测试
// 背景（2026-11-23，RJ）：服务器主机名必须全小写。
// 实证来源：LLD-A LLD 的主机名列（master1-a01-01u-101-xx 等），全部小写。

import assert from 'node:assert'
import {
  SERVER_HOSTNAME_RULE,
  hasUppercase,
  hostnameEncodesSlot,
  isValidServerHostname,
  normalizeServerHostname,
  serverHostnameIssues,
} from '../src/hostname'
import { sampleProject } from '../src/model'
import { parseProject, projectToYaml, validateProject } from '../src/yaml'
import { section, summary, test } from './harness'

section('归一化')

test('大写转小写（最常见错法）', () => {
  assert.strictEqual(normalizeServerHostname('SRV-01'), 'srv-01')
  assert.strictEqual(normalizeServerHostname('Master1-A01-01U-101-XX'), 'master1-a01-01u-101-xx')
})

test('空格与下划线转连字符，连续连字符压缩', () => {
  assert.strictEqual(normalizeServerHostname(' master 1 '), 'master-1')
  assert.strictEqual(normalizeServerHostname('ebs_1'), 'ebs-1')
  assert.strictEqual(normalizeServerHostname('a--b'), 'a-b')
  assert.strictEqual(normalizeServerHostname('-x-'), 'x')
})

test('LLD 里的真实主机名归一后不变', () => {
  for (const name of ['master1-a01-01u-101-xx', 'ebs1-a02-05u-101-xx', 'oss4-a03-07u-101-xx']) {
    assert.strictEqual(normalizeServerHostname(name), name)
  }
})

section('校验')

test('LLD 真实主机名合规', () => {
  for (const name of ['master1-a01-01u-101-xx', 'computer1-a02-04u-101-xx', 'xgw2-a01-03u-101-xx']) {
    assert.deepStrictEqual(serverHostnameIssues(name), [], `${name} 不应有问题`)
    assert.ok(isValidServerHostname(name))
  }
})

test('含大写判错，并给出改后的写法', () => {
  const issues = serverHostnameIssues('SRV-01')
  assert.strictEqual(issues.length > 0, true)
  assert.ok(issues[0].includes('必须全小写'), issues.join(' / '))
  assert.ok(issues[0].includes('srv-01'), '应给出 srv-01 这个可直接采用的写法')
  assert.ok(hasUppercase('SRV-01'))
  assert.ok(!hasUppercase('srv-01'))
})

test('中文、下划线、非法字符、超长各自报错', () => {
  assert.ok(serverHostnameIssues('计算节点1').some((m) => m.includes('不能含中文')))
  assert.ok(serverHostnameIssues('ebs_1').some((m) => m.includes('下划线或空格')))
  assert.ok(serverHostnameIssues('ebs#1').some((m) => m.includes('非法字符')))
  assert.ok(serverHostnameIssues('a'.repeat(70)).some((m) => m.includes('超过 63')))
})

test('空名报错，规则文案包含示例', () => {
  assert.deepStrictEqual(serverHostnameIssues(''), ['服务器主机名为空'])
  assert.ok(SERVER_HOSTNAME_RULE.includes('master1-a01-01u-101-xx'))
})

section('接入项目校验')

test('示例项目的服务器名已是小写（示例不得自身违规）', () => {
  const p = sampleProject()
  for (const d of p.devices.filter((x) => x.type === 'server')) {
    assert.strictEqual(d.name, d.name.toLowerCase(), `${d.name} 应为小写`)
    assert.deepStrictEqual(serverHostnameIssues(d.name), [])
  }
})

test('YAML 里把服务器名改成大写 → error 阻断', () => {
  const p = sampleProject()
  p.devices.find((d) => d.id === 'srv-01')!.name = 'SRV-01'
  const { project, issues } = parseProject(projectToYaml(p))
  assert.strictEqual(project, undefined, '有 error 时不应返回项目')
  assert.ok(
    issues.some((i) => i.level === 'error' && i.message.includes('必须全小写')),
    issues.map((i) => i.message).join(' / '),
  )
})

test('交换机名不受小写约束（大小写有含义）', () => {
  const p = sampleProject()
  const out = validateProject(p)
  assert.deepStrictEqual(out.filter((i) => i.level === 'error'), [])
})

test('角色不在类目预置清单 → 只告警不阻断', () => {
  const p = sampleProject()
  p.devices.find((d) => d.type === 'server')!.role = '不存在的角色'
  const { project, issues } = parseProject(projectToYaml(p))
  assert.ok(project, '警告不应阻断应用')
  assert.ok(
    issues.some((i) => i.level === 'warn' && i.message.includes('不在服务器预置清单内')),
    issues.map((i) => i.message).join(' / '),
  )
})

test('交换机名里的角色与设定角色不一致 → 告警', () => {
  const p = sampleProject()
  const sw = p.devices.find((d) => d.type === 'switch')!
  sw.name = 'ASW-1.1'
  sw.role = 'PSW'
  const { issues } = parseProject(projectToYaml(p))
  assert.ok(
    issues.some((i) => i.level === 'warn' && i.message.includes('与设定角色')),
    issues.map((i) => i.message).join(' / '),
  )
})

test('规划层角色（如 StorSASW）不触发名字一致性告警', () => {
  const p = sampleProject()
  const sw = p.devices.find((d) => d.type === 'switch')!
  sw.name = 'ASW-StorMgmt-1.1'
  sw.role = 'StorSASW'
  const { issues } = parseProject(projectToYaml(p))
  assert.ok(
    !issues.some((i) => i.message.includes('与设定角色')),
    issues.map((i) => i.message).join(' / '),
  )
})

section('名字里写着的位置')

test('机柜与 U 位都对得上才算写着', () => {
  assert.strictEqual(hostnameEncodesSlot('master1-a01-01u-101-xx', 'a01', 1), true)
  assert.strictEqual(hostnameEncodesSlot('master1-a01-01u-101-xx', 'a01', 12), false)
  assert.strictEqual(hostnameEncodesSlot('master1-a01-01u-101-xx', 'a02', 1), false)
})

test('补零写法与不补零视为同一个 U 位', () => {
  assert.strictEqual(hostnameEncodesSlot('srv1-a01-1u-101-xx', 'a01', 1), true)
  assert.strictEqual(hostnameEncodesSlot('srv1-a01-01u-101-xx', 'a01', 1), true)
})

test('不误判：机柜名不做子串匹配，没有 U 位段也不算', () => {
  // a011 里含 a01 的子串，但那不是同一个机柜
  assert.strictEqual(hostnameEncodesSlot('srv1-a011-01u-101-xx', 'a01', 1), false)
  assert.strictEqual(hostnameEncodesSlot('SW-CORE-01', 'R01', 1), false)
})

test('大写机柜名与空值都不误报', () => {
  assert.strictEqual(hostnameEncodesSlot('SRV1-A01-01U-101-XX', 'A01', 1), true)
  assert.strictEqual(hostnameEncodesSlot('', 'a01', 1), false)
  assert.strictEqual(hostnameEncodesSlot('srv1-a01-01u-101-xx', '', 1), false)
})

summary()
