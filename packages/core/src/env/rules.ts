// 环境检查规则表 —— v2 域的全部判定都在这里
//
// 三条自律：
//  1. **判据可解释**：每条规则必须写清 `expected`（期望什么）与 `basis`（凭什么）。
//     "凭什么"里若含阈值，阈值必须能在 `EnvCheckOptions` 里覆盖——现场基线不同，
//     写死一个数字就会在另一批机器上误报。
//  2. **缺数据不判通过**：依赖路径缺失由引擎统一判 `not-collected`，规则自己不再
//     写 `if (!x) return ok`。少一处自行其是，就少一处假合规。
//  3. **不产生修复动作**：`action` 只是给人看的处置建议文字，本模块不写任何文件、
//     不调任何命令。采集脚本也一样——v2 是「只检查不修复」。
//
// 新增规则 = 往 `ENV_RULES` 里加一条 + 在 `env.test.ts` 补正反例。
// 规则的 `id` 进报告与未来 Web 视图，改动即破坏历史可比性，不要重命名。

import { missingPaths, readPath } from './parse'
import {
  type EnvCategory,
  type EnvCheckOptions,
  type EnvCheckResult,
  type EnvCheckSummary,
  type EnvFacts,
  type EnvSeverity,
  type EnvVerdict,
  type EnvNic,
} from './types'

export interface EnvEvaluation {
  ok: boolean
  observed: string
  action?: string
}

export interface EnvRule {
  id: string
  title: string
  category: EnvCategory
  /** 不满足时的级别；`info` 表示只记录 */
  severity: EnvSeverity
  /** 依赖的采集路径；缺任一条即 not-collected */
  requires: string[]
  /** 需要规划台账才可判（无台账时 not-applicable） */
  needsPlan?: boolean
  expected: string
  basis: string
  evaluate(facts: EnvFacts, opts: ResolvedOptions): EnvEvaluation | null
}

export type ResolvedOptions = Required<Omit<EnvCheckOptions, 'planned'>> & Pick<EnvCheckOptions, 'planned'>

export const ENV_DEFAULT_OPTIONS: ResolvedOptions = {
  rootFreeErrorPct: 5,
  rootFreeWarnPct: 15,
  minPhysicalNics: 2,
}

export function resolveOptions(o: EnvCheckOptions = {}): ResolvedOptions {
  return { ...ENV_DEFAULT_OPTIONS, ...o }
}

// ---------- 小工具 ----------

/** MiB → GiB，保留一位小数。只影响显示，不改采集值。 */
function gib(mib: number | undefined): string {
  if (mib === undefined) return '未采集'
  return `${(mib / 1024).toFixed(1)} GiB`
}

/** 百分比，保留一位小数。 */
function pct(n: number): string {
  return `${n.toFixed(1)}%`
}

/**
 * 透明大页状态归一：内核输出带方括号标记当前项（`always [madvise] never`），
 * 采集脚本可能原样带回。这里只剥括号，不改语义。
 */
function normalizeThp(raw: string): string {
  const marked = /\[([a-z]+)\]/.exec(raw)
  if (marked) return marked[1]
  const first = raw.trim().split(/\s+/)[0]
  return (first ?? '').toLowerCase()
}

/**
 * 是否物理网卡。
 *
 * 采集脚本通常已经用 `-d` 只列物理设备，但 `bond0`、`br0`、`vlan 子接口`
 * 在不少系统上也会被列为独立设备。判定「几块网卡」「有没有冗余」时混进逻辑口，
 * 结论就反了（一块物理口 + bond0 会被数成两块，冗余检查直接误判通过）。
 */
export function isPhysicalNic(n: EnvNic): boolean {
  if (n.virtual === true) return false
  const name = n.name
  if (name === 'lo') return false
  if (name.includes('.')) return false // VLAN 子接口
  if (/^(veth|virbr|br-|docker|vnet|tun|tap|dummy|bond|team|bridge)/.test(name)) return false
  return true
}

