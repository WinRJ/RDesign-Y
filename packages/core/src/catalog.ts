import type { Device, DeviceType } from './model'
import { ROLE_LABEL, SWITCH_ROLES, type SwitchRole } from './switch/types'

// 设备目录：类目 → 角色 → 厂商 → 型号，供表单下拉选择
//
// 数据原则（与「数据诚实」红线一致）：
//  1. 只收录真实存在的型号；用户仍可手填未收录型号（`Device.model` 是自由字符串）。
//  2. 型号来源只有两类，逐段注明：
//     · LLD  —— RJ 的三份真实交付 LLD（LLD-C / LLD-A / LLD-B）
//     · 厂商官方规格 —— 华为 CloudEngine 硬件清单、H3C 产品目录与 S9850 资料、迈普 S5830 数据表、中兴 5960X 规格页
//  3. 高度（U）只在有把握时填写。机框类未确认高度就留空，宁可让用户手填，也不给一个会算错上架位的默认值。

export interface DeviceModelOption {
  model: string
  height?: number // 推荐高度（U），未标注则默认为 1
}

export interface DeviceVendorOption {
  vendor: string
  /**
   * 同一厂商的其它写法（子品牌 / 旧名 / 英文缩写）。台账里出现这些写法时，
   * 必须仍定位到本条目，否则下拉会回填成第一个厂商，配置模板也会按错厂商出命令。
   *
   * 只收**语义等价**的别名。中科可控与中科曙光是两个登记主体、紫光恒越与新华三
   * 是两个主体，都不是别名——合并会让国产化率口径和采购归属一起错。
   */
  aliases?: string[]
  /**
   * 配置模板厂商 id（小写），与 `vendors/`（链路/端口配置）和 `switch/`（默认标准配置）
   * 的注册表键对应。写入 `device.vendor` 的是这个 id，不是中文名。
   * 未定义表示该项目前没有配置模板，仅用于规划与表单下拉。
   */
  vendorId?: string
  models: DeviceModelOption[]
}

export interface DeviceRoleOption {
  /** 角色标识。交换机沿用厂商缩写（CSW/PSW/ISW/ASW…），其余类目用可读英文 token */
  id: string
  label: string
  /** 用途说明，取自 LLD 的「设备名称 / 功能组件」列 */
  desc?: string
  /**
   * 仅交换机类目：该角色在 `switch/` 域是否已有 VLAN 归属与默认标准配置规则。
   * false 表示是规划里出现的角色，但配置归属规则尚未覆盖（生成前需按项目补充）。
   */
  switchConfigured?: boolean
}

export interface DeviceCategoryOption {
  id: 'server' | 'switch' | 'security' | 'other'
  label: string
  type: DeviceType
  /** 该类目可选的角色；空数组表示该类目不使用角色 */
  roles: DeviceRoleOption[]
  vendors: DeviceVendorOption[]
}

// ———————————————— 角色 ————————————————

/**
 * 交换机角色分两段：
 *  · 前 8 个是 Y云 最佳实践的设备缩写，`switch/` 域已按其实现 VLAN 归属与默认配置；
 *  · 后 9 个来自 LLD-C 的「功能组件命名(角色)」表，属规划层叫法，
 *    最佳实践里没有对应归属规则，因此标 switchConfigured: false。
 */
const SWITCH_ROLES_FROM_PRACTICE: DeviceRoleOption[] = SWITCH_ROLES.map((role) => ({
  id: role,
  label: ROLE_LABEL[role],
  switchConfigured: true,
}))

const SWITCH_ROLES_FROM_LLD: DeviceRoleOption[] = [
  { id: 'MASW', label: '管理接入交换机', desc: '管理平面接入，LLD-C 功能组件', switchConfigured: false },
  { id: 'VASW', label: '业务内网接入交换机', desc: '业务内网（VPC/租户）接入', switchConfigured: false },
  { id: 'StorSASW', label: '存储前端接入交换机', desc: '存储业务侧接入（LLD 中亦称存储接入）', switchConfigured: false },
  { id: 'StorCASW', label: '存储后端接入交换机', desc: '存储集群侧接入', switchConfigured: false },
  { id: 'BMASW', label: '裸金属接入交换机', desc: '裸金属服务器接入', switchConfigured: false },
  { id: 'PlatformSecASW', label: '平台侧安全接入交换机', desc: '平台安全设备接入', switchConfigured: false },
  { id: 'TenantSecASW', label: '租户侧安全接入交换机', desc: '租户安全设备接入', switchConfigured: false },
  { id: 'AI-SW', label: '参数面交换机', desc: '智算参数面（RoCE/无损），LLD-C 与 LLD-B 均有', switchConfigured: false },
  { id: 'BR', label: '出口路由器', desc: '互联网/政务外网出口，LLD-C 归在交换机类目下', switchConfigured: false },
]

