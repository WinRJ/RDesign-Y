// 设备目录测试：厂商下拉必须覆盖所有已支持配置生成的厂商
// 背景（2026-11-23）：switch/ 域已支持五家，但 catalog 只列了四家交换机厂商，
// 且表单选择厂商时不写 device.vendor，导致任何厂商都按华为出语法。

import assert from 'node:assert'
import {
  DEVICE_CATEGORIES,
  findRoleOption,
  findVendorOption,
  getCategoryByType,
  isConfiguredSwitchRole,
  modelsOf,
  rolesOf,
  unlistedNoteOf,
  isModelListed,
} from '../src/catalog'
import { SWITCH_ROLES } from '../src/switch'
import { getProfile } from '../src/vendors'
import { getSwitchGenerator, registeredSwitchVendors } from '../src/switch'
import { vendorCapability } from '../src/capability'
import { validateProject } from '../src/yaml'
import { sampleProject } from '../src/model'
import { section, summary, test } from './harness'

section('目录完整性')

test('交换机类目的厂商覆盖全部已注册的交换机配置生成器', () => {
  const sw = getCategoryByType('switch')
  const ids = sw.vendors.map((v) => v.vendorId).filter(Boolean) as string[]
  for (const id of registeredSwitchVendors()) {
    assert.ok(ids.includes(id), `交换机目录缺少厂商 ${id}（已支持配置生成却选不到）`)
  }
})

test('交换机类目包含迈普与中兴（中文名与 id 均需存在）', () => {
  const sw = getCategoryByType('switch')
  const maipu = sw.vendors.find((v) => v.vendorId === 'maipu')
  const zte = sw.vendors.find((v) => v.vendorId === 'zte')
  assert.strictEqual(maipu?.vendor, '迈普')
  assert.strictEqual(zte?.vendor, '中兴')
})

test('每个类目内厂商中文名不重复', () => {
  for (const cat of DEVICE_CATEGORIES) {
    const labels = cat.vendors.map((v) => v.vendor)
    assert.strictEqual(new Set(labels).size, labels.length, `类目 ${cat.id} 存在重复厂商名`)
  }
})

test('同一 vendorId 不映射到两个中文名', () => {
  const seen = new Map<string, string>()
  for (const cat of DEVICE_CATEGORIES) {
    for (const v of cat.vendors) {
      if (!v.vendorId) continue
      const prev = seen.get(v.vendorId)
      if (prev) assert.strictEqual(prev, v.vendor, `vendorId ${v.vendorId} 对应了「${prev}」与「${v.vendor}」`)
      seen.set(v.vendorId, v.vendor)
    }
  }
})

test('vendorId 一律小写（getProfile 按小写查表）', () => {
  for (const cat of DEVICE_CATEGORIES) {
    for (const v of cat.vendors) {
      if (!v.vendorId) continue
      assert.strictEqual(v.vendorId, v.vendorId.toLowerCase(), `${v.vendor} 的 vendorId 含大写`)
    }
  }
})

section('厂商定位')

test('findVendorOption 同时支持模板 id 与中文名', () => {
  const sw = getCategoryByType('switch')
  assert.strictEqual(findVendorOption(sw, 'zte')?.vendor, '中兴')
  assert.strictEqual(findVendorOption(sw, '中兴')?.vendor, '中兴')
  assert.strictEqual(findVendorOption(sw, 'HUAWEI')?.vendor, '华为')
  assert.strictEqual(findVendorOption(sw, ''), undefined)
  assert.strictEqual(findVendorOption(sw, undefined), undefined)
  assert.strictEqual(findVendorOption(sw, '不存在的厂商'), undefined)
})

test('厂商别名定位到同一条目：子品牌与旧名不能各占一条', () => {
  assert.strictEqual(findVendorOption(getCategoryByType('server'), '联想开天')?.vendor, '联想')
  assert.strictEqual(findVendorOption(getCategoryByType('switch'), '华三')?.vendor, '新华三')
  assert.strictEqual(findVendorOption(getCategoryByType('server'), 'UNIS')?.vendor, '紫光恒越')
})

test('信创三家已入库：中科曙光 / 紫光恒越 / 融智通', () => {
  const srv = getCategoryByType('server')
  const sw = getCategoryByType('switch')
  assert.ok(modelsOf('server', '中科曙光').some((m) => m.model === 'X785-G30'))
  assert.ok(modelsOf('server', '紫光恒越').some((m) => m.model === 'R3911 G6'))
  assert.ok(modelsOf('switch', '融智通').some((m) => m.model === 'RZ0803-H24T4XCA'))
  // 没有配置模板的厂商不得凭空获得 vendorId，否则派生阶段会按它出命令
  assert.strictEqual(findVendorOption(srv, '中科曙光')?.vendorId, undefined)
  assert.strictEqual(findVendorOption(srv, '紫光恒越')?.vendorId, undefined)
  assert.strictEqual(findVendorOption(sw, '融智通')?.vendorId, undefined)
})

