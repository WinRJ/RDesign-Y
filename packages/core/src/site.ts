// 机房层级：Region → AZ → 机房 → 机柜 → 设备
//
// 为什么要有「机房目录」而不是逐台设备/逐个机柜手填机房名：
//  · 同一机房会被写成「A 楼」「A栋」「A楼机房」三种，LLD 的机房列就分不清是几个机房；
//  · 空机房不存在——没有机柜就没有机房，「先定机房、再补机柜」这一步做不到；
//  · 改名要挨个改机柜，漏改一个就凭空多出一个机房。
//
// 存储口径：**机柜上存的是机房名**（`Rack.datacenter`），不是 id。
// 理由：LLD 的机房列直接印名字，规划表导入里也只有名字；改成 id 就得在两处做解析，
// 老项目（只有名字、没有目录）还要迁移。所以目录（`Project.datacenters`）只负责
// 「有哪些机房、叫什么」，机柜仍按名字引用；改名由 `renameDatacenter` 一次同步目录与机柜，
// 不给两处各改一遍的机会。
//
// 本模块全是纯函数：输入 Project，返回新的 Project（或分组视图），不碰 DOM 与存储。

import type { AZ, Datacenter, Project, Rack, Region } from './model'

export interface DatacenterGroup {
  /** 所属 AZ id；'' 表示机柜引用了不存在的 AZ（校验会报 error，界面仍要显示出来） */
  az: string
  azName: string
  /** 机房名；'' 表示这批机柜还没分配机房 */
  datacenter: string
  racks: Rack[]
}

/** 某 AZ 下的机房名清单：目录里声明的在前（保持用户定义顺序），机柜上出现过但没登记的补在后面 */
export function datacentersOfAz(project: Project, az: string): string[] {
  const out: string[] = []
  const push = (n: string | undefined) => {
    const t = (n ?? '').trim()
    if (t && !out.includes(t)) out.push(t)
  }
  for (const d of project.datacenters ?? []) if (d.az === az) push(d.name)
  for (const r of project.racks) if (r.az === az) push(r.datacenter)
  return out
}

/**
 * 界面用的分组视图：按 AZ 顺序、机房目录顺序排出「机房 → 机柜」。
 *
 * 三条必须守住的边界（都是「界面上看不出异常」那类缺陷）：
 *  · 目录里声明了但还没有机柜的机房要出现——否则新建的空机房一刷新就"消失"，用户以为没存上；
 *  · 没填机房的机柜单独成组，不能因为取不到分组键就不画；
 *  · 机柜的 AZ 不存在时收进「未知 AZ」组，不能让这批机柜从界面上凭空消失。
 */
export function datacenterGroups(project: Project): DatacenterGroup[] {
  const groups: DatacenterGroup[] = []
  for (const az of project.azs) {
    const racks = project.racks.filter((r) => r.az === az.id)
    for (const name of datacentersOfAz(project, az.id)) {
      groups.push({
        az: az.id,
        azName: az.name,
        datacenter: name,
        racks: racks.filter((r) => (r.datacenter ?? '').trim() === name),
      })
    }
    const loose = racks.filter((r) => !(r.datacenter ?? '').trim())
    if (loose.length) groups.push({ az: az.id, azName: az.name, datacenter: '', racks: loose })
  }

  const known = new Set(project.azs.map((a) => a.id))
  const orphans = project.racks.filter((r) => !known.has(r.az))
  if (orphans.length) {
    // 未知 AZ 的机柜也按它自己记着的机房名分组：`removeAz` 只删机房目录、不清机柜上的
    // `datacenter`，名字还在。一律并进「未分配机房」会让人以为机房名也丢了，
    // 而实际上是 AZ 没了、机房名需要重新挂到某个 AZ 下。
    const names: string[] = []
    for (const r of orphans) {
      const t = (r.datacenter ?? '').trim()
      if (t && !names.includes(t)) names.push(t)
    }
    for (const name of names) {
      groups.push({
        az: '',
        azName: '（未知 AZ）',
        datacenter: name,
        racks: orphans.filter((r) => (r.datacenter ?? '').trim() === name),
      })
    }
    const loose = orphans.filter((r) => !(r.datacenter ?? '').trim())
    if (loose.length) groups.push({ az: '', azName: '（未知 AZ）', datacenter: '', racks: loose })
  }
  return groups
}

/** 一个 AZ 下的一个机房（`name` 为 '' 表示这批机柜还没分配机房） */
export interface RackTreeDatacenter {
  name: string
  racks: Rack[]
}