/**
 * 服务器角色：master/nfv/network/compute/aicompute/bm/bmgateway/ebs/efs/oss 取自 LLD-C
 * 与 Y云 部署规划；xgw 取自 LLD-A（XGW 网关节点）。角色名同时是主机名前缀，
 * 例如 LLD-A 的 `master1-a01-01u-101-xx`、LLD-C 命名规则里的 `ASW1_1-A01-40U-roomA-001-...`。
 */
const SERVER_ROLES: DeviceRoleOption[] = [
  { id: 'master', label: '控制节点', desc: '云平台管理面（master）' },
  { id: 'network', label: '网络节点', desc: 'Neutron/网关类网络服务' },
  { id: 'nfv', label: 'NFV 节点', desc: '虚拟化网元' },
  { id: 'xgw', label: 'XGW 网关节点', desc: '统一网关，LLD-A 叫法' },
  { id: 'compute', label: '计算节点', desc: '通用算力' },
  { id: 'aicompute', label: '智算节点', desc: 'GPU/NPU 算力' },
  { id: 'bm', label: '裸金属服务器', desc: '集中式裸金属' },
  { id: 'bmgateway', label: '裸金属网关节点', desc: '裸金属管理/网关' },
  { id: 'ebs', label: '块存储节点', desc: '分布式块存储' },
  { id: 'efs', label: '文件存储节点', desc: '分布式文件存储' },
  { id: 'oss', label: '对象存储节点', desc: '对象存储' },
]

/** 安全设备角色：全部来自 LLD-C 的功能组件表（英文缩写即 LLD 里的角色名前缀） */
const SECURITY_ROLES: DeviceRoleOption[] = [
  { id: 'egress-fw', label: '业务边界防火墙', desc: 'LLD 角色 YWBJ-FW' },
  { id: 'dx-fw', label: '数据交换区防火墙', desc: 'LLD 角色 SJJH-FW' },
  { id: 'mgmt-fw', label: '管理边界防火墙', desc: 'LLD 角色 GL-FW' },
  { id: 'ops-fw', label: '租户运维管理区防火墙', desc: 'LLD 角色 ZHYWGL-FW' },
  { id: 'waf', label: 'Web 应用防火墙', desc: 'LLD 角色 YWBJ-WAF' },
  { id: 'ips', label: '入侵防御/检测', desc: 'IPS/IDS' },
  { id: 'bastion', label: '堡垒机', desc: 'LLD 角色 Tenant-BH / Platform-BH' },
  { id: 'sslvpn', label: 'SSL VPN 网关', desc: 'LLD 角色 Tenant-SSLVPN / Platform-SSLVPN' },
  { id: 'log-audit', label: '日志审计', desc: 'LLD 角色 LAS' },
  { id: 'vuln-scan', label: '漏洞扫描', desc: 'LLD 漏扫' },
  { id: 'hsm', label: '密码机', desc: 'LLD 角色 QuickHSM' },
  { id: 'ca', label: '数字证书认证系统', desc: 'LLD 角色 CA' },
  { id: 'api-audit', label: 'API 与应用安全审计', desc: 'LLD 角色 DAS-ABL-AAS' },
  { id: 'data-sec', label: '数据安全管理平台', desc: 'LLD 角色 DSCP / DSSA' },
]

/** 其他设备角色：出口路由器归交换机类目（LLD-C 如此归类），这里只放非网络类 */
const OTHER_ROLES: DeviceRoleOption[] = [
  { id: 'lb', label: '负载均衡', desc: 'F5 等应用交付设备' },
  { id: 'storage-block', label: '块存储（集中式）', desc: 'SAN/集中式存储阵列' },
  { id: 'storage-file', label: '文件存储', desc: 'NAS/分布式文件' },
  { id: 'storage-object', label: '对象存储', desc: '对象存储集群/网关' },
  { id: 'oob-kvm', label: '带外管理终端', desc: 'KVM/串口管理设备' },
]

