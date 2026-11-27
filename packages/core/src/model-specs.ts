// 型号公开规格默认值 —— 台账里已知型号但缺 U 位 / 端口数时的预填来源
//
// 为什么不直接写进 catalog：catalog 只收「会被规划采用的型号」，本表是手填或导入台账时
// 的兜底预填，两者用途不同；把公开资料里的全部型号塞进下拉会把参考值变成规划事实。
// 为什么不按型号名推：型号尾码的端口数规则只对少数厂商成立，跨厂商套用会配出错端口。
//
// 三条纪律：
//  1. 只收公开资料明确写出 U 数或端口数的型号，每条带 source 供人核对；没写就留空。
//  2. 显式值优先，本表只在字段缺失时预填；查不到返回 undefined，不猜一个数。
//  3. 高度优先取 catalog、端口数优先取 panel —— 两张既有表是对应字段的事实源，
//     本表只补它们未覆盖的型号，避免同一事实写两处。

import { DEVICE_CATEGORIES, findVendorOption } from './catalog'
import { panelPortCount } from './switch/panel'

export interface ModelSpec {
  /** 配置模板 id 或中文厂商名，两者都按 catalog 归一 */
  vendor: string
  model: string
  /** 公开规格写明的机架高度（U） */
  height?: number
  /** 物理端口总数（下行 + 上行），不代表可分配业务口，也不提供端口命名 */
  ports?: number
  /** 出处类别与关键规格，写给人核对；不含客户、项目或采购编号 */
  source: string
}

const SPECS: ModelSpec[] = [
  // 紫光恒越官网规格页：形态与端口数为明确标注
  { vendor: '紫光恒越', model: 'R3810 G5', height: 2, source: '紫光恒越官网：2U 双路机架，飞腾 S2500' },
  { vendor: '紫光恒越', model: 'R3810 G6', height: 2, source: '紫光恒越官网：2U 双路机架，飞腾 S5000C 64 核' },
  { vendor: '紫光恒越', model: 'R3810 G7', height: 2, source: '紫光恒越官网：2U 双路机架，飞腾 S5000C-E' },
  { vendor: '紫光恒越', model: 'R3911 G6', height: 4, source: '紫光恒越官网：4U 双路 AI 服务器，8–10 张全高全长卡' },
  { vendor: '紫光恒越', model: 'R3910 G7', height: 8, source: '紫光恒越官网：8U 空间，国产 OAM 模组训练服务器' },
  { vendor: '紫光恒越', model: 'S6600XP-54XG-EI-G', ports: 54, source: '紫光恒越官网：48×10GE SFP+ + 2×QSFP + 4×100GE QSFP28' },

  // 中科可控官网规格页：H0 为海光 C86 平台，H1/-G30 命名不可互推
  { vendor: '中科可控', model: 'R6240H0', height: 2, source: '中科可控官网：2U 双路，海光 7000 系列' },
  { vendor: '中科可控', model: 'R6240H0L', height: 2, source: '中科可控官网：R6240H0 冷板液冷版，2U' },
  { vendor: '中科可控', model: 'R6250H0', height: 2, source: '中科可控官网：2U 双路，海光 C86-4G' },
  { vendor: '中科可控', model: 'R6250H0L', height: 2, source: '中科可控官网：R6250H0 冷板液冷版，2U' },
  { vendor: '中科可控', model: 'R5240H0', height: 2, source: '中科可控官网：2U 双路，海光 5000 系列' },
  { vendor: '中科可控', model: 'R3240H0', height: 2, source: '中科可控官网：2U 单路，海光 7000/5000 系列' },
  { vendor: '中科可控', model: 'R225H0', height: 2, source: '中科可控官网：2U 单路，海光 C86-4G' },
  { vendor: '中科可控', model: 'H210-G30', height: 1, source: '中科可控官网：1U 单路，海光 3000 系列' },

  // 融智通官网与公开采购规格：进网许可证型号，端口数只取明确标注的固定端口
  { vendor: '融智通', model: 'RZ0803-H24T4XCA', height: 1, ports: 28, source: '公开采购规格：1U，24×GE 电口 + 4×万兆 SFP+' },
  { vendor: '融智通', model: 'RZ0803-H48T4XC', ports: 52, source: '融智通官网：48 千兆电口 + 4 万兆光口' },
  { vendor: '融智通', model: 'RZ2805-48YS8CQ', ports: 56, source: '公开资料：48×25GE + 8×100GE' },
  { vendor: '融智通', model: 'RZL8000-M6', height: 2, source: '融智通官网：2U 双主控路由器，6 业务槽位' },

  // 第二批：厂商官网规格页 / 产品白皮书 / 公开采购规格明确给出的形态与固定端口
  { vendor: '浪潮', model: 'CS5280H3', height: 2, source: '浪潮新品资料：通用均衡 2U 双路机架，海光 C86-4G' },
  { vendor: '中科可控', model: 'R8450H0', height: 4, source: '中科可控官网：4U 机架，175.5mm 高，4 路 C86-4G' },
  { vendor: '联想', model: 'KR744h G3-s', height: 4, source: '公开采购入围规格：机架式 4U，4 路海光 C86（开天信创线）' },
  { vendor: '深信服', model: 'AF-1000-L2200', height: 1, source: '公开产品规格：1U，6 千兆电口 + 4 万兆光口' },
  // AF-2000-L2202 有 -BU（2U）与 -OS（1U）两种公开规格，不给统一默认

  // 新华三 S9825-G：官方硬件描述给的是机箱尺寸，插卡式不给固定端口数
  { vendor: '新华三', model: 'S9825-8C-G', height: 3, source: 'H3C 硬件描述：130.5×440×760mm（约 3U），8 个插卡槽，无固定端口' },
  { vendor: '新华三', model: 'S9825-64DH-G', height: 2, ports: 66, source: 'H3C 硬件描述：88.1mm 高（2U），64×400G QSFP112 + 2×25G SFP28' },

  // 迈普 NSS 系列：官网给出逐型号固定端口与 44.2mm 机箱高度（1U），扩展槽不计入固定端口
  { vendor: '迈普', model: 'NSS5830-56XQFP', height: 1, ports: 56, source: '迈普官网：48×10G SFP+ + 8×100G QSFP28，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS5830-32XQFP', height: 1, ports: 32, source: '迈普官网：24×10G SFP+ + 8×100G QSFP28，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS5830-54XTQFP', height: 1, ports: 54, source: '迈普官网：48 万兆电口 + 6×100G QSFP28，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS3530-30TXF', height: 1, ports: 30, source: '迈普官网：24×GE + 6×SFP+，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS3530-54TXF', height: 1, ports: 54, source: '迈普官网：48×GE + 6×SFP+，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS3530-30TXP', height: 1, ports: 30, source: '迈普官网：24×GE + 6×SFP+（PoE），44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS3530-54TXP', height: 1, ports: 54, source: '迈普官网：48×GE + 6×SFP+（PoE），44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS3530-38GTXF', height: 1, ports: 38, source: '迈普官网：24×SFP + 8×GE + 6×SFP+，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS3530-54GXF', height: 1, ports: 54, source: '迈普官网：48×SFP + 6×SFP+，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS3530-28TXP', height: 1, ports: 28, source: '迈普官网：24×GE + 4×SFP+（PoE），44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS4330-60TXF', height: 1, ports: 52, source: '迈普官网：48×GE + 4×SFP+，2 扩展槽不计，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS4330-36TXF', height: 1, ports: 28, source: '迈普官网：24×GE + 4×SFP+，2 扩展槽不计，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS4330-60GXF', height: 1, ports: 52, source: '迈普官网：48×SFP + 4×SFP+，2 扩展槽不计，44.2mm（1U）' },
  { vendor: '迈普', model: 'NSS4330-36GXF', height: 1, ports: 28, source: '迈普官网：24×SFP + 4×SFP+，2 扩展槽不计，44.2mm（1U）' },
]

