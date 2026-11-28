// 项目模型（Project）的 YAML 读写与校验
//
// 两个入口分工：
//  · parseProject：文本 → 对象 → 跑 validateProject，任一 error 就整体不返回（不给半份模型）；
//  · validateProject：纯校验，不改数据，Web 表单改一次就调一次。
//
// error / warn 的分界是「会不会导出错东西」：
//  · error（阻断）：引用不存在（Region/AZ/机柜/设备）、U 位越界、U 位重叠、主机名违规 —— 这些会让渲染器算错；
//  · warn（放行）：角色不在目录内、名字角色与设定不一致 —— 现实里确实存在合理场景
//    （各项目角色叫法不同），阻断等于逼人改掉正确的数据。
//
// U 位重叠曾在 warn 一侧，理由是「理线架占位」；但理线架、盲板本身也占 U，
// 真正同 U 的两台设备在机柜里装不下，上架图会画成两块叠一起、施工照图必返工，
// 所以 2026-11-25 起改判 error（RJ 裁定，见设计文档 §9 U 位口径）。

import { dump as yamlDump, load as yamlLoad } from 'js-yaml'
import { SCHEMA_VERSION, LINK_ROLES, type Project } from './model'
import {
  MAX_CABLE_LENGTH_M,
  MAX_RACK_UNITS,
  MAX_VLAN_ID,
  MIN_VLAN_ID,
  isValidRackUnits,
  isValidVlanId,
} from './limits'
import { findRoleOption, getCategoryByType, isConfiguredSwitchRole, unlistedNoteOf } from './catalog'
import { serverHostnameIssues } from './hostname'
import { inCidr, parseIpCidr, parseIpv4 } from './ip'
import { isNetPlane, NET_PLANES } from './plane'
import { ASW_KINDS, isAswKind, isNetworkStructure, NETWORK_STRUCTURES } from './structure'
import { parseHostname } from './switch/naming'
import { speedOfPort } from './switch/panel'
import { rackConflicts } from './rack-slot'
import { cableOfMedia, resolveLinkCable } from './cables'
import { uplinkIssues } from './uplink'

// 序列化：字段顺序固定，保证导出 YAML 可读、可 diff
export function projectToYaml(p: Project): string {
  return yamlDump(p, { indent: 2, lineWidth: 120, noRefs: true, sortKeys: false })
}

export interface ValidationIssue {
  level: 'error' | 'warn'
  message: string
}

/**
 * 解析并校验一份项目 YAML。
 *
 * 返回的 `project` 只在「没有任何 error」时给出——调用方拿到它就意味着可以安全渲染。
 * 版本高于当前支持的 schema 时报 error 而不是硬解析：字段语义可能已经变了，
 * 硬读会生成看着正常、实际错位的交付物。
 */
export function parseProject(text: string): { project?: Project; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = []
  let raw: unknown
  try {
    raw = yamlLoad(text)
  } catch (e) {
    return { issues: [{ level: 'error', message: `YAML 语法错误：${(e as Error).message}` }] }
  }
  if (typeof raw !== 'object' || raw === null) {
    return { issues: [{ level: 'error', message: 'YAML 内容必须是对象结构' }] }
  }
  const p = raw as Project
  if (typeof p.name !== 'string' || !p.name) issues.push({ level: 'error', message: '缺少 name（项目名）' })
  if (!Array.isArray(p.regions)) issues.push({ level: 'error', message: '缺少 regions 数组' })
  if (!Array.isArray(p.azs)) issues.push({ level: 'error', message: '缺少 azs 数组' })
  if (!Array.isArray(p.racks)) issues.push({ level: 'error', message: '缺少 racks 数组' })
  if (!Array.isArray(p.devices)) issues.push({ level: 'error', message: '缺少 devices 数组' })
  if (!Array.isArray(p.links)) issues.push({ level: 'error', message: '缺少 links 数组' })
  if (p.networks !== undefined && !Array.isArray(p.networks)) {
    issues.push({ level: 'error', message: 'networks 必须是数组（网段规划，每条含 plane / cidr）' })
  }
  const version = p.version ?? 1
  if (version > SCHEMA_VERSION) {
    issues.push({ level: 'error', message: `schema version=${version} 高于当前支持的 ${SCHEMA_VERSION}，请升级 RDesign` })
  }
  if (issues.some((i) => i.level === 'error')) return { issues }

  // TODO(schema 迁移链)：version < SCHEMA_VERSION 时逐级执行迁移函数（设计文档 §8.5）
  issues.push(...validateProject(p))
  if (issues.some((i) => i.level === 'error')) return { issues }
  return { project: { ...p, version: SCHEMA_VERSION }, issues }
}

