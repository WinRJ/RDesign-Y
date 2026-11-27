// 骨架段的可选缺项 —— 「保留这一段时才需要填」的参数
//
// 与 `collectMissing` 分开的理由：骨架形态下 11 段都会输出，但单机接入交换机根本不需要
// M-LAG、没有网关的 VLAN 也不需要 Vlanif。把这些参数混进「刷入前必须补齐」的必备清单，
// 清单会从七八项涨到二十几项，真正缺的管理地址反而被淹掉。
//
// 判据只看“本机是否已经给了这段的数据”，不看角色名：给了心跳参数就是启用 M-LAG，
// 给了 bundles 就有端口段，与 `composePlanes` 无关（那里现在默认全输出）。

import { planGateways } from './gateway'
import { planBundles, planL3Links, planUnusedPorts } from './plan'
import { mlagEnabled } from './presets'
import { placeholderOf } from './placeholder'
import { routingEnabled, type MissingItem, type SwitchIntent } from './types'

export function collectSkeletonGaps(intent: SwitchIntent): MissingItem[] {
  const out: MissingItem[] = []

  // ---------- M-LAG：未启用时，骨架里的域号 / 心跳 / peer-link 成员口 ----------
  if (!mlagEnabled(intent)) {
    const m = intent.mlag ?? {}
    if (m.domainId === undefined) out.push({ field: 'mlag.domainId', hint: 'M-LAG 域号（保留本段才需要）' })
    if (m.priority === undefined) out.push({ field: 'mlag.priority', hint: 'M-LAG 节点优先级（两台必须不同）' })
    if (!m.peerKeepAliveIp) out.push({ field: 'mlag.peerKeepAliveIp', hint: 'M-LAG 对端心跳地址' })
    if (!m.peerLinkPorts?.length) out.push({ field: 'mlag.peerLinkPorts', hint: 'peer-link 物理成员口' })
    if ((intent.vendor === 'huawei' || intent.vendor === 'zte') && !intent.l2?.bridgeAddress) {
      out.push({ field: 'l2.bridgeAddress', hint: 'V-STP 桥 MAC（保留 M-LAG 段才需要）' })
    }
    if ((intent.vendor === 'h3c' || intent.vendor === 'zte') && !m.keepAliveInterface) {
      out.push({ field: 'mlag.keepAliveInterface', hint: '独立心跳口（该厂商模板要求独立接口）' })
    }
    if ((intent.vendor === 'h3c' || intent.vendor === 'zte') && !m.systemMac) {
      out.push({ field: 'mlag.systemMac', hint: 'M-LAG 系统 MAC（成对一致且全网唯一）' })
    }
    if ((intent.vendor === 'h3c' || intent.vendor === 'maipu') && m.systemNumber === undefined) {
      out.push({ field: 'mlag.systemNumber', hint: 'M-LAG 节点编号（两台必须不同，通常 1/2）' })
    }
  }

  // ---------- 路由：未规划时，骨架里的 OSPF 互联与 BGP 邻居 ----------
  if (!routingEnabled(intent)) {
    out.push({ field: 'loopback.ip', hint: 'LoopBack0 路由 ID 地址（保留路由段才需要）' })
    out.push({ field: 'routing.ospf.enabled', hint: '是否跑 OSPF（false 表示本机不需要动态路由）' })
    out.push({ field: 'routing.ospf.interlinkVlan', hint: 'OSPF 互联 VLAN（项目级参数）' })
    out.push({ field: 'routing.ospf.interlinkIp', hint: 'OSPF 互联本端地址' })
    out.push({ field: 'routing.ospf.interlinkPrefix', hint: 'OSPF 互联掩码前缀（参考 31）' })
    out.push({ field: 'routing.ospf.networks', hint: 'OSPF 需宣告的网段（network <地址> <通配符>）' })
    out.push({ field: 'routing.bgp.enabled', hint: '是否跑 BGP' })
    out.push({ field: 'routing.bgp.as', hint: '本机 BGP AS 号（项目级参数）' })
    out.push({ field: 'routing.bgp.peers', hint: 'BGP 邻居地址与对端 AS' })
  }

  // ---------- VLAN-IF：没有需要终结网关的 VLAN 时，骨架里的那一条 ----------
  if (planGateways(intent).length === 0) {
    out.push({ field: 'vlans[].gatewayEnabled', hint: '哪个 VLAN 在本机终结网关（保留 VLAN-IF 段才需要）' })
    out.push({ field: 'vlans[].id', hint: '业务网关所在的 VLAN ID' })
    out.push({ field: 'vlans[].name', hint: '业务网关的 VLAN 名称（写进 description）' })
    if (intent.vendor === 'zte') out.push({ field: 'vlans[].anycastMac', hint: '中兴 VLAN-IF anycast MAC' })
    out.push({ field: 'vlans[].ip', hint: 'VLAN-IF 本机地址' })
    out.push({ field: 'vlans[].cidr', hint: 'VLAN-IF 网段与掩码' })
  }

  // ---------- 端口：没有聚合口 / 三层互联口时，骨架里的那两条 ----------
  if (planBundles(intent).length === 0) {
    out.push({ field: 'ports.bundles[].trunkId', hint: '聚合口编号（保留端口段才需要）' })
    out.push({ field: 'ports.bundles[].memberPorts', hint: '聚合口物理成员口' })
    out.push({ field: 'ports.bundles[].allowVlans', hint: 'trunk 允许通过的 VLAN 列表' })
    out.push({ field: 'ports.bundles[].description', hint: '聚合口描述（写进 description）' })
  }
  if (planL3Links(intent).length === 0) {
    out.push({ field: 'ports.l3Links[].interface', hint: '三层互联物理口' })
    out.push({ field: 'ports.l3Links[].ip', hint: '三层互联本端地址' })
    out.push({ field: 'ports.l3Links[].prefix', hint: '三层互联掩码' })
    out.push({ field: 'ports.l3Links[].peerHostname', hint: '对端设备名（写进 description）' })
  }

  // ---------- 未使用端口：面板未收录 / 未给清单时 ----------
  if (planUnusedPorts(intent).length === 0) {
    out.push({ field: 'ports.unusedPorts', hint: '未使用端口清单（面板未收录时需显式给出）' })
  }

  // 骨架段的可选缺项同样带占位符名，清单里才能直接搜到正文那一处
  for (const item of out) {
    const p = placeholderOf(item.field)
    if (p) item.placeholder = p
  }
  return out
}
