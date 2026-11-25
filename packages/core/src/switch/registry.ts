import { generateH3cDefaults } from './generators/h3c'
import { generateHuaweiDefaults } from './generators/huawei'
import { generateMaipuDefaults } from './generators/maipu'
import { generateRuijieDefaults } from './generators/ruijie'
import { generateZteDefaults } from './generators/zte'
import { validatePortPlan } from './plan'
import { SUPPORTED_VENDORS, VENDOR_LABEL, type SwitchIntent, type VendorId } from './types'

export interface SwitchGeneratorProfile {
  id: VendorId
  label: string
  generate(intent: SwitchIntent): string
}

const profiles: Record<VendorId, SwitchGeneratorProfile> = {
  huawei: { id: 'huawei', label: VENDOR_LABEL.huawei, generate: generateHuaweiDefaults },
  h3c: { id: 'h3c', label: VENDOR_LABEL.h3c, generate: generateH3cDefaults },
  maipu: { id: 'maipu', label: VENDOR_LABEL.maipu, generate: generateMaipuDefaults },
  ruijie: { id: 'ruijie', label: VENDOR_LABEL.ruijie, generate: generateRuijieDefaults },
  zte: { id: 'zte', label: VENDOR_LABEL.zte, generate: generateZteDefaults },
}

export function getSwitchGenerator(vendor: string | undefined): SwitchGeneratorProfile | undefined {
  if (!vendor) return undefined
  return profiles[vendor.trim().toLowerCase() as VendorId]
}

export function registeredSwitchVendors(): VendorId[] {
  return SUPPORTED_VENDORS.filter((vendor) => profiles[vendor] !== undefined)
}

export function generateSwitchDefaults(intent: SwitchIntent): string {
  const profile = profiles[intent.vendor]
  if (!profile) throw new Error(`未注册的交换机厂商：${intent.vendor}（已支持：${registeredSwitchVendors().join(', ')}）`)
  const portProblems = validatePortPlan(intent)
  if (portProblems.length > 0) throw new Error(`端口规划冲突：${portProblems.join('；')}`)
  return profile.generate(intent)
}
