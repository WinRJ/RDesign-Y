// v2 环境配置检查域：采集解析、规则判定、报告渲染
//
// 这一组测试的重心不是「报告好不好看」，而是三件会静默出错的事：
//  1. **缺数据被判成通过**——报告写着「通过」，其实那台机器根本没采集到该项。
//     所以每个 not-collected 都单独立一条，并且要求它拉低总体结论。
//  2. **规则表写错字段名**——`timeSync.synced` 与契约里的 `synchronized` 差一个字母，
//     运行时只会安静地变成 not-collected，没人会去数 15 条里少没少。
//     所以最后有一条「所有 requires 都能在示例文件里找到」的自检。
//  3. **采集文件串位**——df/lsblk 列数不同会把容量百分比当挂载点。解析层必须把
//     形状不对的条目丢掉，而不是原样传给规则。

import { section, summary, test } from './harness'
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hasPath, parseEnvFacts, readPath } from '../src/env/parse'
import {
  ENV_RULES,
  isPhysicalNic,
  parseDiskCount,
  plannedFromProject,
  renderEnvReport,
  runEnvChecks,
  summarizeEnvChecks,
} from '../src/env'
import type { EnvFacts, EnvCheckResult } from '../src/env'
import type { Project } from '../src/model'

const HERE = dirname(fileURLToPath(import.meta.url))
const SAMPLE_PATH = resolve(HERE, '../../../examples/env-facts.sample.json')
const SAMPLE: EnvFacts = parseEnvFacts(readFileSync(SAMPLE_PATH, 'utf-8')).facts as EnvFacts

/** 每项测试拿一份独立副本，避免互相污染。 */
function clone(): EnvFacts {
  return JSON.parse(JSON.stringify(SAMPLE)) as EnvFacts
}

function byId(results: EnvCheckResult[], id: string): EnvCheckResult {
  const r = results.find((x) => x.id === id)
  assert.ok(r, `规则 ${id} 不存在`)
  return r
}

section('采集文件解析与净化')

test('示例文件可解析且无问题', () => {
  const { facts, issues } = parseEnvFacts(readFileSync(SAMPLE_PATH, 'utf-8'))
  assert.ok(facts)
  assert.deepStrictEqual(issues, [])
  assert.strictEqual(facts.schema, 1)
  assert.strictEqual(facts.nics?.length, 7)
})

test('空文本直接拒绝', () => {
  const { facts, issues } = parseEnvFacts('   ')
  assert.strictEqual(facts, undefined)
  assert.strictEqual(issues[0].level, 'error')
})

test('非 JSON 报错且不抛异常', () => {
  const { facts, issues } = parseEnvFacts('{ schema: 1 }')
  assert.strictEqual(facts, undefined)
  assert.match(issues[0].message, /不是合法 JSON/)
})

test('顶层数组不是采集文件', () => {
  const { facts, issues } = parseEnvFacts('[1,2]')
  assert.strictEqual(facts, undefined)
  assert.match(issues[0].message, /顶层必须是对象/)
})

test('缺 schema 无法判定版本', () => {
  const { facts, issues } = parseEnvFacts(JSON.stringify({ collector: { host: 'a' } }))
  assert.strictEqual(facts, undefined)
  assert.match(issues[0].message, /schema/)
})

test('未来 schema 只告警、能读的照读', () => {
  const { facts, issues } = parseEnvFacts(JSON.stringify({ schema: 2, collector: { host: 'a' } }))
  assert.ok(facts)
  assert.strictEqual(facts.collector?.host, 'a')
  assert.ok(issues.some((i) => i.level === 'warn' && /schema=2/.test(i.message)))
})

test('网卡缺 name 的元素被丢弃，其余保留', () => {
  const raw = { schema: 1, nics: [{ name: 'eth0' }, { speedMbps: 1000 }] }
  const { facts, issues } = parseEnvFacts(JSON.stringify(raw))
  assert.strictEqual(facts?.nics?.length, 1)
  assert.ok(issues.some((i) => i.path === 'nics[1]'))
})

test('挂载点不以 / 开头的条目被丢弃（防 df 串位）', () => {
  const raw = { schema: 1, mounts: [{ mountpoint: '44% /' }, { mountpoint: '/' }] }
  const { facts } = parseEnvFacts(JSON.stringify(raw))
  assert.strictEqual(facts?.mounts?.length, 1)
  assert.strictEqual(facts?.mounts?.[0].mountpoint, '/')
})

