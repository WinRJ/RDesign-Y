import type { Device, Link, Project } from '../model'
import { isValidVlanId } from '../limits'

// 华为 VRP 配置生成
// 推断规则（显式、简单、可预期；设计文档 §7.4）：
//  1. 对端是交换机/路由器/防火墙 → trunk，放行本机声明 vlans；未声明则输出待补充
//  2. 对端是服务器/存储/其他 → access，VLAN 取链路 vlan 字段；未标则输出待补充
//  3. 同一端口多条链路 → 聚合到同一 interface 块
//  4. 端口按自然序排序（GE1/0/2 在 GE1/0/10 前）
// 待补充项：管理网掩码、Eth-Trunk、路由、安全策略——一律注释标注，不编造
export interface GenContext {
  project: Project
  device: Device
  links: { link: Link; self: 'a' | 'b' }[]
  peerOf: (l: Link, self: 'a' | 'b') => { device?: Device; port: string }
}

export function generateHuaweiConfig({ project, device, links, peerOf }: GenContext): string {
  const out: string[] = []
  const name = device.name
  out.push(`# ================================================================`)
  out.push(`# 项目：${project.name}`)
  out.push(`# 设备：${name}（${device.model}）`)
  out.push(`# 生成：RDesign ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`)
  out.push(`# 说明：由规划模型自动生成，刷入前请人工核对 VLAN 与端口规划`)
  out.push(`# ================================================================`)
  out.push(``)
  out.push(`system-view`)
  out.push(`sysname ${name}`)
  out.push(``)

  // VLAN：设备声明 + 链路上出现的 VLAN 取并集。
  // 过滤非法值（负数 / 越界）：脏数据（老 localStorage / 手写 YAML）若未被录入侧拦住，
  // 这里仍不能把它写成「vlan batch -1」——非法命令刷进设备直接报错，
  // 生成侧必须自带兜底，不能只依赖校验层。
  const vlanSet = new Set<number>()
  for (const v of device.vlans ?? []) if (isValidVlanId(v)) vlanSet.add(v)
  for (const { link } of links) if (link.vlan !== undefined && isValidVlanId(link.vlan)) vlanSet.add(link.vlan)
  const vlans = [...vlanSet].sort((a, b) => a - b)
  if (vlans.length > 0) {
    out.push(`# ---- VLAN ----`)
    out.push(`vlan batch ${vlans.join(' ')}`)
    out.push(``)
  }

  if (device.mgmtIp) {
    out.push(`# ---- 管理地址（网段/网关待补充，按实际管理网规划调整）----`)
    out.push(`# interface MEth0/0/0`)
    out.push(`#  ip address ${device.mgmtIp} <待补充>   # 掩码待补充`)
    out.push(``)
  }

  // 端口分组（一个端口可能出现在多条链路）
  type PortEntry = { link: Link; peer?: Device; peerPort: string; port: string }
  const byPort = new Map<string, PortEntry[]>()
  for (const { link, self } of links) {
    const port = self === 'a' ? link.a.port : link.b.port
    const peer = peerOf(link, self)
    const entry: PortEntry = { link, peer: peer.device, peerPort: peer.port, port }
    if (!byPort.has(port)) byPort.set(port, [])
    byPort.get(port)!.push(entry)
  }
  const ports = [...byPort.keys()].sort(portNaturalSort)
  if (ports.length > 0) out.push(`# ---- 端口 ----`)
  for (const port of ports) {
    const entries = byPort.get(port)!
    const isUplink = entries.some((e) => e.peer && ['switch', 'router', 'firewall'].includes(e.peer.type))
    out.push(`interface ${port}`)
    for (const e of entries) {
      const peerName = e.peer ? e.peer.name : '未知设备'
      out.push(` description To-${peerName}:${e.peerPort}${e.link.desc ? `-${e.link.desc}` : ''}`)
    }
    if (isUplink) {
      out.push(` port link-type trunk`)
      if (vlans.length > 0) out.push(` port trunk allow-pass vlan ${vlans.join(' ')}`)
      else out.push(` # port trunk allow-pass vlan <待补充>`)
    } else {
      out.push(` port link-type access`)
      // 非法 access VLAN（负数 / 越界）按未标注处理，不输出「port default vlan -1」
      const accessVlan = entries.find((e) => isValidVlanId(e.link.vlan))?.link.vlan
      if (accessVlan !== undefined) out.push(` port default vlan ${accessVlan}`)
      else out.push(` # port default vlan <待补充：链路未标注 VLAN>`)
    }
    out.push(` quit`)
    out.push(``)
  }

  out.push(`# ---- 收尾 ----`)
  out.push(`# 链路聚合（Eth-Trunk）、路由、安全策略未纳入模型，按需手工补充`)
  out.push(`return`)
  out.push(`# save   # 核对无误后保存配置`)
  return out.join('\n')
}

// 端口名自然排序（GE1/0/2 < GE1/0/10）
function portNaturalSort(a: string, b: string): number {
  const na = a.split(/(\d+)/).filter(Boolean)
  const nb = b.split(/(\d+)/).filter(Boolean)
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const xa = na[i] ?? ''
    const xb = nb[i] ?? ''
    const da = /^\d+$/.test(xa) ? parseInt(xa, 10) : NaN
    const db = /^\d+$/.test(xb) ? parseInt(xb, 10) : NaN
    if (!isNaN(da) && !isNaN(db)) {
      if (da !== db) return da - db
    } else {
      const c = xa.localeCompare(xb)
      if (c !== 0) return c
    }
  }
  return 0
}
