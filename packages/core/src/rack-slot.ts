// 机柜 U 位占用：谁占了哪几 U、新设备还能不能放下、两台设备压到的是哪几 U。
//
// 为什么单独成文件：上架图渲染、表单录入、YAML 校验三处都要同一套判定。
// 各写一套的后果是「界面上挡住的重叠，导进来又能通过」——用户会认定校验是摆设，
// 于是继续按重叠的数据排机柜，直到施工时真的装不下。
//
// 口径：一台设备占 [u, u+height-1] 闭区间，相邻不算重叠（U1~U2 与 U3~U4 是并排）。
// 不采用「按 u 排序后只比相邻两台」的写法：那种写法漏掉被夹在中间的情况
// （A 占 U1~U3、B 占 U2、C 占 U3 时，A 与 C 的重叠查不出来），
// 而且只能说「某两台重叠」，说不出重叠的是哪几 U，表单没法告诉用户该挪到哪。

import type { Device, Project } from './model'
import { rackUnitsOf } from './limits'

export interface USpan {
  from: number
  to: number
}

/** 设备占的 U 区间；u/height 非法时返回 undefined（合法性由 validateProject 单独报，这里不重复判） */
export function deviceSpan(d: Pick<Device, 'u' | 'height'>): USpan | undefined {
  if (!Number.isInteger(d.u) || !Number.isInteger(d.height) || d.u < 1 || d.height < 1) return undefined
  return { from: d.u, to: d.u + d.height - 1 }
}

/**
 * 设备是否完整落在机柜的有效 U 数内。
 *
 * 渲染器用它过滤脏数据（手写 YAML 里 u=999999 或 height=999999）：画出来会算出负 y、
 * 负 Excel 行号，按高度逐行刷边框时还会循环几十万次。过滤不等于改数据——
 * 越界由 validateProject 报 error、由 Web 上架图点名，让人回去改。
 */
export function deviceFitsRack(d: Pick<Device, 'u' | 'height'>, units: number): boolean {
  const span = deviceSpan(d)
  return span !== undefined && span.to <= units
}

/** 两个区间的交集；不重叠返回 undefined（注意 from === to 是 1U 的合法重叠，不能用 <= 之外的判法） */
export function spanOverlap(a: USpan, b: USpan): USpan | undefined {
  const from = Math.max(a.from, b.from)
  const to = Math.min(a.to, b.to)
  return from <= to ? { from, to } : undefined
}

export interface RackConflict {
  rackId: string
  a: string // 设备 id
  b: string
  from: number
  to: number
}

/**
 * 全项目的同机柜重叠对，每对只报一次。
 *
 * 复杂度 O(n²) 只在同一机柜内做：真实项目单柜几十台，全项目几千台也不会卡；
 * 换成区间树属于提前优化，而先把「漏报非相邻重叠」修掉更要紧。
 */
export function rackConflicts(project: Project): RackConflict[] {
  const out: RackConflict[] = []
  for (const rack of project.racks) {
    const devs = project.devices.filter((d) => d.rack === rack.id)
    for (let i = 0; i < devs.length; i++) {
      const a = deviceSpan(devs[i])
      if (!a) continue
      for (let j = i + 1; j < devs.length; j++) {
        const b = deviceSpan(devs[j])
        if (!b) continue
        const hit = spanOverlap(a, b)
        if (hit) out.push({ rackId: rack.id, a: devs[i].id, b: devs[j].id, from: hit.from, to: hit.to })
      }
    }
  }
  return out
}

/**
 * 指定区间被哪台设备占着。
 * `exceptDeviceId` 用于「改自己高度/位置时别和自己撞」——不做这个排除，
 * 用户把 1U 设备改成 2U 会被告知「与它自己重叠」，等于这项功能不能用。
 */
export function findOccupant(
  project: Project,
  rackId: string,
  u: number,
  height: number,
  exceptDeviceId?: string,
): Device | undefined {
  const want = deviceSpan({ u, height })
  if (!want) return undefined
  return project.devices.find((d) => {
    if (d.rack !== rackId || d.id === exceptDeviceId) return false
    const span = deviceSpan(d)
    return span !== undefined && spanOverlap(span, want) !== undefined
  })
}

export type Placement =
  | {
      ok: true
      /** 最终落在哪个 U */
      u: number
      /** 是否从期望位置挪开了 */
      moved: boolean
      /** 挪开的原因（期望 U 被谁占），moved 为 false 时没有 */
      occupant?: string
    }
  | {
      ok: false
      reason: 'no-rack' | 'no-room'
      rackName?: string
    }

