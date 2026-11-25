// 规划角色 → 配置角色映射（插槽，不是实现）
//
// 背景：LLD 里的交换机角色（MASW / VASW / StorSASW / StorCASW / BMASW / AI-SW / BR…）
// 与生成配置需要的三元组 `role + plane + aswKind` 不是一一对应的。
// 而 VLAN 集合由（网络结构, 角色, 平面, ASW 用途）共同决定——三网分离下管理网 ASW 只终结 89/91，
// 把存储 VLAN 配上去就是规划错误。所以“按角色名猜平面”等于制造错误配置。
//
// 因此本模块只提供插槽，不内置推断：
//  · 同名 1:1 且无平面歧义的（CSW/PSW/ISW/OGSW/OSW/OASW/SSW）直接认；
//  · ASW 必须显式给 aswKind（compute/stor-mgmt/stor-service），不给就报 needs-asw-kind，不按 compute 兜底；
//  · 其余规划层角色（VASW/StorSASW/…）一律 unmapped，等 RJ 给对应表；
//  · 表通过 YAML 加载（--map），冲突时报 ambiguous 并列出候选，不按顺序取第一个。

import { load as yamlLoad } from 'js-yaml'
import { ASW_KINDS, NET_PLANES, SWITCH_ROLES, type AswKind, type NetPlane, type NetworkStructure, type SwitchRole } from './types'
import { isSlotValid, STRUCTURE_SLOTS } from './best-practice'
import { rolesOf } from '../catalog'
import type { ValidationIssue } from '../yaml'

/** 一条映射：规划角色 → 生成配置所需的三元组 */
export interface ConfigRoleMapping {
  /** 设备角色 id（catalog 里的 Device.role，如 VASW / StorSASW / ASW） */
  deviceRole: string
  /** 配置角色（决定 VLAN 归属与配置模板） */
  role: SwitchRole
  /** 网络平面；缺省表示该角色不受平面区分（如 ISW） */
  plane?: NetPlane
  /** ASW 的下挂用途；role 为 ASW 时必填 */
  aswKind?: AswKind
  /** ASW 与 ISW 是否复用于同一台设备（决定 VLAN 92 是否进 ISW） */
  collapsed?: boolean
  /** 该条映射只对某个网络结构生效；缺省表示结构无关 */
  structure?: NetworkStructure
  /** 依据来源（写成给人看的话，如“LLD-C p12 角色表第 3 行”） */
  source?: string
}

export type RoleMapProblem =
  /** 该规划角色还没有对应表 —— 最常见，等 RJ 拍板 */
  | 'unmapped'
  /** role 为 ASW 但没给 aswKind：VLAN 集合取决于用途，不能按 compute 猜 */
  | 'needs-asw-kind'
  /** 同一角色有多条同时生效的映射：不按顺序取第一个，交人决定 */
  | 'ambiguous'
  /** 规划角色在目录里标了“暂无配置归属规则” */
  | 'not-a-config-role'
  /** 目录里没有这个角色 */
  | 'unknown-role'

export type RoleMapResult =
  | { ok: true; mapping: ConfigRoleMapping; from: 'builtin' | 'custom' }
  | { ok: false; reason: RoleMapProblem; message: string; candidates?: ConfigRoleMapping[] }

/**
 * 内置映射：只收“角色名即配置角色、且不含平面歧义”的 1:1 情况。
 * ASW 刻意不在这里——它的 VLAN 集合由 aswKind 决定。
 */
export const BUILTIN_ROLE_MAP: ConfigRoleMapping[] = SWITCH_ROLES.filter((r) => r !== 'ASW').map((r) => ({
  deviceRole: r,
  role: r,
  source: 'Y云 缩写与配置角色同名（1:1）',
}))

const KEY_SCOPE = '角色映射'

function normalizeRole(s: string): string {
  return s.trim().toUpperCase()
}

/**
 * 解析一条规划角色。
 * @param deviceRole 设备角色 id（大小写不敏感）
 * @param structure  网络结构；给了才会校验槽位是否存在于该结构
 * @param table      自定义映射表（优先于内置表；同一角色出现多条即 ambiguous）
 */
