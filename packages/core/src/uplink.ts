// 设备上联归属 —— 「这台服务器属于哪几台交换机」
//
// 为什么要有这一层：规划时先定「谁进哪个接入组」，端口是这一步的产物。
// 逐条手敲端口名既慢又容易写歪：带外口行业口径就是 `IPMI`，业务/存储口是
// `T1/T2/T3/T4`（T 是孔位/ToR 口的通行写法），十来台服务器就要敲几十遍。
//
// 口径：
//  · 带外交换机（平面 oob，或角色 OSW/OASW/OGSW）→ 设备侧端口 `IPMI`；
//  · 接入交换机（ASW 族 / ISW）→ 设备侧端口 `T1`、`T2`…（按该设备归属的接入交换机顺序）；
//  · 汇聚/核心（PSW/CSW）→ 推导不出，留空让人填，不猜；
//  · 交换机侧端口一律不推导 —— 端口怎么排是人工按面板与规划定的，猜一个就会和真实配置错位。
//
// 与 `Link` 的分工：`uplinks` 只表达归属，`links` 表达两端端口/介质/长度。
// 派生出来的线由 `effectiveLinks()` 只读合成，**不写回 `project.links`**——
// 写回会让「用户改过的端口」和「归属推导的端口」互相覆盖，也会在 YAML 里留下两份同一根线。

import type { Device, Link, Project, Uplink } from './model'

/** 带外管理交换机角色（设备厂商无关，取最佳实践缩写） */
const OOB_ROLES = ['OSW', 'OASW', 'OGSW']

/**
 * 接入交换机：ASW 族（ASW/VASW/StorSASW/BMASW…）与 ISW。
 *
 * **带外接入（OASW）不算**：它名字里也带 ASW，但接的是 IPMI 口而不是业务口。
 * 算进来的话带外那条会先占掉一个 T 序号，业务口从 T2 起——`T2` 在施工表里
 * 就是"第二块网卡"，对不上实物。
 */
export function isAccessSwitch(dev: Device | undefined): boolean {
  if (!dev || dev.type !== 'switch') return false
  if (isOobSwitch(dev)) return false
  const role = (dev.role ?? '').trim().toUpperCase()
  if (!role) return false
  return role === 'ISW' || role.endsWith('ASW')
}

/** 带外交换机：显式标了 oob 平面，或角色属带外接入/汇聚 */
export function isOobSwitch(dev: Device | undefined): boolean {
  if (!dev || dev.type !== 'switch') return false
  if (dev.plane === 'oob') return true
  return OOB_ROLES.includes((dev.role ?? '').trim().toUpperCase())
}

/**
 * 逐条算某台设备的上联端口（显式值优先，缺省按交换机类型推导）。
 *
 * 序号按 `uplinks` 数组顺序只数接入交换机：一台服务器同时挂带外 ASW 与业务 ASW 时，
 * 带外那条不占 T 序号，否则业务口会从 T2 开始，与 `T1/T2` 的通行写法对不上。
 */
export function resolveUplinkPorts(project: Project, device: Device): string[] {
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  let accessOrdinal = 0
  return (device.uplinks ?? []).map((u) => {
    const sw = byId.get(u.switch)
    const access = isAccessSwitch(sw)
    if (access) accessOrdinal++
    const explicit = (u.port ?? '').trim()
    if (explicit) return explicit
    if (isOobSwitch(sw)) return 'IPMI'
    if (access) return `T${accessOrdinal}`
    // 汇聚/核心：说不出该用哪个口，留空——接线表会以空白呈现，比编一个 `T1` 更诚实
    return ''
  })
}

/** 上联派生的链路 id：带前后缀，便于识别「这条线来自归属」而不与手工 id 撞车 */
export function uplinkLinkId(deviceId: string, switchId: string): string {
  return `lk-up-${deviceId}-${switchId}`
}

/** 派生链路的 id 前缀（清理、识别用） */
export const UPLINK_LINK_PREFIX = 'lk-up-'