// ———————————————— 型号 ————————————————

export const DEVICE_CATEGORIES: DeviceCategoryOption[] = [
  {
    id: 'server',
    label: '服务器',
    type: 'server',
    roles: SERVER_ROLES,
    vendors: [
      {
        vendor: '华为',
        vendorId: 'huawei',
        models: [
          { model: '2288H V6', height: 2 },
          { model: '2288H V5', height: 2 },
          { model: '2488H V6', height: 2 },
          { model: '1288H V6', height: 1 },
          { model: 'TaiShan 200', height: 2 },
          { model: 'FusionServer Pro 2288X V5', height: 2 },
        ],
      },
      {
        vendor: '新华三',
        vendorId: 'h3c',
        aliases: ['华三'],
        models: [
          { model: 'UniServer R4900 G5', height: 2 },
          { model: 'UniServer R4900 G6', height: 2 }, // LLD-B
          { model: 'UniServer R4700 G5', height: 1 },
          { model: 'UniServer R6900 G5', height: 4 },
          { model: 'UniServer R5300 G7', height: 4 }, // LLD-B：8 卡 GPU 机型
        ],
      },
      {
        vendor: '浪潮',
        vendorId: 'inspur',
        models: [
          { model: 'NF5280M6', height: 2 },
          { model: 'NF5270M6', height: 1 },
          { model: 'NF8480M6', height: 4 },
          { model: 'CS5280F3', height: 2 }, // LLD-C：飞腾平台
        ],
      },
      {
        // LLD-A 实证：全项目服务器均为中科可控（曙光系）
        vendor: '中科可控',
        vendorId: 'sugon',
        models: [{ model: 'H620-G30', height: 2 }],
      },
      {
        // 中科曙光与中科可控是**两个登记主体**（体系方 / 整机方），不合并、不互相改写：
        // 同一台机器在两份台账里写成不同品牌时，按机身铭牌登记，改一处会让国产化率口径错。
        // 高度：X785-G30 的 4U 来自公开产品资料；X740-H30 未取得明确机箱高度，留空由用户填。
        vendor: '中科曙光',
        models: [{ model: 'X740-H30' }, { model: 'X785-G30', height: 4 }],
      },
      {
        // LLD-B 实证：HuaKun AT3500 G3 训练服务器；整机高度未在 LLD 注明，留空由用户填
        vendor: '华鲲振宇',
        vendorId: 'huakun',
        models: [{ model: 'HuaKun AT3500 G3' }],
      },
      {
        // 紫光恒越 UNIS：信创整机线。型号后缀 G5/G6/G7 是**代际**，不代表芯片国产化；
        // 与交换机 -G 后缀（芯片国产化标记）不是同一含义，别互相套用。
        vendor: '紫光恒越',
        aliases: ['UNIS'],
        models: [
          { model: 'R3810 G5', height: 2 },
          { model: 'R3810 G6', height: 2 },
          { model: 'R3810 G7', height: 2 },
          { model: 'R3911 G6', height: 4 }, // 4U 双路 AI，8–10 张全高全长卡
          { model: 'R3910 G7', height: 8 }, // 8U，国产 OAM 模组训练服务器
        ],
      },
      {
        vendor: '戴尔',
        vendorId: 'dell',
        models: [
          { model: 'PowerEdge R760', height: 2 },
          { model: 'PowerEdge R750', height: 2 },
          { model: 'PowerEdge R650', height: 1 },
          { model: 'PowerEdge R740', height: 2 },
          { model: 'PowerEdge R640', height: 1 },
        ],
      },
      {
        vendor: '惠普',
        vendorId: 'hpe',
        models: [
          { model: 'ProLiant DL380 Gen10', height: 2 },
          { model: 'ProLiant DL360 Gen10', height: 1 },
          { model: 'ProLiant DL580 Gen10', height: 4 },
        ],
      },
      {
        // 联想分两条线：通用 ThinkSystem 与信创「开天」。信创项目按开天登记，
        // 但两者同属联想、同用 lenovo 模板 id——拆成两个厂商条目会让下拉回填时
        // 命中错的那个（同一 vendorId 只能有一个条目），所以靠型号前缀区分。
        vendor: '联想',
        vendorId: 'lenovo',
        aliases: ['联想开天'],
        models: [
          { model: 'ThinkSystem SR650', height: 2 },
          { model: 'ThinkSystem SR630', height: 1 },
          { model: 'ThinkSystem SR860', height: 4 },
          { model: 'KR744h G3-s', height: 4 }, // 开天线：4U 4 路海光 C86
        ],
      },
    ],
  },
  {
    id: 'switch',
    label: '交换机',
    type: 'switch',
    roles: [...SWITCH_ROLES_FROM_PRACTICE, ...SWITCH_ROLES_FROM_LLD],
    vendors: [
      {
        vendor: '华为',
        vendorId: 'huawei',
        models: [
          // CE 6800/8800/9800 盒式（华为 CloudEngine 硬件清单）
          { model: 'CE6881-48S6CQ', height: 1 },
          { model: 'CE6881H-48S6CQ', height: 1 },
          { model: 'CE6881H-48T6CQ', height: 1 },
          { model: 'CE6857-48S6CQ', height: 1 },
          { model: 'CE6863H-48S6CQ', height: 1 },
          { model: 'CE6866-48S8CQ-P', height: 1 },
          { model: 'CE6885-48YS8CQ', height: 1 }, // LLD-B
          { model: 'CE6885L-48YS8CQ', height: 1 },
          { model: 'CE8850-SAN', height: 1 },
          { model: 'CE8851-32CQ8DQ-P', height: 1 },
          { model: 'CE8865-4C', height: 1 },
          { model: 'CE9855-32DQ', height: 1 },
          { model: 'CE9865-4C', height: 1 },
          // 智算参数面（LLD-B）：32×400GE
          { model: 'CloudEngine XH9210-32DQ', height: 1 },
          // 机框（高度按华为整机规格）
          { model: 'CE12808', height: 14 },
          // S 系列（带外/园区）
          { model: 'CloudEngine S5736-S48T4XC', height: 1 }, // LLD-B：带外管理
          { model: 'S6730-H48X6C', height: 1 },
          { model: 'S5735-L24P4X', height: 1 },
        ],
      },
      {
        vendor: '新华三',
        vendorId: 'h3c',
        aliases: ['华三'],
        models: [
          // S12500G-AF 机框（H3C 产品目录：S12504G-AF 6RU / S12508G-AF 12RU / S12516G-AF 21RU）
          { model: 'S12504G-AF', height: 6 },
          { model: 'S12508G-AF', height: 12 },
          { model: 'S12516G-AF', height: 21 },
          { model: 'S12580G-AF', height: 6 }, // LLD-A（原文 S12580G-AF-01，取型号本体）
          { model: 'S10500X', height: 12 },
          // 100G/400G 盒式
          { model: 'S9820-8C', height: 1 },
          { model: 'S9820-64H', height: 1 },
          { model: 'S9825-64D', height: 1 },
          { model: 'S9850-4C', height: 1 },
          { model: 'S9850-32H', height: 1 },
          { model: 'S9850-32H-G', height: 1 },
          { model: 'S9855-32D', height: 1 }, // LLD-B
          // 25G/10G 接入
          { model: 'S6850-56HF', height: 1 }, // LLD-A
          { model: 'S6805-56HF', height: 1 }, // LLD-A
          { model: 'S6800-54QF', height: 1 },
          { model: 'S6520X-54QC-EI', height: 1 }, // LLD-B
          { model: 'S6520-24S-SI', height: 1 },
          { model: 'S5560X-54C-EI', height: 1 },
          { model: 'S5130S-48T6X-EI-G-V2', height: 1 }, // LLD-A：带外接入
        ],
      },
      {
        vendor: '锐捷',
        vendorId: 'ruijie',
        models: [
          // 全部来自 LLD-C 的实际上架型号
          { model: 'RG-S6921-4C', height: 1 }, // 参数面
          { model: 'RG-S6501-48VS8CQ', height: 1 },
          { model: 'RG-S6231-48XS8CQ', height: 1 },
          { model: 'RG-S6150-48XS8CQ-X', height: 1 },
          { model: 'RG-S5310-48GT4XS-E', height: 1 },
          { model: 'RG-N18006-XH' }, // 6 槽机框，高度未在 LLD 注明
          { model: 'RG-S7808C', height: 10 },
          { model: 'RG-S5750C-48GT4XS-X', height: 1 },
          { model: 'RG-NBS3200-24GT4XS', height: 1 },
        ],
      },
      {
        // 迈普官方 S5830 数据表：三款均为 1U 盒式
        vendor: '迈普',
        vendorId: 'maipu',
        models: [
          { model: 'MyPower S5830-32XQFP', height: 1 }, // 24×10G + 8×40/100G
          { model: 'MyPower S5830-56XQFP', height: 1 }, // 48×10G + 8×40/100G
          { model: 'MyPower S5830-54XTQFP', height: 1 }, // 48×10G 电口 + 6×40/100G
        ],
      },
      {
        // 中兴 5960X 规格页：均为 1U
        vendor: '中兴',
        vendorId: 'zte',
        models: [
          { model: 'ZXR10 5960X-24U-HF', height: 1 },
          { model: 'ZXR10 5960X-32U-ES', height: 1 },
          { model: 'ZXR10 5960X-54DU-HF', height: 1 },
          { model: 'ZXR10 5960X-54DU-HG', height: 1 },
          { model: 'ZXR10 5960X-54DL-HF', height: 1 },
          { model: 'ZXR10 5960X-56QU-HF', height: 1 },
          { model: 'ZXR10 5960X-56QU-HG', height: 1 },
        ],
      },
      {
        // 紫光恒越交换机：`-G` 后缀才表示芯片国产化，登记时保留完整后缀，省略会选到非信创机型。
        // 高度未在厂商规格页明确到 U，按「宁缺不猜」留空，由用户填。
        vendor: '紫光恒越',
        aliases: ['UNIS'],
        models: [{ model: 'S6600XP-54XG-EI-G' }],
      },
      {
        // 融智通：主营融合通信调度，交换机是配套硬件。型号以进网许可证为准，
        // 电商「含模块 N 个」的套餐名不是型号，不收。
        vendor: '融智通',
        models: [
          { model: 'RZ0803-H24T4XCA', height: 1 },
          { model: 'RZ0803-H48T4XC' },
          { model: 'RZ2805-48YS8CQ' },
        ],
      },
      {
        vendor: '思科',
        vendorId: 'cisco',
        models: [
          { model: 'Nexus 93180YC-FX', height: 1 },
          { model: 'Nexus 9336C-FX2', height: 1 },
          { model: 'Nexus 9364C' },
          { model: 'Catalyst 9300-48P', height: 1 },
          { model: 'Catalyst 9500-48Y4C', height: 1 },
        ],
      },
    ],
  },
  {
    id: 'security',
    label: '安全设备',
    type: 'firewall',
    roles: SECURITY_ROLES,
    vendors: [
      {
        vendor: '华为',
        vendorId: 'huawei',
        models: [
          { model: 'USG6625F', height: 1 },
          { model: 'USG6655F', height: 1 },
          { model: 'HiSecEngine USG6000F', height: 1 },
        ],
      },
      {
        // LLD-C 实证型号（型号列原文，含产品全名的一律取型号本体）
        vendor: '奇安信',
        vendorId: 'qianxin',
        models: [
          // 公开规格修订：NSG4300-FT10 为标准 2U 机箱，NSG6300-HG20 产品白皮书明确 2U/89mm；
          // 早前按 LLD 抄录的 1U 与厂商规格不符，已改正。仅影响选型预填，不改已有项目里的显式高度。
          { model: 'NSG4300-FT10', height: 2 },
          { model: 'NSG6300-HG20', height: 2 },
          { model: 'NSG6300-HG25', height: 1 }, // 未取得 2U 依据，保留原值
          { model: 'W3300-U100', height: 1 }, // WAF
          { model: 'S3300-VSS20', height: 1 }, // 漏洞扫描
          { model: 'LAS-HKH7M', height: 1 }, // 日志审计
          { model: 'BH3300-G-800Z-GM', height: 1 }, // 运维安全（堡垒机）
          { model: 'SJJ19106', height: 1 }, // SecSSL 安全接入网关
          { model: 'QuickHSM-HS-XC', height: 1 }, // 服务器密码机
          { model: 'NSG-5000', height: 1 },
        ],
      },
      {
        vendor: '迪普',
        vendorId: 'dipu',
        models: [{ model: 'FW1000-TE-HGC', height: 1 }], // LLD-A
      },
      {
        vendor: '深信服',
        vendorId: 'sangfor',
        models: [
          { model: 'AF-2000', height: 1 },
          { model: 'aTrust-1000', height: 1 },
          { model: 'DAS-1000', height: 1 },
        ],
      },
      {
        vendor: '启明星辰',
        vendorId: 'venustech',
        models: [
          { model: '天清汉马 USG-6000', height: 1 },
          { model: '天阗入侵检测系统', height: 1 },
        ],
      },
      {
        vendor: '山石网科',
        vendorId: 'hillstone',
        models: [
          { model: 'SG-6000-E5960', height: 1 },
          { model: 'SG-6000-C4000', height: 1 },
        ],
      },
    ],
  },
  {
    id: 'other',
    label: '其他',
    type: 'other',
    roles: OTHER_ROLES,
    vendors: [
      {
        vendor: '华为',
        vendorId: 'huawei',
        models: [
          { model: 'NetEngine AR6140', height: 1 },
          { model: 'OceanStor 5300 V6', height: 2 },
          { model: 'OceanStor Pacific 9520' }, // LLD-B：分布式存储
          { model: 'AC6508', height: 1 },
        ],
      },
      {
        vendor: '新华三',
        vendorId: 'h3c',
        aliases: ['华三'],
        models: [
          { model: 'MSR3600', height: 1 },
          { model: 'WX3500H', height: 1 },
        ],
      },
      {
        vendor: '锐捷',
        vendorId: 'ruijie',
        models: [{ model: 'RG-RSR77-XA-03' }], // LLD-C：出口路由器
      },
      {
        vendor: '戴尔',
        vendorId: 'dell',
        models: [{ model: 'PowerVault ME5024', height: 2 }],
      },
      {
        vendor: 'F5',
        vendorId: 'f5',
        models: [{ model: 'BIG-IP iSeries', height: 1 }],
      },
      {
        // 融智通 RZL8000-M6：2U 双主控路由器，6 业务槽位。非配置模板厂商，
        // 只做台账登记；派生配置阶段会点名跳过。
        vendor: '融智通',
        models: [{ model: 'RZL8000-M6', height: 2 }],
      },
    ],
  },
]

