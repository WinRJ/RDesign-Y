// 型号面板 —— “这台交换机前面板到底有哪些口”
//
// 为什么要有这张表：接入交换机的物理端口由型号决定（48×25G + 8×100G 就是 56 个口），
// 规划只决定“哪些口接什么”。端口名靠人手写会出两类错：
//  1. 写错名字（CE6866 只有 8 个 100G，写成 `100GE1/0/47` 设备上根本没有这个口）；
//  2. 漏写未使用口 —— 标准要求未使用口逐口 `shutdown`，漏一个就是一次现场整改。
// 所以面板由型号查表，未使用口由“面板 − 已占用”算出来，不再要求人列全量端口。
//
// 三条纪律：
//  1. 只收录有出处的型号。出处写在条目的 source 里，取自厂商规格或型号命名规则；
//     拿不准的型号（插卡机框、速度标 40/100G 双档）**不收录**，宁可报“面板未收录”。
//  2. 只收录端口命名有依据的厂商。华为 VRP 与 H3C Comware 的命名在仓库快照与厂商文档里
//     都成立；迈普/锐捷/中兴目前只有零星 10G/1G 证据，凑不齐整块面板，一律返回未收录，
//     等有实测配置再补，不按“看起来像”的格式拼。
//  3. 查询是纯函数，同一型号两次查询结果一致，可进快照与单测。

import type { VendorId } from './types'

/** 端口速率档。只用于推导端口名与排序，不代表芯片能力。 */
export type PortSpeed = '1G' | '10G' | '25G' | '40G' | '100G' | '400G'

/** 面板上的一组同速端口。顺序即编号顺序：下行在前、上行在后。 */
export interface PanelGroup {
  speed: PortSpeed
  count: number
}

export interface PanelSpec {
  vendor: VendorId
  model: string
  groups: PanelGroup[]
  /** 出处：厂商规格或型号命名规则，写给人核对 */
  source: string
}