/** 上架图表单的一层 AZ 节点：AZ 编号独立成层，机柜挂到 AZ 下面的机房里 */
export interface RackTreeAz {
  /** AZ id；'' 表示机柜引用了不存在的 AZ（校验报 error，界面仍要显示） */
  az: string
  azName: string
  datacenters: RackTreeDatacenter[]
  /** 本 AZ 全部机柜（含未分配机房的），用于「N 柜」计数 */
  racks: Rack[]
}

/**
 * 表单用的三层树：AZ → 机房 → 机柜。
 *
 * 为什么不直接让界面按 `azs` 再套一层：分组规则只能有一份。这里只是在
 * `datacenterGroups` 的结果上按 AZ 聚合，**不重写「哪些机房、哪些机柜归谁」**——
 * 两套分组必然漂移，界面显示的机房数就会和 LLD 印出来的对不上。
 *
 * 与 `datacenterGroups` 的一处刻意差异：**没有机房的空 AZ 也要成节点**。
 * 分组视图只产出「有内容的组」，拿它直接渲染会让刚建的 AZ 一刷新就消失，
 * 用户会以为没存上（与「空机房不出现」同一类缺陷）。
 */
export function rackTree(project: Project): RackTreeAz[] {
  const blocks: RackTreeAz[] = project.azs.map((az) => ({
    az: az.id,
    azName: az.name,
    datacenters: [],
    racks: [],
  }))
  for (const g of datacenterGroups(project)) {
    let block = blocks.find((b) => b.az === g.az)
    if (!block) {
      // 「未知 AZ」组：机柜引用了已删除的 AZ，仍要画出来，否则这批机柜凭空消失
      block = { az: g.az, azName: g.azName, datacenters: [], racks: [] }
      blocks.push(block)
    }
    block.datacenters.push({ name: g.datacenter, racks: g.racks })
    block.racks.push(...g.racks)
  }
  return blocks
}

/** 删一个 AZ 的结果：机柜不跟着删（柜里有设备台账），只失去所属 AZ */
export interface AzRemoval {
  project: Project
  /** 一并移除的机房目录条目数 */
  datacenters: number
  /** 失去 AZ 的机柜（仍在 `project.racks` 里，等重新指定） */
  racks: Rack[]
}

/**
 * 删 AZ：AZ 与它名下的机房目录一起移除，**机柜与设备都不动**。
 *
 * 机柜的 `az` 留着旧 id 会落进 `rackTree` 的「未知 AZ」组——界面看得见、
 * 校验报 error，正好是要让人去重新指定。反过来把机柜一起删掉就等于删设备台账。
 * 表单（项目页签、上架图页签）与将来的其他入口都走这一份，别各写一个 filter。
 */
export function removeAz(project: Project, az: string): AzRemoval {
  if (!az) return { project, datacenters: 0, racks: [] }
  const racks = project.racks.filter((r) => r.az === az)
  const dcs = (project.datacenters ?? []).filter((d) => d.az === az)
  return {
    project: {
      ...project,
      azs: project.azs.filter((x) => x.id !== az),
      datacenters: (project.datacenters ?? []).filter((d) => d.az !== az),
    },
    datacenters: dcs.length,
    racks,
  }
}

/** 登记一个机房（已存在则原样返回，幂等） */
export function ensureDatacenter(project: Project, az: string, name: string): Project {
  const t = name.trim()
  if (!t || !az) return project
  const list = project.datacenters ?? []
  if (list.some((d) => d.az === az && d.name === t)) return project
  return { ...project, datacenters: [...list, { name: t, az }] }
}

/**
 * 机房改名：目录与机柜一起改，**只改本 AZ**。
 *
 * 为什么一次改两处而不是让调用方自己拼：改名漏改机柜，会出现「目录里有新名、机柜还挂旧名」，
 * 界面按并集分组，于是新旧两个机房同时存在，看起来像多了一个机房。
 */