// ———————————————— 查询 ————————————————

export function getCategoryByType(type: DeviceType): DeviceCategoryOption {
  return DEVICE_CATEGORIES.find((c) => c.type === type) ?? DEVICE_CATEGORIES[DEVICE_CATEGORIES.length - 1]
}

export function getCategoryById(id: string): DeviceCategoryOption | undefined {
  return DEVICE_CATEGORIES.find((c) => c.id === id)
}

/**
 * 在类目内按厂商定位条目。
 * `idOrLabel` 允许传配置模板 id（`huawei`）或中文名（`华为`），兼容历史 YAML
 * 里两种写法并存的情况。
 */
export function findVendorOption(
  category: DeviceCategoryOption,
  idOrLabel?: string,
): DeviceVendorOption | undefined {
  const needle = idOrLabel?.trim()
  if (!needle) return undefined
  const lower = needle.toLowerCase()
  return category.vendors.find(
    (o) =>
      (o.vendorId ?? '').toLowerCase() === lower ||
      o.vendor === needle ||
      (o.aliases ?? []).some((a) => a.toLowerCase() === lower),
  )
}

/**
 * 在类目内按角色定位条目。大小写不敏感：交换机角色写 `asw` 也能命中 `ASW`。
 * 未命中返回 undefined —— 调用方应据此提示「不在预置清单」，而不是自动改写成某个角色。
 */
