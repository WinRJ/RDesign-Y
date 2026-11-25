// 线缆目录 —— 让接线表能直接拿去备料
//
// 为什么要有这张表：接线表不只是「哪个口接哪个口」。甲方把它交给施工队布线，
// 同时按它统计要买多少根网线、多少对光纤（LLD-C 每张接线表底下都有「小计项」：
// 线缆名称 + 长度 + 数量）。要做到这一点，两列必须是可以下单的值：
//   · 线缆类型 —— 必须是**在售规格全称**，不能是我们自己的简称（「光纤」「DAC」没法采购）；
//   · 长度 —— 必须是**有货的规格长度**。预制成端线缆按档供应（3/5/10/12/15/20…），
//     没有 10.3 m 这一档，写实测值去下单会被供应商打回来。
//
// 所以分成两个动作，互不覆盖：
//   1. 实测值留在 Link.lengthM（验收按它复核走线）；
//   2. 领料按规格长度（`skuLengthOf` 向上取到有货档），差额写进备注。
// 不做「按 U 位算长度」——U 位只能算直线距离，绕桥架留余量后常差一倍，
// 算出来的数既不能下单也不能验收，还会被当成"已经规划好了"。
//
// 三条纪律：
//   1. 规格名照抄甲方 LLD 列头与厂商目录，不改写成自己的叫法；
//   2. 介质名 → 线缆类型 只做显式匹配，认不出就返回 undefined，
//      由接线表报 <待补充> 并进缺口清单。猜成"最像的那个"会让辅材统计多买一批用不上的线；
//   3. 传输距离上限取保守值，只用来拦明显不可能的距离（120 m 铜缆、10 m 无源 DAC），
//      不当成链路预算工具。

import type { Project } from './model'
import { speedOfPort, type PortSpeed } from './switch/panel'

export type CableKind = 'mpo' | 'lc-mm' | 'lc-sm' | 'cat6' | 'cat5e' | 'dac' | 'aoc'

export interface CableSpec {
  id: string
  /** 规格全称：交付表的「线缆类型」列直接写它，也是采购单上的品名 */
  name: string
  /** 提示语里用的短名（`六类跳线`），避免报错信息拖一行 */
  short: string
  kind: CableKind
  /** 有货的规格长度（米），升序。取值来自 LLD-C 的「小计项」档位 */
  skuLengths: readonly number[]
  /**
   * 各速率下的传输距离上限（米）。缺项表示**这种线带不了这个速率**——
   * 与"上限很短"是两回事：LC 双工多模带 100G 不是距离问题，是芯数不够。
   */
  maxRunM: Partial<Record<PortSpeed, number>>
}

/** 预制线缆常见档位（LLD-C 小计项列了 3~65 m 共 20 档，DAC 另有短档） */
const PATCH_STEPS = [3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65] as const

export const CABLES: readonly CableSpec[] = [
  {
    id: 'mpo-om3',
    name: 'MPO-MPO预制主干OM3多模万兆12芯/8芯光缆，B极性',
    short: 'MPO 主干光缆',
    kind: 'mpo',
    skuLengths: PATCH_STEPS,
    // 40GBASE-SR4 / 100GBASE-SR4 都是 8 芯并行，OM3 上 40G 100 m、100G 70 m
    maxRunM: { '40G': 100, '100G': 70, '400G': 70 },
  },
  {
    id: 'lc-lc-om3',
    name: '抗弯曲LC-LC双工OM3多模万兆光纤跳线',
    short: 'LC-LC 多模跳线',
    kind: 'lc-mm',
    skuLengths: PATCH_STEPS,
    // 双工 LC 只有两芯：1G/10G/25G 可以，40G 以上必须换并行光缆
    maxRunM: { '1G': 550, '10G': 300, '25G': 70 },
  },
  {
    id: 'lc-lc-os2',
    name: '抗弯曲LC-LC双工OS2单模光纤跳线，黄色',
    short: 'LC-LC 单模跳线',
    kind: 'lc-sm',
    skuLengths: PATCH_STEPS,
    maxRunM: { '1G': 10000, '10G': 10000, '25G': 10000, '100G': 10000 },
  },
  {
    id: 'cat6-blue',
    name: '六类非屏蔽成品网络跳线，蓝色',
    short: '六类跳线',
    kind: 'cat6',
    skuLengths: PATCH_STEPS,
    // 10GBASE-T 在六类（非六类A）上只有 55 m；1G 满 100 m
    maxRunM: { '1G': 100, '10G': 55 },
  },
  {
    id: 'cat5e-red',
    name: '超五类非屏蔽成品网络跳线，红色',
    short: '超五类跳线（红）',
    kind: 'cat5e',
    skuLengths: PATCH_STEPS,
    // 红色是网络隔离的颜色标识（政务外网），速率只到 1G
    maxRunM: { '1G': 100 },
  },
  {
    id: 'dac-10g',
    name: '万兆SFP+无源高速铜缆（DAC）',
    short: '万兆 DAC',
    kind: 'dac',
    skuLengths: [1, 2, 3, 5, 7],
    maxRunM: { '10G': 7 },
  },
  {
    id: 'aoc-25g',
    name: '25G SFP28有源光缆（AOC）',
    short: '25G AOC',
    kind: 'aoc',
    skuLengths: [3, 5, 7, 10, 15, 20, 25, 30],
    maxRunM: { '10G': 30, '25G': 30 },
  },
]

export function cableById(id: string | undefined): CableSpec | undefined {
  return CABLES.find((c) => c.id === id)
}

/** 归一化介质名：大小写、空格、连字符、下划线都不敏感（`MMF-OM3` / `mmf om3` 同一个东西） */
const norm = (s: string): string => s.trim().toUpperCase().replace(/[\s_\-/]/g, '')