test('中科可控与中科曙光是两个条目，不互为别名', () => {
  const srv = getCategoryByType('server')
  const suma = findVendorOption(srv, '中科可控')
  const sugon = findVendorOption(srv, '中科曙光')
  assert.ok(suma && sugon, '两个登记主体都要能查到')
  assert.notStrictEqual(suma, sugon)
})

test('五家交换机厂商在两个注册表中至少能查到其一', () => {
  for (const id of ['huawei', 'h3c', 'maipu', 'ruijie', 'zte']) {
    const supported = getProfile(id) !== undefined || getSwitchGenerator(id) !== undefined
    assert.ok(supported, `${id} 在 vendors/ 与 switch/ 两个注册表中都查不到`)
  }
})

section('角色')

test('交换机角色覆盖配置域全部角色，并标为已有配置规则', () => {
  const roles = rolesOf('switch')
  for (const role of SWITCH_ROLES) {
    const found = roles.find((r) => r.id === role)
    assert.ok(found, `交换机类目缺少角色 ${role}`)
    assert.strictEqual(found.switchConfigured, true, `${role} 应标 switchConfigured`)
    assert.ok(isConfiguredSwitchRole(role))
  }
})

test('LLD 规划层角色进清单但标为未覆盖配置规则', () => {
  for (const role of ['MASW', 'VASW', 'StorSASW', 'StorCASW', 'BMASW', 'PlatformSecASW', 'TenantSecASW', 'AI-SW', 'BR']) {
    const found = findRoleOption(getCategoryByType('switch'), role)
    assert.ok(found, `交换机类目缺少 LLD 角色 ${role}`)
    assert.strictEqual(found.switchConfigured, false, `${role} 不应标为已有配置规则`)
    assert.strictEqual(isConfiguredSwitchRole(role), false)
  }
})

test('角色查找大小写不敏感，支持中文标签，未知角色返回 undefined', () => {
  const sw = getCategoryByType('switch')
  assert.strictEqual(findRoleOption(sw, 'asw')?.id, 'ASW')
  assert.strictEqual(findRoleOption(sw, 'StorSASW')?.id, 'StorSASW')
  assert.strictEqual(findRoleOption(sw, '接入交换机（Leaf）')?.id, 'ASW')
  assert.strictEqual(findRoleOption(sw, '不存在的角色'), undefined)
  assert.strictEqual(findRoleOption(sw, ''), undefined)
})

test('服务器角色取自 LLD：master / network / xgw / compute / ebs / oss 齐全', () => {
  const ids = rolesOf('server').map((r) => r.id)
  for (const role of ['master', 'network', 'xgw', 'compute', 'aicompute', 'bm', 'bmgateway', 'ebs', 'efs', 'oss']) {
    assert.ok(ids.includes(role), `服务器类目缺少角色 ${role}`)
  }
})

test('安全设备角色覆盖 LLD 的功能组件（防火墙分域、堡垒机、日志审计、漏扫、密码机）', () => {
  const ids = rolesOf('firewall').map((r) => r.id)
  for (const role of ['egress-fw', 'dx-fw', 'mgmt-fw', 'ops-fw', 'waf', 'bastion', 'log-audit', 'vuln-scan', 'hsm']) {
    assert.ok(ids.includes(role), `安全设备类目缺少角色 ${role}`)
  }
})

test('每个类目都有角色，且角色 id 在类目内不重复', () => {
  for (const cat of DEVICE_CATEGORIES) {
    assert.ok(cat.roles.length > 0, `类目 ${cat.id} 没有角色清单`)
    const ids = cat.roles.map((r) => r.id)
    assert.strictEqual(new Set(ids).size, ids.length, `类目 ${cat.id} 角色 id 重复`)
    for (const r of cat.roles) assert.ok(r.label, `角色 ${r.id} 缺少中文标签`)
  }
})

section('型号')

test('每个厂商至少一个型号，型号非空且类目内不重复', () => {
  for (const cat of DEVICE_CATEGORIES) {
    const seen = new Set<string>()
    for (const v of cat.vendors) {
      assert.ok(v.models.length > 0, `${cat.label}/${v.vendor} 没有型号`)
      for (const m of v.models) {
        assert.ok(m.model.trim(), `${cat.label}/${v.vendor} 存在空型号`)
        assert.ok(!seen.has(m.model), `${cat.label} 型号重复：${m.model}`)
        seen.add(m.model)
        if (m.height !== undefined) {
          assert.ok(Number.isInteger(m.height) && m.height >= 1 && m.height <= 42, `${m.model} 的高度不合理：${m.height}`)
        }
      }
    }
  }
})

