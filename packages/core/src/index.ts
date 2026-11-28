// @rdesign/core 公共出口
//
// 导出分五组，改动时按组归位，别把新东西随手塞进 model：
//  · 模型与规则：model（数据结构）、limits（规划数值上下限与渲染兜底夹取）、
//    catalog（角色/厂商/型号目录）、hostname（主机名规则）、
//    yaml（读写与校验）、layout（拓扑布局）、plane（网络平面枚举）、ip（IPv4/CIDR 判定）、
//    cables（线缆目录：介质→可采购规格、规格长度取档）、site（机房层级：目录 / 分组 / 改名）；
//  · 渲染器：topology / rack / links / lld —— 全部是纯函数，输入模型、输出字符串或字节；
//  · 配置生成：vendors（链路级，仅华为）、switch（设备级默认标准配置，五厂商 + 各类工具）、
//    capability（厂商能力分级）；
//  · 环境检查（v2 域）：env（采集事实解析 + 规则判定 + 报告渲染，全部纯函数，
//    采集动作在仓库的 bash 脚本里，core 不碰系统命令）；
//  · 类型：LldTable / VendorProfile / GenContext 等，供壳层（CLI / Web）标注签名。
//
// 红线：本文件导出的任何东西都不许依赖 DOM 或 Node 内置模块——
// core 要能同时跑在浏览器与 CLI 里（exceljs 是例外，它两端都能用）。

export * from './model'
export * from './limits'
export * from './catalog'
export * from './model-specs'
export * from './hostname'
export * from './yaml'
export * from './import-xlsx'
export * from './import-template'
export * from './import-workbook'
export * from './plane'
export * from './structure'
export * from './cables'
export * from './ip'
export * from './layout'
export * from './rack-slot'
export * from './site'
export * from './uplink'
export { renderTopologySvg, computeEdgeOffsets } from './renderers/topology'
export { renderRackSvg, renderRackXlsx, fillRackSheet } from './renderers/rack'
export { renderLinksCsv, renderLinksMarkdown, renderLinksXlsx } from './renderers/links'
export { buildPortUsage, renderPortUsageXlsx, PORT_USAGE_COLUMNS } from './renderers/port-usage'
export {
  buildLldTables,
  buildWiringTables,
  buildSwitchWiring,
  buildSwitchWiringRows,
  buildCableBom,
  buildLldManifest,
  assertLldConsistent,
  renderLldXlsx,
  writeLldTable,
  SWITCH_CENTRIC_COLUMNS,
  LLD_SHEET_NAMES,
  LLD_COLUMNS,
  LLD_MODEL_GAPS,
  LLD_INTENT_COLUMNS,
  type LldTable,
  type TableLike,
  type SwitchWiringBlock,
  type SwitchWiringRow,
  type SwitchWiringView,
  type LldManifest,
  type LldGap,
  type LldCell,
  type LldDataSheetKey,
  type LldSheetKey,
} from './renderers/lld'
export { getProfile, registeredVendors, buildContext, type VendorProfile, type GenContext } from './vendors'
export * from './switch'
export * from './env'
export { vendorCapability, type VendorCapability } from './capability'
