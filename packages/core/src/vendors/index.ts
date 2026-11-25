import type { Device, Project } from '../model'
import { effectiveLinks } from '../uplink'
import { generateHuaweiConfig, type GenContext } from './huawei'

// Vendor Profile 注册表（链路/端口级配置模板）
//
// 与 switch/ 下的「设备级默认标准配置」是两回事：
//  · 这里（vendors/）只生成「接口块」——按链路推 access/trunk、端口聚合，目前仅华为 VRP；
//  · switch/ 生成整机默认配置（管理/AAA/SSH/SNMP/VLAN/二层防护/M-LAG/端口/路由），五厂商。
// 新增厂商 = 新文件 + 这里注册一行（设计文档 §8.2）。
export interface VendorProfile {
  id: string
  label: string
  generate(ctx: GenContext): string
}

const profiles: Record<string, VendorProfile> = {
  huawei: { id: 'huawei', label: '华为 (VRP)', generate: generateHuaweiConfig },
}

export function getProfile(vendor?: string): VendorProfile | undefined {
  return profiles[(vendor ?? 'huawei').toLowerCase()]
}

export function registeredVendors(): string[] {
  return Object.keys(profiles)
}

/**
 * 为整台设备构造生成上下文。
 *
 * `links` 只含「和本机有关」的链路，`self` 指出本机在这条链路里是 a 端还是 b 端——
 * 生成器据此知道哪个端口是本机的、对端是谁。把所有链路都传进去会让生成器
 * 自己去筛，筛错了就是给别的设备配了端口。
 */
export function buildContext(project: Project, device: Device): GenContext {
  const byId = new Map(project.devices.map((d) => [d.id, d]))
  // 走有效链路：上联归属派生的线也要进配置，否则「归属了但没手工建线」的端口不会生成
  const links = effectiveLinks(project)
    .filter((l) => l.a.device === device.id || l.b.device === device.id)
    .map((link) => ({ link, self: (link.a.device === device.id ? 'a' : 'b') as 'a' | 'b' }))
  return {
    project,
    device,
    links,
    peerOf: (l, self) => {
      const peerEp = self === 'a' ? l.b : l.a
      return { device: byId.get(peerEp.device), port: peerEp.port }
    },
  }
}

export type { GenContext }