test('LLD 与厂商官方规格里的型号已入库（抽查）', () => {
  const expect: Array<[string, string, string]> = [
    // [类目 type, 厂商 id, 型号]
    ['switch', 'huawei', 'CE6885-48YS8CQ'], // LLD-B
    ['switch', 'huawei', 'CloudEngine XH9210-32DQ'], // LLD-B 智算参数面
    ['switch', 'h3c', 'S6850-56HF'], // LLD-A
    ['switch', 'h3c', 'S12508G-AF'], // H3C 官方目录
    ['switch', 'ruijie', 'RG-N18006-XH'], // LLD-C
    ['switch', 'maipu', 'MyPower S5830-56XQFP'], // 迈普数据表
    ['switch', 'zte', 'ZXR10 5960X-56QU-HF'], // 中兴规格页
    ['server', 'sugon', 'H620-G30'], // LLD-A
    ['server', 'huakun', 'HuaKun AT3500 G3'], // LLD-B
    ['server', 'inspur', 'CS5280F3'], // LLD-C
    ['firewall', 'dipu', 'FW1000-TE-HGC'], // LLD-A
    ['firewall', 'qianxin', 'S3300-VSS20'], // LLD-C 漏扫
    ['other', 'ruijie', 'RG-RSR77-XA-03'], // LLD-C 出口路由器
  ]
  for (const [type, vendor, model] of expect) {
    const list = modelsOf(type as never, vendor).map((m) => m.model)
    assert.ok(list.includes(model), `${vendor} 缺型号 ${model}`)
  }
})

test('五家交换机厂商的型号不再是空壳（每家有具体 SKU）', () => {
  for (const vendor of ['huawei', 'h3c', 'maipu', 'ruijie', 'zte']) {
    const list = modelsOf('switch', vendor)
    assert.ok(list.length >= 3, `${vendor} 交换机型号只有 ${list.length} 个`)
    assert.ok(
      list.every((m) => !m.model.includes('系列')),
      `${vendor} 仍用「系列」占位，应给具体型号`,
    )
  }
})

test('modelsOf 未收录厂商返回空数组而不是编造', () => {
  assert.deepStrictEqual(modelsOf('switch', 'nokia'), [])
  assert.deepStrictEqual(modelsOf('switch', undefined), [])
})

section('厂商能力分级')

test('vendorCapability 区分三种能力层级', () => {
  assert.strictEqual(vendorCapability('huawei'), 'link') // 有链路模板
  assert.strictEqual(vendorCapability('h3c'), 'switch-only') // 只有默认标准配置
  assert.strictEqual(vendorCapability('zte'), 'switch-only')
  assert.strictEqual(vendorCapability('cisco'), 'none') // 仅规划，无模板
  assert.strictEqual(vendorCapability('dell'), 'none')
  assert.strictEqual(vendorCapability(undefined), 'link') // 缺省按华为处理
})

test('能力分级与目录中的交换机厂商一致（不允许“能选却判 none”）', () => {
  const sw = getCategoryByType('switch')
  for (const v of sw.vendors) {
    if (!v.vendorId) continue
    if (v.vendorId === 'cisco') continue // 思科：目录可规划，明确无模板
    assert.notStrictEqual(
      vendorCapability(v.vendorId),
      'none',
      `${v.vendor}（${v.vendorId}）在目录里可选，却被判定为无模板`,
    )
  }
})


section('目录外取值')

test('未收录厂商/型号被点名，清单内不误报', () => {
  const d = sampleProject().devices.find((x) => x.type === 'server')
  assert.ok(d, '示例项目要有服务器')
  assert.strictEqual(unlistedNoteOf(d), undefined)
  assert.strictEqual(unlistedNoteOf({ ...d, model: 'Z9-不存在-9000' }), '型号未收录')
  assert.strictEqual(unlistedNoteOf({ ...d, vendor: '不存在的厂商' }), '厂商未收录')
})

test('型号比对忽略大小写与首尾空格，不因 Excel 写法不同误报', () => {
  const d = sampleProject().devices.find((x) => x.type === 'switch')
  assert.ok(d)
  assert.strictEqual(isModelListed(d.type, d.vendor, `  ${d.model.toLowerCase()}  `), true)
})

test('厂商未填按华为处理：不因为没填厂商就跳过型号检查', () => {
  assert.strictEqual(isModelListed('server', undefined, '2288H V6'), true)
  assert.strictEqual(isModelListed('server', undefined, 'Z9-不存在-9000'), false)
})

test('厂商在目录内时按该厂商的型号库判断，不跨厂商命中', () => {
  assert.strictEqual(isModelListed('server', '中科曙光', 'X785-G30'), true)
  assert.strictEqual(isModelListed('server', '中科曙光', 'X999-没录过'), false)
  // 华为服务器型号不能因为是华为就放过：类别不同，型号库也不同
  assert.strictEqual(isModelListed('server', '华为', 'CE6885-48YS8CQ'), false)
})

test('validateProject 对目录外型号只 warn 不 error', () => {
  const p = structuredClone(sampleProject())
  const d = p.devices.find((x) => x.type === 'server')
  assert.ok(d)
  d.model = 'Z9-不存在-9000'
  const issues = validateProject(p)
  assert.ok(issues.some((i) => i.level === 'warn' && i.message.includes('不在厂商')), '要告警点名')
  assert.ok(!issues.some((i) => i.level === 'error' && i.message.includes('Z9-不存在-9000')), '不能阻断')
})

summary()
