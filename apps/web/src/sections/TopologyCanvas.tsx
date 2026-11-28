// 拓扑画布：分层自动布局 + 节点拖拽 + Shift 拖拽连线 + 缩放/平移
//
// 两套坐标必须分清：
//  · 世界坐标 = 布局算出来的位置（layoutTopology 的节点 x/y），存进 device.pos 的就是它；
//  · 屏幕坐标 = 浏览器事件里的 clientX/clientY。
//  两者之间由 toWorld 换算，任何「鼠标位置 → 节点位置」的判断都要先过它，
//  否则缩放/平移之后连线会接错节点。
//
// 拖拽状态放在 ref 而不是 state：pointermove 每帧都触发，用 state 会引发大量重渲染。
//
// 端口可直接在画布上改（点连线 → 右下角浮层）：Shift 拖出来的链路端口本来是空的，
// 以前必须切到「连线表」才能填，来回切视图会让人忘了自己在填哪一条。
// 端口候选来自 core 的型号面板（resolvePanel），输错时红字提示该型号的真实面板，
// 但不阻断——防火墙、服务器没有面板表，硬拦会让合法端口填不进去。

import { useMemo, useRef, useState, useCallback } from 'react'
import type { Device, Link, LinkRole, Project } from '@rdesign/core'
import {
  computeEdgeOffsets, defaultPortsOf, describePanel, effectiveLinks, layoutTopology, resolvePanel, MEDIA_HINTS,
  NODE_W, NODE_H, TYPE_COLORS, MAX_CABLE_LENGTH_M, isValidCableLength, LINK_ROLES, LINK_ROLE_LABEL, type TopoNode,
} from '@rdesign/core'
import { downloadSvg } from '@/lib/export'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { RotateCcw, Download, Trash2, X } from 'lucide-react'

interface Props {
  project: Project
  onMoveNode: (id: string, x: number, y: number) => void
  onResetLayout: () => void
  onAddLink: (aDevice: string, bDevice: string) => void
  onUpdateLink: (id: string, patch: Partial<Link>) => void
  onDeleteLink: (id: string) => void
}


/** 某设备的端口候选与提示：面板已收录就给全量端口名，未收录就说清原因（不猜） */
function portHint(device: Device | undefined): { ports: string[]; note: string; mismatch: boolean } {
  if (!device) return { ports: [], note: '设备不存在', mismatch: true }
  if (!device.vendor) return { ports: [], note: '该设备未填厂商，端口候选不可用', mismatch: false }
  const r = resolvePanel(device.vendor, device.model)
  if (r.ok) {
    return {
      ports: r.panel.ports,
      note: `${device.model}：${describePanel(r.panel.groups)}，共 ${r.panel.ports.length} 口`,
      mismatch: false,
    }
  }
  const count = defaultPortsOf(device.vendor, device.model)
  if (count !== undefined) {
    return {
      ports: [],
      note: `${device.model}：公开规格共 ${count} 口，端口命名未收录——只给数量，不猜端口名`,
      mismatch: false,
    }
  }
  return { ports: [], note: r.reason, mismatch: false }
}

