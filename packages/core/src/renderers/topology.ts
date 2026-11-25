// 渲染器：拓扑图 → SVG 字符串
//
// 纯函数、无交互状态：CLI（`rdesign topo`）与 Web 的「导出 SVG」拿到的是同一张图。
// 交互部分（拖拽、缩放、高亮相邻链路）在 apps/web/src/sections/TopologyCanvas.tsx，
// 那里自己画一遍 SVG，但布局与连线偏移必须取自这里，否则界面和导出图会长得不一样。

import type { Project } from '../model'
import { TYPE_COLORS } from '../model'
import { layoutTopology, NODE_W, NODE_H, type TopoEdge } from '../layout'

export function renderTopologySvg(project: Project): string {
  const { nodes, edges, width, height } = layoutTopology(project)
  const edgeOffsets = computeEdgeOffsets(edges)
  const parts: string[] = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="ui-monospace,monospace">`)
  parts.push(`<rect width="${width}" height="${height}" fill="#FFFFFF"/>`)
  parts.push(`<text x="20" y="26" fill="#111827" font-size="14" font-weight="600">${esc(project.name)} · 网络拓扑图</text>`)

  for (const e of edges) {
    // 连线端点取「节点靠内的一侧」：上方节点接底边中点、下方节点接顶边中点。
    // 分层的行序由 layout 决定，所以这里只需比较 y，不必判断谁在上谁在下。
    const x1 = e.a.x + NODE_W / 2
    const y1 = e.a.y + NODE_H
    const x2 = e.b.x + NODE_W / 2
    const y2 = e.b.y
    const [sx, sy, ex, ey] = y1 <= y2 ? [x1, y1, x2, y2] : [x2, y2 + NODE_H, x1, y1 - NODE_H]
    const midY = (sy + ey) / 2 + (edgeOffsets.get(e.id) ?? 0)
    parts.push(`<path d="M ${sx} ${sy} C ${sx} ${midY}, ${ex} ${midY}, ${ex} ${ey}" fill="none" stroke="#CBD5E1" stroke-width="1.2"/>`)
    // 端口标签贴着各自端点放，朝内偏移，避免压在设备块上
    parts.push(`<text x="${sx + 8}" y="${sy + (sy < ey ? 14 : -6)}" fill="#64748B" font-size="10">${esc(e.portA)}</text>`)
    parts.push(`<text x="${ex + 8}" y="${ey + (sy < ey ? -6 : 14)}" fill="#64748B" font-size="10">${esc(e.portB)}</text>`)
  }

  for (const n of nodes) {
    const color = TYPE_COLORS[n.device.type] ?? TYPE_COLORS.other
    parts.push(`<g transform="translate(${n.x},${n.y})">`)
    parts.push(`<rect width="${NODE_W}" height="${NODE_H}" rx="6" fill="#FFFFFF" stroke="${color}" stroke-width="1.2"/>`)
    parts.push(`<rect width="4" height="${NODE_H}" rx="2" fill="${color}"/>`)
    parts.push(`<text x="14" y="24" fill="#111827" font-size="13" font-weight="600">${esc(n.device.name)}</text>`)
    parts.push(`<text x="14" y="42" fill="#64748B" font-size="10.5">${esc(n.device.model)} · ${esc(n.device.rack)}/U${n.device.u}</text>`)
    parts.push(`</g>`)
  }
  parts.push(`</svg>`)
  return parts.join('\n')
}

/**
 * 同一对设备之间的多条连线做扇形偏移，避免重叠。
 *
 * 导出给 Web 画布复用：界面与导出 SVG 必须用同一套偏移量，
 * 各写一份的话，同一份规划在页面上是散开的、导出来是叠在一起的。
 * 步长 28px 与 NODE_H/LAYER_GAP 配套，偏移后仍落在行间空隙里。
 */
export function computeEdgeOffsets(edges: TopoEdge[]): Map<string, number> {
  const groups = new Map<string, TopoEdge[]>()
  for (const e of edges) {
    // 无向分组：A→B 与 B→A 属于同一对设备，否则两条线仍会重叠
    const key = [e.a.device.id, e.b.device.id].sort().join('::')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(e)
  }
  const offsets = new Map<string, number>()
  for (const group of groups.values()) {
    group.forEach((e, i) => {
      offsets.set(e.id, (i - (group.length - 1) / 2) * 28)
    })
  }
  return offsets
}

/** SVG 文本转义：设备名/型号里可能出现 & < > "（型号带引号的情况真实存在），不转义会破坏 XML */
export function esc(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
