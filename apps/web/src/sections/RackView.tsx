// 上架图视图：纯 U 位网格，设备按类型着色；交付主格式是 Excel（一机柜一列）
//
// 与 renderers/rack.ts 的分工：这里画网页上的可交互版本（可单独导某机柜的 SVG），
// Excel 版式在 core 里（fillRackSheet 同时被 LLD 的「设备上架规划」复用）。
// 两边的 U 位算法必须一致：U 号从机柜底部起算，画布顶部是大 U 号。
//
// 拖动（2026-11-25）：设备块可以直接拖到本柜别的 U 位、拖到别的机柜，
// 也可以把「没有机柜」区里的设备直接拖进柜。
// 分工：像素 → U 号的换算留在这里（core 零 DOM），「这一格能不能放」交给 core 的
// `resolveDrop`——它与表单改 U 位、YAML 校验共用同一套占用判定。
// 三处各写一套的后果是「界面上让放，导出时才报重叠」。

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Device, Project, Rack } from '@rdesign/core'
import {
  TYPE_COLORS,
  DEVICE_TYPE_LABEL,
  datacenterGroups,
  hostnameEncodesSlot,
  rackConflicts,
  renderRackXlsx,
  resolveDrop,
  roomOf,
  unplacedDevices,
} from '@rdesign/core'
import { downloadSvg, downloadXlsx } from '@/lib/export'
import { Button } from '@/components/ui/button'
import { Download, MoveVertical, TriangleAlert } from 'lucide-react'

const U_H = 18 // 每 U 像素高
const RACK_W = 320
const PAD_L = 44
const PAD_R = 44
const PAD_T = 34
const PAD_B = 20

/** U 位 → y 坐标（U 从底部数，画布顶部是大 U 号） */
function uToY(units: number, u: number): number {
  return PAD_T + (units - u) * U_H
}

/** 组件内点 → SVG 用户坐标。缩放（卡片宽度不足时 viewBox 会等比放大）与滚动都靠 CTM 兜住 */
function toUser(svg: SVGSVGElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const ctm = svg.getScreenCTM()
  if (!ctm) return null
  const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse())
  return { x: p.x, y: p.y }
}

/** 指针落在哪个机柜图上。按外框判定而不是栅格：拖到柜框边的留白也算落在这柜 */
function rackAt(
  els: Map<string, SVGSVGElement>,
  racks: Rack[],
  x: number,
  y: number,
): { rack: Rack; svg: SVGSVGElement } | null {
  for (const [id, svg] of els) {
    const r = svg.getBoundingClientRect()
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue
    const rack = racks.find((k) => k.id === id)
    if (rack) return { rack, svg }
  }
  return null
}

interface DropTarget {
  rackId: string
  /** 落点对应的设备顶部 U（已夹回柜内） */
  topU: number
  /** 起始 U：能放就是 resolveDrop 的结果，放不下也给出一个位置用于画红框 */
  u: number
  height: number
  ok: boolean
  occupant?: string
}

interface DragState {
  deviceId: string
  name: string
  height: number
  /** 起因机柜；空串表示「没有机柜」区拖进来的 */
  fromRackId: string
  fromU: number
  /** 抓取点在设备块内的偏移（0 = 抓的是最上面那一 U），拖 2U 设备时手感才不会跳 */
  offU: number
  target: DropTarget | null
}

/** 落点 → 目标格。返回 null 表示指针不在任何机柜上 */
function dropTargetAt(
  project: Project,
  els: Map<string, SVGSVGElement>,
  st: DragState,
  x: number,
  y: number,
): DropTarget | null {
  const hit = rackAt(els, project.racks, x, y)
  if (!hit) return null
  const p = toUser(hit.svg, x, y)
  if (!p) return null
  const rowFromTop = Math.floor((p.y - PAD_T) / U_H)
  const slotU = hit.rack.units - rowFromTop // 指针所在那一格的 U
  const topU = Math.min(hit.rack.units, Math.max(1, slotU + st.offU))
  const res = resolveDrop(project, hit.rack.id, topU, st.height, st.deviceId)
  const fallbackU = Math.max(1, Math.min(hit.rack.units - st.height + 1, topU - st.height + 1))
  return {
    rackId: hit.rack.id,
    topU,
    u: res.ok ? res.u : (res.u ?? fallbackU),
    height: st.height,
    ok: res.ok,
    occupant: res.ok ? undefined : res.occupant,
  }
}