/**
 * 给一台设备找位置：优先留在 preferU（换机柜时用户想保持原 U），放不下就退到最低可用 U。
 *
 * 为什么不是「找不到就报错」：新增设备总要落在某处，而 U 位是有限资源；
 * 让调用方拿到一个明确结论（放哪 / 放不下），界面负责把「挪了、为什么挪」说出来，
 * 比界面自己猜一个 U 位再写进数据要可解释。
 */
export function placeDevice(
  project: Project,
  rackId: string,
  height: number,
  exceptDeviceId?: string,
  preferU?: number,
): Placement {
  const rack = project.racks.find((r) => r.id === rackId)
  if (!rack) return { ok: false, reason: 'no-rack' }
  const h = Number.isInteger(height) && height >= 1 ? height : 1
  // 只认夹取后的有效 U 数：脏数据里 units=999999 会让下面的扫描从 U1 跑到 U999999，
  // 每一步还要遍历全部设备找占用者，页面当场卡死。兜底由 limits.ts 统一给出。
  const units = rackUnitsOf(rack)

  let occupantAtPrefer: Device | undefined
  if (preferU !== undefined && Number.isInteger(preferU) && preferU >= 1 && preferU + h - 1 <= units) {
    occupantAtPrefer = findOccupant(project, rackId, preferU, h, exceptDeviceId)
    if (!occupantAtPrefer) return { ok: true, u: preferU, moved: false }
  }

  const last = units - h + 1
  for (let u = 1; u <= last; u++) {
    if (!findOccupant(project, rackId, u, h, exceptDeviceId)) {
      return { ok: true, u, moved: preferU !== undefined && u !== preferU, occupant: occupantAtPrefer?.name }
    }
  }
  return { ok: false, reason: 'no-room', rackName: rack.name }
}

export type DropResult =
  | { ok: true; u: number }
  | {
      ok: false
      reason: 'no-rack' | 'no-room' | 'occupied'
      /** 夹过之后的起始 U（occupied 时有值，便于界面说「是 U12 那一格被占」） */
      u?: number
      occupant?: string
    }

/**
 * 拖动落点 → 合法起始 U。
 *
 * 与 placeDevice 的区别：那个是「给新设备找个地方」，会主动挪到最低可用 U；
 * 这个是「用户指哪儿就放哪儿」——落点被占就拒绝并说出是谁占的，
 * 不能自作主张换一格。拖动是精确操作，静默偏移会让人以为自己拖错了。
 *
 * `topU` 是落点那一格对应的**设备顶部** U（抓取时带了块内偏移，见 RackView），
 * 超出柜顶/柜底就夹回柜内：手抖一格比「拖了没反应」好解释。
 */
export function resolveDrop(
  project: Project,
  rackId: string,
  topU: number,
  height: number,
  exceptDeviceId?: string,
): DropResult {
  const rack = project.racks.find((r) => r.id === rackId)
  if (!rack) return { ok: false, reason: 'no-rack' }
  const h = Number.isInteger(height) && height >= 1 ? height : 1
  const units = rackUnitsOf(rack)
  if (h > units) return { ok: false, reason: 'no-room' }

  // topU 非有限数（如拖拽事件异常传了 NaN）：夹到 h，让设备落柜底而不是算出 u=NaN
  // 静默丢设备。Math.round(NaN)=NaN → Math.min/max 全链 NaN → findOccupant 判不出占用。
  const rounded = Number.isFinite(topU) ? Math.round(topU) : h
  const top = Math.min(units, Math.max(h, rounded))
  const u = top - h + 1
  const occupant = findOccupant(project, rackId, u, h, exceptDeviceId)
  if (occupant) return { ok: false, reason: 'occupied', u, occupant: occupant.name }
  return { ok: true, u }
}

/**
 * 没有着落的设备：rack 为空，或指向已不存在的机柜。
 *
 * 这一类必须能被点名。上架图按 rack id 取设备，取不到就整台不画——
 * 界面上看不出任何异常，用户只会觉得「我加的服务器没了」。
 * 同理，删机柜时若不处理挂在上面的设备，它们就静默进入这个集合。
 */
export function unplacedDevices(project: Project): Device[] {
  const rackIds = new Set(project.racks.map((r) => r.id))
  return project.devices.filter((d) => !d.rack || !rackIds.has(d.rack))
}
