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

import type { Project, Rack } from './model'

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
    groups.push({ az: '', azName: '（未知 AZ）', datacenter: '', racks: orphans })
  }
  return groups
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
