import { parseIpCidr } from '../ip'
import { isValidMtu } from '../limits'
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
      // 生成兜底：mtu 只在合法范围才随网关带出去。越界 / 0 / 负数填进配置会刷「mtu N」非法命令，
      // 这里静默去掉、由录入 / 意图校验点名回去修（与 VLAN 越界同一思路，配置不能出现非法命令）。
      mtu: isValidMtu(vlan.mtu) ? vlan.mtu : undefined,
      prefix: vlan.cidr ? parseIpCidr(vlan.cidr)?.prefix : undefined,
      vrrpVrid: vlan.vrrpVrid ?? ((vlan.id - 1) % 255) + 1,
      anycastMac: vlan.anycastMac ?? `0000.0000.${String(vlan.id).padStart(4, '0')}`,
    }))
}