export function findRoleOption(category: DeviceCategoryOption, idOrLabel?: string): DeviceRoleOption | undefined {
  const needle = idOrLabel?.trim()
  if (!needle) return undefined
  const lower = needle.toLowerCase()
  return category.roles.find((r) => r.id.toLowerCase() === lower || r.label === needle)
}

/** 类目的角色清单（供 UI 下拉；服务器等类目已按 LLD 顺序排好，不再二次排序） */
export function rolesOf(type: DeviceType): DeviceRoleOption[] {
  return getCategoryByType(type).roles
}

/** 设备当前厂商下的型号清单；厂商缺失或未收录时返回空数组 */
export function modelsOf(type: DeviceType, vendor?: string): DeviceModelOption[] {
  const category = getCategoryByType(type)
  return findVendorOption(category, vendor)?.models ?? []
}

/** 交换机角色是否已在 `switch/` 域有默认配置规则（非交换机类目返回 false） */
export function isConfiguredSwitchRole(role?: string): role is SwitchRole {
  if (!role) return false
  return (SWITCH_ROLES as string[]).includes(role)
}

// ———————————————— 目录一致性（未收录检测） ————————————————
//
// 设备目录是规划取值的**边界**，不是建议。落到数据里才知道越界（而不是在表单里拦），
// 因为 YAML 手写、Excel 导入、历史项目都会绕过表单。越界不阻断——采购新型号是常态——
// 但必须被点名，否则「参考库」会不知不觉变成「规划事实」（数据诚实红线）。

