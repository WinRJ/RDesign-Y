// 交换机命名规范 —— 由参考规划的真实设备名反推，不做臆造
//
// 观察到的写法（全部来自 客户甲规划、客户乙整体规划、互联地址表）：
//   PSW1 / PSW-1        ↑ 同一项目内两种写法并存
//   ISW1 / ISW-1
//   ASW-1.1 / ASW1-1    ↑ 组号.序号，分隔符在规划里混用
//   ASW-StorMgmt-1.1    块存储业务接入组
//   ASW-StorService-1.1 块存储内部接入组
//   ASW-Storage-1.1     客户乙整体规划的写法（语义不明确，见下）
//   OGSW-1 / OGSW1
//   OSW-N / OSW-S
//   OASW-1
//
// 规范取“最可读且能表达全部维度”的一版：<角色>[-<用途>]-<组>.<序号>，成对设备用 <角色>-<序号>。
// 解析器同时接受历史写法，但会指出偏离项——不静默改名（改名会让现场贴的设备标签对不上）。

import { ASW_KINDS, type AswKind, type SwitchRole, SWITCH_ROLES } from './types'

export interface HostnameParts {
  role: SwitchRole
  /** 仅 ASW：下挂用途 */
  kind?: AswKind
  /** ASW 组号 */
  group?: number
  /** 组内序号（ASW 为 1/2；成对设备为 1/2） */
  index?: number
  /** 仅 OSW：N（网络设备侧） / S（服务器侧） */
  segment?: 'N' | 'S'
}

/** 用途标记 → AswKind；Storage/Storge 语义不明确，故意不映射 */
const KIND_TOKEN: Record<string, AswKind> = {
  STORMGMT: 'stor-mgmt',
  STORSERVICE: 'stor-service',
}

const KIND_OUT: Record<AswKind, string> = {
  'stor-mgmt': 'StorMgmt',
  'stor-service': 'StorService',
  compute: '',
}

/** 生成规范设备名 */
export function buildHostname(parts: HostnameParts): string {
  const { role, kind, group, index, segment } = parts
  if (role === 'OSW') return `OSW-${segment ?? 'N'}`
  if (role === 'ASW') {
    const token = kind && kind !== 'compute' ? `-${KIND_OUT[kind]}` : ''
    if (group === undefined || index === undefined) return `ASW${token}-<待补充>`
    return `ASW${token}-${group}.${index}`
  }
  if (index === undefined) return `${role}-<待补充>`
  return `${role}-${index}`
}

export interface HostnameParseResult {
  parts?: HostnameParts
  /** 规范写法（无法解析角色时为空串） */
  canonical: string
  /** 与规范的偏离说明；空数组表示已是规范写法 */
  deviations: string[]
  /** 无法解析时的原因 */
  error?: string
}

/**
 * 解析设备名。容忍历史写法，但把偏离逐条列出。
 * 解析失败时 parts 为空——调用方应把 error 作为警告输出，而不是猜一个角色。
 */