export function resolveConfigRole(
  deviceRole: string,
  structure?: NetworkStructure,
  table: ConfigRoleMapping[] = [],
): RoleMapResult {
  const key = normalizeRole(deviceRole ?? '')
  if (!key) return { ok: false, reason: 'unknown-role', message: '角色为空' }

  const inScope = (m: ConfigRoleMapping): boolean =>
    normalizeRole(m.deviceRole) === key && (m.structure === undefined || structure === undefined || m.structure === structure)

  const custom = table.filter(inScope)
  const builtin = BUILTIN_ROLE_MAP.filter(inScope)
  const hits = custom.length > 0 ? custom : builtin
  const from: 'builtin' | 'custom' = custom.length > 0 ? 'custom' : 'builtin'

  if (hits.length === 0) {
    const known = rolesOf('switch').find((r) => normalizeRole(r.id) === key)
    if (!known) {
      return {
        ok: false,
        reason: 'unknown-role',
        message: `目录里没有交换机角色 ${deviceRole}；新增角色请先加到 core/src/catalog.ts`,
      }
    }
    if (known.switchConfigured === false) {
      return {
        ok: false,
        reason: 'not-a-config-role',
        message: `${known.id}（${known.label}）在目录里标注“暂无默认配置归属规则”，需要一条映射表才能生成配置`,
      }
    }
    // ASW 是最容易配错的一类：同名但下挂用途不同，VLAN 集合就不同
    if (known.id === 'ASW') {
      return {
        ok: false,
        reason: 'needs-asw-kind',
        message: 'ASW 的 VLAN 集合由平面 + 下挂用途（compute / stor-mgmt / stor-service）决定，需在映射表里显式给出，不能按角色名推断',
      }
    }
    return {
      ok: false,
      reason: 'unmapped',
      message: `${known.id}（${known.label}）还没有映射到 role+plane+aswKind；按角色名猜平面会配错 VLAN 集合，故不推断`,
    }
  }

  if (hits.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous',
      message: `${key} 有 ${hits.length} 条映射同时生效，无法确定用哪条`,
      candidates: hits,
    }
  }

  const m = hits[0]
  if (m.role === 'ASW' && m.aswKind === undefined) {
    return {
      ok: false,
      reason: 'needs-asw-kind',
      message: `${key} 映射到 ASW，但没给 aswKind：计算/存储管理/存储业务三套 ASW 的 VLAN 集合不同，不能按 compute 兜底`,
    }
  }
  // 内置表不带平面，靠这一步确认“该结构里确实有这个角色的槽位”；
  // 否则会生成一份 VLAN 为空的配置，看着成功、实际什么都没规划。
  if (structure && m.plane === undefined) {
    const hasSlot = STRUCTURE_SLOTS[structure].some((s) => s.role === m.role)
    if (!hasSlot) {
      return {
        ok: false,
        reason: 'unmapped',
        message: `结构 ${structure} 里没有 ${m.role} 的槽位，不能按同名 1:1 直接生成`,
      }
    }
  }
  if (structure && m.plane !== undefined && !isSlotValid(structure, m.role, m.plane, m.aswKind)) {
    return {
      ok: false,
      reason: 'unmapped',
      message: `${key} → ${m.role}/${m.plane}${m.aswKind ? `/${m.aswKind}` : ''} 在结构 ${structure} 里不存在这个槽位`,
    }
  }
  return { ok: true, mapping: m, from }
}

/** 把映射摊成生成配置用的字段（不含 hostname/vendor 等设备自身信息）；未给的字段不出现，避免覆盖调用方的值 */
export function mappingToIntentFields(m: ConfigRoleMapping): {
  role: SwitchRole
  plane?: NetPlane
  aswKind?: AswKind
  collapsed?: boolean
} {
  const out: ReturnType<typeof mappingToIntentFields> = { role: m.role }
  if (m.plane !== undefined) out.plane = m.plane
  if (m.aswKind !== undefined) out.aswKind = m.aswKind
  if (m.collapsed !== undefined) out.collapsed = m.collapsed
  return out
}

/**
 * 解析映射表 YAML。
 * 只做结构校验：字段类型、枚举取值、槽位是否存在、同角色同结构是否重复。
 */