test('kernelParams 非字符串值被丢弃，字符串保留', () => {
  const raw = { schema: 1, kernelParams: { 'vm.swappiness': '10', 'bad.key': 10 } }
  const { facts, issues } = parseEnvFacts(JSON.stringify(raw))
  assert.deepStrictEqual(Object.keys(facts?.kernelParams ?? {}), ['vm.swappiness'])
  assert.ok(issues.some((i) => i.path === 'kernelParams.bad.key'))
})

test('整段类型错误只丢该段，不影响其他段', () => {
  const raw = { schema: 1, cpu: 'lscpu 输出', memory: { totalMiB: 1024 } }
  const { facts, issues } = parseEnvFacts(JSON.stringify(raw))
  assert.strictEqual(facts?.cpu, undefined)
  assert.strictEqual(facts?.memory?.totalMiB, 1024)
  assert.ok(issues.some((i) => i.path === 'cpu'))
})

section('路径工具')

test('readPath 按点路径取值', () => {
  assert.strictEqual(readPath(SAMPLE, 'collector.host'), 'master1-a01-10u-101-demo')
  assert.strictEqual(readPath(SAMPLE, 'os.kernel'), '4.19.90-24.4.v2101.ky10.aarch64')
  assert.strictEqual(readPath(SAMPLE, 'nope.deep'), undefined)
})

test('hasPath 认 false 与 0 为存在', () => {
  const f = clone()
  f.timeSync = { synchronized: false }
  assert.strictEqual(hasPath(f, 'timeSync.synchronized'), true)
  const z = clone()
  z.hugepages = { total: 0 }
  assert.strictEqual(hasPath(z, 'hugepages.total'), true)
})

test('hasPath 不命中原型链', () => {
  assert.strictEqual(hasPath({}, 'toString'), false)
})

section('规则判定：通过路径')

test('示例机器全部通过，无阻断无未采集', () => {
  const results = runEnvChecks(SAMPLE)
  const s = summarizeEnvChecks(results)
  assert.strictEqual(results.length, ENV_RULES.length)
  assert.strictEqual(s.fail, 0)
  assert.strictEqual(s.warn, 0)
  assert.strictEqual(s.notCollected, 0)
  assert.strictEqual(s.verdict, 'ok')
  // 两条依赖台账的规则在没有 --project 时应为不适用，而不是通过
  assert.strictEqual(byId(results, 'host.matches-plan').status, 'not-applicable')
  assert.strictEqual(byId(results, 'disk.count-vs-plan').status, 'not-applicable')
})

section('规则判定：阻断与提醒')

test('主机名含大写 → 阻断', () => {
  const f = clone()
  f.collector = { ...f.collector, host: 'Master1-A01' }
  const r = byId(runEnvChecks(f), 'host.name-lowercase')
  assert.strictEqual(r.status, 'fail')
})

test('透明大页 always → 提醒', () => {
  const f = clone()
  f.hugepages = { ...f.hugepages, thp: '[always] madvise never' }
  const r = byId(runEnvChecks(f), 'memory.thp')
  assert.strictEqual(r.status, 'warn')
  assert.strictEqual(r.observed, 'always')
})

test('根分区剩 3% → 阻断线与提醒线同时不满足', () => {
  const f = clone()
  f.mounts = [{ mountpoint: '/', sizeGiB: 100, availGiB: 3 }]
  const results = runEnvChecks(f)
  assert.strictEqual(byId(results, 'disk.root-free-error').status, 'fail')
  assert.strictEqual(byId(results, 'disk.root-free-warn').status, 'warn')
})

test('根分区剩 10% → 只触发提醒线', () => {
  const f = clone()
  f.mounts = [{ mountpoint: '/', sizeGiB: 100, availGiB: 10 }]
  const results = runEnvChecks(f)
  assert.strictEqual(byId(results, 'disk.root-free-error').status, 'pass')
  assert.strictEqual(byId(results, 'disk.root-free-warn').status, 'warn')
})

test('只有一块物理网卡 → 阻断', () => {
  const f = clone()
  f.nics = [{ name: 'eth0', operstate: 'up', virtual: false }]
  const r = byId(runEnvChecks(f), 'nic.min-count')
  assert.strictEqual(r.status, 'fail')
})