/**
 * 介质名 → 线缆类型。认不出返回 undefined（表里报缺，不猜）。
 *
 * 顺序有讲究：MPO 在 LC 之前判（`MPO-OM3` 同时含 MPO 与 OM3，它是主干光缆不是跳线）；
 * 超六类（CAT6A / 6A）**故意不匹配**六类——两者在 10GBASE-T 上的可用距离不同，
 * 归到六类会让人按六类备料，到现场跑不满 10G。目录里没有的就报未归类。
 */
export function cableOfMedia(media: string | undefined): CableSpec | undefined {
  if (!media) return undefined
  const m = norm(media)
  if (!m) return undefined
  if (/超六类|CAT6A|CAT6E|6A类/.test(m)) return undefined
  if (/MPO|MTP/.test(m)) return cableById('mpo-om3')
  if (/AOC/.test(m)) return cableById('aoc-25g')
  if (/DAC|高速铜缆|直连铜缆/.test(m)) return cableById('dac-10g')
  if (/CAT6|六类|6类/.test(m)) return cableById('cat6-blue')
  if (/CAT5|超五类|五类|5类/.test(m)) return cableById('cat5e-red')
  if (/OS2|SMF|单模/.test(m)) return cableById('lc-lc-os2')
  if (/LC|OM3|OM4|MMF|多模|光纤/.test(m)) return cableById('lc-lc-om3')
  return undefined
}

/**
 * 表单下拉给的常用介质写法（每一个都能被 cableOfMedia 认出）。
 *
 * 不列 CAT6A / 超六类：目录里没有这个规格，列出来等于引导用户填一个会被报缺的值。
 * 要支持就先把规格与距离上限查清楚再加进来。
 */
export const MEDIA_HINTS = ['DAC', 'AOC', 'MPO-OM3', 'MPO-OM4', 'MMF-OM3', 'MMF-OM4', 'SMF-OS2', 'CAT6', 'CAT5E'] as const

export interface SkuLength {
  /** 采购用的规格长度；超出最大档或未填时为 undefined */
  meters?: number
  /** 实测值与规格不同（向上取档）时的说明，写进接线表备注 */
  note?: string
  /** 超出最大预制档，需定制 */
  custom: boolean
}

/**
 * 实测长度 → 可采购的规格长度（向上取到最近的有货档）。
 *
 * 向上取而不是四舍五入：预制成端线缆不够长就是废线，多 1 米还能盘在柜里。
 * 恰好等于某档时不算取整，不写备注（避免每行都挂一句"按 X m 规格"）。
 */
export function skuLengthOf(cable: CableSpec | undefined, meters: number | undefined): SkuLength {
  if (meters === undefined || cable === undefined) return { custom: false }
  const hit = cable.skuLengths.find((s) => s >= meters - 1e-6)
  if (hit === undefined) {
    return { custom: true, note: `实测 ${meters}m 超出 ${cable.short} 最大预制规格 ${cable.skuLengths[cable.skuLengths.length - 1]}m，需定制` }
  }
  if (Math.abs(hit - meters) < 1e-6) return { meters: hit, custom: false }
  return { meters: hit, custom: false, note: `实测 ${meters}m，按 ${hit}m 规格领料` }
}

/** 一条链路的线缆结论：类型、规格长度、备注补充、以及不能用的原因 */
export interface LinkCable {
  cable?: CableSpec
  /** 未归类/未填时的原值，报缺时点名用 */
  media?: string
  sku: SkuLength
  /** 致命矛盾（100G 用双工 LC、超过距离上限），生成接线表时写进备注并计入校验 */
  problem?: string
}

/**
 * 解析一条链路的线缆。速率从两端端口名推断（面板未收录的设备推断不出，就跳过距离校验）。
 *
 * 「带不了这个速率」与「超出距离」分开报：前者要换线（换 MPO 或单模），
 * 后者只能改走线或加中继。混成一句"线不合适"现场不知道该怎么办。
 */
export function resolveLinkCable(
  project: Project,
  a: { device: string; port: string },
  b: { device: string; port: string },
  media: string | undefined,
  meters: number | undefined,
): LinkCable {
  const cable = cableOfMedia(media)
  const sku = skuLengthOf(cable, meters)
  if (!cable) return { sku, media }

  const devOf = (id: string) => project.devices.find((d) => d.id === id || d.name === id)
  const da = devOf(a.device)
  const db = devOf(b.device)
  const sa = speedOfPort(da?.vendor, da?.model, a.port)
  const sb = speedOfPort(db?.vendor, db?.model, b.port)
  // 两端速率不一致本身就是问题（10G SFP+ 插不进 100G QSFP28 的孔），
  // 这里先按较高速率核线缆容量：宁可报"带不了"，也不要按低速口过了校验
  const speeds = [sa, sb].filter((s): s is PortSpeed => s !== undefined)
  const top = speeds.sort((x, y) => speedRank(y) - speedRank(x))[0]

  let problem: string | undefined
  if (top) {
    const limit = cable.maxRunM[top]
    if (limit === undefined) {
      problem = `${cable.short} 带不了 ${top}（芯数/规格不够），请改主干光缆或单模`
    } else if (meters !== undefined && meters > limit) {
      problem = `实测 ${meters}m 超出 ${cable.short} 在 ${top} 下的 ${limit}m 上限`
    }
  }
  return { cable, sku, problem }
}

function speedRank(s: PortSpeed): number {
  return { '1G': 1, '10G': 10, '25G': 25, '40G': 40, '100G': 100, '400G': 400 }[s]
}
