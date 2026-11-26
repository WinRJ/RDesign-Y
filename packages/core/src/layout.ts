// 拓扑分层自动布局 —— 纯计算，不产出 SVG（绘制在 renderers/topology.ts，交互在 Web 画布）
//
// 为什么固定分层，不用力导向：
//  · 交付规划图要的是「网络设备在上、计算存储在下」的读图习惯。力导向每次跑出来的位置都不同，
//    同一份规划导两次图不一样，评审时说不清哪张是对的；
//  · 分层结果可复现，golden 测试才钉得住，导出的 SVG 才能和界面一致。
//
// 手动坐标优先：设备被拖过（device.pos 有值）就永久用该坐标，自动布局不再覆盖它。
// 要恢复自动布局，由调用方清空 pos（Web 的「重置布局」就是干这个）。

import type { Device, Project } from './model'
import { effectiveLinks } from './uplink'

export interface TopoNode {
  device: Device
  x: number
  y: number
  manual: boolean // 是否为用户拖拽过的坐标（true 表示不参与自动居中，重排时保持原位）
}

export interface TopoEdge {
  id: string
  a: TopoNode
  b: TopoNode
  portA: string // a 侧端口名，画在连线一端，施工对照端口时不必回查表
  portB: string
  media: string
  desc?: string
}

// 行序即读图顺序：出口（路由器/防火墙）→ 交换 → 服务器/存储 → 其他。
// 未登记的类型落到第 3 行兜底，避免将来新增类型把整张图的行序打乱。
const LAYER_ORDER: Record<string, number> = {
  router: 0,
  firewall: 0,
  switch: 1,
  storage: 2,
  server: 2,
  other: 3,
}

export const NODE_W = 168
export const NODE_H = 56
const LAYER_GAP = 150 // 行间距：要容得下连线中段的端口标签与扇形偏移
const COL_GAP = 60

/**
 * 计算节点与连线的画布坐标。
 *
 * 画布宽度按「设备最多的一行」定，其余行水平居中——这样任何一行都不会被裁掉，
 * 也不会因为某行特别长而把短行挤到一边。
 */
export function layoutTopology(project: Project): { nodes: TopoNode[]; edges: TopoEdge[]; width: number; height: number } {
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  const layers = new Map<number, Device[]>()
  for (const d of project.devices) {
    const l = LAYER_ORDER[d.type] ?? 3
    if (!layers.has(l)) layers.set(l, [])
    layers.get(l)!.push(d)
  }

  const nodes: TopoNode[] = []
  const layerKeys = [...layers.keys()].sort((a, b) => a - b)
  // reduce 而非 Math.max(...arr)：设备清单很大时把数组展开成参数会栈溢出。
  // 三处尺寸计算统一按这个写法，避免「机柜侧改了、拓扑侧还留着一个」。
  const maxPerLayer = [...layers.values()].reduce((m, v) => Math.max(m, v.length), 1)
  const width = maxPerLayer * (NODE_W + COL_GAP) + COL_GAP

  layerKeys.forEach((layerIdx, rowIdx) => {
    const devs = layers.get(layerIdx)!
    devs.sort((a, b) => a.name.localeCompare(b.name)) // 同层按名字排序：输出稳定，diff 才不会满屏变化
    const rowWidth = devs.length * (NODE_W + COL_GAP) - COL_GAP
    const offsetX = (width - rowWidth) / 2
    devs.forEach((d, i) => {
      const auto = { x: offsetX + i * (NODE_W + COL_GAP), y: 40 + rowIdx * (NODE_H + LAYER_GAP) }
      // pos 只在「有限数」时才当手动坐标用：手写 YAML 塞 NaN/Infinity 会让拓扑画布出现
      // translate(NaN,NaN) 整张异常图。这里退回自动布局、不写回数据——非法 pos 仍由校验点名。
      const pos =
        d.pos && Number.isFinite(d.pos.x) && Number.isFinite(d.pos.y) ? d.pos : undefined
      if (pos) nodes.push({ device: d, x: pos.x, y: pos.y, manual: true })
      else nodes.push({ device: d, ...auto, manual: false })
    })
  })

  // 只保留两端设备都存在的链路：端点被删掉的链路（悬空链路）画不出来，
  // 硬画会把线接到不存在的坐标上。计数不在这里报，由 LLD 清单统一点名。
  // 用 `effectiveLinks`：上联归属派生的线也是真实的连接，拓扑图上看不到会以为没接上。
  const nodeById = new Map(nodes.map((n) => [n.device.id, n]))
  const edges: TopoEdge[] = []
  for (const lk of effectiveLinks(project)) {
    const a = nodeById.get(lk.a.device)
    const b = nodeById.get(lk.b.device)
    if (!a || !b || !byId.has(lk.a.device) || !byId.has(lk.b.device)) continue
    edges.push({ id: lk.id, a, b, portA: lk.a.port, portB: lk.b.port, media: lk.media, desc: lk.desc })
  }

  // 画布尺寸取「自动布局宽」与「实际用到的最右/最下边界」的较大者：
  // 手动拖到画布外的节点也不会被裁掉。
  const maxY = nodes.reduce((m, n) => Math.max(m, n.y), 0) + NODE_H + 60
  const maxX = nodes.reduce((m, n) => Math.max(m, n.x + NODE_W), width)
  return { nodes, edges, width: maxX + 40, height: maxY }
}
