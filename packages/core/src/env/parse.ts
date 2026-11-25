// 采集文件解析 —— 只做「类型是否成立」，不做业务判定
//
// 两个刻意的选择：
//  1. **坏字段删掉、其余保留**。整份文件只要有一处类型不对就全废，会让一次录入笔误
//     把整台机器的检查结果作废；删掉坏字段能让规则把它判成 `not-collected`，
//     报告里点名「哪一项没有数据」，比整份拒收更有用。
//  2. **不做单位换算与缺省填充**。采集脚本写 MiB 就是 MiB，这里不改；缺什么就是缺什么。
//     一旦在这里补默认值，报告会把「脚本没采到」显示成一个看起来正常的数字。

import {
  ENV_FACTS_SCHEMA,
  type EnvDisk,
  type EnvFacts,
  type EnvIssue,
  type EnvMount,
  type EnvNic,
} from './types'

export interface ParsedEnvFacts {
  /** 缺 schema 或不是对象时为 undefined——这两种情况没法定「这份文件是什么」 */
  facts?: EnvFacts
  issues: EnvIssue[]
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function str(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  return s ? v : undefined
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function bool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}

function strArr(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  return v.filter((x): x is string => typeof x === 'string')
}

/**
 * 逐段净化：对每个可选段，原值存在但不是对象 → 丢弃并记一条 warn。
 * 返回净化后的对象或 undefined。
 */
function section<T extends object>(
  raw: Record<string, unknown>,
  key: string,
  fields: Record<string, (v: unknown) => unknown>,
  issues: EnvIssue[],
): T | undefined {
  const v = raw[key]
  if (v === undefined) return undefined
  if (!isObject(v)) {
    issues.push({ level: 'warn', path: key, message: `${key} 应为对象，已忽略该段` })
    return undefined
  }
  const out: Record<string, unknown> = {}
  for (const [field, cast] of Object.entries(fields)) {
    if (!(field in v)) continue
    const parsed = cast(v[field])
    if (parsed === undefined) {
      issues.push({ level: 'warn', path: `${key}.${field}`, message: `${key}.${field} 类型不符，已忽略该字段` })
      continue
    }
    out[field] = parsed
  }
  // 一段里一个字段都没留下，等同没采集
  return Object.keys(out).length > 0 ? (out as T) : undefined
}

/** 元素级净化：数组里类型不符的元素逐条丢弃，位置按原下标报出。 */
function array<T>(raw: Record<string, unknown>, key: string, item: (v: unknown) => T | undefined, issues: EnvIssue[]): T[] | undefined {
  const v = raw[key]
  if (v === undefined) return undefined
  if (!Array.isArray(v)) {
    issues.push({ level: 'warn', path: key, message: `${key} 应为数组，已忽略该段` })
    return undefined
  }
  const out: T[] = []
  v.forEach((el, i) => {
    const parsed = item(el)
    if (parsed === undefined) {
      issues.push({ level: 'warn', path: `${key}[${i}]`, message: `${key}[${i}] 结构不完整或字段类型不符，已跳过该条` })
      return
    }
    out.push(parsed)
  })
  return out
}

function diskOf(v: unknown): EnvDisk | undefined {
  if (!isObject(v)) return undefined
  const name = str(v.name)
  if (!name) return undefined
  const d: EnvDisk = { name }
  const size = num(v.sizeGiB)
  if (size !== undefined) d.sizeGiB = size
  const model = str(v.model)
  if (model !== undefined) d.model = model
  const rota = bool(v.rotational)
  if (rota !== undefined) d.rotational = rota
  const transport = str(v.transport)
  if (transport !== undefined) d.transport = transport
  return d
}

function mountOf(v: unknown): EnvMount | undefined {
  if (!isObject(v)) return undefined
  const mountpoint = str(v.mountpoint)
  // 挂载点必须以 / 开头：df 在挂载点含空格、或列数与解析假设不符时会串位，
  // 串位后这一格常常是一段容量百分比。让它落成"结构不符"被丢弃，
  // 好过把「44% /」当成挂载点写进报告、再让根分区规则去算一个假数字。
  if (!mountpoint || !mountpoint.startsWith('/')) return undefined
  const m: EnvMount = { mountpoint }
  const device = str(v.device)
  if (device !== undefined) m.device = device
  const fstype = str(v.fstype)
  if (fstype !== undefined) m.fstype = fstype
  for (const k of ['sizeGiB', 'usedGiB', 'availGiB'] as const) {
    const n = num(v[k])
    if (n !== undefined) m[k] = n
  }
  const options = strArr(v.options)
  if (options !== undefined) m.options = options
  return m
}

function nicOf(v: unknown): EnvNic | undefined {
  if (!isObject(v)) return undefined
  const name = str(v.name)
  if (!name) return undefined
  const n: EnvNic = { name }
  const mac = str(v.mac)
  if (mac !== undefined) n.mac = mac
  const speed = num(v.speedMbps)
  if (speed !== undefined && speed > 0) n.speedMbps = speed
  const operstate = str(v.operstate)
  if (operstate !== undefined) n.operstate = operstate
  const driver = str(v.driver)
  if (driver !== undefined) n.driver = driver
  const master = str(v.master)
  if (master !== undefined) n.master = master
  const virt = bool(v.virtual)
  if (virt !== undefined) n.virtual = virt
  return n
}

/**
 * 解析采集 JSON。
 *
 * 返回的 `facts` 只含**类型成立**的字段；`issues` 里的每条都指明路径，
 * 供报告与 CLI 打印。没有 schema 就当不成采集文件——不猜它是哪一版。
 */
export function parseEnvFacts(text: string): ParsedEnvFacts {
  const issues: EnvIssue[] = []
  const trimmed = text.trim()
  if (!trimmed) {
    return { issues: [{ level: 'error', path: '', message: '采集文件为空' }] }
  }

  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { issues: [{ level: 'error', path: '', message: `不是合法 JSON：${msg}` }] }
  }