/** 物理盘：排除 loop / ram / 设备映射 / 光驱。 */
export function isPhysicalDiskName(name: string): boolean {
  return !/^(loop|ram|dm-|sr|fd|md)/.test(name)
}

function physicalNics(facts: EnvFacts): EnvNic[] {
  return (facts.nics ?? []).filter(isPhysicalNic)
}

function rootMount(facts: EnvFacts) {
  return (facts.mounts ?? []).find((m) => m.mountpoint === '/')
}

function freePctOfRoot(facts: EnvFacts): number | undefined {
  const root = rootMount(facts)
  if (!root || root.sizeGiB === undefined || root.availGiB === undefined || root.sizeGiB <= 0) return undefined
  return (root.availGiB / root.sizeGiB) * 100
}

// ---------- 规则表 ----------

export const ENV_RULES: EnvRule[] = [
  {
    id: 'host.name-lowercase',
    title: '主机名全小写',
    category: 'host',
    severity: 'error',
    requires: ['collector.host'],
    expected: '主机名为全小写，形如 master1-a01-10u-101-demo',
    basis: '项目主机名规则（core/src/hostname.ts）：服务器名大写会让 LLD、上架表与配置里的名字对不上',
    evaluate(facts) {
      const host = String(readPath(facts, 'collector.host'))
      const ok = host === host.toLowerCase() && /^[a-z0-9][a-z0-9.-]*$/.test(host)
      return {
        ok,
        observed: host,
        action: ok ? undefined : `改为规划台账里的小写名（hostnamectl set-hostname <小写名>），并确认 /etc/hosts 同步`,
      }
    },
  },
  {
    id: 'host.matches-plan',
    title: '主机名与规划台账一致',
    category: 'host',
    severity: 'warn',
    requires: ['collector.host'],
    needsPlan: true,
    expected: '采集到的主机名等于台账设备名',
    basis: 'Project 台账是唯一事实源；交换机意图也按主机名精确匹配，名字不一致会让配置派生找不到设备',
    evaluate(facts, opts) {
      const host = String(readPath(facts, 'collector.host'))
      const want = opts.planned?.name ?? ''
      return {
        ok: host === want,
        observed: host,
        action: host === want ? undefined : `核对台账里的设备名（当前为 ${want}）与现场主机名哪个是准的，改一方后重新导出 LLD`,
      }
    },
  },
  {
    id: 'host.os-recorded',
    title: '操作系统与内核版本',
    category: 'host',
    severity: 'info',
    requires: ['os.kernel'],
    expected: '记录发行版、版本、内核与架构，供验收留证',
    basis: '交付验收要求可追溯；本规则不作合规判定，只把版本写进报告',
    evaluate(facts) {
      const distro = [readPath(facts, 'os.distro'), readPath(facts, 'os.release')].filter(Boolean).join(' ')
      const kernel = String(readPath(facts, 'os.kernel'))
      const arch = String(readPath(facts, 'os.arch') ?? '未采集')
      return { ok: true, observed: `${distro || '未采集'} / 内核 ${kernel} / ${arch}` }
    },
  },
  {
    id: 'cpu.recorded',
    title: 'CPU 型号与拓扑',
    category: 'cpu',
    severity: 'info',
    requires: ['cpu.model', 'cpu.logical'],
    expected: '记录型号、插槽数、每槽核数与线程数',
    basis: '与规划硬件清单核对时需要原始型号；本规则只记录，型号是否与规划一致由人工比对',
    evaluate(facts) {
      const model = String(readPath(facts, 'cpu.model'))
      const sockets = readPath(facts, 'cpu.sockets')
      const cores = readPath(facts, 'cpu.coresPerSocket')
      const threads = readPath(facts, 'cpu.threadsPerCore')
      const logical = readPath(facts, 'cpu.logical')
      const topo =
        sockets !== undefined && cores !== undefined && threads !== undefined
          ? `${sockets} 路 × ${cores} 核 × ${threads} 线程 = ${logical} 逻辑核`
          : `${logical} 逻辑核`
      return { ok: true, observed: `${model}（${topo}）` }
    },
  },
  {
    id: 'memory.recorded',
    title: '内存总量',
    category: 'memory',
    severity: 'info',
    requires: ['memory.totalMiB'],
    expected: '记录物理内存总量',
    basis: 'MemTotal 是内核可用值，会比标称容量小；与规划清单比对时以标称值为准，此值用于确认量级',
    evaluate(facts) {
      const total = Number(readPath(facts, 'memory.totalMiB'))
      const avail = readPath(facts, 'memory.availableMiB')
      const tail = avail === undefined ? '' : `，采集时可用 ${gib(Number(avail))}`
      return { ok: true, observed: `${gib(total)}${tail}` }
    },
  },
  {
    id: 'memory.thp',
    title: '透明大页未强制开启',
    category: 'memory',
    severity: 'warn',
    requires: ['hugepages.thp'],
    expected: 'transparent_hugepage 为 madvise 或 never',
    basis: 'always 会在内存回收时引入延迟抖动，虚拟化与数据库负载下普遍建议 madvise/never（通用 Linux 交付基线）',
    evaluate(facts) {
      const raw = String(readPath(facts, 'hugepages.thp'))
      const mode = normalizeThp(raw)
      const ok = mode === 'madvise' || mode === 'never'
      return {
        ok,
        observed: mode || raw,
        action: ok ? undefined : '改为 madvise 或 never，并在 tuned/内核启动参数里持久化，重启后复检',
      }
    },
  },
  {
    id: 'disk.root-free-error',
    title: '根分区可用空间（阻断线）',
    category: 'storage',
    severity: 'error',
    requires: ['mounts'],
    expected: '根分区可用率不低于 5%',
    basis: '低于 5% 时日志与数据库写入会失败；阈值可用 options.rootFreeErrorPct 覆盖',
    evaluate(facts, opts) {
      const free = freePctOfRoot(facts)
      if (free === undefined) {
        return { ok: false, observed: '未识别到根分区容量数据', action: '确认采集脚本能读到 `df -P /` 的输出' }
      }
      return {
        ok: free >= opts.rootFreeErrorPct,
        observed: pct(free),
        action: free >= opts.rootFreeErrorPct ? undefined : '清理或扩容根分区后再复检；不要带着低于 5% 的余量上线',
      }
    },
  },
  {
    id: 'disk.root-free-warn',
    title: '根分区可用空间（提醒线）',
    category: 'storage',
    severity: 'warn',
    requires: ['mounts'],
    expected: '根分区可用率不低于 15%',
    basis: '交付后系统盘还会写入日志与镜像；余量不足会在运行期暴露。阈值可用 options.rootFreeWarnPct 覆盖',
    evaluate(facts, opts) {
      const free = freePctOfRoot(facts)
      if (free === undefined) {
        return { ok: false, observed: '未识别到根分区容量数据', action: '确认采集脚本能读到 `df -P /` 的输出' }
      }
      return {
        ok: free >= opts.rootFreeWarnPct,
        observed: pct(free),
        action: free >= opts.rootFreeWarnPct ? undefined : '在交付前清理缓存与旧日志，或说明后续扩容计划',
      }
    },
  },
  {
    id: 'disk.count-vs-plan',
    title: '物理盘数量与规划一致',
    category: 'storage',
    severity: 'warn',
    requires: ['disks'],
    needsPlan: true,
    expected: '实际物理盘数等于规划 hardware 里的盘数',
    basis: '盘数少一块通常意味着 RAID 未按规划组建或盘位未插满；数量取自台账 hardware 描述里的「N*容量」',
    evaluate(facts, opts) {
      const planned = opts.planned?.plannedDisks
      if (planned === undefined) return null
      const actual = (facts.disks ?? []).filter((d) => isPhysicalDiskName(d.name)).length
      return {
        ok: actual === planned,
        observed: `${actual} 块`,
        action: actual === planned ? undefined : `核对盘位与 RAID 配置（台账规划 ${planned} 块）`,
      }
    },
  },
  {
    id: 'nic.min-count',
    title: '物理网卡数量',
    category: 'network',
    severity: 'error',
    requires: ['nics'],
    expected: '物理网卡不少于 2 块',
    basis: '管理平面与业务平面必须分口，否则管理流量与业务流量互相影响；阈值可用 options.minPhysicalNics 覆盖',
    evaluate(facts, opts) {
      const list = physicalNics(facts)
      return {
        ok: list.length >= opts.minPhysicalNics,
        observed: `${list.length} 块（${list.map((n) => n.name).join(', ') || '无'}）`,
        action: list.length >= opts.minPhysicalNics ? undefined : '确认是否漏插网卡或采集漏读；单口机器不能按规划交付',
      }
    },
  },
  {
    id: 'nic.any-up',
    title: '至少一块物理网卡已连通',
    category: 'network',
    severity: 'warn',
    requires: ['nics'],
    expected: '至少一块物理网卡 operstate 为 up',
    basis: '全部物理口 down 时机器不可达，后续安装与联调都无法进行',
    evaluate(facts) {
      const list = physicalNics(facts)
      const up = list.filter((n) => (n.operstate ?? '').toLowerCase() === 'up')
      return {
        ok: up.length > 0,
        observed: `${up.length}/${list.length} 块 up（${up.map((n) => n.name).join(', ') || '无'}）`,
        action: up.length > 0 ? undefined : '检查网线与对端端口状态；采集时应至少有一个管理口在位',
      }
    },
  },
  {
    id: 'nic.redundancy',
    title: '多网卡已做链路聚合',
    category: 'network',
    severity: 'warn',
    requires: ['nics'],
    expected: '物理网卡达到 4 块时存在 bond/team/bridge 聚合',
    basis: '多口服务器通常按双上行做冗余；4 口全裸接意味着任一链路故障即失去冗余（经验基线，不是硬性规范）',
    evaluate(facts) {
      const list = physicalNics(facts)
      if (list.length < 4) {
        return { ok: true, observed: `${list.length} 块物理口，未达聚合检查门槛` }
      }
      const bonded = list.filter((n) => Boolean(n.master))
      return {
        ok: bonded.length > 0,
        observed: bonded.length > 0 ? `${bonded.length}/${list.length} 块已加入聚合（${[...new Set(bonded.map((n) => n.master))].join(', ')}）` : '无聚合',
        action: bonded.length > 0 ? undefined : '确认是否按规划做了 bond；若业务本就要求独立单口，在验收说明里写明',
      }
    },
  },
  {
    id: 'time.synchronized',
    title: '系统时钟已同步',
    category: 'time',
    severity: 'error',
    requires: ['timeSync.synchronized'],
    expected: '已与上游时间源同步',
    basis: '数据库选主、证书校验、分布式一致性都依赖时钟一致；未同步的机器不能进入联调',
    evaluate(facts) {
      const synced = Boolean(readPath(facts, 'timeSync.synchronized'))
      const service = String(readPath(facts, 'timeSync.service') ?? '未采集')
      const servers = readPath(facts, 'timeSync.servers')
      const src = Array.isArray(servers) && servers.length > 0 ? `，上游 ${servers.join(', ')}` : ''
      return {
        ok: synced,
        observed: `synchronized=${synced}（服务 ${service}${src}）`,
        action: synced ? undefined : '先启动时间同步服务并确认能连到内网时间源，再复检',
      }
    },
  },
  {
    id: 'time.service-running',
    title: '时间同步服务在运行',
    category: 'time',
    severity: 'warn',
    requires: ['timeSync.service', 'timeSync.running'],
    expected: '存在时间同步服务且处于运行状态',
    basis: '无服务时时钟会持续漂移，单次同步不够；报告需区分「服务没装」与「装了没起」',
    evaluate(facts) {
      const service = String(readPath(facts, 'timeSync.service'))
      const running = Boolean(readPath(facts, 'timeSync.running'))
      const ok = service !== 'none' && running
      return {
        ok,
        observed: `${service}（${running ? '运行中' : '未运行'}）`,
        action: ok ? undefined : service === 'none' ? '安装并配置 chrony，指向内网时间源' : '启动服务并设为开机自启',
      }
    },
  },
  {
    id: 'security.posture',
    title: '安全基线现状',
    category: 'security',
    severity: 'info',
    requires: ['security'],
    expected: '记录 SELinux 与主机防火墙状态',
    basis: '不同客户的基线要求相反（有的要求 SELinux enforcing，有的要求关闭），因此只记录不判定；验收时按客户基线人工核对',
    evaluate(facts) {
      const selinux = String(readPath(facts, 'security.selinux') ?? '未采集')
      const firewalld = readPath(facts, 'security.firewalld')
      const ufw = readPath(facts, 'security.ufw')
      const fw = firewalld === true ? 'firewalld 运行' : firewalld === false ? 'firewalld 停止' : 'firewalld 未采集'
      const uf = ufw === true ? 'ufw 运行' : ufw === false ? 'ufw 停止' : 'ufw 未采集'
      return { ok: true, observed: `SELinux ${selinux} / ${fw} / ${uf}` }
    },
  },
]

