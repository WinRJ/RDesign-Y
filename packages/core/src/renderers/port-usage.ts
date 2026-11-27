// 渲染器：端口使用与余量表
//
// 为什么单独一张表，而不是并进 LLD：LLD 的接线表按甲方模板定死（服务器接线 / 交换机接线两张），
// 往里塞第三张会改交付结构；而端口余量是**自检与施工准备**用的，交付时机也不同
// （上线前核对「还有几个空口」，评审时不需要）。所以做成独立导出，谁要谁导。
//
// 三件事必须说清，否则这张表比没有更危险：
//  1. 已用 = 真实链路占用的口 + 意图里声明的逻辑占用（M-LAG / 聚合 / 三层互联）；
//  2. 未用 = 面板 − 已用。面板查不到（型号未收录）时**不编端口名**，只给一行「未核对」；
//  3. 「未用」不等于「可以随便插」：shutdown 策略由意图决定，表里如实反映是否 shutdown。

import ExcelJS from 'exceljs'
import type { Device, Project } from '../model'
import type { SwitchIntent } from '../switch/types'
import { panelPortsOf, usedPhysicalPorts } from '../switch/plan'
import { resolvePanel } from '../switch/panel'
import { effectiveLinks } from '../uplink'
import { writeLldTable, type TableLike } from './lld'

export const PORT_USAGE_COLUMNS = [
  '序号',
  '交换机',
  '机柜',
  'U位',
  '端口',
  '状态',
  '用途或对端',
  '对端端口',
  'VLAN',
  '介质',
  '备注',
] as const

/** 一行的状态：已用 / 未用 / 未核对（面板查不到，列不出未用口） */
export type PortStatus = '已用' | '未用' | '未核对'

export interface PortUsageSummary {
  device: string
  total: number
  used: number
  unused: number
  /** 面板未收录时为 true：此时 total/used/unused 只统计已知部分 */
  unverified: boolean
}

export interface PortUsageResult extends TableLike {
  summaries: PortUsageSummary[]
}

function mediaText(media: string | undefined): string {
  return media?.trim() || '—'
}

/** 无意图时按型号查面板；面板未收录返回空数组，绝不按型号名猜端口 */
function panelFromModel(dev: Device): string[] {
  const resolved = resolvePanel(dev.vendor, dev.model)
  return resolved.ok ? resolved.panel.ports : []
}

function vlanText(vlan: number | undefined): string | number {
  return vlan === undefined ? '—' : vlan
}

/**
 * 生成端口使用表。
 *
 * 设备按「交换机」筛：端口余量只对交换机成立；服务器侧端口由归属推导（T1 / IPMI），
 * 逐台列会在交付里变成几十行噪音，真正要看的是交换机还剩几个口。
 */
export function buildPortUsage(project: Project, intents: SwitchIntent[] = []): PortUsageResult {
  // 链路的 a.device / b.device 在项目里存的是设备 id；导入路径偶尔留下名字。
  // 两种都建映射，避免「明明接了线，端口表却说未用」这种最难查的错。
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  const byName = new Map(project.devices.map((d) => [d.name, d]))
  const resolve = (key: string): Device | undefined => byId.get(key) ?? byName.get(key)

  const rackName = new Map(project.racks.map((r) => [r.id, r.name]))
  const links = effectiveLinks(project)
  const intentByName = new Map(intents.map((i) => [i.hostname, i]))

  const rows: Array<Array<string | number>> = []
  const summaries: PortUsageSummary[] = []
  let seq = 0

  for (const dev of project.devices) {
    if (dev.type !== 'switch') continue
    const intent = intentByName.get(dev.name)
    const rack = rackName.get(dev.rack) ?? dev.rack
    let usedCount = 0

    // ———— 1. 真实链路占用的口 ————
    const linked = new Set<string>()
    for (const lk of links) {
      const isA = resolve(lk.a.device)?.id === dev.id
      const isB = resolve(lk.b.device)?.id === dev.id
      if (!isA && !isB) continue
      const self = isA ? lk.a : lk.b
      const peer = isA ? lk.b : lk.a
      const peerDev = resolve(peer.device)
      linked.add(self.port)
      usedCount++
      rows.push([
        ++seq, dev.name, rack, dev.u, self.port, '已用',
        peerDev?.name ?? peer.device, peer.port,
        vlanText(lk.vlan), mediaText(lk.media),
        lk.desc?.trim() || '',
      ])
    }

    // ———— 2. 意图里的逻辑占用（M-LAG / 聚合 / 三层互联），链路没覆盖到的才补 ————
    if (intent) {
      for (const p of usedPhysicalPorts(intent)) {
        if (linked.has(p.name)) continue
        linked.add(p.name)
        usedCount++
        rows.push([++seq, dev.name, rack, dev.u, p.name, '已用', p.usage, '—', '—', '—', ''])
      }
    }

    // ———— 3. 面板剩余口 ————
    const panel = intent ? panelPortsOf(intent) : panelFromModel(dev)
    const unusedPorts = panel.filter((p) => !linked.has(p))
    // shutdown 策略：只有意图明确开了 shutdown 才写，缺省 true 但无意图时不替它决定
    const shutdown = intent?.ports?.shutdownUnused !== false
    const unusedNote = intent && shutdown ? '未用，配置里 shutdown' : ''
    for (const port of unusedPorts) {
      rows.push([++seq, dev.name, rack, dev.u, port, '未用', '—', '—', '—', '—', unusedNote])
    }

    if (panel.length === 0) {
      // 不编端口名：型号面板未收录时，唯一诚实的信息是「这台设备的空口列不出来」
      const why = dev.model ? `型号 ${dev.model} 面板未收录` : '未填型号'
      rows.push([++seq, dev.name, rack, dev.u, '—', '未核对', '—', '—', '—', '—', `${why}，未用口无法列出`])
    }

    summaries.push({
      device: dev.name,
      total: panel.length,
      used: usedCount,
      unused: panel.length === 0 ? 0 : Math.max(0, panel.length - usedCount),
      unverified: panel.length === 0,
    })
  }

  return { name: '端口使用与余量', columns: PORT_USAGE_COLUMNS, rows, summaries }
}

/** 导出为 xlsx：一张表 + 一张按交换机汇总的余量页 */
export async function renderPortUsageXlsx(project: Project, intents: SwitchIntent[] = []): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'RDesign'
  const usage = buildPortUsage(project, intents)
  writeLldTable(wb, usage)

  const sum: TableLike = {
    name: '端口余量汇总',
    columns: ['交换机', '总端口', '已用', '剩余', '备注'],
    rows: usage.summaries.map((s) => [
      s.device,
      s.total,
      s.used,
      s.unused,
      s.unverified ? '面板未收录：上表「未核对」' : '',
    ]),
  }
  writeLldTable(wb, sum)

  return wb.xlsx.writeBuffer() as unknown as Promise<Uint8Array>
}