const PANELS: PanelSpec[] = [
  // ---- 华为 CloudEngine：型号编码即端口构成（48S6CQ = 48×SFP+ + 6×QSFP28）----
  { vendor: 'huawei', model: 'CE6881-48S6CQ', groups: [{ speed: '10G', count: 48 }, { speed: '100G', count: 6 }], source: '华为 CloudEngine 硬件清单：48×10GE SFP+ + 6×100GE QSFP28' },
  { vendor: 'huawei', model: 'CE6881H-48S6CQ', groups: [{ speed: '10G', count: 48 }, { speed: '100G', count: 6 }], source: 'CE6881H 系列同 48S6CQ 面板' },
  { vendor: 'huawei', model: 'CE6881H-48T6CQ', groups: [{ speed: '10G', count: 48 }, { speed: '100G', count: 6 }], source: '48×10GE 电口 + 6×100GE；VRP 里电口同样命名 10GE' },
  { vendor: 'huawei', model: 'CE6857-48S6CQ', groups: [{ speed: '10G', count: 48 }, { speed: '100G', count: 6 }], source: '华为 CloudEngine 硬件清单：48×10GE + 6×100GE' },
  { vendor: 'huawei', model: 'CE6863H-48S6CQ', groups: [{ speed: '25G', count: 48 }, { speed: '100G', count: 6 }], source: 'CE6863 系列为 25GE 下行：48×25GE + 6×100GE' },
  { vendor: 'huawei', model: 'CE6866-48S8CQ-P', groups: [{ speed: '25G', count: 48 }, { speed: '100G', count: 8 }], source: '48×25GE + 8×100GE（8 个上行，不是 48 个）' },
  { vendor: 'huawei', model: 'CE6885-48YS8CQ', groups: [{ speed: '25G', count: 48 }, { speed: '100G', count: 8 }], source: '48×25GE + 8×100GE（LLD-B 在用）' },
  { vendor: 'huawei', model: 'CE6885L-48YS8CQ', groups: [{ speed: '25G', count: 48 }, { speed: '100G', count: 8 }], source: 'CE6885L 同 48YS8CQ 面板' },
  { vendor: 'huawei', model: 'CE8851-32CQ8DQ-P', groups: [{ speed: '100G', count: 32 }, { speed: '400G', count: 8 }], source: '32×100GE + 8×400GE（CQ=100G、DQ=400G）' },
  { vendor: 'huawei', model: 'CE9855-32DQ', groups: [{ speed: '400G', count: 32 }], source: '32×400GE' },
  { vendor: 'huawei', model: 'CloudEngine S5736-S48T4XC', groups: [{ speed: '1G', count: 48 }, { speed: '10G', count: 4 }], source: '48×GE 电口 + 4×10GE（LLD-B 带外管理）' },
  { vendor: 'huawei', model: 'S5735-L24P4X', groups: [{ speed: '1G', count: 24 }, { speed: '10G', count: 4 }], source: '24×GE(PoE) + 4×10GE' },

  // ---- H3C：54QC = 48×10G + 6×QSFP+，56HF = 48×25G + 8×100G ----
  { vendor: 'h3c', model: 'S6520X-54QC-EI', groups: [{ speed: '10G', count: 48 }, { speed: '40G', count: 6 }], source: '54QC：48×10GE + 6×40GE QSFP+（LLD-B 在用）' },
  { vendor: 'h3c', model: 'S6800-54QF', groups: [{ speed: '10G', count: 48 }, { speed: '40G', count: 6 }], source: '54QF：48×10GE + 6×40GE QSFP+' },
  { vendor: 'h3c', model: 'S6850-56HF', groups: [{ speed: '25G', count: 48 }, { speed: '100G', count: 8 }], source: '56HF：48×25GE + 8×100GE（LLD-A 在用）' },
  { vendor: 'h3c', model: 'S6805-56HF', groups: [{ speed: '25G', count: 48 }, { speed: '100G', count: 8 }], source: '56HF：48×25GE + 8×100GE（LLD-A 在用）' },
  { vendor: 'h3c', model: 'S9820-64H', groups: [{ speed: '100G', count: 64 }], source: '64×100GE' },
  { vendor: 'h3c', model: 'S9850-32H', groups: [{ speed: '100G', count: 32 }], source: '32×100GE' },
  { vendor: 'h3c', model: 'S9855-32D', groups: [{ speed: '400G', count: 32 }], source: '32×400GE（LLD-B 在用）' },
  { vendor: 'h3c', model: 'S5130S-48T6X-EI-G-V2', groups: [{ speed: '1G', count: 48 }, { speed: '10G', count: 6 }], source: '48×GE + 6×10GE（LLD-A 带外接入）' },
]

/**
 * 厂商端口命名。键是速率档，值是“第几个口叫什么”。
 * 只写有依据的厂商：华为 VRP、H3C Comware 的命名在仓库快照（golden-switch/*.cfg）
 * 与厂商文档里都对得上；其余三家缺整块证据，不在表内 —— 查不到就返回未收录。
 */
const VENDOR_NAMING: Partial<Record<VendorId, Partial<Record<PortSpeed, (index: number) => string>>>> = {
  huawei: {
    '1G': (i) => `GE1/0/${i}`,
    '10G': (i) => `10GE1/0/${i}`,
    '25G': (i) => `25GE1/0/${i}`,
    '40G': (i) => `40GE1/0/${i}`,
    '100G': (i) => `100GE1/0/${i}`,
    '400G': (i) => `400GE1/0/${i}`,
  },
  h3c: {
    '1G': (i) => `GigabitEthernet1/0/${i}`,
    '10G': (i) => `Ten-GigabitEthernet1/0/${i}`,
    '25G': (i) => `Twenty-FiveGigE1/0/${i}`,
    '40G': (i) => `FortyGigE1/0/${i}`,
    '100G': (i) => `HundredGigE1/0/${i}`,
    '400G': (i) => `FourHundredGigE1/0/${i}`,
  },
}