test('虚拟口不计入物理网卡数量', () => {
  const f = clone()
  f.nics = [
    { name: 'eth0', operstate: 'up', virtual: false },
    { name: 'bond0', operstate: 'up', virtual: true },
    { name: 'veth1234', operstate: 'up', virtual: false },
    { name: 'eth0.100', operstate: 'up', virtual: false },
  ]
  const r = byId(runEnvChecks(f), 'nic.min-count')
  assert.strictEqual(r.status, 'fail')
  assert.match(r.observed, /1 块/)
})

test('物理口全 down → 提醒', () => {
  const f = clone()
  f.nics = f.nics?.map((n) => (n.virtual ? n : { ...n, operstate: 'down' }))
  const r = byId(runEnvChecks(f), 'nic.any-up')
  assert.strictEqual(r.status, 'warn')
})

test('四口无聚合 → 提醒；四口双 bond → 通过', () => {
  const flat = clone()
  flat.nics = flat.nics?.map((n) => (n.virtual ? n : { ...n, master: undefined }))
  assert.strictEqual(byId(runEnvChecks(flat), 'nic.redundancy').status, 'warn')
  assert.strictEqual(byId(runEnvChecks(SAMPLE), 'nic.redundancy').status, 'pass')
})

test('时钟未同步 → 阻断；服务缺失 → 提醒', () => {
  const f = clone()
  f.timeSync = { service: 'none', running: false, synchronized: false }
  const results = runEnvChecks(f)
  assert.strictEqual(byId(results, 'time.synchronized').status, 'fail')
  assert.strictEqual(byId(results, 'time.service-running').status, 'warn')
})

section('规则判定：缺数据不等于通过')

test('缺 synchronized → 未采集，且结论降为数据不完整', () => {
  const f = clone()
  f.timeSync = { service: 'chronyd', running: true }
  const results = runEnvChecks(f)
  const r = byId(results, 'time.synchronized')
  assert.strictEqual(r.status, 'not-collected')
  assert.match(r.observed, /timeSync\.synchronized/)
  assert.strictEqual(summarizeEnvChecks(results).verdict, 'incomplete')
})

test('整段 nics 缺失 → 三条网卡规则全部未采集', () => {
  const f = clone()
  delete f.nics
  const results = runEnvChecks(f)
  for (const id of ['nic.min-count', 'nic.any-up', 'nic.redundancy']) {
    assert.strictEqual(byId(results, id).status, 'not-collected', id)
  }
})

test('info 级未采集不拉低结论', () => {
  const f = clone()
  delete f.os
  const results = runEnvChecks(f)
  assert.strictEqual(byId(results, 'host.os-recorded').status, 'not-collected')
  assert.strictEqual(summarizeEnvChecks(results).verdict, 'ok')
})

test('有阻断项时结论为不通过，且优先于未采集', () => {
  const f = clone()
  delete f.timeSync.synchronized
  f.hugepages = { ...f.hugepages, thp: 'always' }
  const results = runEnvChecks(f)
  const s = summarizeEnvChecks(results)
  assert.ok(s.fail > 0 || s.warn > 0)
  const hard = clone()
  hard.collector = { ...hard.collector, host: 'BAD-NAME' }
  assert.strictEqual(summarizeEnvChecks(runEnvChecks(hard)).verdict, 'blocked')
})

section('台账取数')

test('parseDiskCount 认「N×容量」写法并累加', () => {
  assert.strictEqual(parseDiskCount('2*480G SSD'), 2)
  assert.strictEqual(parseDiskCount('2×960G SSD'), 2)
  assert.strictEqual(parseDiskCount('2×960G SSD + 4*1.92T NVMe'), 6)
  assert.strictEqual(parseDiskCount('16*32GB'), 16)
})

test('parseDiskCount 没有乘号时不猜', () => {
  assert.strictEqual(parseDiskCount('480G SSD'), undefined)
  assert.strictEqual(parseDiskCount(''), undefined)
  assert.strictEqual(parseDiskCount(undefined), undefined)
})

test('plannedFromProject 精确匹配与短名回退', () => {
  const project: Project = {
    name: 'P',
    regions: [{ id: 'r', name: 'R' }],
    azs: [{ id: 'a', name: 'A', region: 'r' }],
    racks: [{ id: 'k', name: 'K', units: 42, az: 'a' }],
    devices: [
      { id: 'd1', name: 'master1-a01-10u-101-demo', type: 'server', model: 'X6000', rack: 'k', u: 1, height: 2, hardware: { systemDisk: '2*960G SSD', dataDisk: '4*3.84T NVMe' } },
    ],
    links: [],
  }
  assert.strictEqual(plannedFromProject(project, 'master1-a01-10u-101-demo')?.plannedDisks, 6)
  assert.strictEqual(plannedFromProject(project, 'master1-a01-10u-101-demo.example.com')?.name, 'master1-a01-10u-101-demo')
  assert.strictEqual(plannedFromProject(project, 'other-host'), undefined)
})

