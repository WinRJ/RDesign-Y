// 第 2 步回归：网段规划与台账字段的校验
//
// 这些断言盯的是「规划口径」而不是「代码能跑」：网关跑到网段外、终结设备拼错、
// 管理 IP 两个来源不一致，都是生成时看不出错、交付到现场才炸的那类问题。

import assert from 'node:assert'
import { test, section, summary } from './harness'
import { sampleProject, type Project } from '../src/model'
import { validateProject, parseProject, projectToYaml } from '../src/yaml'
import { inCidr, parseIpCidr, parseIpv4, sameSubnet } from '../src/ip'

const errs = (p: Project) => validateProject(p).filter((i) => i.level === 'error').map((i) => i.message)
const hasMsg = (p: Project, frag: string) => assert.ok(errs(p).some((m) => m.includes(frag)), `应报含「${frag}」的 error，实际：${errs(p).join(' | ')}`)

section('IPv4 / CIDR 纯函数')

test('parseIpv4 拒绝空段、字母、越界，容忍首尾空格', () => {
  assert.strictEqual(parseIpv4('10.0.0.1'), 0x0a000001)
  assert.strictEqual(parseIpv4(' 10.0.0.1 '), 0x0a000001)
  for (const bad of ['10..0.1', '10.0.0.1x', '10.0.0.256', '10.0.0', '10.0.0.1.2', '', '010.0.0.1']) {
    assert.strictEqual(parseIpv4(bad), undefined, `${bad} 应判非法`)
  }
})

test('parseIpCidr 必须带前缀，前缀 0~32', () => {
  assert.deepStrictEqual(parseIpCidr('192.168.10.7/24'), { network: 0xc0a80a00, prefix: 24 })
  assert.deepStrictEqual(parseIpCidr('0.0.0.0/0'), { network: 0, prefix: 0 })
  for (const bad of ['192.168.10.7', '192.168.10.7/33', '192.168.10.7/-1', '192.168.10/24']) {
    assert.strictEqual(parseIpCidr(bad), undefined, `${bad} 应判非法`)
  }
})

test('inCidr 用解析后的网络地址比较，不受输入空格影响', () => {
  assert.strictEqual(inCidr('192.168.10.11', '192.168.10.0/24'), true)
  assert.strictEqual(inCidr('192.168.11.1', '192.168.10.0/24'), false)
  assert.strictEqual(inCidr(' 192.168.10.11 ', ' 192.168.10.0/24 '), true)
  assert.strictEqual(inCidr('192.168.10.11', '192.168.10.0/xx'), false)
})

test('sameSubnet 与校验器共用一套判定', () => {
  assert.strictEqual(sameSubnet('10.0.0.1', '10.0.0.254', 24), true)
  assert.strictEqual(sameSubnet('10.0.1.1', '10.0.0.254', 24), false)
  assert.strictEqual(sameSubnet('10.0.0.1', '10.0.0.2', 32), false)
})

section('网段规划校验')

test('示例项目 0 error（网段与设备自洽）', () => {
  assert.deepStrictEqual(errs(sampleProject()), [])
})

test('网关不在网段内 → error', () => {
  const p = sampleProject()
  p.networks![0].gateway = '192.168.99.1'
  hasMsg(p, '不在')
})

test('终结设备按主机名匹配，拼写/大小写不同即 error', () => {
  const p = sampleProject()
  p.networks![0].terminatedBy = 'sw-core-01' // 设备名是大写 SW-CORE-01
  hasMsg(p, '终结设备')
})

test('plane 非法 / VLAN 越界 / cidr 缺前缀 → error', () => {
  const a = sampleProject()
  a.networks![0].plane = 'guest' as never
  hasMsg(a, 'plane 非法')

  const b = sampleProject()
  b.networks![0].vlan = 4095
  hasMsg(b, 'VLAN 越界')

  const c = sampleProject()
  c.networks![0].cidr = '10.10.0.0'
  hasMsg(c, 'cidr 非法')
})

test('networks 不是数组 → parseProject 阻断', () => {
  const p = sampleProject() as unknown as Record<string, unknown>
  p.networks = {}
  const r = parseProject(JSON.stringify(p))
  assert.ok(r.issues.some((i) => i.level === 'error' && i.message.includes('networks 必须是数组')))
})

section('台账字段校验')

test('mgmtIp 与 ips.mgmt 冲突 → error，不替规划方挑一个', () => {
  const p = sampleProject()
  p.devices[0].ips = { mgmt: '10.255.0.99' }
  hasMsg(p, '两个不同取值')
})

test('ips 的键必须是已知平面，未知键不会被静默忽略', () => {
  const p = sampleProject()
  p.devices[5].ips = { guest: '192.168.50.10' } as never
  hasMsg(p, '未知平面')
})

test('非法 IP 在管理口 / 多平面 / BMC 都拦下', () => {
  const a = sampleProject()
  a.devices[0].mgmtIp = '10.999.0.1'
  hasMsg(a, '管理 IP 格式非法')

  const b = sampleProject()
  b.devices[5].ips = { 'biz-inner': 'oops' }
  hasMsg(b, 'IP 格式非法')

  const c = sampleProject()
  c.devices[5].bmc = { ip: '300.1.1.1' }
  hasMsg(c, '带外管理 IP 格式非法')
})

test('往返 YAML：新增字段不丢（机房在 Rack，台账在 Device）', () => {
  const p = sampleProject()
  const text = projectToYaml(p)
  const again = parseProject(text)
  assert.strictEqual(again.project?.racks[0].datacenter, '中卫 A 楼')
  assert.strictEqual(again.project?.devices[5].hardware?.cpu, '2×鲲鹏920 5250 48Core')
  assert.strictEqual(again.project?.devices[5].bmc?.user, 'Administrator')
  assert.strictEqual(again.project?.devices[5].ips?.['biz-inner'], '192.168.10.11')
  assert.strictEqual(again.project?.networks?.[0].terminatedBy, 'SW-CORE-01')
  // 链路长度：可选，但写了就得原样回来（接线表按它出数）
  const byId = new Map(again.project?.links.map((l) => [l.id, l]))
  assert.strictEqual(byId.get('lk-1')?.lengthM, 3)
  assert.strictEqual(byId.get('lk-4')?.lengthM, undefined, '示例里没勘测的那条不该被补上')
})

test('链路长度：0/负数/毫米当米填都拦下', () => {
  for (const bad of [0, -3, 12000]) {
    const p = sampleProject()
    p.links[0].lengthM = bad
    hasMsg(p, '链路 lk-1 的长度')
  }
  // 0.5m 是机柜内短跳线的真实规格，不能被当成非法
  const ok = sampleProject()
  ok.links[0].lengthM = 0.5
  assert.deepStrictEqual(errs(ok), [])
})

summary()
