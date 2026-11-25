// 参考配置核对 —— 解析真实上线配置的 VLAN/三层/路由行，与最佳实践归属规则比对
//
// 为什么需要它：`best-practice.ts` 的归属规则是从两份最佳实践文档推出来的，
// 而项目现场真正刷上去的是另一套文本配置。两者一旦漂移，代码里再多的单测也只能证明
// “自洽”，不能证明“对”。本模块把真实配置拉进来做对照，差异逐条列出。
//
// 刻意只解析结构性行（vlan / interface Vlanif / ospf / bgp / sysname），
// 口令、团体名、密钥一律不读——这些行在原文件里存在，但解析器不碰、更不写进任何输出。

import { SWITCH_ROLES, type AswKind, type NetPlane, type NetworkStructure, type SwitchRole } from './types'
import { vlanSpec, vlansFor } from './best-practice'

/** 一台设备配置里与 VLAN 归属相关的部分 */
export interface ParsedVrpConfig {
  sysname?: string
  /** `vlan batch` 与 `vlan N` 块合并后的编号清单（升序） */
  vlanIds: number[]
  /** 只记录了 `name` 的 VLAN（`vlan 909` 块里的 name 行） */
  vlanNames: Array<{ id: number; name: string }>
  /** 三层接口 */
  vlanifs: Array<{ vlan: number; ip?: string; prefix?: number; ospfP2p: boolean }>
  ospfPid?: number
  ospfRouterId?: string
  bgpAs?: number
}

/** 点分掩码 → 前缀长度；非连续掩码返回 undefined，不做“凑一个”的猜测 */
export function maskToPrefix(mask: string): number | undefined {
  const parts = (mask ?? '').trim().split('.')
  if (parts.length !== 4) return undefined
  let bits = 0
  let seenZero = false
  for (const p of parts) {
    const n = Number(p)
    if (!Number.isInteger(n) || n < 0 || n > 255) return undefined
    for (let i = 7; i >= 0; i--) {
      const one = ((n >> i) & 1) === 1
      if (one && seenZero) return undefined // 出现 0 之后又有 1，说明掩码不连续
      if (one) bits++
      else seenZero = true
    }
  }
  return bits
}

/** `vlan batch 92 99 100` / `vlan batch 92 to 95` 里的编号展开 */
function expandVlanTokens(tokens: string[]): number[] {
  const out: number[] = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t === 'to') {
      const from = Number(tokens[i - 1])
      const to = Number(tokens[i + 1])
      if (Number.isInteger(from) && Number.isInteger(to) && to >= from && to - from <= 4094) {
        for (let id = from + 1; id <= to; id++) out.push(id)
        i++
      }
      continue
    }
    const n = Number(t)
    if (Number.isInteger(n) && n > 0 && n <= 4094) out.push(n)
  }
  return out
}

/**
 * 解析华为 VRP 风格配置文本。
 * 不校验语法是否完整——真实配置可能被截断，缺什么就少什么，由调用方判断。
 */
export function parseVrpConfig(text: string): ParsedVrpConfig {
  const result: ParsedVrpConfig = { vlanIds: [], vlanNames: [], vlanifs: [] }
  const ids = new Set<number>()
  let currentVlan: number | undefined
  let currentIf: ParsedVrpConfig['vlanifs'][number] | undefined

  for (const rawLine of (text ?? '').split(/\r?\n/)) {
    const line = rawLine.replace(/\s+$/, '')
    const trimmed = line.trim()
    if (!trimmed) continue
    // `#` 单独成行是分节符；行内 `#` 后面是注释（真实配置里常把口令行注释掉，这里直接忽略该行）
    if (trimmed.startsWith('#')) continue
    const body = trimmed.split('#')[0].trim()
    if (!body) continue

    const sysname = /^sysname\s+(\S+)$/.exec(body)
    if (sysname) {
      result.sysname = sysname[1]
      continue
    }

    const batch = /^vlan batch\s+(.+)$/.exec(body)
    if (batch) {
      for (const id of expandVlanTokens(batch[1].split(/\s+/))) ids.add(id)
      currentVlan = undefined
      continue
    }

    const vlanBlock = /^vlan\s+(\d+)$/.exec(body)
    if (vlanBlock) {
      currentVlan = Number(vlanBlock[1])
      ids.add(currentVlan)
      currentIf = undefined
      continue
    }

    if (currentVlan !== undefined) {
      const name = /^name\s+(\S+)$/.exec(body)
      if (name) {
        result.vlanNames.push({ id: currentVlan, name: name[1] })
        continue
      }
    }

    const iface = /^interface\s+Vlanif(\d+)$/.exec(body)
    if (iface) {
      currentIf = { vlan: Number(iface[1]), ospfP2p: false }
      result.vlanifs.push(currentIf)
      currentVlan = undefined
      continue
    }

    if (currentIf) {
      const ip = /^ip address\s+(\d+\.\d+\.\d+\.\d+)(?:\s+(\d+\.\d+\.\d+\.\d+))?/.exec(body)
      if (ip) {
        currentIf.ip = ip[1]
        if (ip[2]) currentIf.prefix = maskToPrefix(ip[2])
        continue
      }
      if (/^ospf\s+network-type\s+p2p$/i.test(body)) {
        currentIf.ospfP2p = true
        continue
      }
      // Vlanif 之外的 interface 段不解析，但也不提前清空 currentIf：
      // 真实配置里 `interface 100GE1/0/5` 之后的行与 Vlanif 无关，由下面的分支处理
      if (/^interface\s+/.test(body)) {
        currentIf = undefined
        continue
      }
    }

    const ospf = /^ospf\s+(\d+)/.exec(body)
    if (ospf) {
      result.ospfPid = Number(ospf[1])
      const rid = /router-id\s+(\d+\.\d+\.\d+\.\d+)/.exec(body)
      if (rid) result.ospfRouterId = rid[1]
      continue
    }
    const rid = /^router-id\s+(\d+\.\d+\.\d+\.\d+)/.exec(body)
    if (rid && result.ospfPid !== undefined) {
      result.ospfRouterId = rid[1]
      continue
    }
    const bgp = /^bgp\s+(\d+)/.exec(body)
    if (bgp) {
      result.bgpAs = Number(bgp[1])
      continue
    }
  }

  result.vlanIds = [...ids].sort((a, b) => a - b)
  return result
}