// ---------- 执行与汇总 ----------

/**
 * 跑全部规则。
 *
 * 顺序固定为规则表顺序——报告按分类分组后仍保持这个次序，
 * 同一份采集文件在不同时间跑出的报告逐行可比。
 */
export function runEnvChecks(facts: EnvFacts, options: EnvCheckOptions = {}): EnvCheckResult[] {
  const opts = resolveOptions(options)

  return ENV_RULES.map((rule) => {
    const base = {
      id: rule.id,
      title: rule.title,
      category: rule.category,
      severity: rule.severity,
      expected: rule.expected,
      basis: rule.basis,
    }

    if (rule.needsPlan && !opts.planned) {
      return { ...base, status: 'not-applicable' as const, observed: '未提供规划台账（--project）' }
    }

    const missing = missingPaths(facts, rule.requires)
    if (missing.length > 0) {
      return {
        ...base,
        status: 'not-collected' as const,
        observed: `未采集：${missing.join('、')}`,
      }
    }

    const ev = rule.evaluate(facts, opts)
    if (!ev) {
      return { ...base, status: 'not-applicable' as const, observed: '前置条件不成立' }
    }

    const status: EnvCheckResult['status'] =
      rule.severity === 'info' ? 'recorded' : ev.ok ? 'pass' : rule.severity === 'error' ? 'fail' : 'warn'

    return { ...base, status, observed: ev.observed, action: ev.action }
  })
}