/**
 * 把归属同步成 `project.links` 里的链路（写回，不等读取时兜底）。
 *
 * 为什么写回而不是只做只读派生：链路的介质与长度是**现场实测值**，只能人填，
 * 而只读派生的线在连线表里改不了、也填不了介质。写回之后它就是一条普通链路，
 * 端口、介质、长度都能在连线表与拓扑浮层里改，交付物口径也不用再分两套。
 *
 * 三条规则：
 *  · 同一对设备已有**手工**链路时不新建——人工那根带真实介质与长度，派生只会重复；
 *  · 已存在的 `lk-up-` 链路：`uplink.port` 显式时才改端口，否则保留连线表里人工改的值
 *    （否则用户在连线表填的 T5，下一次改归属就被推导的 T1 冲掉）；
 *  · 归属取消后对应的 `lk-up-` 链路一并删除——它是归属的产物，留下就是一根谁也说不清来源的线。
 */
export function syncUplinkLinks(project: Project): Project {
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  const links = [...project.links]
  const keep = new Set<string>()
  const manualPairs = new Set<string>()
  for (const lk of links) {
    if (lk.id.startsWith(UPLINK_LINK_PREFIX)) continue
    manualPairs.add(`${lk.a.device}\u0000${lk.b.device}`)
    manualPairs.add(`${lk.b.device}\u0000${lk.a.device}`)
  }
  for (const dev of project.devices) {
    const uplinks = dev.uplinks ?? []
    if (uplinks.length === 0) continue
    const ports = resolveUplinkPorts(project, dev)
    uplinks.forEach((u, i) => {
      const sw = byId.get(u.switch)
      if (!sw || sw.type !== 'switch') return
      if (manualPairs.has(`${dev.id}\u0000${u.switch}`)) return
      const id = uplinkLinkId(dev.id, u.switch)
      keep.add(id)
      const explicit = (u.port ?? '').trim()
      const switchPort = (u.switchPort ?? '').trim()
      const at = links.findIndex((l) => l.id === id)
      if (at < 0) {
        links.push({
          id,
          a: { device: dev.id, port: explicit || ports[i] || '' },
          b: { device: u.switch, port: switchPort },
          media: '',
          desc: '上联（按归属派生）',
        })
        return
      }
      const cur = links[at]
      const nextPort = explicit || cur.a.port
      const nextSwitchPort = switchPort || cur.b.port
      // 只在真的要改时换对象：否则每次同步都产生新引用，整个表单树跟着重渲染
      if (nextPort !== cur.a.port || nextSwitchPort !== cur.b.port) {
        links[at] = {
          ...cur,
          a: { ...cur.a, port: nextPort },
          b: { ...cur.b, port: nextSwitchPort },
        }
      }
    })
  }
  const next = links.filter((l) => !l.id.startsWith(UPLINK_LINK_PREFIX) || keep.has(l.id))
  // 没变化就返回原对象：每次 setProject 都换引用会触发整棵树重渲染
  const same = next.length === project.links.length && next.every((l, i) => l === project.links[i])
  return same ? project : { ...project, links: next }
}

/** 加一条归属（同时把派生链路写进 links） */
export function addUplink(project: Project, deviceId: string, uplink: Uplink): Project {
  return syncUplinkLinks({
    ...project,
    devices: project.devices.map((d) =>
      d.id === deviceId ? { ...d, uplinks: [...(d.uplinks ?? []), uplink] } : d,
    ),
  })
}

/** 改一条归属（换交换机＝旧链路删、新链路建） */
export function updateUplink(project: Project, deviceId: string, index: number, uplink: Uplink): Project {
  return syncUplinkLinks({
    ...project,
    devices: project.devices.map((d) => {
      if (d.id !== deviceId) return d
      const list = [...(d.uplinks ?? [])]
      if (index < 0 || index >= list.length) return d
      list[index] = uplink
      return { ...d, uplinks: list }
    }),
  })
}

/** 删一条归属（对应的派生链路一并消失） */
export function removeUplink(project: Project, deviceId: string, index: number): Project {
  return syncUplinkLinks({
    ...project,
    devices: project.devices.map((d) => {
      if (d.id !== deviceId) return d
      const list = (d.uplinks ?? []).filter((_, i) => i !== index)
      return { ...d, uplinks: list.length ? list : undefined }
    }),
  })
}

/**
 * 有效链路 = 手工链路 + 上联归属派生的链路。
 *
 * 去重规则：**同一对设备（设备 ↔ 交换机）已有手工链路时以手工为准**。
 * 手工链路带着人工排的端口、介质与长度，是更具体的事实；派生只能给出「有这条线」。
 * 反过来若派生覆盖手工，用户填的介质与长度会凭空消失。
 *
 * 派生的线不带介质（`media: ''`）：介质由机柜距离与端口速率决定，只能人定。
 * 留空会让接线表备注写「介质未填」，这正是要让人补的信号，不拿 DAC 充数。
 */