/**
 * 从 sysname 里取角色；取不到返回 undefined（不猜）。
 * 只按分隔符切词找角色标记，不要求整套命名合规——真实配置里 `ISW-MGMT-1-M01-42U`
 * 这种带机房/U 位的写法很常见，用严格解析会一律失败，等于放弃核对。
 */
export function roleFromSysname(sysname?: string): SwitchRole | undefined {
  if (!sysname) return undefined
  const tokens = sysname
    .trim()
    .replace(/^([A-Za-z]+)(\d)/, '$1-$2')
    .split(/[-_.]/)
    .filter(Boolean)
  const byLength = [...SWITCH_ROLES].sort((a, b) => b.length - a.length)
  const hit = tokens.find((t) => byLength.includes(t.toUpperCase() as SwitchRole))
  return hit ? (hit.toUpperCase() as SwitchRole) : undefined
}

export interface VlanAuditOptions {
  structure: NetworkStructure
  role: SwitchRole
  plane?: NetPlane
  aswKind?: AswKind
  /** ASW 与 ISW 是否复用同一台设备（决定 VLAN 92 是否进 ISW） */
  collapsed?: boolean
}

export interface VlanAudit {
  /** 按最佳实践该设备应终结的 VLAN */
  expected: number[]
  /** 配置里实际创建的 VLAN */
  actual: number[]
  /** 该有却没有 */
  missing: number[]
  /** 目录内、但不该由该角色终结 */
  extra: number[]
  /** 目录外的编号（如 4001 管理 VLAN、4063 OSPF 互联），属项目自定义，不算错 */
  unknown: number[]
  /**
   * 有 Vlanif 但 VLAN 没进 vlan batch —— 配置自身不完整，刷上去 Vlanif 起不来。
   * VLAN 1 是设备默认 VLAN，不需要也不应该出现在 vlan batch 里，因此不计入。
   */
  undeclaredVlanif: number[]
  /**
   * 应终结集合与实际集合**完全不相交**。
   *
   * 为什么单独标出来：一台设备一个该有的 VLAN 都没配，跟“漏配两三个 VLAN”不是一回事。
   * 前者通常是**规则没覆盖到这台设备所在的平面**（实证：`ISW-MGMT-1/2` 实配只有 4001/4063，
   * 因为管理平面的 ISW 不终结业务 VLAN），或者这台设备还没配业务；
   * 按“缺失”报会让人去补一堆本不该存在的 VLAN。
   *
   * 判定只依据“交集为空”，不依据设备名、不看 sysname，也不推断它属于哪个平面——
   * 结论仍需人看一眼，报告里单列一节，不并入“不一致”。
   */
  noOverlap: boolean
}

/** 比对一台设备的 VLAN 清单与归属规则 */
export function auditVlans(parsed: ParsedVrpConfig, opts: VlanAuditOptions): VlanAudit {
  const expected = vlansFor(opts.structure, opts.role, opts.plane, opts.aswKind, { collapsed: opts.collapsed }).map(
    (v) => v.id,
  )
  const actual = [...parsed.vlanIds]
  const expectedSet = new Set(expected)
  const actualSet = new Set(actual)
  const missing = expected.filter((id) => !actualSet.has(id))
  return {
    expected,
    actual,
    missing,
    extra: actual.filter((id) => expectedSet.size > 0 && !expectedSet.has(id) && vlanSpec(id) !== undefined),
    unknown: actual.filter((id) => vlanSpec(id) === undefined),
    undeclaredVlanif: parsed.vlanifs.map((v) => v.vlan).filter((id) => id !== 1 && !actualSet.has(id)),
    noOverlap: expected.length > 0 && missing.length === expected.length,
  }
}

