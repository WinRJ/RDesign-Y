// 交换机配置域入口 —— 厂商注册表与统一调用面
//
// 用法：
//   const intent = createDefaultIntent({ hostname, vendor: 'h3c', role: 'ASW', structure: 'triple-fused', ... })
//   const text = generateSwitchDefaults(intent)
//
// 新增厂商 = generators 下新增文件 + 这里注册一行；意图模型与调用方无需改动。

export {
  getSwitchGenerator,
  registeredSwitchVendors,
  generateSwitchDefaults,
  type SwitchGeneratorProfile,
} from './registry'
export {
  expandSwitchBatchPlan,
  parseSwitchBatchPlan,
  generateSwitchBatch,
  switchBatchPlanTemplate,
  type SwitchBatchPlan,
  type SwitchBatchGroup,
  type SwitchBatchPools,
  type SwitchBatchVlan,
  type SwitchBatchNode,
  type SwitchBatchExpansion,
  type SwitchBatchResult,
} from './batch'

export * from './types'
export {
  TODO,
  PRESET,
  REFERENCE_USERS,
  createDefaultIntent,
  collectMissing,
  mlagEnabled,
  defaultVlansFor,
  withStructuralVlans,
  withBestPracticeDefaults,
  defaultBgpAs,
  DEFAULT_OSPF_VLAN,
  DEFAULT_MLAG_DOMAIN,
  VRRP_PRIORITY,
  MLAG_SYSTEM_NUMBER,
  MLAG_NODE_ID,
  MLAG_PRIORITY_BY_ENTRY,
  pairedDefaults,
  usesBestPracticeVlans,
} from './presets'
export {
  VLAN_CATALOG,
  STRUCTURE_SLOTS,
  PROJECT_LEVEL_PARAMS,
  isSlotValid,
  vlansFor,
  vlanSpec,
  unexpectedVlans,
  vlanScopeHint,
  type VlanSpec,
  type VlanTermination,
  type RoleSlot,
} from './best-practice'
export { buildHostname, parseHostname, hostnameExamples, ASW_KIND_TOKENS, type HostnameParts } from './naming'
export {
  planBundles,
  planL3Links,
  planOspf,
  planBgp,
  usedPhysicalPorts,
  panelPortsOf,
  panelBasis,
  planUnusedPorts,
  validatePortPlan,
  parseCidr,
  prefixToWildcard,
  sameSubnet,
  interfaceToward,
  hasPortPlane,
  hasRoutingPlane,
  type PlannedBundle,
  type PlannedL3Link,
  type PlannedNetwork,
  type OspfPlan,
  type BgpPlan,
} from './plan'
export {
  resolvePanel,
  panelPortCount,
  describePanel,
  type PanelGroup,
  type PanelSpec,
  type PortSpeed,
  type ResolvedPanel,
  type PanelResult,
} from './panel'
export { planGateways, type PlannedGateway } from './gateway'
export { collectSkeletonGaps } from './skeleton-gaps'
export { placeholderOf, placeholderNames, type PlaceholderKey } from './placeholder'
export {
  CONFIG_PLANES,
  composePlanes,
  planeOfSectionTitle,
  planesLabel,
  sectionTitleOf,
  type ConfigPlaneMeta,
  type PlaneComposition,
  type PlaneSkip,
} from './config-planes'
export {
  CONFIG_HEAD_TITLE,
  CONFIG_MISSING_TITLE,
  DEVICE_MGMT_PLANES,
  buildConfigOutline,
  groupOfPlane,
  planOfSectionTitleLoose,
  splitConfigSections,
  type ConfigOutlineEntry,
  type ConfigSection,
  type ConfigSectionGroup,
} from './config-sections'
export { CfgWriter, ph, prefixToMask, hourOffset, writeFooter, writeHeader } from './writer'
export { parseSwitchIntent, switchIntentTemplate, intentToYaml } from './intent-yaml'
export {
  deriveIntents,
  groupGaps,
  renderDeriveReport,
  type DeriveGap,
  type DeriveOptions,
  type DerivePair,
  type DeriveResult,
} from './derive'
export {
  SECRET_RULES,
  SECRET_KIND_LABEL,
  SECRET_KIND_ACTION,
  isPlaceholderValue,
  parseCustomerWordlist,
  scanCustomerWords,
  scanText,
  scanRows,
  countByKind,
  renderScanReport,
  detectSensitiveColumns,
  totalFindings,
  SECRET_HEADER_RE,
  type SecretKind,
  type SecretRule,
  type SecretHit,
  type ScanRow,
  type ScanSourceResult,
  type SensitiveColumn,
} from './sanitize'
export { scanWorkbook } from './sanitize-xlsx'
export {
  inspectWorkbook,
  renderInspection,
  type FieldGuess,
  type InspectedColumn,
  type InspectedSheet,
} from './inspect-xlsx'
export {
  parseVrpConfig,
  maskToPrefix,
  roleFromSysname,
  auditVlans,
  renderVlanAudit,
  type ParsedVrpConfig,
  type VlanAudit,
  type VlanAuditOptions,
  type VlanAuditRow,
} from './reference-config'
export {
  BUILTIN_ROLE_MAP,
  resolveConfigRole,
  mappingToIntentFields,
  parseRoleMapYaml,
  renderRoleMapReport,
  roleMapTemplate,
  type ConfigRoleMapping,
  type RoleMapProblem,
  type RoleMapResult,
} from './role-map'
