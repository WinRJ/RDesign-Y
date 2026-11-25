// v2 环境配置检查域 —— 采集事实契约与检查结果类型
//
// 分工是这一域的第一条红线：
//  · 采集脚本 `scripts/collect/collect-env.sh` 只把事实读出来，**不做任何判定**，
//    也不写回任何配置。它跑在客户生产机上，「只检查不修复」是承诺，不是风格偏好；
//  · 判定全部在 core 的规则表（`rules.ts`）里，这样才能单测、才能在未来让 Web 复用。
//
// 契约的第二条红线：**字段缺失 = 没采集到，绝不等于通过**。
// 所以下面每个字段都是可选的，规则用 `requires` 声明自己依赖哪些路径；
// 缺路径时结果是 `not-collected`，报告里单列一节，不计入通过数。
// 旧做法（缺字段就跳过）会让「采集脚本在客户机上少装一个命令」变成一次假合规。

/** 采集文件格式版本。字段语义变更或删除时加 1，新增可选字段不加。 */
export const ENV_FACTS_SCHEMA = 1

export interface EnvCollector {
  /** 采集时的主机名（`hostname -f` 失败则退回 `hostname`） */
  host?: string
  /** 采集脚本标识，如 `rdesign-collect-env` */
  tool?: string
  /** 采集脚本版本 */
  version?: string
}

export interface EnvOs {
  /** 发行版名，如 `Kylin` / `Ubuntu` / `CentOS` */
  distro?: string
  /** 发行版版本，如 `V10` / `22.04` */
  release?: string
  /** 内核版本，`uname -r` 原样 */
  kernel?: string
  /** 架构，`uname -m` 原样 */
  arch?: string
}

export interface EnvCpu {
  /** 型号，取 `lscpu` 的 Model name 原样（含厂商与频率后缀） */
  model?: string
  /** 物理插槽数（Socket(s)） */
  sockets?: number
  /** 每插槽物理核数（Core(s) per socket） */
  coresPerSocket?: number
  /** 每核线程数（Thread(s) per core）；1 表示未开超线程 */
  threadsPerCore?: number
  /** 逻辑 CPU 总数（`nproc`） */
  logical?: number
}

export interface EnvMemory {
  /** 物理内存总量，MiB（`MemTotal`，内核已扣除保留区，如实记录） */
  totalMiB?: number
  /** 采集瞬间可用内存，MiB（`MemAvailable`）；只作记录，不作判定 */
  availableMiB?: number
}

export interface EnvHugepages {
  /** 预留的 2M 大页数（HugePages_Total） */
  total?: number
  /** 空闲大页数 */
  free?: number
  /** 单个大页大小，KiB（Hugepagesize） */
  sizeKiB?: number
  /** 透明大页状态：always / madvise / never（`/sys/kernel/mm/transparent_hugepage/enabled`） */
  thp?: string
}

export interface EnvMount {
  mountpoint: string
  /** 设备名，如 `/dev/sda1`；tmpfs 等虚拟文件系统原样 */
  device?: string
  fstype?: string
  sizeGiB?: number
  usedGiB?: number
  availGiB?: number
  /** 挂载选项，逗号拆开（`noatime` / `ro` 等按元素判断） */
  options?: string[]
}

export interface EnvDisk {
  /** 块设备名，如 `sda` / `nvme0n1` */
  name: string
  sizeGiB?: number
  model?: string
  /** true = 机械盘（ROTA=1），false = 固态 */
  rotational?: boolean
  /** 传输层：sata / sas / nvme / virtio / unknown */
  transport?: string
}

export interface EnvNic {
  name: string
  mac?: string
  /** 协商速率，Mbps；虚拟网卡可能没有 */
  speedMbps?: number
  /** operstate：up / down / unknown */
  operstate?: string
  driver?: string
  /** 所属 bond / bridge 名；单网卡为空 */
  master?: string
  /**
   * 是否虚拟接口（veth / br- / virbr / docker / vlan 子接口等）。
   * 判定网卡数量与冗余时只数物理口，否则容器环境会把结论带偏。
   */
  virtual?: boolean
}

export interface EnvTimeSync {
  /** 时间同步服务名：chronyd / ntpd / systemd-timesyncd / none */
  service?: string
  /** 服务是否在运行（systemctl is-active） */
  running?: boolean
  /** 是否已同步（`timedatectl` 的 System clock synchronized，或 chronyc tracking 的 Leap status） */
  synchronized?: boolean
  /** 上游时间源地址，原样 */
  servers?: string[]
}

