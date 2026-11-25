// 上架图视图：纯 U 位网格，设备按类型着色；交付主格式是 Excel（一机柜一列）
//
// 与 renderers/rack.ts 的分工：这里画网页上的可交互版本（可单独导某机柜的 SVG），
// Excel 版式在 core 里（fillRackSheet 同时被 LLD 的「设备上架规划」复用）。
// 两边的 U 位算法必须一致：U 号从机柜底部起算，画布顶部是大 U 号。

import { useRef } from 'react'
import type { Project, Rack } from '@rdesign/core'
import {
  TYPE_COLORS,
  DEVICE_TYPE_LABEL,
  datacenterGroups,
  rackConflicts,
  renderRackXlsx,
  unplacedDevices,
} from '@rdesign/core'
import { downloadSvg, downloadXlsx } from '@/lib/export'
import { Button } from '@/components/ui/button'
import { Download, TriangleAlert } from 'lucide-react'

const U_H = 18 // 每 U 像素高
const RACK_W = 320
const PAD_L = 44
const PAD_R = 44
const PAD_T = 34
const PAD_B = 20

function RackSvg({ project, rack, conflictIds }: { project: Project; rack: Rack; conflictIds: Set<string> }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const devs = project.devices
    .filter((d) => d.rack === rack.id)
    .sort((a, b) => b.u - a.u)
  const h = rack.units * U_H + PAD_T + PAD_B
  const w = RACK_W + PAD_L + PAD_R

  // U 位 → y 坐标（U 从底部数，画布顶部是大 U 号）
  const uToY = (u: number) => PAD_T + (rack.units - u) * U_H

  return (
    <div className="border-border bg-panel rounded-md border p-3">
      <div className="mb-2 flex items-center justify-between">
        <div>
          <span className="font-mono text-sm font-semibold text-slate-900">{rack.name}</span>
          <span className="text-muted-foreground ml-2 font-mono text-xs">{rack.units}U</span>
          {/* 机房名在上面的分组标题里，这里只补房间号——同一机房可以有多个房间 */}
          {rack.room && <span className="text-muted-foreground ml-2 font-mono text-[11px]">{rack.room}</span>}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          onClick={() => svgRef.current && downloadSvg(`${project.name}-${rack.name}-上架图.svg`, svgRef.current)}
        >
          <Download className="h-3.5 w-3.5" /> SVG
        </Button>
      </div>
      <div className="overflow-x-auto">
        <svg ref={svgRef} width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="min-w-full">
          <rect x={PAD_L} y={PAD_T} width={RACK_W} height={rack.units * U_H} fill="#F0F5FF" stroke="#91CAFF" />
          {/* U 位网格与编号 */}
          {Array.from({ length: rack.units }, (_, i) => {
            const u = rack.units - i
            const y = uToY(u)
            return (
              <g key={u}>
                <line x1={PAD_L} y1={y} x2={PAD_L + RACK_W} y2={y} stroke="#D6E4FF" strokeWidth="1" />
                <text x={PAD_L - 8} y={y + U_H / 2 + 3.5} textAnchor="end" fill="#64748B" fontSize="9" fontFamily="ui-monospace,monospace">
                  {u}
                </text>
                <text x={PAD_L + RACK_W + 8} y={y + U_H / 2 + 3.5} fill="#64748B" fontSize="9" fontFamily="ui-monospace,monospace">
                  {u}
                </text>
              </g>
            )
          })}
          <line x1={PAD_L} y1={PAD_T + rack.units * U_H} x2={PAD_L + RACK_W} y2={PAD_T + rack.units * U_H} stroke="#CBD5E1" />
          <text x={PAD_L + RACK_W / 2} y={20} textAnchor="middle" fill="#111827" fontSize="13" fontWeight="600" fontFamily="ui-monospace,monospace">
            {rack.name} 机柜上架图
          </text>
          {/* 设备块：文字按块高取舍——1U 块（18px）放不下两行，
              低于 14px 连设备名都不写，宁可不显示也不让文字溢出设备块 */}
          {devs.map((d) => {
            const y = uToY(d.u + d.height - 1)
            const bh = d.height * U_H
            const color = TYPE_COLORS[d.type] ?? TYPE_COLORS.other
            // 冲突设备描红：两块同 U 的设备会叠在一起，只靠名字看不出来谁压了谁，
            // 必须有一个不依赖文字的标记（红框 + 悬停说明）才能指出问题在哪
            const conflict = conflictIds.has(d.id)
            return (
              <g key={d.id}>
                <title>{`${d.name}｜${d.model || '型号待补充'}｜U${d.u}${d.height > 1 ? `~U${d.u + d.height - 1}` : ''}${conflict ? '｜U 位冲突：与同柜其他设备重叠' : ''}`}</title>
                <rect x={PAD_L + 2} y={y + 1} width={RACK_W - 4} height={bh - 2} rx="2" fill={color} fillOpacity="0.10" stroke={conflict ? '#DC2626' : color} strokeWidth={conflict ? 2 : 1} />
                {bh >= 14 && (
                  <text x={PAD_L + RACK_W / 2} y={y + bh / 2 + (bh >= 30 ? -2 : 3.5)} textAnchor="middle" fill={conflict ? '#B91C1C' : '#111827'} fontSize="11" fontWeight="600" fontFamily="ui-monospace,monospace">
                    {conflict ? `⚠ ${d.name}` : d.name}
                  </text>
                )}
                {bh >= 30 && (
                  <text x={PAD_L + RACK_W / 2} y={y + bh / 2 + 12} textAnchor="middle" fill="#64748B" fontSize="9.5" fontFamily="ui-monospace,monospace">
                    {d.model} · U{d.u}{d.height > 1 ? `~U${d.u + d.height - 1}` : ''}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      </div>
      {/* 图例 */}
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
        {[...new Set(devs.map((d) => d.type))].map((t) => (
          <span key={t} className="text-muted-foreground flex items-center gap-1 font-mono text-[10px]">
            <span className="inline-block h-2 w-2 rounded-sm" style={{ background: TYPE_COLORS[t] }} />
            {DEVICE_TYPE_LABEL[t]}
          </span>
        ))}
      </div>
    </div>
  )
}

// 上架图视图：纯 U 位网格，设备按类型着色；交付主格式为 Excel
export default function RackView({ project }: { project: Project }) {
  const conflicts = rackConflicts(project)
  const unplaced = unplacedDevices(project)
  const deviceName = (id: string) => project.devices.find((d) => d.id === id)?.name ?? id
  const rackName = (id: string) => project.racks.find((r) => r.id === id)?.name ?? id
  const conflictIds = new Set(conflicts.flatMap((c) => [c.a, c.b]))

  return (
    <div className="p-4">
      {/* 冲突与「没着落」各自单独点名：
          重叠画成两块叠一起、缺柜设备整台不画，都属「界面上看不出异常」的缺陷，
          只靠用户对着机柜图数设备是发现不了的 */}
      {conflicts.length > 0 && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive mb-3 rounded border px-3 py-2">
          <div className="mb-1 flex items-center gap-1.5 font-mono text-xs font-semibold">
            <TriangleAlert className="h-3.5 w-3.5" />
            {conflicts.length} 处 U 位冲突：同一 U 装不下两台设备，导出与配置都会失败
          </div>
          <ul className="space-y-0.5 font-mono text-[11px]">
            {conflicts.map((c, i) => (
              <li key={`${c.rackId}-${c.a}-${c.b}-${i}`}>
                {rackName(c.rackId)} · {c.from === c.to ? `U${c.from}` : `U${c.from}~U${c.to}`}：{deviceName(c.a)} 与 {deviceName(c.b)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {unplaced.length > 0 && (
        <div className="border-muted-foreground/40 bg-muted/40 text-foreground mb-3 rounded border px-3 py-2">
          <div className="mb-1 font-mono text-xs font-semibold">{unplaced.length} 台设备没有机柜，不在任何机柜图里</div>
          <ul className="text-muted-foreground space-y-0.5 font-mono text-[11px]">
            {unplaced.map((d) => (
              <li key={d.id}>
                {d.name}（{DEVICE_TYPE_LABEL[d.type]}{d.model ? ` · ${d.model}` : ''}）: 在上架图表单里选机柜与 U 位后才会出现
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mb-3 flex items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          disabled={conflicts.length > 0}
          title={conflicts.length > 0 ? '先解决 U 位冲突：Excel 里两个设备块会争同一批单元格' : undefined}
          onClick={async () => downloadXlsx(`${project.name}-上架图.xlsx`, await renderRackXlsx(project))}
        >
          <Download className="h-3.5 w-3.5" /> 导出 Excel（全部机柜）
        </Button>
        {conflicts.length > 0 && (
          <span className="text-destructive font-mono text-[11px]">冲突未解决时不能导出：先按上面的清单改 U 位</span>
        )}
      </div>

      {project.racks.length === 0 ? (
        <p className="text-muted-foreground py-4 font-mono text-sm">尚未定义机柜，请在左侧「表单」中先加机房、再往机房里加机柜。</p>
      ) : (
        // 按「AZ → 机房 → 机柜」分组：一屏十几二十个机柜平铺时，看不出哪几柜属于同一个机房，
        // 也就没法核「这个机房给了我几柜」。分组键来自 core 的 datacenterGroups（与表单同一套规则）。
        <div className="space-y-5">
          {datacenterGroups(project).map((g) => (
            <section key={`${g.az}-${g.datacenter}`}>
              <div className="border-border mb-2 flex items-baseline gap-2 border-b pb-1">
                <span className="font-mono text-sm font-semibold text-slate-900">
                  {g.datacenter || '未分配机房'}
                </span>
                <span className="text-muted-foreground font-mono text-[11px]">{g.azName}</span>
                <span className="text-muted-foreground font-mono text-[11px]">{g.racks.length} 柜</span>
              </div>
              {g.racks.length === 0 ? (
                <p className="text-muted-foreground font-mono text-[11px]">该机房还没有机柜</p>
              ) : (
                <div className="flex flex-wrap gap-4">
                  {g.racks.map((r) => (
                    <RackSvg key={r.id} project={project} rack={r} conflictIds={conflictIds} />
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