  if (!isObject(raw)) {
    return { issues: [{ level: 'error', path: '', message: '顶层必须是对象（形如 { "schema": 1, ... }）' }] }
  }

  const schema = num(raw.schema)
  if (schema === undefined) {
    return { issues: [{ level: 'error', path: 'schema', message: '缺少 schema 版本号，无法确定这是哪一版采集文件' }] }
  }
  if (schema !== ENV_FACTS_SCHEMA) {
    // 不拒收：未来版本可能只是多了字段，能读的部分照读，但要明说
    issues.push({
      level: 'warn',
      path: 'schema',
      message: `采集文件 schema=${schema}，当前解析器为 ${ENV_FACTS_SCHEMA}；未知字段会被忽略`,
    })
  }

  const facts: EnvFacts = { schema }

  const collectedAt = str(raw.collectedAt)
  if (collectedAt !== undefined) facts.collectedAt = collectedAt
  else if ('collectedAt' in raw) issues.push({ level: 'warn', path: 'collectedAt', message: 'collectedAt 应为 ISO 时间字符串，已忽略' })

  const collector = section<NonNullable<EnvFacts['collector']>>(
    raw,
    'collector',
    { host: str, tool: str, version: str },
    issues,
  )
  if (collector) facts.collector = collector

  const os = section<NonNullable<EnvFacts['os']>>(raw, 'os', { distro: str, release: str, kernel: str, arch: str }, issues)
  if (os) facts.os = os

  const cpu = section<NonNullable<EnvFacts['cpu']>>(
    raw,
    'cpu',
    { model: str, sockets: num, coresPerSocket: num, threadsPerCore: num, logical: num },
    issues,
  )
  if (cpu) facts.cpu = cpu

  const memory = section<NonNullable<EnvFacts['memory']>>(raw, 'memory', { totalMiB: num, availableMiB: num }, issues)
  if (memory) facts.memory = memory

  const hugepages = section<NonNullable<EnvFacts['hugepages']>>(
    raw,
    'hugepages',
    { total: num, free: num, sizeKiB: num, thp: str },
    issues,
  )
  if (hugepages) facts.hugepages = hugepages

  const disks = array(raw, 'disks', diskOf, issues)
  if (disks) facts.disks = disks

  const mounts = array(raw, 'mounts', mountOf, issues)
  if (mounts) facts.mounts = mounts

  const nics = array(raw, 'nics', nicOf, issues)
  if (nics) facts.nics = nics

  const timeSync = section<NonNullable<EnvFacts['timeSync']>>(
    raw,
    'timeSync',
    { service: str, running: bool, synchronized: bool, servers: strArr },
    issues,
  )
  if (timeSync) facts.timeSync = timeSync

  const security = section<NonNullable<EnvFacts['security']>>(
    raw,
    'security',
    { selinux: str, firewalld: bool, ufw: bool },
    issues,
  )
  if (security) facts.security = security

  if ('kernelParams' in raw) {
    if (isObject(raw.kernelParams)) {
      const params: Record<string, string> = {}
      for (const [k, v] of Object.entries(raw.kernelParams)) {
        if (typeof v === 'string') params[k] = v
        else issues.push({ level: 'warn', path: `kernelParams.${k}`, message: `kernelParams.${k} 应为字符串，已忽略` })
      }
      if (Object.keys(params).length > 0) facts.kernelParams = params
    } else {
      issues.push({ level: 'warn', path: 'kernelParams', message: 'kernelParams 应为对象，已忽略' })
    }
  }

  return { facts, issues }
}

/**
 * 取点路径上的值。路径不存在返回 undefined。
 *
 * 用 hasOwnProperty 而不是 `in`：`'toString' in {}` 为 true，
 * 规则里手滑写个 `toString` 会拿到函数并被当成"已采集"。
 */
export function readPath(root: unknown, path: string): unknown {
  const parts = path.split('.')
  let cur: unknown = root
  for (const p of parts) {
    if (!isObject(cur) || !Object.prototype.hasOwnProperty.call(cur, p)) return undefined
    cur = cur[p]
  }
  return cur
}

/** 路径是否存在（值为 false / 0 / 空字符串都算存在——它们是有效事实）。 */
export function hasPath(root: unknown, path: string): boolean {
  const parts = path.split('.')
  let cur: unknown = root
  for (const p of parts) {
    if (!isObject(cur) || !Object.prototype.hasOwnProperty.call(cur, p)) return false
    cur = cur[p]
  }
  return true
}

/** 采集文件里缺失的路径（规则用它决定 not-collected，并点名缺什么）。 */
export function missingPaths(facts: EnvFacts, requires: string[]): string[] {
  return requires.filter((p) => !hasPath(facts, p))
}