export function effectiveLinks(project: Project): Link[] {
  const out: Link[] = [...project.links]
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  const paired = new Set<string>()
  for (const lk of project.links) {
    paired.add(`${lk.a.device}\u0000${lk.b.device}`)
    paired.add(`${lk.b.device}\u0000${lk.a.device}`)
  }
  for (const dev of project.devices) {
    const uplinks = dev.uplinks ?? []
    if (uplinks.length === 0) continue
    const ports = resolveUplinkPorts(project, dev)
    uplinks.forEach((u, i) => {
      const sw = byId.get(u.switch)
      // 指向不存在的设备或非交换机：校验会报错，这里不合成一条连不上任何设备的线
      if (!sw || sw.type !== 'switch') return
      const key = `${dev.id}\u0000${u.switch}`
      if (paired.has(key)) return
      paired.add(key)
      out.push({
        id: uplinkLinkId(dev.id, u.switch),
        a: { device: dev.id, port: ports[i] ?? '' },
        b: { device: u.switch, port: (u.switchPort ?? '').trim() },
        media: '',
        desc: '上联（按归属派生）',
      })
    })
  }
  return out
}

/** 某台设备的上联里指向交换机的那几条（表单与接线表共用，避免各自 filter） */
export function uplinksOf(project: Project, device: Device): Array<{ uplink: Uplink; switch?: Device }> {
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  return (device.uplinks ?? []).map((u) => ({ uplink: u, switch: byId.get(u.switch) }))
}

export interface UplinkIssue {
  level: 'error' | 'warn'
  message: string
}

/**
 * 归属校验。不猜、不修：指向错设备就报出来，让规划改。
 *
 * 交换机之间的互联不走 uplinks（那是链路），因为交换机互联有 M-LAG、堆叠、
 * 交叉上联这些结构，一条「属于」表达不了；统一走 `links` 才不会把结构压扁。
 *
 * 还有一条「两个说法」的检查：同对设备已有手工链路时以链路为准（端口、介质是人工排的），
 * 但如果归属里又显式填了另一个设备侧端口，就是同一根线两处写法不一致——点名，不静默挑一个。
 */
export function uplinkIssues(project: Project): UplinkIssue[] {
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  const issues: UplinkIssue[] = []
  for (const dev of project.devices) {
    const uplinks = dev.uplinks ?? []
    if (uplinks.length === 0) continue
    if (dev.type === 'switch') {
      issues.push({
        level: 'warn',
        message: `交换机 ${dev.name} 填了上联归属：交换机之间的连接请用「链路」表达（M-LAG / 堆叠 / 交叉上联无法用「属于」写清楚）`,
      })
      continue
    }
    const seen = new Set<string>()
    for (const u of uplinks) {
      const sw = byId.get(u.switch)
      if (!sw) {
        issues.push({ level: 'error', message: `设备 ${dev.name} 的上联指向不存在的交换机 ${u.switch}` })
        continue
      }
      if (sw.type !== 'switch') {
        issues.push({ level: 'error', message: `设备 ${dev.name} 的上联「${u.switch}」不是交换机（${sw.name} 类型为 ${sw.type}）` })
      }
      if (seen.has(u.switch)) {
        issues.push({ level: 'warn', message: `设备 ${dev.name} 重复归属同一台交换机 ${sw.name}（同一条线写了两遍）` })
      }
      seen.add(u.switch)

      const explicit = (u.port ?? '').trim()
      if (!explicit) continue
      const manual = project.links.find(
        (lk) =>
          (lk.a.device === dev.id && lk.b.device === u.switch) ||
          (lk.b.device === dev.id && lk.a.device === u.switch),
      )
      if (!manual) continue
      const localPort = (manual.a.device === dev.id ? manual.a.port : manual.b.port).trim()
      if (localPort && localPort !== explicit) {
        issues.push({
          level: 'warn',
          message: `设备 ${dev.name} 到 ${sw.name} 已有链路，设备侧端口写的是「${localPort}」，归属里又填了「${explicit}」：接线表以链路为准`,
        })
      }
    }
  }
  return issues
}