export interface ResolvedPanel {
  vendor: VendorId
  model: string
  /** 全部物理端口名，按面板顺序：下行组在前、上行组在后 */
  ports: string[]
  groups: PanelGroup[]
  source: string
}

export type PanelResult =
  | { ok: true; panel: ResolvedPanel }
  | { ok: false; reason: string }

/** 型号查表。型号大小写与空格不敏感（`CE6881-48S6CQ` / `ce6881-48s6cq` 视为同一型号） */
function findSpec(vendor: string, model: string): PanelSpec | undefined {
  const key = model.trim().toUpperCase().replace(/\s+/g, ' ')
  return PANELS.find((p) => p.vendor === vendor && p.model.toUpperCase().replace(/\s+/g, ' ') === key)
}

/**
 * 解析某厂商某型号的面板。查不到时返回原因，由调用方决定报缺失还是阻断 ——
 * 这里不返回“空面板”，因为空面板与“该型号没有端口”无法区分。
 *
 * vendor 放宽成 string：设备台账里的 vendor 是自由字符串（项目间叫法有差异），
 * 传进来是拼错的厂商名时应当报「命名未建立」，而不是在类型层崩掉。
 */
export function resolvePanel(vendor: string | undefined, model: string | undefined): PanelResult {
  if (!vendor) return { ok: false, reason: '设备未填厂商，无法确定面板端口' }
  if (!model) return { ok: false, reason: '意图未给型号，无法确定面板端口' }
  const spec = findSpec(vendor, model)
  if (!spec) return { ok: false, reason: `型号 ${model} 的面板未收录（${vendor}）` }
  const naming = VENDOR_NAMING[vendor as VendorId]
  if (!naming) return { ok: false, reason: `${vendor} 的端口命名未建立` }
  const ports: string[] = []
  for (const group of spec.groups) {
    const name = naming[group.speed]
    if (!name) return { ok: false, reason: `${vendor} 的 ${group.speed} 端口命名未建立` }
    for (let i = 1; i <= group.count; i++) ports.push(name(i))
  }
  return { ok: true, panel: { vendor: vendor as VendorId, model: spec.model, ports, groups: spec.groups, source: spec.source } }
}

/** 面板总端口数；未收录返回 undefined（不猜一个数出来） */
export function panelPortCount(vendor: string | undefined, model: string | undefined): number | undefined {
  const r = resolvePanel(vendor, model)
  return r.ok ? r.panel.ports.length : undefined
}

/** 该型号的面板分组，供报告与表单提示“48×25G + 8×100G” */
export function describePanel(groups: PanelGroup[]): string {
  return groups.map((g) => `${g.count}×${g.speed}`).join(' + ')
}

/**
 * 端口名的速率档：`10GE1/0/1` → `10G`、`100GE1/0/1` → `100G`。
 *
 * 为什么需要它：接线表要写线缆规格，而**能不能用某根线由两端端口速率决定**——
 * 一对 LC 双工多模跳线带不了 100G（100GBASE-SR4 要 MPO-12 八芯），
 * 10m 的无源 DAC 也带不了 10G（无源铜缆 10G 上限 7m）。这些错误在设备上电前
 * 完全看不出来，只有靠端口速率去核。
 *
 * 端口名空格归一（甲方 LLD 里写成 `10GE 1/0/1`，VRP 回显是 `10GE1/0/1`），
 * 查不到就返回 undefined —— 面板未收录的设备（服务器、防火墙）不做速率推断，
 * 不拿「名字里带 GE」当速率。
 */
export function speedOfPort(
  vendor: string | undefined,
  model: string | undefined,
  port: string | undefined,
): PortSpeed | undefined {
  if (!port) return undefined
  const r = resolvePanel(vendor, model)
  if (!r.ok) return undefined
  const key = port.replace(/\s+/g, '').toUpperCase()
  const at = r.panel.ports.findIndex((p) => p.replace(/\s+/g, '').toUpperCase() === key)
  if (at < 0) return undefined
  let seen = 0
  for (const group of r.panel.groups) {
    seen += group.count
    if (at < seen) return group.speed
  }
  return undefined
}