export function parseRoleMapYaml(text: string): { mappings?: ConfigRoleMapping[]; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  let raw: unknown
  try {
    raw = yamlLoad(text)
  } catch (e) {
    return { issues: [{ level: 'error', message: `YAML 语法错误：${(e as Error).message}` }] }
  }
  if (typeof raw !== 'object' || raw === null) {
    return { issues: [{ level: 'error', message: '映射表必须是 YAML 对象，形如 mappings: [...]' }] }
  }
  const list = (raw as { mappings?: unknown }).mappings
  if (!Array.isArray(list)) {
    return { issues: [{ level: 'error', message: '缺少 mappings 数组（每条一项：deviceRole / role / plane / aswKind）' }] }
  }

  const out: ConfigRoleMapping[] = []
  const seen = new Map<string, number>()
  list.forEach((item, i) => {
    const at = `${KEY_SCOPE} mappings[${i}]`
    if (typeof item !== 'object' || item === null) {
      issues.push({ level: 'error', message: `${at} 必须是对象` })
      return
    }
    const m = item as ConfigRoleMapping
    if (typeof m.deviceRole !== 'string' || !m.deviceRole.trim()) {
      issues.push({ level: 'error', message: `${at} 缺少 deviceRole` })
      return
    }
    if (!SWITCH_ROLES.includes(m.role)) {
      issues.push({ level: 'error', message: `${at}.role 必须是以下之一：${SWITCH_ROLES.join(' / ')}` })
      return
    }
    if (m.plane !== undefined && !NET_PLANES.includes(m.plane)) {
      issues.push({ level: 'error', message: `${at}.plane 必须是以下之一：${NET_PLANES.join(' / ')}` })
    }
    if (m.aswKind !== undefined && !ASW_KINDS.includes(m.aswKind)) {
      issues.push({ level: 'error', message: `${at}.aswKind 必须是以下之一：${ASW_KINDS.join(' / ')}` })
    }
    if (m.role === 'ASW' && m.aswKind === undefined) {
      issues.push({ level: 'error', message: `${at} 映射到 ASW 时必须给 aswKind（compute / stor-mgmt / stor-service）` })
    }
    if (m.plane !== undefined && m.role !== 'ASW' && !isSlotValid('triple-fused', m.role, m.plane, m.aswKind) && !isSlotValid('triple-separated', m.role, m.plane, m.aswKind) && !isSlotValid('dual-separated', m.role, m.plane, m.aswKind)) {
      issues.push({
        level: 'warn',
        message: `${at} ${m.role}/${m.plane} 在三种网络结构里都不是已知槽位，请确认平面是否写反`,
      })
    }
    const key = `${normalizeRole(m.deviceRole)}|${m.structure ?? '*'}`
    if (seen.has(key)) {
      issues.push({
        level: 'error',
        message: `${at} 与 mappings[${seen.get(key)}] 重复：${m.deviceRole} 在结构 ${m.structure ?? '（不限）'} 下已有一条映射`,
      })
    } else {
      seen.set(key, i)
    }
    out.push(m)
  })

  if (issues.some((i) => i.level === 'error')) return { issues }
  return { mappings: out, issues }
}

/** 映射表现状报告（markdown）：哪些角色能直接生成、哪些还缺什么 */
export function renderRoleMapReport(structure: NetworkStructure, table: ConfigRoleMapping[] = []): string {
  const out: string[] = []
  out.push('# 交换机角色映射现状')
  out.push('')
  out.push(`按网络结构 \`${structure}\` 判定。自定义表 ${table.length > 0 ? `${table.length} 条` : '为空'}。`)
  out.push('')

  const ready: string[] = []
  const blocked: string[] = []
  for (const r of rolesOf('switch')) {
    const res = resolveConfigRole(r.id, structure, table)
    if (res.ok) {
      const m = res.mapping
      const detail = `${m.role}${m.plane ? ` / ${m.plane}` : ''}${m.aswKind ? ` / ${m.aswKind}` : ''}${
        m.collapsed ? '（ASW 与 ISW 复用）' : ''
      }`
      ready.push(`| ${r.id} | ${r.label} | ${detail} | ${res.from === 'custom' ? '自定义表' : '内置 1:1'} | ${m.source ?? '—'} |`)
    } else {
      blocked.push(`| ${r.id} | ${r.label} | ${res.reason} | ${res.message} |`)
    }
  }

  out.push('## 已能直接生成配置')
  out.push('')
  if (ready.length === 0) out.push('（无）')
  else {
    out.push('| 角色 | 名称 | 配置三元组 | 来源 | 依据 |')
    out.push('| --- | --- | --- | --- | --- |')
    out.push(...ready)
  }

  out.push('')
  out.push('## 还不能生成（需补映射或等规划口径）')
  out.push('')
  if (blocked.length === 0) out.push('（无）')
  else {
    out.push('| 角色 | 名称 | 卡在哪 | 说明 |')
    out.push('| --- | --- | --- | --- |')
    out.push(...blocked)
  }

  out.push('')
  out.push('补法：写一份 YAML，逐条给 `deviceRole / role / plane / aswKind`，用 `--map` 传入；')
  out.push('`unmapped` 是本系统不去猜的那部分（猜平面会直接配错 VLAN 集合）。')
  return out.join('\n')
}

/** 映射表模板（给 RJ 填） */
export function roleMapTemplate(): string {
  return [
    '# 交换机角色映射表 —— 每行一条：规划角色 → 生成配置所需的三元组',
    '# role 取 ' + SWITCH_ROLES.join(' / '),
    '# plane 取 ' + NET_PLANES.join(' / ') + '（可省，省略表示该角色不分平面）',
    '# aswKind 取 ' + ASW_KINDS.join(' / ') + '（role 为 ASW 时必填）',
    '# structure 可省；给了表示只对那个网络结构生效',
    '#',
    '# 下面几行是格式示例，取值未经确认，不要照抄：',
    '#  - deviceRole: 规划里的角色名',
    '#    role: ASW',
    '#    plane: 按本项目该角色实际所在平面填',
    '#    aswKind: 按该角色实际下挂对象填',
    '#    source: 依据（哪份 LLD、哪一页）',
    'mappings: []',
  ].join('\n')
}