/**
 * 汇总与结论。
 *
 * 结论顺序：blocked（有 error 级不满足）> incomplete（有 error/warn 级未采集）> warning > ok。
 * `incomplete` 排在 `warning` 之前是刻意的：报告缺数据时不能宣称"只有提醒"，
 * 那会让人以为查过了只是有点小问题。
 */
export function summarizeEnvChecks(results: EnvCheckResult[]): EnvCheckSummary {
  const count = (s: EnvCheckResult['status']) => results.filter((r) => r.status === s).length
  const fail = count('fail')
  const warn = count('warn')
  const notCollected = count('not-collected')
  // 未采集项的严重级别决定它是否影响结论：info 级缺数据不算"报告不完整"
  const blockingGap = results.some((r) => r.status === 'not-collected' && r.severity !== 'info')

  const verdict: EnvVerdict = fail > 0 ? 'blocked' : blockingGap ? 'incomplete' : warn > 0 ? 'warning' : 'ok'

  return {
    pass: count('pass'),
    fail,
    warn,
    recorded: count('recorded'),
    notCollected,
    notApplicable: count('not-applicable'),
    verdict,
  }
}

export const ENV_VERDICT_LABEL: Record<EnvVerdict, string> = {
  ok: '通过',
  warning: '有条件通过（有提醒项）',
  incomplete: '数据不完整（存在未采集项，不能判定通过）',
  blocked: '不通过（存在阻断项）',
}

/** 报告里是否该把这一条列进「处置清单」：fail 与 warn 都要列。 */
export function actionableResults(results: EnvCheckResult[]): EnvCheckResult[] {
  return results.filter((r) => r.status === 'fail' || r.status === 'warn')
}