export default function TopologyCanvas({
  project, onMoveNode, onResetLayout, onAddLink, onUpdateLink, onDeleteLink,
}: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [view, setView] = useState({ x: 0, y: 0, k: 1 })
  const [selected, setSelected] = useState<string | null>(null)
  const [selectedLink, setSelectedLink] = useState<string | null>(null)
  const [linkDraft, setLinkDraft] = useState<{ from: string; x: number; y: number } | null>(null)
  const dragRef = useRef<
    | { kind: 'node'; id: string; dx: number; dy: number }
    | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
    | null
  >(null)

  const topo = useMemo(() => layoutTopology(project), [project])

  // 连线偏移取自 core：界面与「导出 SVG」共用同一套算法，否则同一份规划在页面上散开、
  // 导出来却叠在一起（导出走的是 renderTopologySvg）
  const edgeOffsets = useMemo(() => computeEdgeOffsets(topo.edges), [topo.edges])

  // 拓扑图也画上联归属派生的线（layout.ts 同源），所以选中要从有效链路里找：
  // 只查 project.links 会让派生的线点了没反应
  const allLinks = useMemo(() => effectiveLinks(project), [project])
  const activeLink = useMemo(
    () => allLinks.find((l) => l.id === selectedLink) ?? null,
    [allLinks, selectedLink],
  )
  const activeDerived = activeLink?.id.startsWith('lk-up-') ?? false
  const deviceOf = useCallback(
    (id: string) => project.devices.find((d) => d.id === id),
    [project.devices],
  )

  const toWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = svgRef.current!.getBoundingClientRect()
      return { x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k }
    },
    [view],
  )

  const onWheel = useCallback((e: React.WheelEvent) => {
    const rect = svgRef.current!.getBoundingClientRect()
    const px = e.clientX - rect.left
    const py = e.clientY - rect.top
    setView((v) => {
      // 缩放范围 0.25x ~ 3x：再小设备名看不清，再大一个机柜就占满屏
      const k = Math.min(3, Math.max(0.25, v.k * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))
      // 以鼠标位置为中心缩放：鼠标指着的那个节点缩放前后保持不动
      return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k }
    })
  }, [])

  const onPointerDownNode = (e: React.PointerEvent, n: TopoNode) => {
    e.stopPropagation() // 别让画布背景同时开始平移
    // 指针捕获：鼠标移出节点/画布外仍能收到 move/up，否则快速拖动会"丢"在半路
    ;(e.target as Element).setPointerCapture(e.pointerId)
    const w = toWorld(e.clientX, e.clientY)
    if (e.shiftKey) {
      // Shift+按下 = 开始拉连线，松手时落在哪个节点上就连哪个
      setLinkDraft({ from: n.device.id, x: w.x, y: w.y })
      setSelected(n.device.id)
    } else {
      // 普通按下 = 拖节点。记下鼠标与节点原点的相对偏移，拖动时保持这个偏移，
      // 否则节点会"跳"到指针位置
      dragRef.current = { kind: 'node', id: n.device.id, dx: w.x - n.x, dy: w.y - n.y }
      setSelected(n.device.id)
    }
  }

  const onPointerDownBg = (e: React.PointerEvent) => {
    ;(e.target as Element).setPointerCapture(e.pointerId)
    dragRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y }
    setSelected(null)
    setSelectedLink(null)
  }

  const onPointerMove = (e: React.PointerEvent) => {
    if (linkDraft) {
      const w = toWorld(e.clientX, e.clientY)
      setLinkDraft({ ...linkDraft, x: w.x, y: w.y })
      return
    }
    const drag = dragRef.current
    if (!drag) return
    if (drag.kind === 'node') {
      const w = toWorld(e.clientX, e.clientY)
      onMoveNode(drag.id, Math.round(w.x - drag.dx), Math.round(w.y - drag.dy))
    } else {
      setView((v) => ({ ...v, x: drag.vx + (e.clientX - drag.sx), y: drag.vy + (e.clientY - drag.sy) }))
    }
  }

  const onPointerUp = (e: React.PointerEvent) => {
    if (linkDraft) {
      const w = toWorld(e.clientX, e.clientY)
      // 命中判定用矩形包含，不用"最近节点"：最近节点会让人在空白处松手也连出一条线
      const target = topo.nodes.find(
        (n) => w.x >= n.x && w.x <= n.x + NODE_W && w.y >= n.y && w.y <= n.y + NODE_H,
      )
      if (target && target.device.id !== linkDraft.from) {
        // 端口留空，由连线表补：画布上填不出 GE1/0/49 这种真实端口名
        onAddLink(linkDraft.from, target.device.id)
      }
      setLinkDraft(null)
    }
    dragRef.current = null
  }

  // 与选中节点相邻的边/节点：选中时其余元素淡化到 0.15/0.25，
  // 是为了在几十台设备的图里一眼看出"这台接了谁"，比列表更直观
  const neighborEdges = useMemo(() => {
    if (!selected) return new Set<string>()
    return new Set(
      topo.edges.filter((e) => e.a.device.id === selected || e.b.device.id === selected).map((e) => e.id),
    )
  }, [selected, topo])
  const neighborNodes = useMemo(() => {
    if (!selected) return new Set<string>()
    const s = new Set<string>([selected])
    for (const e of topo.edges) {
      if (e.a.device.id === selected) s.add(e.b.device.id)
      if (e.b.device.id === selected) s.add(e.a.device.id)
    }
    return s
  }, [selected, topo])

  const linkFromNode = linkDraft ? topo.nodes.find((n) => n.device.id === linkDraft.from) : null

  return (
    <div className="bg-tech-canvas relative h-full w-full overflow-hidden">
      <div className="absolute top-3 left-3 z-10 flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onResetLayout} className="gap-1.5">
          <RotateCcw className="h-3.5 w-3.5" /> 重置布局
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5"
          onClick={() => svgRef.current && downloadSvg(`${project.name}-拓扑图.svg`, svgRef.current)}
        >
          <Download className="h-3.5 w-3.5" /> 导出 SVG
        </Button>
        <span className="text-muted-foreground ml-2 font-mono text-xs">
          拖拽节点调整位置 · Shift+拖拽创建连线 · 滚轮缩放 · 点击节点看关联链路 · 点击连线改端口
        </span>
      </div>
      <svg
        ref={svgRef}
        className="h-full w-full cursor-grab touch-none active:cursor-grabbing"
        onWheel={onWheel}
        onPointerDown={onPointerDownBg}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {/* 边 */}
          {topo.edges.map((e) => {
            const dim = selected !== null && !neighborEdges.has(e.id)
            const x1 = e.a.x + NODE_W / 2
            const y1 = e.a.y + NODE_H
            const x2 = e.b.x + NODE_W / 2
            const y2 = e.b.y
            const [sx, sy, ex, ey] = y1 <= y2 ? [x1, y1, x2, y2] : [x2, y2 + NODE_H, x1, y1 - NODE_H]
            const midY = (sy + ey) / 2 + (edgeOffsets.get(e.id) ?? 0)
            const d = `M ${sx} ${sy} C ${sx} ${midY}, ${ex} ${midY}, ${ex} ${ey}`
            const active = selectedLink === e.id
            const highlight = active || (selected !== null && neighborEdges.has(e.id))
            return (
              <g key={e.id} opacity={dim ? 0.15 : 1} style={{ transition: 'opacity 0.2s' }}>
                {/* 加宽的透明命中区：1.2px 的线太细，点不中。pointerdown 停在这里，
                    否则画布背景会同时开始平移，一点连线视图就滑走 */}
                <path
                  d={d}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={14}
                  style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                  onPointerDown={(ev) => ev.stopPropagation()}
                  onClick={() => { setSelectedLink(e.id); setSelected(null) }}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={highlight ? '#1677FF' : '#CBD5E1'}
                  strokeWidth={active ? 2.6 : highlight ? 2 : 1.2}
                />
                <text x={sx + 8} y={sy + (sy < ey ? 14 : -6)} fill="#64748B" fontSize="10" fontFamily="ui-monospace,monospace">
                  {e.portA}
                </text>
                <text x={ex + 8} y={ey + (sy < ey ? -6 : 14)} fill="#64748B" fontSize="10" fontFamily="ui-monospace,monospace">
                  {e.portB}
                </text>
              </g>
            )
          })}

          {/* 拖拽连线预览 */}
          {linkDraft && linkFromNode && (
            <line
              x1={linkFromNode.x + NODE_W / 2}
              y1={linkFromNode.y + NODE_H / 2}
              x2={linkDraft.x}
              y2={linkDraft.y}
              stroke="#1677FF"
              strokeWidth="2"
              strokeDasharray="4 4"
            />
          )}

          {/* 节点 */}
          {topo.nodes.map((n) => {
            const color = TYPE_COLORS[n.device.type] ?? TYPE_COLORS.other
            const dim = selected !== null && !neighborNodes.has(n.device.id)
            return (
              <g
                key={n.device.id}
                transform={`translate(${n.x},${n.y})`}
                opacity={dim ? 0.25 : 1}
                style={{ transition: 'opacity 0.2s', cursor: 'grab' }}
                onPointerDown={(e) => onPointerDownNode(e, n)}
              >
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx="6"
                  fill="#FFFFFF"
                  stroke={selected === n.device.id ? '#1677FF' : color}
                  strokeWidth={selected === n.device.id ? 2 : 1.2}
                />
                <rect width="4" height={NODE_H} rx="2" fill={color} />
                <text x="14" y="24" fill="#111827" fontSize="13" fontWeight="600" fontFamily="ui-monospace,monospace">
                  {n.device.name}
                </text>
                <text x="14" y="42" fill="#64748B" fontSize="10.5" fontFamily="ui-monospace,monospace">
                  {n.device.model}
                  {n.device.rack ? ` · ${n.device.rack}/U${n.device.u}` : ''}
                </text>
              </g>
            )
          })}
        </g>
      </svg>

      {activeLink && (
        <LinkPortEditor
          link={activeLink}
          deviceA={deviceOf(activeLink.a.device)}
          deviceB={deviceOf(activeLink.b.device)}
          derived={activeDerived}
          onChange={(patch) => onUpdateLink(activeLink.id, patch)}
          onDelete={() => { onDeleteLink(activeLink.id); setSelectedLink(null) }}
          onClose={() => setSelectedLink(null)}
        />
      )}
    </div>
  )
}

