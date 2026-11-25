// 网络结构 / 平面 / ASW 用途：规划模型与交换机配置域共用的词汇
//
// 为什么单独一个文件（与 `plane.ts` 同理）：这三组枚举既是规划数据（项目用哪种网络结构、
// 某台交换机服务哪个平面、哪类下挂），也是配置生成的输入（决定 VLAN 集合）。
// 放在 `switch/` 里会让纯数据模型反向依赖配置域；放在 `model.ts` 里则让配置生成器
// 依赖整个规划模型。放中立文件后两侧各自 import，依赖仍是单向的。
//
// 改动这里等于改 VLAN 集合的判据：三网分离的管理网 ASW 只有 89/91，
// 把结构或平面猜错，配出来的 VLAN 就是错的。因此模型里这三项都要显式填写，禁止按角色名推。

/**
 * ASW 的下挂用途。参考规划中同一角色按「接哪类服务器」分三组，VLAN 集合完全不同：
 *  · compute       计算/通用节点 → 89/91/92/951
 *  · stor-mgmt     块存储业务接入（客户甲命名 ASW-StorMgmt-*）→ 891/902/892/904
 *  · stor-service  块存储内部接入（客户甲命名 ASW-StorService-*）→ 901/903
 */
export type AswKind = 'compute' | 'stor-mgmt' | 'stor-service'

export const ASW_KIND_LABEL: Record<AswKind, string> = {
  compute: '计算/通用节点接入',
  'stor-mgmt': '块存储业务接入',
  'stor-service': '块存储内部接入',
}

export const ASW_KINDS: AswKind[] = ['compute', 'stor-mgmt', 'stor-service']

export function isAswKind(v: unknown): v is AswKind {
  return typeof v === 'string' && (ASW_KINDS as string[]).includes(v)
}

/**
 * 网络结构：决定平面划分与 VLAN 组织方式。
 * 融合 = 业务/存储/管理共用同一物理网络，靠 VLAN 隔离；
 * 分离 = 各平面独立物理设备；两网分离 = 管理网独立，业务与存储融合。
 */
export type NetworkStructure = 'triple-fused' | 'triple-separated' | 'dual-separated'

export const STRUCTURE_LABEL: Record<NetworkStructure, string> = {
  'triple-fused': '三网融合',
  'triple-separated': '三网分离',
  'dual-separated': '两网分离',
}

export const NETWORK_STRUCTURES: NetworkStructure[] = ['triple-fused', 'triple-separated', 'dual-separated']

export function isNetworkStructure(v: unknown): v is NetworkStructure {
  return typeof v === 'string' && (NETWORK_STRUCTURES as string[]).includes(v)
}