// 结构校验：引用完整性 + U 位边界。error 阻断，warn 放行
export function validateProject(p: Project): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const regionIds = new Set(p.regions.map((r) => r.id))
  const azIds = new Set(p.azs.map((a) => a.id))
  const rackIds = new Set(p.racks.map((r) => r.id))
  const devIds = new Set(p.devices.map((d) => d.id))
  const rackById = new Map(p.racks.map((r) => [r.id, r]))

  for (const az of p.azs) {
    if (!az.id || !az.name) issues.push({ level: 'error', message: `AZ 缺少 id/name：${JSON.stringify(az).slice(0, 80)}` })
    if (!regionIds.has(az.region)) issues.push({ level: 'error', message: `AZ ${az.name || az.id} 引用了不存在的 Region ${az.region}` })
  }

  // 机房目录（Region → AZ → 机房 → 机柜 → 设备）。名字是引用键：机柜上存名字，不是 id，
  // 所以同一 AZ 内必须唯一，否则「改一个机房」会命中两个条目。
  if (p.datacenters !== undefined && !Array.isArray(p.datacenters)) {
    issues.push({ level: 'error', message: 'datacenters 必须是数组（机房目录，每条含 name / az）' })
  }
  const datacenters = Array.isArray(p.datacenters) ? p.datacenters : []
  const dcSeen = new Set<string>()
  for (const dc of datacenters) {
    const name = (dc?.name ?? '').trim()
    if (!name) {
      issues.push({ level: 'error', message: `机房缺少 name：${JSON.stringify(dc).slice(0, 80)}` })
      continue
    }
    if (!azIds.has(dc.az)) {
      issues.push({ level: 'error', message: `机房 ${name} 引用了不存在的 AZ ${dc.az}` })
    }
    const key = `${dc.az}\u0000${name}`
    if (dcSeen.has(key)) {
      issues.push({ level: 'error', message: `机房 ${name} 在同一 AZ（${dc.az}）内重复登记` })
    }
    dcSeen.add(key)
  }

  for (const r of p.racks) {
    // 上架图逐 U 渲染（SVG 每 U 一组节点、Excel 每 U 一行），U 数无上限会让一个大数
    // 把页面卡死；占位判定还会从 U1 一路扫到柜顶。物理机柜最大 60U，越界一律阻断。
    if (!isValidRackUnits(r.units)) {
      issues.push({
        level: 'error',
        message: `机柜 ${r.name} 的总 U 数 ${String(r.units)} 非法（须为 1-${MAX_RACK_UNITS} 的整数）：上架图逐 U 渲染，超限会把页面卡死`,
      })
    }
    if (!azIds.has(r.az)) issues.push({ level: 'error', message: `机柜 ${r.name} 引用了不存在的 AZ ${r.az}` })
    const dcName = (r.datacenter ?? '').trim()
    const catalog = datacenters.filter((d) => d.az === r.az).map((d) => (d.name ?? '').trim())
    // 只在该 AZ 已有目录时核对：老项目只有机柜上的名字、没有目录，
    // 无条件核对会满屏告警，而告警一多就没人看了
    if (dcName && catalog.length > 0 && !catalog.includes(dcName)) {
      issues.push({
        level: 'warn',
        message: `机柜 ${r.name} 的机房「${dcName}」不在该 AZ 的机房目录里（目录：${catalog.join(' / ')}）`,
      })
    }
  }
  // 未指定机房的机柜点一次名：逐柜报会刷屏，不报又会让 LLD 的机房列整列 <待补充> 没人发现
  const racksWithoutDc = p.racks.filter((r) => !(r.datacenter ?? '').trim())
  if (racksWithoutDc.length > 0) {
    const names = racksWithoutDc.slice(0, 3).map((r) => r.name).join('、')
    issues.push({
      level: 'warn',
      message: `${racksWithoutDc.length} 个机柜未指定机房（${names}${racksWithoutDc.length > 3 ? ' 等' : ''}）：LLD 的机房列会全是 <待补充>`,
    })
  }

  // 房间号已改为机房级（`Datacenter.room`）：一个机房一个房间号，逐柜填会让同一串
  // `A-201` 在十几行里重复、改一处漏一处。老 YAML 的 `Rack.room` 仍被 `roomOf()` 兜底，
  // 但机房里填了值时以机房为准——两处不一致就是「同一房间两个说法」，必须点名。
  const dcByKey = new Map(datacenters.map((d) => [`${d.az}\u0000${(d.name ?? '').trim()}`, d]))
  const legacyRooms = p.racks.filter((r) => (r.room ?? '').trim() !== '')
  for (const r of legacyRooms) {
    const dc = dcByKey.get(`${r.az}\u0000${(r.datacenter ?? '').trim()}`)
    const dcRoom = (dc?.room ?? '').trim()
    if (dcRoom && dcRoom !== (r.room ?? '').trim()) {
      issues.push({
        level: 'warn',
        message: `机柜 ${r.name} 的逐柜房间号「${r.room}」与机房「${dc!.name}」的房间号「${dcRoom}」不一致：房间号以机房为准，逐柜值已不参与 LLD`,
      })
    }
  }
  if (legacyRooms.length > 0) {
    issues.push({
      level: 'warn',
      message: `${legacyRooms.length} 个机柜还带逐柜房间号（${legacyRooms.slice(0, 3).map((r) => r.name).join('、')}${legacyRooms.length > 3 ? ' 等' : ''}）：房间号已改为机房级，填到机房上即可整组共用`,
    })
  }

  // 网络结构直接决定 VLAN 集合，填错值必须拦；未填只提示——规划可能还没走到那一步，
  // 但派生配置意图时缺这一项就没有判据，只能报缺口（不按角色名猜，猜出来就是错的）
  if (p.structure !== undefined && !isNetworkStructure(p.structure)) {
    issues.push({
      level: 'error',
      message: `项目的网络结构非法：「${p.structure}」（可用：${NETWORK_STRUCTURES.join(' / ')}）`,
    })
  }
  if (p.structure === undefined && p.devices.some((d) => d.type === 'switch')) {
    issues.push({
      level: 'warn',
      message: '项目里有交换机但未填网络结构（structure）：派生配置意图时缺判据，VLAN 集合无法确定',
    })
  }

  for (const d of p.devices) {
    if (!d.id || !d.name) issues.push({ level: 'error', message: `设备缺少 id/name：${JSON.stringify(d).slice(0, 80)}` })
    if (!d.rack) {
      // 与「引用不存在的机柜」分开报：空值时旧文案是「引用了不存在的机柜 」，读起来像 id 写错，
      // 实际是压根没选机柜——上架图按 rack id 取不到它，整台设备不会出现在任何机柜里。
      issues.push({ level: 'error', message: `设备 ${d.name || d.id} 未指定机柜：上架图里不会有它，也排不出 U 位` })
    } else if (!rackIds.has(d.rack)) {
      issues.push({ level: 'error', message: `设备 ${d.name || d.id} 引用了不存在的机柜 ${d.rack}` })
    }
    const rack = rackById.get(d.rack)
    if (rack) {
      if (!Number.isInteger(d.u) || d.u < 1) issues.push({ level: 'error', message: `设备 ${d.name} 的 U 位非法：${d.u}` })
      if (!Number.isInteger(d.height) || d.height < 1) issues.push({ level: 'error', message: `设备 ${d.name} 的高度非法：${d.height}` })
      if (Number.isInteger(d.u) && Number.isInteger(d.height)) {
        const top = d.u + d.height - 1
        if (top > rack.units) {
          issues.push({ level: 'error', message: `设备 ${d.name}（U${d.u}~U${top}）超出机柜 ${rack.name}（共 ${rack.units}U）` })
        } else if (top > MAX_RACK_UNITS) {
          // 机柜 U 数本身写了大数时，上面的「超出机柜」不会触发（两者都大，看起来自洽），
          // 但物理上装不下、上架图也画不出来，必须单独点名。
          issues.push({
            level: 'error',
            message: `设备 ${d.name}（U${d.u}~U${top}）超过机柜物理上限 ${MAX_RACK_UNITS}U：机柜 ${rack.name} 的 U 数也是越界值，请一并修正`,
          })
        }
      }
    }

    // 角色：不在该类目预置清单里只提示，不阻断（LLD 各项目叫法确有差异，如 xgw vs network）
    const category = getCategoryByType(d.type)
    if (d.role && !findRoleOption(category, d.role)) {
      issues.push({
        level: 'warn',
        message: `设备 ${d.name} 的角色「${d.role}」不在${category.label}预置清单内（预置：${category.roles.map((r) => r.id).join(' / ')}）`,
      })
    }

    // 厂商 / 型号同理：只告警，不阻断。YAML 手写与历史项目都可能填目录外的值，
    // 但必须点名——否则「设备目录」会被当成"我填的型号一定见过"的背书带进交付文档。
    const unlistedNote = unlistedNoteOf(d)
    if (unlistedNote) {
      const detail = unlistedNote === '厂商未收录'
        ? `厂商「${d.vendor}」不在设备目录`
        : `型号「${d.model}」不在厂商「${d.vendor || '华为'}」的预置型号库`
      issues.push({
        level: 'warn',
        message: `设备 ${d.name} ${detail}（${unlistedNote}）：高度与端口不会被预填，LLD 备注列会标注`,
      })
    }

    // 平面与 ASW 用途：只在交换机上成立；值非法拦，填错设备类型只提示
    // （服务器同时属于多个平面，用 ips 表达；交换机服务某一个平面）
    if (d.plane !== undefined) {
      if (!isNetPlane(d.plane)) {
        issues.push({
          level: 'error',
          message: `设备 ${d.name} 的 plane 非法：「${d.plane}」（可用：${NET_PLANES.join(' / ')}）`,
        })
      } else if (d.type !== 'switch') {
        issues.push({
          level: 'warn',
          message: `设备 ${d.name} 不是交换机，plane 对它没有意义；服务器在哪些平面有地址请填 ips`,
        })
      }
    }
    if (d.aswKind !== undefined) {
      if (!isAswKind(d.aswKind)) {
        issues.push({
          level: 'error',
          message: `设备 ${d.name} 的 aswKind 非法：「${d.aswKind}」（可用：${ASW_KINDS.join(' / ')}）`,
        })
      } else if (d.role && d.role !== 'ASW') {
        issues.push({
          level: 'warn',
          message: `设备 ${d.name} 的角色是「${d.role}」，aswKind 只对接入交换机（ASW）有意义`,
        })
      }
    }

    // 服务器主机名：必须全小写，不合规直接判错（RJ 的硬规定，2026-11-23）
    if (d.type === 'server') {
      for (const message of serverHostnameIssues(d.name)) issues.push({ level: 'error', message })
    }

    // 交换机名与角色一致性：只在角色属配置域（CSW/PSW/…）且名字能被解析时比对，避免对历史命名误报
    if (d.type === 'switch' && isConfiguredSwitchRole(d.role)) {
      const parsed = parseHostname(d.name)
      if (parsed.parts && parsed.parts.role !== d.role) {
        issues.push({
          level: 'warn',
          message: `交换机 ${d.name} 的名字角色（${parsed.parts.role}）与设定角色（${d.role}）不一致`,
        })
      }
    }

    // 设备声明的 VLAN 清单（交换机要创建的 VLAN）必须落在 1-4094：负数或越界值
    // 会原样进配置生成的「vlan batch」与「trunk allow-pass」，出一行非法命令。
    // 录入侧（表单/YAML 解析）已硬拒，这里是最后一道校验防线——
    // 老 localStorage / 手写 YAML 的脏数据靠它拦。
    if (d.vlans !== undefined) {
      for (const v of d.vlans) {
        if (!isValidVlanId(v)) {
          issues.push({ level: 'error', message: `设备 ${d.name} 的 vlans 含非法值 ${String(v)}（须为 ${MIN_VLAN_ID}-${MAX_VLAN_ID} 的整数）` })
        }
      }
    }

    // 管理 IP 有两个来源时，值不一致是错，不挑一个当真
    if (d.mgmtIp && d.ips?.mgmt && d.mgmtIp !== d.ips.mgmt) {
      issues.push({
        level: 'error',
        message: `设备 ${d.name} 的管理 IP 有两个不同取值：mgmtIp=${d.mgmtIp}，ips.mgmt=${d.ips.mgmt}`,
      })
    }
    if (d.mgmtIp && parseIpv4(d.mgmtIp) === undefined) {
      issues.push({ level: 'error', message: `设备 ${d.name} 的管理 IP 格式非法：${d.mgmtIp}` })
    }
    for (const [plane, ip] of Object.entries(d.ips ?? {})) {
      if (!isNetPlane(plane)) {
        issues.push({
          level: 'error',
          message: `设备 ${d.name} 的 ips 含未知平面「${plane}」（可用：${NET_PLANES.join(' / ')}）；渲染器不会读它，等于白填`,
        })
        continue
      }
      if (ip && parseIpv4(ip) === undefined) {
        issues.push({ level: 'error', message: `设备 ${d.name} 在${plane}平面的 IP 格式非法：${ip}` })
      }
    }
    if (d.bmc?.ip && parseIpv4(d.bmc.ip) === undefined) {
      issues.push({ level: 'error', message: `设备 ${d.name} 的带外管理 IP 格式非法：${d.bmc.ip}` })
    }
    // 拓扑图拖拽坐标：手写 YAML 塞 NaN / Infinity 会让画布出现 translate(NaN,NaN) 整张异常图。
    // 这里点名报出来；layout.ts 的渲染兜底会把非法 pos 退回自动布局，但不写回数据。
    if (d.pos && (!Number.isFinite(d.pos.x) || !Number.isFinite(d.pos.y))) {
      issues.push({ level: 'error', message: `设备 ${d.name} 的拓扑坐标非法（x=${d.pos.x}, y=${d.pos.y}，须为有限数）` })
    }
  }

  // U 位冲突检测（同机柜）：同一 U 只能装一台，重叠即 error
  // 逐对枚举而不是「排序后只比相邻两台」——后者漏掉被夹在中间的重叠，
  // 且识别不出 A 与 C 这类非相邻冲突；重叠区间一并报出来，界面才能说「挪哪几 U」。
  const deviceById = new Map(p.devices.map((d) => [d.id, d]))
  for (const c of rackConflicts(p)) {
    const rack = rackById.get(c.rackId)
    const a = deviceById.get(c.a)
    const b = deviceById.get(c.b)
    if (!rack || !a || !b) continue // 引用问题已在上面按设备报过，不重复刷屏
    const us = c.from === c.to ? `U${c.from}` : `U${c.from}~U${c.to}`
    issues.push({
      level: 'error',
      message: `机柜 ${rack.name} 的 ${us} 同时分配给了 ${a.name} 与 ${b.name}：同一 U 装不下两台设备`,
    })
  }

  // 上联归属：指向不存在的设备 / 非交换机 → error；交换机填归属、同柜重复归属 → warn
  for (const issue of uplinkIssues(p)) issues.push(issue)

  for (const lk of p.links) {
    for (const [side, ep] of [['本端', lk.a], ['对端', lk.b]] as const) {
      if (!ep?.device || !ep?.port) issues.push({ level: 'error', message: `链路 ${lk.id} 的${side}缺少 device/port` })
      else if (!devIds.has(ep.device)) issues.push({ level: 'error', message: `链路 ${lk.id} 的${side}引用了不存在的设备 ${ep.device}` })
    }
    // 长度只认正数：0 或负数会让接线表出现「0 m」这种看不出是漏填还是写错的格子。
    // 上限挡住把毫米当米填（「3000」当成 3 米写成 3000 米，整条链路预算翻千倍）。
    if (lk.lengthM !== undefined) {
      if (typeof lk.lengthM !== 'number' || !Number.isFinite(lk.lengthM) || lk.lengthM <= 0 || lk.lengthM > MAX_CABLE_LENGTH_M) {
        issues.push({ level: 'error', message: `链路 ${lk.id} 的长度必须是大于 0 且不超过 ${MAX_CABLE_LENGTH_M} 的数（单位：米），收到：${lk.lengthM}` })
      }
    }
    // access VLAN 只喂配置生成，此前没校验过范围：一个 99999 会静默写进 pvid 命令。
    if (lk.vlan !== undefined && !isValidVlanId(lk.vlan)) {
      issues.push({ level: 'error', message: `链路 ${lk.id} 的 access VLAN 越界：${String(lk.vlan)}（须为 ${MIN_VLAN_ID}-${MAX_VLAN_ID} 的整数）` })
    }
    // 链路语义（REQ-109）：role 写错名字会静默退回「按对端类型二分」，等于白填还让人以为配上了
    if (lk.role !== undefined && !LINK_ROLES.includes(lk.role)) {
      issues.push({
        level: 'error',
        message: `链路 ${lk.id} 的 role 非法：「${String(lk.role)}」（可用：${LINK_ROLES.join(' / ')}）`,
      })
    }
    // 三层互联地址（REQ-109）：两端各写。缺任一端不阻断（派生会进 gaps 点名），
    // 但填了就要合法——非法 IP/前缀会让生成的配置刷进设备直接报错。
    for (const [side, ip, prefix] of [['a 端', lk.aIp, lk.aPrefix], ['b 端', lk.bIp, lk.bPrefix]] as const) {
      if (ip !== undefined && parseIpv4(ip) === undefined) {
        issues.push({ level: 'error', message: `链路 ${lk.id} 的${side}互联地址格式非法：${ip}` })
      }
      if (prefix !== undefined && (!Number.isInteger(prefix) || prefix < 0 || prefix > 32)) {
        issues.push({ level: 'error', message: `链路 ${lk.id} 的${side}互联掩码前缀非法：${prefix}（须为 0-32 的整数）` })
      }
    }
    // 标了三层语义（l3-interconnect / fw-transit）却两端地址全空：提醒一句，
    // 这种链路派生时只能进 gaps 点名，提前 warn 让人先补，不等到派生报告才发现
    if (
      (lk.role === 'l3-interconnect' || lk.role === 'fw-transit') &&
      lk.aIp === undefined && lk.bIp === undefined
    ) {
      issues.push({
        level: 'warn',
        message: `链路 ${lk.id} 标了 ${lk.role} 但两端互联地址都未填，派生时该三层口会进缺口清单（地址不自动分配）`,
      })
    }
    // 介质与线缆：接线表要按线缆类型统计辅材，认不出的介质只能报缺。
    // 这里提前警告，比等生成完 LLD 再从缺口清单里反查快得多。
    if (!lk.media) {
      issues.push({ level: 'warn', message: `链路 ${lk.id} 未填介质，接线表无法确定线缆类型` })
    } else if (!cableOfMedia(lk.media)) {
      issues.push({
        level: 'warn',
        message: `链路 ${lk.id} 的介质「${lk.media}」不在线缆目录内，接线表会报 <待补充>（目录见 core/src/cables.ts）`,
      })
    } else {
      const rc = resolveLinkCable(p, lk.a, lk.b, lk.media, lk.lengthM)
      if (rc.problem) issues.push({ level: 'warn', message: `链路 ${lk.id}：${rc.problem}` })
    }
    // 两端端口速率必须一致：10G SFP+ 与 100G QSFP28 之间没有这种线。
    // 定 warn 不定 error：4×25G 拆分时一端 100G 口对四条 25G 口是合法的，
    // 只是本模型把一条链路记成一端两口，硬拦会挡掉合规规划。
    const da = p.devices.find((d) => d.id === lk.a.device || d.name === lk.a.device)
    const db = p.devices.find((d) => d.id === lk.b.device || d.name === lk.b.device)
    const sa = speedOfPort(da?.vendor, da?.model, lk.a.port)
    const sb = speedOfPort(db?.vendor, db?.model, lk.b.port)
    if (sa && sb && sa !== sb) {
      issues.push({
        level: 'warn',
        message: `链路 ${lk.id} 两端端口速率不一致（${lk.a.port} = ${sa}，${lk.b.port} = ${sb}）：请确认是否为拆分链路，或改用同速端口`,
      })
    }
  }

  // 网段规划：terminatedBy 指向设备**名**而非 id——交付时按主机名在交换机上找接口，
  // 用 id 会让导出的表名对不上设备（交换机名大小写还有含义，不做容错）。
  const deviceNames = new Set(p.devices.map((d) => d.name))
  for (const [i, seg] of (p.networks ?? []).entries()) {
    const label = seg?.id || `第 ${i + 1} 条网段`
    if (!seg?.id) issues.push({ level: 'error', message: `网段 ${label} 缺少 id` })
    if (!isNetPlane(seg?.plane)) {
      issues.push({ level: 'error', message: `网段 ${label} 的 plane 非法：${seg?.plane}（可用：${NET_PLANES.join(' / ')}）` })
    }
    if (!seg?.cidr || !parseIpCidr(seg.cidr)) {
      issues.push({ level: 'error', message: `网段 ${label} 的 cidr 非法或缺失：${seg?.cidr}（须写成 a.b.c.d/n）` })
    }
    if (seg?.vlan !== undefined && (!Number.isInteger(seg.vlan) || seg.vlan < MIN_VLAN_ID || seg.vlan > MAX_VLAN_ID)) {
      issues.push({ level: 'error', message: `网段 ${label} 的 VLAN 越界：${seg.vlan}` })
    }
    if (seg?.gateway !== undefined) {
      if (!parseIpv4(seg.gateway)) {
        issues.push({ level: 'error', message: `网段 ${label} 的网关 IP 格式非法：${seg.gateway}` })
      } else if (seg.cidr && inCidr(seg.gateway, seg.cidr) === false) {
        issues.push({ level: 'error', message: `网段 ${label} 的网关 ${seg.gateway} 不在 ${seg.cidr} 内` })
      }
    }
    if (seg?.terminatedBy !== undefined && !deviceNames.has(seg.terminatedBy)) {
      issues.push({
        level: 'error',
        message: `网段 ${label} 的终结设备「${seg.terminatedBy}」不存在（按主机名匹配，大小写敏感）`,
      })
    }
  }
  return issues
}