export function parseHostname(name: string): HostnameParseResult {
  const raw = (name ?? '').trim()
  if (!raw) return { canonical: '', deviations: [], error: '设备名为空' }

  // 角色后紧跟数字（PSW1 / ASW1-1）时先补分隔符，再统一按分隔符切词
  const normalized = raw.replace(/^([A-Za-z]+)(\d)/, '$1-$2')
  const tokens = normalized.split(/[-_]/).filter(Boolean)
  const rolesByLen = [...SWITCH_ROLES].sort((a, b) => b.length - a.length)
  const roleIdx = tokens.findIndex((t) => rolesByLen.includes(t.toUpperCase() as SwitchRole))
  if (roleIdx < 0) {
    return {
      canonical: '',
      deviations: [],
      error: `未找到角色标记（应为 ${SWITCH_ROLES.join('/')} 之一，如 dc-PSW-1）`,
    }
  }
  const role = tokens[roleIdx].toUpperCase() as SwitchRole
  const prefix = tokens.slice(0, roleIdx) // 站点/项目前缀；允许存在，原样保留
  const tail = tokens.slice(roleIdx + 1)
  const withPrefix = (core: string): string => [...prefix, core].join('-')
  const same = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase()

  if (role === 'OSW') {
    if (tail.length !== 1 || !/^[NS]$/i.test(tail[0])) {
      return { canonical: '', deviations: [], error: 'OSW 必须以 -N 或 -S 结尾' }
    }
    const segment = tail[0].toUpperCase() as 'N' | 'S'
    const canonical = withPrefix(`OSW-${segment}`)
    return {
      parts: { role, segment },
      canonical,
      deviations: same(canonical, raw) ? [] : [`非规范写法，建议 ${canonical}`],
    }
  }

  if (role === 'ASW') {
    let rest = [...tail]
    let kind: AswKind | undefined
    const head = rest[0]
    if (head && /^[A-Za-z]+$/.test(head)) {
      const mapped = KIND_TOKEN[head.toUpperCase()]
      if (mapped) {
        kind = mapped
        rest = rest.slice(1)
      } else if (/^(STORAGE|STORGE)$/i.test(head)) {
        // 客户乙整体规划写作 ASW-Storage / ASW-Storge，无法区分“业务接入”还是“内部接入”
        return {
          canonical: '',
          deviations: [],
          error: `用途标记 ${head} 语义不明确：客户甲规划用 StorMgmt（块存储业务）/ StorService（块存储内部）区分，请按该写法明确`,
        }
      } else {
        return {
          canonical: '',
          deviations: [],
          error: `无法识别的用途标记 ${head}（可用 StorMgmt / StorService，计算节点组省略）`,
        }
      }
    }

    const m = rest.join('.').match(/^(\d+)(?:\.(\d+))?$/)
    if (!m) {
      return {
        canonical: '',
        deviations: [],
        error: 'ASW 应形如 ASW-<组>.<序号> 或 ASW-<用途>-<组>.<序号>（如 ASW-StorMgmt-1.1）',
      }
    }
    const group = Number(m[1])
    const index = m[2] !== undefined ? Number(m[2]) : undefined
    const deviations: string[] = []
    if (index === undefined) deviations.push('缺少组内序号（成对 ASW 应为 .1 / .2）')
    const canonical = index === undefined ? '' : withPrefix(buildHostname({ role, kind, group, index }))
    if (canonical && !same(canonical, raw)) deviations.push(`非规范写法，建议 ${canonical}`)
    return { parts: { role, kind, group, index }, canonical, deviations }
  }

  // 其余角色：成对设备，<角色>-<序号>
  if (tail.length !== 1 || !/^\d+$/.test(tail[0])) {
    return { canonical: '', deviations: [], error: `${role} 应形如 ${role}-<序号>（如 ${role}-1）` }
  }
  const index = Number(tail[0])
  const canonical = withPrefix(buildHostname({ role, index }))
  return {
    parts: { role, index },
    canonical,
    deviations: same(canonical, raw) ? [] : [`非规范写法，建议 ${canonical}`],
  }
}

/** 供测试与文档引用：全部规范写法示例 */
export function hostnameExamples(): string[] {
  return [
    buildHostname({ role: 'PSW', index: 1 }),
    buildHostname({ role: 'ISW', index: 1 }),
    buildHostname({ role: 'ASW', group: 1, index: 1 }),
    buildHostname({ role: 'ASW', kind: 'stor-mgmt', group: 1, index: 1 }),
    buildHostname({ role: 'ASW', kind: 'stor-service', group: 1, index: 1 }),
    buildHostname({ role: 'OGSW', index: 1 }),
    buildHostname({ role: 'OSW', segment: 'N' }),
    buildHostname({ role: 'OSW', segment: 'S' }),
    buildHostname({ role: 'OASW', index: 1 }),
  ]
}

/** 用途标记全集，供 CLI 提示 */
export const ASW_KIND_TOKENS = ASW_KINDS.map((k) => ({ kind: k, token: KIND_OUT[k] || '(省略)' }))