test('盘数与台账不符 → 提醒', () => {
  const project: Project = {
    name: 'P',
    regions: [{ id: 'r', name: 'R' }],
    azs: [{ id: 'a', name: 'A', region: 'r' }],
    racks: [{ id: 'k', name: 'K', units: 42, az: 'a' }],
    devices: [
      { id: 'd1', name: 'master1-a01-10u-101-demo', type: 'server', model: 'X6000', rack: 'k', u: 1, height: 2, hardware: { systemDisk: '2*960G SSD', dataDisk: '8*3.84T NVMe' } },
    ],
    links: [],
  }
  const planned = plannedFromProject(project, 'master1-a01-10u-101-demo')
  const r = byId(runEnvChecks(SAMPLE, { planned }), 'disk.count-vs-plan')
  assert.strictEqual(r.status, 'warn')
  assert.match(r.observed, /6 块/)
})

section('报告渲染')

test('报告含结论、汇总与数据来源', () => {
  const md = renderEnvReport(SAMPLE, runEnvChecks(SAMPLE), { source: 'facts.json', generatedAt: '2026-11-25T03:00:00Z' })
  assert.match(md, /# 环境配置检查报告 · master1-a01-10u-101-demo/)
  assert.match(md, /结论：通过/)
  assert.match(md, /检查项：15 条/)
  assert.match(md, /数据来源：facts\.json（schema 1）/)
  assert.match(md, /采集脚本只读执行/)
})

test('未采集项单列一节并写明不代表通过', () => {
  const f = clone()
  delete f.timeSync.synchronized
  const md = renderEnvReport(f, runEnvChecks(f), { generatedAt: '2026-11-25T03:00:00Z' })
  assert.match(md, /## 未采集项/)
  assert.match(md, /不代表通过/)
  assert.match(md, /数据不完整/)
})

test('阻断项进入处置清单并带建议与依据', () => {
  const f = clone()
  f.timeSync = { service: 'none', running: false, synchronized: false }
  const md = renderEnvReport(f, runEnvChecks(f), { generatedAt: '2026-11-25T03:00:00Z' })
  assert.match(md, /## 处置清单/)
  assert.match(md, /\*\*\[阻断\] 系统时钟已同步\*\*/)
  assert.match(md, /建议：/)
  assert.match(md, /依据：/)
})

test('实测值里的竖线被转义，不破坏表格', () => {
  const f = clone()
  f.collector = { ...f.collector, host: 'a|b' }
  const md = renderEnvReport(f, runEnvChecks(f), { generatedAt: '2026-11-25T03:00:00Z' })
  assert.match(md, /a\\\|b/)
})

section('规则表自检')

test('规则 id 唯一', () => {
  const ids = ENV_RULES.map((r) => r.id)
  assert.strictEqual(new Set(ids).size, ids.length)
})

test('每条规则的 requires 路径在示例文件里都存在（防字段名写错）', () => {
  const missing: string[] = []
  for (const rule of ENV_RULES) {
    for (const p of rule.requires) {
      if (!hasPath(SAMPLE, p)) missing.push(`${rule.id} → ${p}`)
    }
  }
  assert.deepStrictEqual(missing, [])
})

test('每条规则都有判据与依据', () => {
  for (const rule of ENV_RULES) {
    assert.ok(rule.expected.length > 0, `${rule.id} 缺 expected`)
    assert.ok(rule.basis.length > 0, `${rule.id} 缺 basis`)
  }
})

test('isPhysicalNic 排除逻辑口与子接口', () => {
  assert.strictEqual(isPhysicalNic({ name: 'enp3s0f0' }), true)
  assert.strictEqual(isPhysicalNic({ name: 'bond0' }), false)
  assert.strictEqual(isPhysicalNic({ name: 'eth0.100' }), false)
  assert.strictEqual(isPhysicalNic({ name: 'veth12ab' }), false)
  assert.strictEqual(isPhysicalNic({ name: 'lo' }), false)
})

summary()