/**
 * 连线端口浮层：点中一条链路后出现，两端端口 + 介质 + 说明就地改。
 *
 * 端口用 <datalist> 给候选而不是 <select>：面板里没有的口（防火墙的 GE1/0/0、
 * 服务器的 NIC1）也是合法输入，做成下拉就把它们挡在外面了。
 * 面板已收录而端口不在面板里时标红提示，但**不阻断**——规划里确有跨板卡/子卡口的情况，
 * 硬拦会让人去改面板表而不是改数据。
 */
function LinkPortEditor({
  link, deviceA, deviceB, derived = false, onChange, onDelete, onClose,
}: {
  link: Link
  deviceA?: Device
  deviceB?: Device
  /** 由「上联归属」派生的链路：端口在设备卡里改，这里只读 */
  derived?: boolean
  onChange: (patch: Partial<Link>) => void
  onDelete: () => void
  onClose: () => void
}) {
  const hintA = portHint(deviceA)
  const hintB = portHint(deviceB)
  const badA = hintA.ports.length > 0 && !!link.a.port && !hintA.ports.includes(link.a.port)
  const badB = hintB.ports.length > 0 && !!link.b.port && !hintB.ports.includes(link.b.port)
  const listId = `ports-${link.id}`

  const end = (side: 'a' | 'b') => {
    const isA = side === 'a'
    const peer = isA ? link.a : link.b
    const device = isA ? deviceA : deviceB
    const hint = isA ? hintA : hintB
    const bad = isA ? badA : badB
    return (
      <div className="mt-2">
        <div className="flex items-center gap-1.5">
          <span className="w-3 shrink-0 font-mono text-[10px] text-slate-400">{isA ? 'A' : 'B'}</span>
          <span className="text-muted-foreground w-24 shrink-0 truncate font-mono text-[11px]" title={device?.name}>
            {device?.name ?? '（设备不存在）'}
          </span>
          <Input
            className={`h-7 w-40 font-mono text-xs ${bad ? 'border-red-400 text-red-600' : ''}`}
            value={peer.port}
            placeholder="端口"
            list={listId}
            disabled={derived}
            onChange={(e) => onChange({ [side]: { ...peer, port: e.target.value } } as Partial<Link>)}
          />
        </div>
        {bad ? (
          <p className="mt-1 pl-[4.5rem] font-mono text-[10px] text-red-500">
            该型号无此端口（{hint.note}）
          </p>
        ) : (
          hint.note && <p className="text-muted-foreground mt-1 pl-[4.5rem] font-mono text-[10px]">{hint.note}</p>
        )}
      </div>
    )
  }

  return (
    <div className="border-border absolute right-3 bottom-3 z-10 w-[22rem] rounded-md border bg-white/95 p-3 shadow-lg">
      <div className="flex items-center justify-between">
        <span className="font-mono text-xs font-semibold text-slate-700">
          链路端口{derived ? ' · 由归属派生' : ''}
        </span>
        <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" title="关闭">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {end('a')}
      {end('b')}

      {/* 两端可能是同型号，候选去重后再渲染：重复 option 会让 React 报 key 冲突 */}
      <datalist id={listId}>
        {[...new Set([...hintA.ports, ...hintB.ports])].map((p) => <option key={p} value={p} />)}
      </datalist>

      {/* 链路语义（REQ-109）：选三层互联/防火墙旁挂时展开两端地址，
          地址两端各写、绝不自动分配（守既有「地址不编」的决定） */}
      <div className="mt-3 flex items-center gap-1.5">
        <span className="w-3 shrink-0 font-mono text-[10px] text-slate-400" />
        <select
          className="h-7 w-full rounded border border-slate-300 bg-white px-1.5 font-mono text-xs text-slate-700"
          value={link.role ?? ''}
          onChange={(e) => {
            const v = e.target.value
            onChange({ role: (v || undefined) as LinkRole | undefined })
          }}
        >
          <option value="">（未指定：按对端类型自动判断）</option>
          {LINK_ROLES.map((r) => <option key={r} value={r}>{LINK_ROLE_LABEL[r]}</option>)}
        </select>
      </div>

      {(link.role === 'l3-interconnect' || link.role === 'fw-transit') && (
        <div className="mt-2 space-y-1.5 rounded border border-slate-200 bg-slate-50 p-2">
          <p className="font-mono text-[10px] text-slate-500">
            三层互联地址：两端各写，留空会在派生报告点名（不自动分配）
          </p>
          <div className="flex items-center gap-1.5">
            <span className="w-3 shrink-0 font-mono text-[10px] text-slate-400">A</span>
            <Input
              className="h-7 w-32 font-mono text-xs"
              value={link.aIp ?? ''}
              placeholder="A 端地址"
              onChange={(e) => onChange({ aIp: e.target.value || undefined })}
            />
            <Input
              className="h-7 w-16 font-mono text-xs"
              type="number"
              min="0" max="32"
              value={link.aPrefix ?? ''}
              placeholder="前缀"
              onChange={(e) => {
                const n = e.target.value === '' ? undefined : Number(e.target.value)
                onChange({ aPrefix: n })
              }}
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-3 shrink-0 font-mono text-[10px] text-slate-400">B</span>
            <Input
              className="h-7 w-32 font-mono text-xs"
              value={link.bIp ?? ''}
              placeholder="B 端地址"
              onChange={(e) => onChange({ bIp: e.target.value || undefined })}
            />
            <Input
              className="h-7 w-16 font-mono text-xs"
              type="number"
              min="0" max="32"
              value={link.bPrefix ?? ''}
              placeholder="前缀"
              onChange={(e) => {
                const n = e.target.value === '' ? undefined : Number(e.target.value)
                onChange({ bPrefix: n })
              }}
            />
          </div>
        </div>
      )}

      <div className="mt-3 flex items-center gap-1.5">
        <span className="w-3 shrink-0 font-mono text-[10px] text-slate-400" />
        <Input
          className="h-7 w-24 font-mono text-xs"
          value={link.media}
          placeholder="介质"
          list={`media-${link.id}`}
          onChange={(e) => onChange({ media: e.target.value })}
        />
        <datalist id={`media-${link.id}`}>
          {MEDIA_HINTS.map((m) => <option key={m} value={m} />)}
        </datalist>
        {/* 长度只录实测值：按机柜/U 位估出来的直线距离在绕桥架后会差一倍，
            施工照着备线就会短，表上还不显示这是估值 */}
        <Input
          className="h-7 w-20 shrink-0 font-mono text-xs"
          type="number"
          step="0.5"
          min="0.5"
          max={MAX_CABLE_LENGTH_M}
          value={link.lengthM ?? ''}
          placeholder="长度"
          title={`线缆长度（米），只填现场实测值；留空则接线表写 <待补充>；上限 ${MAX_CABLE_LENGTH_M} 米`}
          onChange={(e) => {
            const raw = e.target.value
            if (raw.trim() === '') { onChange({ lengthM: undefined }); return }
            const n = Number(raw)
            // 与表单页、core 校验同源：超上限不写回，输入框回弹到原值
            if (isValidCableLength(n)) onChange({ lengthM: n })
          }}
        />
        <Input
          className="h-7 flex-1 font-mono text-xs"
          value={link.desc ?? ''}
          placeholder="说明（可选）"
          onChange={(e) => onChange({ desc: e.target.value || undefined })}
        />
      </div>

      <div className="mt-3 flex items-center justify-between">
        <span className="text-muted-foreground font-mono text-[10px]">
          端口名以型号面板为准，连线表与 LLD 会跟着变
        </span>
        <Button variant="ghost" size="sm" className="h-6 gap-1 px-1.5 font-mono text-[11px] text-red-600 hover:bg-red-50" onClick={onDelete}>
          <Trash2 className="h-3 w-3" /> 删除
        </Button>
      </div>
    </div>
  )
}
