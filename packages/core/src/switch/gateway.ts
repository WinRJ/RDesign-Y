import { parseIpCidr } from '../ip'
import type { SwitchIntent, VlanDef } from './types'

export interface PlannedGateway extends VlanDef {
  prefix?: number
  vrrpVrid: number
  anycastMac: string
}

/** 只有明确承担网关的 VLAN 才生成三层接口，cidr 单独存在时仅用于 BGP 宣告。 */
export function planGateways(intent: SwitchIntent): PlannedGateway[] {
  return (intent.vlans ?? [])
    .filter((vlan) => vlan.gatewayEnabled === true || (vlan.gatewayEnabled !== false && Boolean(vlan.ip || vlan.vrrpVirtualIp)))
    .map((vlan) => ({
      ...vlan,
      prefix: vlan.cidr ? parseIpCidr(vlan.cidr)?.prefix : undefined,
      vrrpVrid: vlan.vrrpVrid ?? ((vlan.id - 1) % 255) + 1,
      anycastMac: vlan.anycastMac ?? `0000.0000.${String(vlan.id).padStart(4, '0')}`,
    }))
}