export function renameDatacenter(project: Project, az: string, from: string, to: string): Project {
  const a = from.trim()
  const b = to.trim()
  if (!a || !b || a === b || !az) return project
  const catalog = project.datacenters ?? []
  const renamed = catalog.map((d) => (d.az === az && d.name === a ? { ...d, name: b } : d))
  // 改成已存在的名字 = 合并两个机房，去重后只留一条
  const seen = new Set<string>()
  const deduped = renamed.filter((d) => {
    const key = `${d.az}\u0000${d.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return {
    ...project,
    datacenters: deduped,
    racks: project.racks.map((r) =>
      r.az === az && (r.datacenter ?? '').trim() === a ? { ...r, datacenter: b } : r,
    ),
  }
}

/**
 * 删除机房：只删目录条目，并把本 AZ 该机房下的机柜改为「未分配机房」。
 *
 * 不连机柜一起删——机柜里有设备，删机柜等于删设备台账。清空后机柜仍在界面上（未分配机房组），
 * 用户看得见「这几柜还得指定机房」，而不是以为数据没了。返回被清空机房名的机柜数。
 */
export function removeDatacenter(project: Project, az: string, name: string): { project: Project; cleared: number } {
  const t = name.trim()
  if (!t || !az) return { project, cleared: 0 }
  let cleared = 0
  const racks = project.racks.map((r) => {
    if (r.az === az && (r.datacenter ?? '').trim() === t) {
      cleared++
      return { ...r, datacenter: undefined }
    }
    return r
  })
  return {
    project: {
      ...project,
      datacenters: (project.datacenters ?? []).filter((d) => !(d.az === az && d.name === t)),
      racks,
    },
    cleared,
  }
}

/**
 * 机柜所属机房在目录里的条目。
 *
 * 按「AZ + 名字」取而不是只按名字：同一栋楼在不同 AZ 下各登记一次是合法的
 * （LLD-A 一个园区切多个 AZ），只按名字会取到另一个 AZ 的房间号。
 */
export function datacenterOf(project: Project, rack: Rack | undefined): Datacenter | undefined {
  if (!rack) return undefined
  const name = (rack.datacenter ?? '').trim()
  if (!name) return undefined
  return (project.datacenters ?? []).find((d) => d.az === rack.az && d.name === name)
}

/**
 * 机柜的房间号——**全项目唯一取值入口**（LLD 两张设备表、上架图、表单都走这里）。
 *
 * 机房级优先：一个机房一个房间号，这是正常口径。柜级 `Rack.room` 只在
 * 「机柜没有归属机房」时兜底——老 YAML 里逐柜填过的房间号不能凭空消失，
 * 但也不能反过来盖掉机房里填的值，否则同一房间会出现两个说法。
 */
export function roomOf(project: Project, rack: Rack | undefined): string | undefined {
  if (!rack) return undefined
  const dcRoom = (datacenterOf(project, rack)?.room ?? '').trim()
  if (dcRoom) return dcRoom
  return (rack.room ?? '').trim() || undefined
}

/**
 * 写机房房间号（空字符串即清掉）。目录里没有这个机房时顺手登记，
 * 否则「填了房间号但机房不在目录里」会变成一条谁也读不到的数据。
 */
/**
 * 新建项目的默认站点层级 id。
 *
 * 导出来给迁移与测试用：新建与迁移必须指向同一组 id，各写一份必然漂移
 * （迁移里写 `region-default`、创建里写 `region-0`，老项目补出来的 AZ 就挂错 Region）。
 */
export const DEFAULT_REGION_ID = 'region-0'
export const DEFAULT_AZ_ID = 'az-0'

/**
 * 新建项目时预置的站点层级：`Region0` → `AZ0`。
 *
 * 为什么必须有：机柜的 `az` 是必填引用，空层级会让每台机柜都报
 * 「引用了不存在的 AZ」，而新建项目的人第一步就是建机柜。
 *
 * 为什么叫 `Region0` / `AZ0` 而不是「默认 Region」/「默认 AZ」：
 *  · LLD 的命名规范是 `<Region>-AZ<序号>`，中文占位名进不了规范，导出前必须逐个改；
 *  · `Region0` 一眼就是占位，不会像「华北」那样被当成真实规划事实印进交付物——
 *    默认值一旦长得像真数据，就会有人不改直接交付（数据诚实红线）。
 *  · 全 ASCII，可直接进设备主机名与交换机命名的区域段，不必等改名。
 *
 * 每次返回新对象：调用方会直接往里 push，共享引用会让两个项目串数据。
 */
export function defaultSite(): { regions: Region[]; azs: AZ[] } {
  return {
    regions: [{ id: DEFAULT_REGION_ID, name: 'Region0' }],
    azs: [{ id: DEFAULT_AZ_ID, name: 'AZ0', region: DEFAULT_REGION_ID }],
  }
}

export function setDatacenterRoom(project: Project, az: string, name: string, room: string): Project {
  const t = name.trim()
  if (!t || !az) return project
  const value = room.trim()
  const base = ensureDatacenter(project, az, t)
  return {
    ...base,
    datacenters: (base.datacenters ?? []).map((d) => {
      if (d.az !== az || d.name !== t) return d
      if (value) return { ...d, room: value }
      const { room: _dropped, ...rest } = d
      return rest
    }),
  }
}