function keyOf(model: string): string {
  return model.trim().toUpperCase().replace(/\s+/g, ' ')
}

/** vendorId 与中文名都归一成小写 id；catalog 没收录的厂商按原串小写处理 */
function vendorKeyOf(vendor: string | undefined): string | undefined {
  const needle = vendor?.trim()
  if (!needle) return undefined
  for (const cat of DEVICE_CATEGORIES) {
    const opt = findVendorOption(cat, needle)
    if (opt) return (opt.vendorId ?? opt.vendor).toLowerCase()
  }
  return needle.toLowerCase()
}

function sameVendor(spec: ModelSpec, wanted: string | undefined): boolean {
  return wanted === undefined || vendorKeyOf(spec.vendor) === wanted
}

/**
 * 查公开规格条目。未给厂商时要求型号唯一命中 —— 同一个型号字符串跨厂商撞名时
 * 不猜厂商，宁可报未收录。
 */
export function findModelSpec(vendor: string | undefined, model: string | undefined): ModelSpec | undefined {
  if (!model?.trim()) return undefined
  const key = keyOf(model)
  const wanted = vendorKeyOf(vendor)
  const hits = SPECS.filter((s) => keyOf(s.model) === key && sameVendor(s, wanted))
  if (wanted === undefined && hits.length !== 1) return undefined
  return hits[0]
}

/**
 * 缺 U 位时的预填值。优先取 catalog 里已确认的高度（LLD / 官方规格），
 * 再退到公开规格表；两者都没有就返回 undefined，由调用方决定报缺还是保留原值。
 */
export function defaultHeightOf(vendor: string | undefined, model: string | undefined): number | undefined {
  if (!model?.trim()) return undefined
  const key = keyOf(model)
  const wanted = vendorKeyOf(vendor)
  const hits: number[] = []
  for (const cat of DEVICE_CATEGORIES) {
    for (const v of cat.vendors) {
      if (wanted !== undefined && vendorKeyOf(v.vendorId ?? v.vendor) !== wanted) continue
      for (const m of v.models) {
        if (m.height !== undefined && keyOf(m.model) === key) hits.push(m.height)
      }
    }
  }
  if (hits.length > 0) {
    // 未给厂商时撞名不猜；给了厂商但目录里高度不一致也算不可判
    return wanted === undefined && hits.length > 1 ? undefined : hits[0]
  }
  return findModelSpec(vendor, model)?.height
}

/**
 * 交换机物理端口总数的预填值。华为 / H3C 有整块面板，先走 panel（那里还有端口名），
 * 其余厂商只在公开规格表明确写出端口数时给值；不提供端口名，避免把总数当命名规则。
 */
export function defaultPortsOf(vendor: string | undefined, model: string | undefined): number | undefined {
  const fromPanel = panelPortCount(vendor, model)
  if (fromPanel !== undefined) return fromPanel
  return findModelSpec(vendor, model)?.ports
}
