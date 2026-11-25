// v2 环境配置检查域入口
//
// 用法（CLI）：
//   rdesign envcheck <采集.json> [-o 报告.md] [--project 项目.yaml]
//
// 用法（调用方）：
//   const { facts } = parseEnvFacts(jsonText)
//   const results = runEnvChecks(facts, { planned: plannedFromProject(project, host) })
//   const md = renderEnvReport(facts, results, { source: 'facts.json' })
//
// 只导出「壳层需要的面」：解析、规则执行、汇总、渲染、台账取数。
// readPath / hasPath / missingPaths 是解析层的内部工具，不放进公共命名空间——
// 它们名字太通用，与 model 的导出撞名只是时间问题；测试从 `env/parse` 直接引。

export {
  ENV_FACTS_SCHEMA,
  ENV_CATEGORY_LABEL,
  type EnvFacts,
  type EnvCollector,
  type EnvOs,
  type EnvCpu,
  type EnvMemory,
  type EnvHugepages,
  type EnvDisk,
  type EnvMount,
  type EnvNic,
  type EnvTimeSync,
  type EnvSecurity,
  type EnvIssue,
  type EnvCategory,
  type EnvSeverity,
  type EnvCheckStatus,
  type EnvCheckResult,
  type EnvVerdict,
  type EnvCheckSummary,
  type EnvCheckOptions,
  type PlannedDevice,
} from './types'
export { parseEnvFacts, type ParsedEnvFacts } from './parse'
export {
  ENV_RULES,
  ENV_DEFAULT_OPTIONS,
  ENV_VERDICT_LABEL,
  resolveOptions,
  runEnvChecks,
  summarizeEnvChecks,
  actionableResults,
  isPhysicalNic,
  isPhysicalDiskName,
  type EnvRule,
  type EnvEvaluation,
  type ResolvedOptions,
} from './rules'
export { renderEnvReport, type EnvReportOptions } from './render'
export { plannedFromProject, parseDiskCount } from './planned'