/** 单台设备的核对结果，供报告渲染 */
export interface VlanAuditRow {
  source: string
  sysname?: string
  /** 该份配置按什么角色比对（--from-name 时逐行不同） */
  role: SwitchRole
  audit: VlanAudit
}

const list = (ids: number[]): string => (ids.length === 0 ? '—' : ids.join(' / '))

/**
 * 渲染核对报告（markdown）。
 * 只写 VLAN 编号与设备名——配置里的其它行根本没进内存，不可能泄露。
 */
export function renderVlanAudit(rows: VlanAuditRow[], opts: VlanAuditOptions): string {
  const out: string[] = []
  const rolesMixed = new Set(rows.map((r) => r.role)).size > 1
  // 应终结集合与实际集合完全不相交的，单列一节：这类多半是“规则没覆盖这个平面”，
  // 混进“缺失”会让人去补一堆本不该存在的 VLAN。
  const decided = rows.filter((r) => !r.audit.noOverlap)
  const unresolved = rows.filter((r) => r.audit.noOverlap)

  out.push('# 参考配置 VLAN 归属核对')
  out.push('')
  out.push(
    `对照基准：结构 \`${opts.structure}\`${rolesMixed ? ' · 角色按设备名逐份推断' : ` · 角色 \`${opts.role}\``}${
      opts.plane ? ` · 平面 \`${opts.plane}\`` : ''
    }${opts.aswKind ? ` · ASW 用途 \`${opts.aswKind}\`` : ''}${opts.collapsed ? ' · ASW 与 ISW 复用' : ''}`,
  )
  out.push('')
  out.push('| 配置 | 设备 | 角色 | 应终结 | 实际 | 缺失 | 多出（应删） | 目录外（项目自定义） |')
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- |')

  if (decided.length === 0) {
    out.push('| — | — | — | — | — | — | — | — |')
  }

  let problem = 0
  for (const r of decided) {
    const bad = r.audit.missing.length + r.audit.extra.length + r.audit.undeclaredVlanif.length
    problem += bad
    const flag = bad > 0 ? ' ⚠' : ''
    out.push(
      `| ${r.source} | ${r.sysname ?? '—'}${flag} | ${r.role} | ${list(r.audit.expected)} | ${list(r.audit.actual)} | ${list(
        r.audit.missing,
      )} | ${list(r.audit.extra)} | ${list(r.audit.unknown)} |`,
    )
  }

  const undeclared = rows.flatMap((r) => r.audit.undeclaredVlanif.map((id) => `${r.sysname ?? r.source} 的 Vlanif${id}`))
  if (undeclared.length > 0) {
    out.push('')
    out.push(`- 三层接口未声明对应 VLAN（需补进 vlan batch）：${undeclared.join('、')}`)
  }

  out.push('')
  if (problem === 0) {
    out.push(
      decided.length === 0
        ? '结论：没有可比对的设备（本次全部落在下方「需人工判定」一节）。'
        : '结论：全部配置与最佳实践归属规则一致。',
    )
  } else {
    out.push(`结论：${problem} 处不一致，需逐条确认是「规划变更」还是「配置写错」。`)
    out.push('')
    out.push('- 缺失：该角色按最佳实践应终结但没配，通常是漏配。')
    out.push('- 多出：配了不该由该角色终结的 VLAN，三网分离下最常见（把存储 VLAN 配到管理网 ASW）。')
    out.push('- 目录外：如 4001 管理 VLAN、4063 OSPF 互联，属项目自定义编号，不计入差异。')
    out.push('- 应终结为「—」：该角色在该平面按最佳实践不终结目录内 VLAN，需确认角色/平面是否填对。')
    out.push('- 未声明 VLAN 的三层接口：配置缺 vlan batch，接口起不来。')
  }

  if (unresolved.length > 0) {
    out.push('')
    out.push('## 需人工判定：该设备一个目录内 VLAN 都没终结')
    out.push('')
    out.push('| 配置 | 设备 | 角色 | 应终结 | 实际 | 目录外（项目自定义） |')
    out.push('| --- | --- | --- | --- | --- | --- |')
    for (const r of unresolved) {
      out.push(
        `| ${r.source} | ${r.sysname ?? '—'} | ${r.role} | ${list(r.audit.expected)} | ${list(r.audit.actual)} | ${list(
          r.audit.unknown,
        )} |`,
      )
    }
    out.push('')
    out.push('这些设备应终结的 VLAN 一个都没配，与实际集合完全不交叠。两种情况，需人看一眼：')
    out.push('')
    out.push('- **规则没覆盖这个平面/用途**：实证是管理平面 ISW（`ISW-MGMT-1/2` 实配只有 4001/4063），')
    out.push('  与业务平面 ISW 同名但归属不同。属规则待补，不是配置错误。')
    out.push('- **这台设备还没配业务 VLAN**：新上线或只做了管理平面配置。')
    out.push('')
    out.push('不计入上面的「不一致数」——否则会变成“去补一堆本不该存在的 VLAN”。')
  }

  return out.join('\n')
}
