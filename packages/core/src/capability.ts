import { getProfile } from './vendors'
import { getSwitchGenerator } from './switch'

// 厂商能力分级：把「这台设备的厂商支持到哪一层」收敛成一个判断，
// 供壳（Web / CLI）决定展示什么，避免各处自行猜默认厂商。
//
// - link ：有链路/端口配置模板（`vendors/`），可生成整台设备的接口配置
// - switch-only：只有设备级默认标准配置（`switch/`），需意图文件，界面尚未接入
// - none ：没有配置模板，仅用于规划与出图
export type VendorCapability = 'link' | 'switch-only' | 'none'

export function vendorCapability(vendor?: string): VendorCapability {
  if (getProfile(vendor)) return 'link'
  if (getSwitchGenerator(vendor)) return 'switch-only'
  return 'none'
}