/** 型号比对不区分大小写与首尾空格：Excel 里的大写不该被判成未收录 */
function sameModel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/**
 * 设备厂商 / 型号是否在设备目录内。
 * 厂商未填时按华为处理（与 `Device.vendor` 的缺省语义一致），不报未收录。
 *
 * 型号库为空时一律返回 true：那说明「这个厂商还没录型号」，
 * 不能当成「这台设备型号填错了」——两种情况对用户要做的事完全不同。
 */
export function isVendorListed(type: DeviceType, vendor?: string): boolean {
  // 厂商未填按华为查（与 `Device.vendor` 缺省语义、isModelListed 一致），
  // 否则「没填厂商」等于绕过检查，目录外判定对这一类静默放行
  const v = vendor?.trim() || 'huawei'
  return findVendorOption(getCategoryByType(type), v) !== undefined
}

export function isModelListed(type: DeviceType, vendor?: string, model?: string): boolean {
  const m = model?.trim()
  if (!m) return true
  // 厂商未填时按华为查（与 `Device.vendor` 缺省语义一致）；否则「没填厂商」等于绕过检查
  const models = modelsOf(type, vendor?.trim() || 'huawei')
  if (models.length === 0) return true
  return models.some((o) => sameModel(o.model, m))
}

export interface UnlistedEntry {
  /** 目录外的厂商；空表示厂商在目录内、只有型号未收录 */
  vendor?: string
  model?: string
  /** 命中该组合的设备名，最多保留 3 台用于提示 */
  devices: string[]
  count: number
}

