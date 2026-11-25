// 网络平面：跨「规划模型」与「交换机配置域」共享的词汇
//
// 为什么单独一个文件：这两个域目前互不依赖（`Project` 里没有配置意图，`SwitchIntent`
// 里没有机柜设备清单），这是有意的解耦。但「设备在哪个平面有地址」既是规划数据
// （`Device.ips`、`Project.networks`），也是配置生成的输入（VLAN 归属、终结设备）。
// 把枚举放在任一侧都会造成反向依赖——model 依赖 switch 会让纯数据模型被迫带上
// 配置域的全部类型，反之亦然。放中立文件后两侧各自 import，依赖图仍是单向的。

/**
 * 网络平面。三网融合下管理/业务内网/存储共用一个物理平面（记为 mgmt），
 * 分离结构下各自独立，因此平面是独立于角色的第二个维度。
 */
export type NetPlane = 'mgmt' | 'biz-inner' | 'storage' | 'biz-outer' | 'oob'

export const NET_PLANE_LABEL: Record<NetPlane, string> = {
  mgmt: '管理网（融合结构含业务内网与存储）',
  'biz-inner': '业务内网',
  storage: '存储网',
  'biz-outer': '业务外网',
  oob: '带外管理网',
}

export const NET_PLANES: NetPlane[] = ['mgmt', 'biz-inner', 'storage', 'biz-outer', 'oob']

export function isNetPlane(v: unknown): v is NetPlane {
  return typeof v === 'string' && (NET_PLANES as string[]).includes(v)
}