const spanText = (u: number, height: number) => (height > 1 ? `U${u}~U${u + height - 1}` : `U${u}`)

const RackSvg = memo(function RackSvg({
  project,
  rack,
  conflictIds,
  target,
  draggingId,
  registerEl,
  onDevicePointerDown,
}: {
  project: Project
  rack: Rack
  conflictIds: Set<string>
  target: DropTarget | null
  draggingId: string | null
  registerEl: (id: string, el: SVGSVGElement | null) => void
  onDevicePointerDown: (e: React.PointerEvent, device: Device) => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const devs = project.devices
    .filter((d) => d.rack === rack.id)
    .sort((a, b) => b.u - a.u)
  const h = rack.units * U_H + PAD_T + PAD_B
  const w = RACK_W + PAD_L + PAD_R

  return (
    <div className="form-card form-card--struct p-3">
      <div className="mb-2 flex items-center justify-between">
        <div>
          <span className="font-mono text-sm font-semibold text-slate-900">{rack.name}</span>
          <span className="text-muted-foreground ml-2 font-mono text-xs">{rack.units}U</span>
          {/* 房间号不在这里：它属于机房（一个机房一个房间号），十几台柜逐行印同一个
              `A-201` 既重复又让人以为每台柜各有一个房间号。房间号移到上面的机房分组标题 */}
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
        <svg
          ref={(el) => {
            svgRef.current = el
            registerEl(rack.id, el)
          }}
          data-rack-id={rack.id}
          width={w}
          height={h}
          viewBox={`0 0 ${w} ${h}`}
          className="min-w-full"
        >
          <rect x={PAD_L} y={PAD_T} width={RACK_W} height={rack.units * U_H} fill="#F0F5FF" stroke="#91CAFF" />
          {/* U 位网格与编号 */}
          {Array.from({ length: rack.units }, (_, i) => {
            const u = rack.units - i
            const y = uToY(rack.units, u)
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
          {/* 落点高亮：空位是蓝框（松手即放下），被占是红框并写占用的设备名。
              只在松手前显示——拖完还留着蓝框，会让人以为那格已经被占住 */}
          {target && (
            <g pointerEvents="none">
              <rect
                x={PAD_L + 2}
                y={uToY(rack.units, target.u + target.height - 1) + 1}
                width={RACK_W - 4}
                height={target.height * U_H - 2}
                rx="2"
                fill={target.ok ? 'rgba(22,119,255,0.16)' : 'rgba(220,38,38,0.16)'}
                stroke={target.ok ? '#1677FF' : '#DC2626'}
                strokeWidth="2"
                strokeDasharray="5 3"
              />
              <text
                x={PAD_L + RACK_W / 2}
                y={uToY(rack.units, target.u + target.height - 1) + target.height * U_H / 2 + 3.5}
                textAnchor="middle"
                fill={target.ok ? '#0B4FCC' : '#B91C1C'}
                fontSize="10"
                fontWeight="600"
                fontFamily="ui-monospace,monospace"
              >
                {target.ok ? spanText(target.u, target.height) : `${spanText(target.u, target.height)} 被 ${target.occupant ?? '占用'}`}
              </text>
            </g>
          )}
          {/* 设备块：文字按块高取舍——1U 块（18px）放不下两行，
              低于 14px 连设备名都不写，宁可不显示也不让文字溢出设备块 */}
          {devs.map((d) => {
            const y = uToY(rack.units, d.u + d.height - 1)
            const bh = d.height * U_H
            const color = TYPE_COLORS[d.type] ?? TYPE_COLORS.other
            // 冲突设备描红：两块同 U 的设备会叠在一起，只靠名字看不出来谁压了谁，
            // 必须有一个不依赖文字的标记（红框 + 悬停说明）才能指出问题在哪
            const conflict = conflictIds.has(d.id)
            const dragging = draggingId === d.id
            return (
              <g
                key={d.id}
                onPointerDown={(e) => onDevicePointerDown(e, d)}
                style={{ cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none' }}
                opacity={dragging ? 0.3 : 1}
              >
                <title>{`${d.name}｜${d.model || '型号待补充'}｜U${d.u}${d.height > 1 ? `~U${d.u + d.height - 1}` : ''}${conflict ? '｜U 位冲突：与同柜其他设备重叠' : ''}（按住可拖到别的 U 位或机柜）`}</title>
                <rect x={PAD_L + 2} y={y + 1} width={RACK_W - 4} height={bh - 2} rx="2" fill={color} fillOpacity="0.10" stroke={conflict ? '#DC2626' : color} strokeWidth={conflict ? 2 : 1} strokeDasharray={dragging ? '4 2' : undefined} />
                {bh >= 14 && (
                  <text x={PAD_L + RACK_W / 2} y={y + bh / 2 + (bh >= 30 ? -2 : 3.5)} textAnchor="middle" fill={conflict ? '#B91C1C' : '#111827'} fontSize="11" fontWeight="600" fontFamily="ui-monospace,monospace" pointerEvents="none">
                    {conflict ? `⚠ ${d.name}` : d.name}
                  </text>
                )}
                {bh >= 30 && (
                  <text x={PAD_L + RACK_W / 2} y={y + bh / 2 + 12} textAnchor="middle" fill="#64748B" fontSize="9.5" fontFamily="ui-monospace,monospace" pointerEvents="none">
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
})

// 上架图视图：纯 U 位网格，设备按类型着色；交付主格式为 Excel
export default function RackView({
  project,
  onMoveDevice,
}: {
  project: Project
  /** 拖动落下后写回：换柜与改 U 位是同一个动作，一起交代清楚才不会出现「柜改了 U 没改」 */
  onMoveDevice?: (deviceId: string, rackId: string, u: number) => void
}) {
  const conflicts = useMemo(() => rackConflicts(project), [project])
  const unplaced = useMemo(() => unplacedDevices(project), [project])
  const conflictIds = useMemo(() => new Set(conflicts.flatMap((c) => [c.a, c.b])), [conflicts])

  /**
   * 机房分组的房间号：机房级优先（目录里那个值），兜底取该组第一台柜的遗留柜级值。
   * 空机房没有柜，就只能从目录里取——否则刚建的机房连房间号都不显示，像没存上。
   */
  const groupRoom = (az: string, datacenter: string, first?: Rack): string => {
    if (!datacenter.trim()) return ''
    const fromRack = roomOf(project, first) ?? ''
    if (fromRack) return fromRack
    return (project.datacenters ?? []).find((d) => d.az === az && d.name.trim() === datacenter.trim())?.room ?? ''
  }

  const [drag, setDrag] = useState<DragState | null>(null)
  const [hint, setHint] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const els = useRef(new Map<string, SVGSVGElement>())
  const badgeRef = useRef<HTMLDivElement>(null)
  // 拖动回调是 pointerdown 时挂上去的，跨帧存活；用 ref 读最新数据，免得闭包里是旧 project
  const projectRef = useRef(project)
  const moveRef = useRef(onMoveDevice)
  useEffect(() => {
    projectRef.current = project
    moveRef.current = onMoveDevice
  }, [project, onMoveDevice])

  const registerEl = useCallback((id: string, el: SVGSVGElement | null) => {
    if (el) els.current.set(id, el)
    else els.current.delete(id)
  }, [])

  const beginDrag = useCallback((e: React.PointerEvent, device: Device, grabOffU: number) => {
    if (e.button !== 0 || !moveRef.current) return
    // 不 preventDefault 的话，拖到文字上会变成选文字，松手时选中一片
    e.preventDefault()

    const st: DragState = {
      deviceId: device.id,
      name: device.name,
      height: device.height,
      fromRackId: device.rack ?? '',
      fromU: device.u,
      offU: grabOffU,
      target: null,
    }

    const paintBadge = (x: number, y: number) => {
      const el = badgeRef.current
      if (el) el.style.transform = `translate3d(${x + 14}px, ${y + 14}px, 0)`
    }
    const update = (x: number, y: number) => {
      const next = dropTargetAt(projectRef.current, els.current, st, x, y)
      const cur = st.target
      const same =
        (cur === null && next === null) ||
        (cur !== null && next !== null && cur.rackId === next.rackId && cur.u === next.u && cur.ok === next.ok)
      if (same) return // 同一格内移动不重渲染：几十个柜 × 42 行，每像素刷一遍会拖成幻灯片
      st.target = next
      setDrag({ ...st })
    }

    const move = (ev: PointerEvent) => {
      paintBadge(ev.clientX, ev.clientY)
      update(ev.clientX, ev.clientY)
    }

    const detach = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('keydown', onKey)
      document.body.style.userSelect = ''
      dragRef.current = null
      setDrag(null)
    }

    const up = () => {
      detach()
      const target = st.target
      const name = st.name
      const racks = projectRef.current.racks
      if (!target) {
        setHint({ tone: 'warn', text: `${name} 松手时不在任何机柜上，未移动` })
        return
      }
      if (!target.ok) {
        const rackName = racks.find((r) => r.id === target.rackId)?.name ?? target.rackId
        setHint({
          tone: 'warn',
          text: `${rackName} ${spanText(target.u, target.height)} 已被 ${target.occupant ?? '其他设备'} 占用，${name} 未移动——先给它腾位置`,
        })
        return
      }
      if (target.rackId === st.fromRackId && target.u === st.fromU) {
        setHint(null) // 拖回原处，不提示也不写回
        return
      }
      const dev = projectRef.current.devices.find((d) => d.id === st.deviceId)
      const oldRack = racks.find((r) => r.id === st.fromRackId)
      const newRack = racks.find((r) => r.id === target.rackId)
      moveRef.current?.(st.deviceId, target.rackId, target.u)
      // 名字里带着机柜与 U 位（<角色><序号>-<机柜>-<U位>-<机房>-<站点>），
      // 位置变了名字不改就是交付物自相矛盾：LLD 主机名写 a01-01u，设备实际在 a02-U20。
      // 只点名不自动改名——缩写口径按项目定，猜错就把名字改坏了
      const staleName =
        dev?.type === 'server' && oldRack && hostnameEncodesSlot(dev.name, oldRack.name, st.fromU)
          ? `；但主机名 ${dev.name} 里还写着旧机柜/U 位，需按规范改名`
          : ''
      setHint({
        tone: 'ok',
        text: `${name} → ${newRack?.name ?? target.rackId} ${spanText(target.u, target.height)}${st.fromRackId !== target.rackId ? `（换柜，原 ${oldRack?.name ?? '未分配'}）` : ''}${staleName}`,
      })
    }

    const cancel = () => {
      detach()
      setHint(null)
    }

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') cancel()
    }

    st.target = dropTargetAt(projectRef.current, els.current, st, e.clientX, e.clientY)
    dragRef.current = st
    setDrag({ ...st })
    paintBadge(e.clientX, e.clientY)
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('keydown', onKey)
  }, [])

  // 设备块自己的 pointerdown 只算「抓的是块内第几 U」，落点目标统一在 beginDrag 里算。
  // 图形（SVG）与「没有机柜」区的 HTML 项共用同一个入口，两套入口必然出现「图里能拖、列表里拖不动」
  const onDevicePointerDown = useCallback(
    (e: React.PointerEvent, device: Device) => {
      const g = e.currentTarget as SVGGElement
      const svg = g.ownerSVGElement
      const rack = projectRef.current.racks.find((r) => r.id === device.rack)
      let offU = 0
      if (svg && rack) {
        const p = toUser(svg, e.clientX, e.clientY)
        if (p) {
          const topY = uToY(rack.units, device.u + device.height - 1)
          offU = Math.max(0, Math.min(device.height - 1, Math.floor((p.y - topY) / U_H)))
        }
      }
      beginDrag(e, device, offU)
    },
    [beginDrag],
  )

  // 未分配设备的 pointerdown 来自 HTML 列表，没有块内偏移可言，抓的就是整块
  const onUnplacedPointerDown = useCallback(
    (e: React.PointerEvent, device: Device) => beginDrag(e, device, 0),
    [beginDrag],
  )

  const deviceName = (id: string) => project.devices.find((d) => d.id === id)?.name ?? id
  const rackName = (id: string) => project.racks.find((r) => r.id === id)?.name ?? id

  const dragText = (() => {
    if (!drag) return ''
    if (!drag.target) return `${drag.name} → 松开取消（不在任何机柜上）`
    const where = `${rackName(drag.target.rackId)} ${spanText(drag.target.u, drag.target.height)}`
    return drag.target.ok ? `${drag.name} → ${where}` : `${where} 被 ${drag.target.occupant ?? '占用'}`
  })()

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
          <div className="mb-1 font-mono text-xs font-semibold">
            {unplaced.length} 台设备没有机柜，不在任何机柜图里（按住设备名可直接拖进机柜）
          </div>
          <ul className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px]">
            {unplaced.map((d) => (
              <li
                key={d.id}
                onPointerDown={(e) => onUnplacedPointerDown(e, d)}
                style={{ touchAction: 'none' }}
                className="cursor-grab rounded border border-dashed border-slate-300 bg-white px-1.5 py-0.5 active:cursor-grabbing"
                title={`${d.name}（${DEVICE_TYPE_LABEL[d.type]}${d.model ? ` · ${d.model}` : ''}）：拖到机柜里的某个 U 位，或在表单里选柜与 U 位`}
              >
                {d.name}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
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
        <span className="text-muted-foreground flex items-center gap-1 font-mono text-[11px]">
          <MoveVertical className="h-3.5 w-3.5" />
          按住设备块拖动：柜内换 U 位 / 拖到别的机柜；Esc 取消
        </span>
        {conflicts.length > 0 && (
          <span className="text-destructive font-mono text-[11px]">冲突未解决时不能导出：先按上面的清单改 U 位</span>
        )}
      </div>

      {/* 拖动结果提示：成功说「从哪到哪」，失败说「被谁占」——
          只提示「未移动」而不说原因，用户会以为是自己没拖准。

          拖动中不摘掉这条（只做 invisible）：它一消失就是整屏往上一跳，
          指针底下正在高亮的机柜跟着挪，拖到第二三个机柜时会落错 U 位。
          内容藏起来是为了不让人把上一条的结果当成这一次的。 */}
      {hint && (
        <div
          className={`mb-3 rounded border px-3 py-1.5 font-mono text-[11px] ${
            drag ? 'invisible' : ''
          } ${
            hint.tone === 'ok'
              ? 'border-blue-200 bg-blue-50 text-blue-700'
              : 'border-amber-300 bg-amber-50 text-amber-800'
          }`}
        >
          {hint.text}
        </div>
      )}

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
                {/* 房间号挂在机房这一层：一处显示，机柜卡上不再逐台重复 */}
                {groupRoom(g.az, g.datacenter, g.racks[0]) && (
                  <span className="text-muted-foreground font-mono text-[11px]">
                    {groupRoom(g.az, g.datacenter, g.racks[0])}
                  </span>
                )}
                <span className="text-muted-foreground font-mono text-[11px]">{g.azName}</span>
                <span className="text-muted-foreground font-mono text-[11px]">{g.racks.length} 柜</span>
              </div>
              {g.racks.length === 0 ? (
                <p className="text-muted-foreground font-mono text-[11px]">该机房还没有机柜</p>
              ) : (
                <div className="flex flex-wrap gap-4">
                  {g.racks.map((r) => (
                    <RackSvg
                      key={r.id}
                      project={project}
                      rack={r}
                      conflictIds={conflictIds}
                      target={drag?.target?.rackId === r.id ? drag.target : null}
                      draggingId={drag?.deviceId ?? null}
                      registerEl={registerEl}
                      onDevicePointerDown={onDevicePointerDown}
                    />
                  ))}
                </div>
              )}
            </section>
          ))}
        </div>
      )}

      {/* 跟着指针的浮标：只看高亮框时，指针与落点差着十几行会分不清自己抓的是哪一面 */}
      {drag && (
        <div
          ref={badgeRef}
          className={`pointer-events-none fixed left-0 top-0 z-50 rounded border px-2 py-1 font-mono text-[11px] shadow-sm ${
            !drag.target ? 'border-slate-300 bg-white text-slate-600'
              : drag.target.ok ? 'border-blue-300 bg-blue-50 text-blue-700'
                : 'border-red-300 bg-red-50 text-red-700'
          }`}
        >
          {dragText}
        </div>
      )}
    </div>
  )
}