/**
 * 汇总目录外的厂商/型号组合。按「厂商 + 型号」去重，
 * 40 台同型号的设备只报一条——逐台报会让问题清单彻底没人看。
 */
export function unlistedDevices(devices: readonly Device[]): UnlistedEntry[] {
  const out: UnlistedEntry[] = []
  for (const d of devices) {
    const vendorBad = !isVendorListed(d.type, d.vendor)
    const modelBad = vendorBad ? false : !isModelListed(d.type, d.vendor, d.model)
    if (!vendorBad && !modelBad) continue
    const key = vendorBad ? `v\u0000${d.vendor ?? ''}` : `m\u0000${d.vendor ?? ''}\u0000${d.model}`
    const hit = out.find((e) => (vendorBad ? `v\u0000${e.vendor ?? ''}` : `m\u0000${e.vendor ?? ''}\u0000${e.model}`) === key)
    if (hit) {
      hit.count++
      if (hit.devices.length < 3) hit.devices.push(d.name)
    } else {
      out.push({
        ...(vendorBad ? { vendor: d.vendor } : { vendor: d.vendor, model: d.model }),
        devices: [d.name],
        count: 1,
      })
    }
  }
  return out
}

/** 单台设备的未收录说明，供 LLD 备注列使用；正常返回 undefined */
export function unlistedNoteOf(device: Device): string | undefined {
  if (!isVendorListed(device.type, device.vendor)) return '厂商未收录'
  if (!isModelListed(device.type, device.vendor, device.model)) return '型号未收录'
  return undefined
}