export interface EnvSecurity {
  /** SELinux 状态：enforcing / permissive / disabled / not-installed */
  selinux?: string
  /** firewalld 是否运行 */
  firewalld?: boolean
  /** ufw 是否运行 */
  ufw?: boolean
}

/** 采集到的全部事实。顶层字段全可选，见文件头「缺失不等于通过」。 */
export interface EnvFacts {
  schema: number
  /** 采集时间，ISO 8601 */
  collectedAt?: string
  collector?: EnvCollector
  os?: EnvOs
  cpu?: EnvCpu
  memory?: EnvMemory
  hugepages?: EnvHugepages
  disks?: EnvDisk[]
  mounts?: EnvMount[]
  nics?: EnvNic[]
  timeSync?: EnvTimeSync
  security?: EnvSecurity
  /**
   * 少量内核参数的现值，白名单采集（不做全量 `sysctl -a`：
   * 全量输出含大量与本检查无关且可能带主机信息的键）。
   */
  kernelParams?: Record<string, string>
}

/** 解析阶段的问题：只报位置与原因，不猜原值。 */
export interface EnvIssue {
  level: 'error' | 'warn'
  /** 出问题的路径，如 `nics[2].speedMbps` */
  path: string
  message: string
}

export type EnvCategory = 'host' | 'cpu' | 'memory' | 'storage' | 'network' | 'time' | 'security'

export const ENV_CATEGORY_LABEL: Record<EnvCategory, string> = {
  host: '主机与系统',
  cpu: 'CPU',
  memory: '内存与大页',
  storage: '磁盘与挂载',
  network: '网卡与冗余',
  time: '时间同步',
  security: '安全基线',
}

/** 规则不满足时的级别。`info` 表示只记录、不判定。 */
export type EnvSeverity = 'error' | 'warn' | 'info'

export type EnvCheckStatus =
  /** 满足判据 */
  | 'pass'
  /** 不满足判据，且规则级别为 error */
  | 'fail'
  /** 不满足判据，且规则级别为 warn */
  | 'warn'
  /** 仅记录实测值，不作判定（规则级别 info） */
  | 'recorded'
  /** 依赖的采集字段不存在：没有数据，不能算通过 */
  | 'not-collected'
  /** 前置条件不成立（如需要规划台账但未提供） */
  | 'not-applicable'

export interface EnvCheckResult {
  id: string
  title: string
  category: EnvCategory
  severity: EnvSeverity
  status: EnvCheckStatus
  /** 实测值，人可读；not-collected 时为空 */
  observed: string
  /** 判据/期望，人可读 */
  expected: string
  /** 依据出处：写清是项目纪律、通用基线还是可调阈值 */
  basis: string
  /** 处置建议（只描述，不执行） */
  action?: string
}

/** 报告结论。顺序判定：blocked > incomplete > warning > ok。 */
export type EnvVerdict = 'ok' | 'warning' | 'incomplete' | 'blocked'

export interface EnvCheckSummary {
  pass: number
  fail: number
  warn: number
  recorded: number
  notCollected: number
  notApplicable: number
  verdict: EnvVerdict
}

/** 阈值：全部有默认值，可在调用处覆盖并写明理由。 */
export interface EnvCheckOptions {
  /** 根分区可用率低于此值判 fail（百分比，默认 5） */
  rootFreeErrorPct?: number
  /** 根分区可用率低于此值判 warn（百分比，默认 15） */
  rootFreeWarnPct?: number
  /** 物理网卡最少块数（默认 2：管理与业务分离） */
  minPhysicalNics?: number
  /** 规划台账中与采集主机同名的设备；缺省时依赖台账的规则为 not-applicable */
  planned?: PlannedDevice
}

/** 从 Project 台账里挑出来的、与采集主机同名的一台设备。 */
export interface PlannedDevice {
  name: string
  type?: string
  role?: string
  model?: string
  /** 规划盘数（从 hardware 描述里数出来的「N*容量」或「N×容量」的 N 之和） */
  plannedDisks?: number
  /** 规划网卡数；从 hardware 描述里数不出时为 undefined */
  plannedNics?: number
}
