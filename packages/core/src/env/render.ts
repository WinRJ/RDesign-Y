// 环境检查报告（Markdown）
//
// 排版取舍：
//  · 主表只放「检查项 / 状态 / 实测 / 期望」四列。依据与处置只在非通过项下展开——
//    通过的项把依据铺满表格，会让真正要看的那几行沉在文字里。
//  · **未采集项单独一节**，且措辞写明"不代表通过"。这一节是整份报告最容易被误读的地方：
//    「没报错」与「查过了没问题」在验收会上是两件事。
//  · 结论行只写一个判定，不在标题里堆数字；数字在下面的汇总行。

import type { EnvCheckResult, EnvCheckSummary, EnvFacts } from './types'
import { ENV_CATEGORY_LABEL, type EnvCategory } from './types'
import { ENV_VERDICT_LABEL, actionableResults, summarizeEnvChecks } from './rules'

export interface EnvReportOptions {
  /** 采集文件名，写进报告头 */
  source?: string
  /** 生成时间，ISO；缺省用当前时间。测试传入固定值以保证快照稳定 */
  generatedAt?: string
  /** 规划项目名（给了 --project 时） */
  projectName?: string
  /** 解析阶段的问题，附在报告末尾 */
  issues?: { level: string; path: string; message: string }[]
}

const STATUS_LABEL: Record<EnvCheckResult['status'], string> = {
  pass: '通过',
  fail: '阻断',
  warn: '提醒',
  recorded: '记录',
  'not-collected': '未采集',
  'not-applicable': '不适用',
}

const SEVERITY_LABEL: Record<EnvCheckResult['severity'], string> = {
  error: '阻断',
  warn: '提醒',
  info: '记录',
}

/** 表格单元格转义：竖线会截断列，换行会截断行。 */
function cell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function table(results: EnvCheckResult[]): string {
  const head = ['检查项', '状态', '实测', '期望']
  const sep = head.map(() => '---')
  const rows = results.map((r) => [r.title, STATUS_LABEL[r.status], r.observed, r.expected])
  return [head, sep, ...rows].map((cols) => `| ${cols.map(cell).join(' | ')} |`).join('\n')
}

/**
 * 渲染完整报告。
 *
 * `results` 由 `runEnvChecks` 产出；这里不重跑规则，只负责排版与汇总，
 * 这样 CLI 与未来的 Web 视图可以用同一份结果、两种排版。
 */
export function renderEnvReport(facts: EnvFacts, results: EnvCheckResult[], opts: EnvReportOptions = {}): string {
  const summary: EnvCheckSummary = summarizeEnvChecks(results)
  const host = facts.collector?.host ?? '未知主机'
  const generatedAt = opts.generatedAt ?? new Date().toISOString()
  const lines: string[] = []

  lines.push(`# 环境配置检查报告 · ${host}`)
  lines.push('')
  lines.push(`- **结论：${ENV_VERDICT_LABEL[summary.verdict]}**`)
  lines.push(`- 采集时间：${facts.collectedAt ?? '未采集'}`)
  lines.push(`- 报告生成：${generatedAt}`)
  lines.push(`- 采集工具：${facts.collector?.tool ?? '未知'}${facts.collector?.version ? ` v${facts.collector.version}` : ''}`)
  if (opts.source) lines.push(`- 数据来源：${opts.source}（schema ${facts.schema}）`)
  if (opts.projectName) lines.push(`- 规划台账：${opts.projectName}`)
  lines.push(
    `- 检查项：${results.length} 条（通过 ${summary.pass} / 阻断 ${summary.fail} / 提醒 ${summary.warn} / 记录 ${summary.recorded} / 未采集 ${summary.notCollected} / 不适用 ${summary.notApplicable}）`,
  )
  lines.push('')
  lines.push(
    '> 采集脚本只读执行，未修改被测主机任何配置；下方处置建议均未执行。本报告不替代人工验收。',
  )
  lines.push('')

  // ---- 处置清单 ----
  const todo = actionableResults(results)
  if (todo.length > 0) {
    lines.push('## 处置清单')
    lines.push('')
    todo.forEach((r, i) => {
      lines.push(`${i + 1}. **[${SEVERITY_LABEL[r.severity]}] ${r.title}** — 实测 ${r.observed}`)
      if (r.action) lines.push(`   - 建议：${r.action}`)
      lines.push(`   - 依据：${r.basis}`)
    })
    lines.push('')
  } else {
    lines.push('## 处置清单')
    lines.push('')
    lines.push('无阻断项与提醒项。')
    lines.push('')
  }

  // ---- 未采集项 ----
  const gaps = results.filter((r) => r.status === 'not-collected')
  if (gaps.length > 0) {
    lines.push('## 未采集项')
    lines.push('')
    lines.push('以下检查项缺少采集数据，**不代表通过**。补齐采集后需重新生成报告。')
    lines.push('')
    lines.push('| 检查项 | 缺失内容 | 该条不满足时的后果 |')
    lines.push('| --- | --- | --- |')
    for (const g of gaps) {
      lines.push(`| ${cell(g.title)} | ${cell(g.observed)} | ${cell(SEVERITY_LABEL[g.severity])} |`)
    }
    lines.push('')
  }

  // ---- 按分类分节 ----
  const order: EnvCategory[] = ['host', 'cpu', 'memory', 'storage', 'network', 'time', 'security']
  for (const cat of order) {
    const list = results.filter((r) => r.category === cat)
    if (list.length === 0) continue
    lines.push(`## ${ENV_CATEGORY_LABEL[cat]}`)
    lines.push('')
    lines.push(table(list))
    lines.push('')
    // 本节的非通过项展开依据，通过项不展开
    const detail = list.filter((r) => r.status === 'fail' || r.status === 'warn' || r.status === 'not-collected')
    if (detail.length > 0) {
      for (const d of detail) {
        lines.push(`- **${d.title}**（${STATUS_LABEL[d.status]}）：${d.basis}`)
      }
      lines.push('')
    }
  }

  // ---- 解析问题 ----
  if (opts.issues && opts.issues.length > 0) {
    lines.push('## 采集文件解析提示')
    lines.push('')
    for (const i of opts.issues) {
      lines.push(`- [${i.level}] ${i.path ? `\`${i.path}\` ` : ''}${i.message}`)
    }
    lines.push('')
  }

  lines.push('---')
  lines.push('')
  lines.push('判定规则：`packages/core/src/env/rules.ts`（每条规则含判据与依据）；采集脚本：`scripts/collect/collect-env.sh`。')
  lines.push('')

  return lines.join('\n')
}
