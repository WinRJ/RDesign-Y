#!/usr/bin/env node
// RDesign CLI —— core 的命令行薄壳：读 YAML → 跑校验 → 调渲染器写文件
//
// 用法：
//   rdesign <validate|topo|ports|rack|links|config|export-yaml> <project.yaml> [-o 输出] [--device 设备名]
//   rdesign switch <intent.yaml> [-o 输出.txt]            生成交换机默认标准配置
//   rdesign switch-batch <意图目录> [-o 输出目录]          批量生成并汇总待补充清单
//   rdesign switch-init [-o intent.yaml]                 生成单台意图文件模板
//   rdesign switch-plan-init [-o plan.yaml]              生成地址池 + 设备组规划模板
//   rdesign switch-plan <plan.yaml> [-o 输出目录]         按数量展开并生成五厂商配置
//   rdesign switch-ref-audit <配置目录|文件> ...           参考配置 VLAN 归属核对
//   rdesign scan <文件或目录...>                          只读扫描敏感值
//   rdesign inspect <xlsx>                                工作簿结构探测（只读，敏感列不显示值）
//
// 两组命令别混用：
//  · 项目域（读 Project YAML）：validate / topo / rack / links / lld / derive / config / export-yaml；
//    `derive` 是唯一的跨域命令：读 Project，产出交换机意图目录——它是两个模型之间
//    唯一被允许的桥（人写两次必然漂移，派生一次才可能一致）。
//  · 交换机域（读意图 YAML）：switch / switch-batch / switch-init / switch-ref-audit / switch-role-map。
//    意图与 Project 是两个模型，不做主机名匹配——一份意图只描述一台设备。
// 前置只读工具（不改任何文件）：scan 敏感值自查、inspect 工作簿探测。
//
// 退出码约定：0 正常；1 校验不过 / 解析失败 / 自检不通过（CI 与提交钩子靠它拦）。
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
// docx 渲染器走子路径引：它把 docx 这个库带进来，Web 端用不到，不进根入口
import { renderLldDocx } from '@rdesign/core/lld-docx'
import {
  parseProject,
  projectToYaml,
  renderTopologySvg,
  renderRackSvg,
  renderRackXlsx,
  renderLinksCsv,
  renderLinksMarkdown,
  renderLinksXlsx,
  renderLldXlsx,
  buildLldManifest,
  assertLldConsistent,
  type LldManifest,
  type SwitchIntent,
  getProfile,
  buildContext,
  parseSwitchIntent,
  switchIntentTemplate,
  intentToYaml,
  deriveIntents,
  renderPortUsageXlsx,
  renderDeriveReport,
  withBestPracticeDefaults,
  generateSwitchDefaults,
  generateSwitchBatch,
  parseSwitchBatchPlan,
  switchBatchPlanTemplate,
  collectMissing,
  parseVrpConfig,
  auditVlans,
  roleFromSysname,
  renderVlanAudit,
  renderScanReport,
  parseCustomerWordlist,
  scanCustomerWords,
  scanText,
  scanWorkbook,
  parseEnvFacts,
  runEnvChecks,
  renderEnvReport,
  plannedFromProject,
  summarizeEnvChecks,
  ENV_VERDICT_LABEL,
  inspectWorkbook,
  effectiveLinks,
  renderInspection,
  totalFindings,
  ASW_KINDS,
  NET_PLANES,
  SWITCH_ROLES,
  type AswKind,
  type NetPlane,
  type NetworkStructure,
  type ScanSourceResult,
  type SwitchRole,
  type VlanAuditRow,
  type ConfigRoleMapping,
  parseRoleMapYaml,
  renderRoleMapReport,
  roleMapTemplate,
  importNetworks,
  importDevices,
  mergeIntoProject,
  mappingTemplate,
  validateProject,
  type NetworkSegment,
  type Device,
  type ValidationIssue,
} from '@rdesign/core'

const [cmd, file, ...rest] = process.argv.slice(2)

// npm workspace 会把 cwd 切到 packages/cli；用户路径仍应相对于执行命令时的目录解析。
const invocationDir = process.env.INIT_CWD ?? process.cwd()
const resolveUserPath = (path: string): string => resolve(invocationDir, path)

/** 这些选项带值，其后的一个 token 不是位置参数 */
const VALUE_FLAGS = new Set([
  '-o',
  '--format',
  '--device',
  '--report',
  '--structure',
  '--role',
  '--plane',
  '--asw-kind',
  '--map',
  '--intents',
  '--manifest',
  '--kind',
  '--sheet',
  '--header',
  '--columns',
  '--project',
  '--interlink-vlan',
  '--interlink-ip',
  '--wordlist',
])

function opt(name: string): string | undefined {
  const i = rest.indexOf(name)
  return i >= 0 ? rest[i + 1] : undefined
}

/** 收集位置参数（跳过选项及其值） */
function positionals(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('-')) {
      if (VALUE_FLAGS.has(a)) i++
      continue
    }
    out.push(a)
  }
  return out
}

const USAGE = `RDesign CLI — 云平台交付规划工具

用法：
  rdesign validate  <project.yaml>                    校验规划文件（error 退出码 1）
  rdesign topo      <project.yaml> [-o 拓扑图.svg]
  rdesign ports     <project.yaml> [-o 端口表.xlsx]
  rdesign rack      <project.yaml> [-o 上架图.xlsx] [--svg 同时导出每机柜 SVG]
  rdesign links     <project.yaml> [-o 连线表.xlsx] [--format xlsx|csv|md]
                                                   两张接线表 + 辅材汇总（xlsx 三张工作表）
  rdesign lld       <project.yaml> [--intents 意图目录] [-o LLD.xlsx|LLD.docx] [--docx]
                                                   生成交付用规划文档（10 张表，含辅材汇总与条目数自检）
                                                   -o 写 .docx 即出 Word 版（八张数据表 + 说明，不含上架图）
                                                   --docx 在 xlsx 之外再写一份同名 docx
                                                   同时写出 <同名>-manifest.json
  rdesign derive    <project.yaml> [-o 输出目录] [--interlink-vlan 4063]
                   [--interlink-ip 设备名=地址 ...]
                                                   由项目台账 + 网段派生逐台交换机意图
                                                   VLAN 集合/端口归属/M-LAG 配对自动定，地址报缺
  rdesign config    <project.yaml> [--device SW-ACC-01] [-o 输出.txt]
  rdesign switch    <intent.yaml> [-o 默认配置.txt]    按意图生成交换机默认标准配置
  rdesign switch-batch <意图目录> [-o 输出目录]         批量生成，汇总待补充清单
  rdesign switch-init [-o intent.yaml]                生成交换机意图文件模板
  rdesign switch-plan-init [-o plan.yaml]             生成地址池 + 设备组批量规划模板
  rdesign switch-plan <plan.yaml> [-o 输出目录]        按数量展开并生成五厂商配置
  rdesign switch-ref-audit <配置目录|文件>             参考配置 VLAN 归属核对
                   --structure <triple-fused|dual-separated|triple-separated> --role <CSW|PSW|ISW|ASW|OGSW|OSW|...>
                   [--plane mgmt|biz-inner|storage|biz-outer|oob] [--asw-kind compute|stor-mgmt|stor-service]
                   [--collapsed] [--from-name] [-o 报告.md]
  rdesign scan      <文件或目录...> [-o 报告.md] [--strict] [--wordlist 仓库外词表.txt]
                                                   只读自查敏感值与客户词表（默认不阻断）
  rdesign switch-role-map [--structure ...] [--map 映射表.yaml] [-o 报告.md]
                                                   规划角色 → 配置角色的映射现状（不生成配置）
  rdesign switch-role-map --template [-o role-map.yaml]
                                                   生成映射表模板（表留空，等你填）
  rdesign inspect   <xlsx> [-o 报告.md]              工作簿结构探测：每列猜成什么、依据、置信度
                                                   只读；敏感列只报列名，不显示样例值
  rdesign import    <xlsx> --kind networks|devices --columns 字段=列号,... [--sheet 名] [--header 行]
                   [--project 项目.yaml] [-o 输出.yaml]
                                                   按显式列映射导入网段或设备；给 --project 才合并并写出
  rdesign import-template <networks|devices> [-o 模板.yaml]
                                                   打印列映射模板（字段 → 列号，按实际表改）
  rdesign envcheck  <采集.json> [-o 报告.md] [--project 项目.yaml]
                                                   v2 环境基线检查：读采集结果出只检查不修复的报告
                                                   采集用 scripts/collect/collect-env.sh；有阻断项或
                                                   error 级未采集时退出码 1

选项：
  -o            输出路径（缺省打印到 stdout，xlsx 缺省写到 ./<项目名>-*.xlsx）
  --device      只生成指定交换机的配置（缺省全部，合并输出）
  --format      连线表格式：xlsx（默认）/ csv / md
  --svg         rack 子命令附加导出 SVG
  --report      switch-batch 的汇总报告路径（缺省 <输出目录>/待补充清单.md）
  --from-name   switch-ref-audit 按 sysname 推断角色，而不是统一用 --role
  --intents     lld 的交换机意图目录（.yaml）；按 hostname 与设备名精确匹配
  --docx        lld 在 xlsx 之外再写一份同名 Word 版（甲方评审用；上架图仍看 xlsx）
  --manifest    lld 的自检清单路径（缺省 <输出同名>-manifest.json）
  --wordlist    scan 加载仓库外客户词表（每行一词，空行与 # 注释忽略）
  --strict      scan 有命中时返回退出码 1（用于提交前检查；默认 0，只出报告）
  --allow       scan 的旧参数，等同默认行为（保留兼容）
  --map         switch-role-map 的自定义映射表（YAML）
  --template    switch-role-map 只输出映射表模板，不输出报告
`

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(USAGE)
    process.exit(cmd ? 0 : 1)
  }
  if (cmd === 'switch-init' || cmd === 'switch-plan-init') {
    // 注意：第二个位置参数会被当作 file，故 `switch-init -o x` 时 file === '-o'
    const outPath = file === '-o' ? rest[0] : opt('-o')
    const batch = cmd === 'switch-plan-init'
    writeOut(batch ? switchBatchPlanTemplate() : switchIntentTemplate(), outPath, batch ? 'switch-plan.yaml' : 'switch-intent.yaml')
    return
  }
  // 多路径命令：不要求单个 file
  if (cmd === 'scan') {
    await runScan([file, ...positionals(rest)].filter((p): p is string => Boolean(p)))
    return
  }
  // 无位置参数的命令：选项可能占住了 file 位，必须在这里拦
  if (cmd === 'switch-role-map') {
    runRoleMap()
    return
  }
  if (!file) {
    const what = cmd === 'switch' ? '意图' : cmd === 'switch-batch' ? '意图目录' : cmd === 'switch-ref-audit' ? '配置' : '规划'
    console.error(`错误：缺少${what}文件路径\n`)
    console.log(USAGE)
    process.exit(1)
  }
  // 交换机配置意图走独立解析（不是 Project 模型）
  if (cmd === 'switch') {
    const raw = readFileSync(resolveUserPath(file), 'utf-8')
    const { intent, issues } = parseSwitchIntent(raw)
    for (const i of issues) console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)
    if (!intent) process.exit(1)
    // 结构推导：仅在意图未给 VLAN 清单时按最佳实践补，并明确告知补了什么
    const full = withBestPracticeDefaults(intent)
    if (!intent.vlans?.length && full.vlans?.length) {
      console.error(
        `[提示] 未提供 vlans，已按最佳实践“角色—平面”归属推导：${full.vlans.map((v) => `${v.id}(${v.name})`).join(' ')}`,
      )
    }
    writeOut(generateSwitchDefaults(full), opt('-o'), `${full.hostname}-默认配置.txt`)
    return
  }
  if (cmd === 'switch-plan') {
    runSwitchPlan(resolveUserPath(file))
    return
  }
  if (cmd === 'switch-batch') {
    runSwitchBatch(resolveUserPath(file))
    return
  }
  if (cmd === 'import') {
    await runImport(file)
    return
  }
  if (cmd === 'import-template') {
    runImportTemplate(file)
    return
  }
  if (cmd === 'inspect') {
    await runInspect(resolveUserPath(file))
    return
  }
  // 采集结果是 JSON，不是 Project；必须在 parseProject 之前拦下
  if (cmd === 'envcheck') {
    runEnvCheck(resolveUserPath(file))
    return
  }
  if (cmd === 'switch-ref-audit') {
    runRefAudit(resolveUserPath(file))
    return
  }
  const text = readFileSync(resolveUserPath(file), 'utf-8')
  const { project, issues } = parseProject(text)
  for (const i of issues) console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)
  if (!project) process.exit(1)

  switch (cmd) {
    case 'validate':
      // 只校验不产出：CI 与提交前用，有任何 error 时上面已经 exit 1
      console.log(`校验通过：${project.name}（${project.devices.length} 台设备，${effectiveLinks(project).length} 条链路）`)
      break
    case 'topo': {
      // 静态 SVG：布局与连线偏移和 Web 画布同源（core/layout.ts + computeEdgeOffsets）
      const svg = renderTopologySvg(project)
      writeOut(svg, opt('-o'), `${safe(project.name)}-拓扑图.svg`)
      break
    }
    case 'ports': {
      // 端口使用与余量：上线前核对「还有几个空口」，与 LLD 交付分开（见 renderers/port-usage.ts）
      const out = opt('-o') ?? `${safe(project.name)}-端口表.xlsx`
      const intents = deriveIntents(project).intents
      writeFileSync(resolveUserPath(out), Buffer.from(await renderPortUsageXlsx(project, intents)))
      console.log(`已写出：${out}`)
      break
    }
    case 'rack': {
      // 主产物是 xlsx（一机柜一列）；加 --svg 才额外每机柜导一张 SVG
      const out = opt('-o') ?? `${safe(project.name)}-上架图.xlsx`
      writeFileSync(resolveUserPath(out), Buffer.from(await renderRackXlsx(project)))
      console.log(`已写出：${out}`)
      if (rest.includes('--svg')) {
        for (const rack of project.racks) {
          const p = `${safe(project.name)}-${rack.name}-上架图.svg`
          writeFileSync(resolveUserPath(p), renderRackSvg(project, rack))
          console.log(`已写出：${p}`)
        }
      }
      break
    }
    case 'links': {
      // 默认 xlsx：一台交换机一张工作表，末表为辅材汇总；--format csv|md 换成对应文本格式。
      // 分块与列一律取自 buildSwitchWiring / buildCableBom，与 Web 连线表同一口径。
      // LLD 才是按甲方模板分「服务器接线 / 交换机接线」两张表，两者口径不同是有意的。
      const fmt = opt('--format') ?? 'xlsx'
      if (fmt === 'xlsx') {
        const out = opt('-o') ?? `${safe(project.name)}-连线表.xlsx`
        writeFileSync(resolveUserPath(out), Buffer.from(await renderLinksXlsx(project)))
        console.log(`已写出：${out}`)
      } else if (fmt === 'csv') {
        writeOut(renderLinksCsv(project), opt('-o'), `${safe(project.name)}-连线表.csv`)
      } else if (fmt === 'md') {
        writeOut(renderLinksMarkdown(project), opt('-o'), `${safe(project.name)}-连线表.md`)
      } else {
        console.error(`未知格式：${fmt}（支持 xlsx/csv/md）`)
        process.exit(1)
      }
      break
    }
    case 'lld': {
      const intents = loadIntents(opt('--intents'))
      const outPath = opt('-o') ?? `${safe(project.name)}-LLD.xlsx`
      const absolute = resolveUserPath(outPath)
      // 出 Word 还是 Excel 由扩展名决定：同一个命令两种交付格式，不引入 --format 的第三套说法
      const asDocx = /\.docx$/i.test(outPath)

      // 先自检再写：宁可报错不给半份对不上的文档。渲染器内部也会查，
      // 这里提前查是为了在写盘前就给出可读原因（而不是留下半个文件）。
      const manifest = buildLldManifest(project, intents)
      assertLldConsistent(project, manifest)

      if (asDocx) {
        writeFileSync(absolute, Buffer.from(await renderLldDocx(project, intents)))
      } else {
        writeFileSync(absolute, Buffer.from(await renderLldXlsx(project, intents)))
      }

      // --docx：xlsx 之外再补一份 Word，两份同源同数据，只是版式不同
      let docxPath: string | null = null
      if (!asDocx && rest.includes('--docx')) {
        docxPath = absolute.replace(/\.xlsx$/i, '') + '.docx'
        writeFileSync(resolveUserPath(docxPath), Buffer.from(await renderLldDocx(project, intents)))
      }

      const manifestPath =
        opt('--manifest') ?? `${absolute.replace(/\.(xlsx|docx)$/i, '')}-manifest.json`
      writeFileSync(resolveUserPath(manifestPath), JSON.stringify(manifest, null, 2) + '\n')

      printLldSummary(manifest, outPath, manifestPath)
      if (docxPath) console.log(`  另出 Word 版：${docxPath}（八张数据表 + 说明；上架图仍在 xlsx 里）`)
      if (manifest.unmatchedIntents.length > 0) process.exitCode = 1
      break
    }
    case 'derive': {
      // 派生不是“生成配置”：只搬运台账与网段里已有的事实，地址类字段一律报缺。
      // 一次跑出整目录，是为了让 switch-batch 能直接消费这个目录。
      const interlinkIps: Record<string, string> = {}
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i] !== '--interlink-ip') continue
        const pair = rest[i + 1] ?? ''
        const [host, ip] = pair.split('=')
        if (!host || !ip) {
          console.error(`--interlink-ip 需要「设备名=地址」形式，收到：${pair}`)
          process.exit(1)
        }
        interlinkIps[host] = ip
      }
      const vlanText = opt('--interlink-vlan')
      if (vlanText !== undefined && !/^\d+$/.test(vlanText)) {
        console.error(`--interlink-vlan 需要数字，收到：${vlanText}`)
        process.exit(1)
      }
      const result = deriveIntents(project, {
        interlinkVlan: vlanText === undefined ? undefined : Number(vlanText),
        interlinkIps,
      })
      const outDir = opt('-o') ?? `${safe(project.name)}-intents`
      const dir = resolveUserPath(outDir)
      mkdirSync(dir, { recursive: true })
      for (const intent of result.intents) {
        writeFileSync(join(dir, `${safe(intent.hostname)}.yaml`), intentToYaml(intent))
      }
      writeFileSync(join(dir, 'derive-report.md'), renderDeriveReport(result, project.name))
      console.log(`已写出：${outDir}/（${result.intents.length} 份意图 + derive-report.md）`)
      for (const s of result.skipped) console.error(`[跳过] ${s.hostname}：${s.reason}`)
      const deriveErrors = result.issues.filter((i) => i.level === 'error')
      for (const e of deriveErrors) console.error(`[错误] ${e.message}`)
      console.log(`待补字段 ${result.gaps.length} 项，明细见 ${outDir}/derive-report.md`)
      if (deriveErrors.length > 0) process.exitCode = 1
      break
    }
    case 'config': {
      // 链路/端口级配置（接口 access/trunk + VLAN + 描述）。只有华为 VRP 有模板；
      // 其他厂商走 switch 子命令（设备级默认标准配置）
      const deviceName = opt('--device')
      const switches = project.devices.filter((d) => d.type === 'switch' && (!deviceName || d.name === deviceName))
      if (switches.length === 0) {
        console.error(deviceName ? `未找到交换机：${deviceName}` : '模型中没有交换机设备')
        process.exit(1)
      }
      const parts = switches.map((s) => {
        const p = getProfile(s.vendor)
        return p ? p.generate(buildContext(project, s)) : `# ${s.name}：厂商「${s.vendor}」未注册模板`
      })
      writeOut(parts.join('\n\n\n'), opt('-o'), switches.length === 1 ? `${switches[0].name}.txt` : `${safe(project.name)}-交换机配置汇总.txt`)
      break
    }
    case 'export-yaml': {
      // 规范化导出（字段顺序固定），供归档/diff
      writeOut(projectToYaml(project), opt('-o'), `${safe(project.name)}.yaml`)
      break
    }
    default:
      console.error(`未知命令：${cmd}\n`)
      console.log(USAGE)
      process.exit(1)
  }
}

// ———————————————— lld ————————————————

/**
 * 读意图目录。与 switch-batch 走同一条路径（parseSwitchIntent + withBestPracticeDefaults），
 * 保证 LLD 里的 VLAN 与配置脚本写出来的是同一套——两条路径各补一次结构 VLAN，迟早不一致。
 */
function loadIntents(dir?: string): SwitchIntent[] {
  if (!dir) return []
  const d = resolveUserPath(dir)
  if (!statSync(d).isDirectory()) {
    console.error(`--intents 需要目录，收到的是文件：${dir}`)
    process.exit(1)
  }
  const files = readdirSync(d)
    .filter((f) => /\.ya?ml$/i.test(f))
    .sort()
  if (files.length === 0) {
    console.error(`意图目录里没有 .yaml / .yml：${d}`)
    process.exit(1)
  }
  const out: SwitchIntent[] = []
  for (const f of files) {
    const { intent, issues } = parseSwitchIntent(readFileSync(join(d, f), 'utf-8'))
    for (const i of issues) if (i.level === 'warn') console.error(`[警告] ${f}：${i.message}`)
    const errors = issues.filter((i) => i.level === 'error')
    if (!intent || errors.length > 0) {
      for (const e of errors) console.error(`[错误] ${f}：${e.message}`)
      console.error(`跳过 ${f}：解析失败，该设备在 LLD 里的意图列会是 <待补充>`)
      continue
    }
    out.push(withBestPracticeDefaults(intent))
  }
  return out
}

function printLldSummary(m: LldManifest, xlsxPath: string, manifestPath: string): void {
  const sum = (kind: LldManifest['gaps'][number]['kind']): number =>
    m.gaps.filter((g) => g.kind === kind).reduce((n, g) => n + g.count, 0)

  console.log(`已写出：${xlsxPath}`)
  console.log(
    `  设备 ${m.counts.devices} 台（网络设备 ${m.counts.netDevices} / 服务器 ${m.counts.servers}）；` +
      `链路 ${m.counts.links} 条（服务器接线 ${m.counts.serverLinks} / 交换机接线 ${m.counts.switchLinks}）`,
  )
  console.log(`  配置意图 ${m.counts.intents} 份，匹配到设备 ${m.counts.matchedIntents} 台`)

  const parts: string[] = []
  if (sum('model') > 0) parts.push(`模型缺字段 ${sum('model')} 格（服务器台账/SN 未建模）`)
  if (sum('intent') > 0) parts.push(`意图未提供 ${sum('intent')} 格`)
  if (sum('project') > 0) parts.push(`本项目未填 ${sum('project')} 格`)
  console.log(`  待补充 ${parts.length > 0 ? parts.join('；') : '0 格'}`)

  if (m.devicesWithoutIntent.length > 0) {
    console.log(`  未提供配置意图的交换机：${m.devicesWithoutIntent.join('、')}`)
  }
  if (m.unmatchedIntents.length > 0) {
    console.error(`[警告] 意图对不上设备（检查主机名拼写）：${m.unmatchedIntents.join('、')}`)
  }
  console.log(`自检清单：${manifestPath}`)
}

// ———————————————— switch-plan ————————————————

function runSwitchPlan(planPath: string): void {
  const parsed = parseSwitchBatchPlan(readFileSync(planPath, 'utf-8'))
  for (const item of parsed.issues) console.error(`[${item.level === 'error' ? '错误' : '警告'}] ${item.message}`)
  if (!parsed.plan || parsed.issues.some((item) => item.level === 'error')) process.exit(1)

  const result = generateSwitchBatch(parsed.plan)
  for (const item of result.issues) console.error(`[${item.level === 'error' ? '错误' : '警告'}] ${item.message}`)
  if (result.issues.some((item) => item.level === 'error') || result.configs.length === 0) {
    console.error('规划校验未通过，未写出配置。')
    process.exit(1)
  }

  const outDir = resolveUserPath(opt('-o') ?? 'switch-configs')
  mkdirSync(outDir, { recursive: true })
  for (const item of result.configs) {
    writeFileSync(join(outDir, `${safe(item.hostname)}-默认配置.txt`), item.config)
  }
  const report = [
    '# 交换机批量规划生成报告',
    '',
    `- 规划文件：\`${planPath}\``,
    `- 生成设备：${result.configs.length} 台`,
    `- 待补充：${result.configs.reduce((sum, item) => sum + item.missing.length, 0)} 项`,
    '',
    '| 设备 | 厂商 | 配置文件 | 待补充 |',
    '| --- | --- | --- | --- |',
    ...result.configs.map((item) => `| ${item.hostname} | ${item.vendor} | ${safe(item.hostname)}-默认配置.txt | ${item.missing.length} |`),
    '',
    '未使用端口默认显式生成 `shutdown`；口令、NTP、实际上下联等待补充项必须在刷入前核对。',
    '',
  ]
  writeFileSync(join(outDir, '批量生成报告.md'), report.join('\n'))
  console.log(`已生成 ${result.configs.length} 台交换机配置：${outDir}`)
}

// ———————————————— switch-batch ————————————————

interface BatchRow {
  file: string
  hostname?: string
  vendor?: string
  role?: string
  output?: string
  missing: Array<{ field: string; hint: string }>
  errors: string[]
}

function runSwitchBatch(dir: string): void {
  if (!statSync(dir).isDirectory()) {
    console.error(`switch-batch 需要目录，收到的是文件：${dir}（单份意图请用 switch）`)
    process.exit(1)
  }
  const outDir = resolveUserPath(opt('-o') ?? 'switch-configs')
  const reportPath = resolveUserPath(opt('--report') ?? join(outDir, '待补充清单.md'))
  mkdirSync(outDir, { recursive: true })

  const files = readdirSync(dir)
    .filter((f) => /\.ya?ml$/i.test(f))
    .sort()
  if (files.length === 0) {
    console.error(`目录里没有 .yaml / .yml：${dir}`)
    process.exit(1)
  }

  const rows: BatchRow[] = []
  for (const f of files) {
    const row: BatchRow = { file: f, missing: [], errors: [] }
    try {
      const { intent, issues } = parseSwitchIntent(readFileSync(join(dir, f), 'utf-8'))
      const errors = issues.filter((i) => i.level === 'error')
      const warnings = issues.filter((i) => i.level === 'warn')
      for (const w of warnings) console.error(`[警告] ${f}：${w.message}`)
      if (!intent || errors.length > 0) {
        row.errors = errors.map((e) => e.message)
        if (row.errors.length === 0) row.errors = ['意图解析失败']
        rows.push(row)
        continue
      }
      const full = withBestPracticeDefaults(intent)
      const outPath = join(outDir, `${full.hostname}-默认配置.txt`)
      writeFileSync(outPath, generateSwitchDefaults(full))
      row.hostname = full.hostname
      row.vendor = full.vendor
      row.role = full.role
      row.output = basename(outPath)
      row.missing = collectMissing(full)
    } catch (err) {
      row.errors = [(err as Error).message]
    }
    rows.push(row)
  }

  const ok = rows.filter((r) => r.errors.length === 0)
  const failed = rows.filter((r) => r.errors.length > 0)
  const totalMissing = ok.reduce((n, r) => n + r.missing.length, 0)

  const md: string[] = []
  md.push('# 交换机配置批量生成报告')
  md.push('')
  md.push(`- 意图目录：\`${dir}\``)
  md.push(`- 输出目录：\`${outDir}\``)
  md.push(`- 成功 ${ok.length} 台 / 失败 ${failed.length} 台；待补充合计 ${totalMissing} 项`)
  md.push('')
  md.push('| 意图文件 | 设备 | 厂商 | 角色 | 待补充 | 输出 |')
  md.push('| --- | --- | --- | --- | --- | --- |')
  for (const r of rows) {
    if (r.errors.length > 0) {
      md.push(`| ${r.file} | — | — | — | 失败 | ${r.errors[0]} |`)
      continue
    }
    md.push(`| ${r.file} | ${r.hostname} | ${r.vendor} | ${r.role} | ${r.missing.length} | ${r.output} |`)
  }

  if (failed.length > 0) {
    md.push('')
    md.push('## 失败清单')
    md.push('')
    for (const r of failed) {
      md.push(`### ${r.file}`)
      md.push('')
      for (const e of r.errors) md.push(`- ${e}`)
      md.push('')
    }
  }

  if (totalMissing > 0) {
    md.push('')
    md.push('## 待补充明细')
    md.push('')
    md.push('刷入前必须逐项补齐；生成结果里这些位置写作 `<待补充>`，全文检索即可定位。')
    md.push('')
    for (const r of ok) {
      if (r.missing.length === 0) continue
      md.push(`### ${r.hostname}（${r.missing.length} 项）`)
      md.push('')
      for (const m of r.missing) md.push(`- \`${m.field}\` — ${m.hint}`)
      md.push('')
    }
  }

  writeFileSync(reportPath, md.join('\n'))
  console.log(`已生成 ${ok.length} 台设备的配置 → ${outDir}`)
  console.log(`汇总报告：${reportPath}`)
  if (failed.length > 0) {
    console.error(`失败 ${failed.length} 台，详见报告`)
    process.exit(1)
  }
}

// ———————————————— inspect ————————————————

/**
 * 工作簿结构探测：读 xlsx，说清每张表每列是什么，不产出导入结果。
 * 敏感列只报列名与非空数，样例值不显示。
 */
async function runInspect(target: string): Promise<void> {
  if (extname(target).toLowerCase() !== '.xlsx') {
    console.error(`错误：inspect 只接受 .xlsx（收到 ${basename(target)}）`)
    process.exit(1)
  }
  const sheets = await inspectWorkbook(readFileSync(target))
  if (sheets.length === 0) {
    console.error(`没有可探测的工作表：${target}`)
    process.exit(1)
  }
  writeOut(
    renderInspection(sheets, basename(target)),
    opt('-o'),
    `${basename(target, extname(target))}-结构探测.md`,
  )
}

// ———————————————— switch-role-map ————————————————

/**
 * 角色映射现状 + 模板。
 * 不带 --map 时读内置 1:1 表；带 --map 时以自定义表优先。
 * 这个命令不生成任何配置，只回答“哪些规划角色现在能直接出配置、哪些还缺哪一项”。
 */
function runRoleMap(): void {
  const structures: NetworkStructure[] = ['triple-fused', 'dual-separated', 'triple-separated']
  // 本命令没有位置参数，`--map x` 里的 `--map` 会被当成 file，
  // 所以参数表要重新拼一次，不能直接用 rest
  const argv = [file, ...rest].filter((x): x is string => typeof x === 'string')
  const argOf = (name: string): string | undefined => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv[i + 1] : undefined
  }

  if (argv.includes('--template')) {
    writeOut(roleMapTemplate(), argOf('-o'), 'role-map.yaml')
    return
  }

  const structure = (argOf('--structure') ?? 'triple-fused') as NetworkStructure
  if (!structures.includes(structure)) {
    console.error(`错误：--structure 必须是 ${structures.join(' / ')}`)
    process.exit(1)
  }

  let table: ConfigRoleMapping[] = []
  const mapPath = argOf('--map')
  if (mapPath) {
    const parsed = parseRoleMapYaml(readFileSync(resolveUserPath(mapPath), 'utf-8'))
    for (const i of parsed.issues) console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)
    if (!parsed.mappings) process.exit(1)
    table = parsed.mappings
  }

  writeOut(renderRoleMapReport(structure, table), argOf('-o'), '角色映射现状.md')
}

// ———————————————— switch-ref-audit ————————————————

function runRefAudit(target: string): void {
  const structure = opt('--structure') as NetworkStructure | undefined
  const roleOpt = opt('--role') as SwitchRole | undefined
  const plane = opt('--plane') as NetPlane | undefined
  const aswKind = opt('--asw-kind') as AswKind | undefined
  const collapsed = rest.includes('--collapsed')
  const fromName = rest.includes('--from-name')

  const structures: NetworkStructure[] = ['triple-fused', 'dual-separated', 'triple-separated']
  const bad: string[] = []
  if (!structure || !structures.includes(structure)) bad.push(`--structure 必须是 ${structures.join(' / ')}`)
  if (!fromName && (!roleOpt || !SWITCH_ROLES.includes(roleOpt))) {
    bad.push(`--role 必须是 ${SWITCH_ROLES.join(' / ')}（或用 --from-name 按 sysname 推断）`)
  }
  if (plane && !NET_PLANES.includes(plane)) bad.push(`--plane 必须是 ${NET_PLANES.join(' / ')}`)
  if (aswKind && !ASW_KINDS.includes(aswKind)) bad.push(`--asw-kind 必须是 ${ASW_KINDS.join(' / ')}`)
  if (bad.length > 0) {
    for (const b of bad) console.error(`错误：${b}`)
    console.log(USAGE)
    process.exit(1)
  }

  const files = statSync(target).isDirectory()
    ? readdirSync(target)
        .filter((f) => /\.(txt|cfg|conf)$/i.test(f))
        .sort()
        .map((f) => join(target, f))
    : [target]
  if (files.length === 0) {
    console.error(`没有可核对的配置文本：${target}`)
    process.exit(1)
  }

  const rows: VlanAuditRow[] = []
  let skipped = 0
  for (const f of files) {
    const parsed = parseVrpConfig(readFileSync(f, 'utf-8'))
    const inferred = fromName ? roleFromSysname(parsed.sysname) : roleOpt
    if (!inferred) {
      console.error(`[跳过] ${basename(f)}：sysname「${parsed.sysname ?? '缺失'}」推断不出角色`)
      skipped++
      continue
    }
    rows.push({
      source: basename(f),
      sysname: parsed.sysname,
      role: inferred,
      audit: auditVlans(parsed, { structure: structure!, role: inferred, plane, aswKind, collapsed }),
    })
  }
  if (rows.length === 0) {
    console.error(`全部 ${skipped} 份都推断不出角色，未生成报告`)
    process.exit(1)
  }

  const report = renderVlanAudit(rows, {
    structure: structure!,
    role: roleOpt ?? rows[0].role,
    plane,
    aswKind,
    collapsed,
  })
  writeOut(report, opt('-o'), 'VLAN归属核对.md')
  const diff = rows.filter(
    (r) => !r.audit.noOverlap && r.audit.missing.length + r.audit.extra.length + r.audit.undeclaredVlanif.length > 0,
  )
  // 零交集的设备单列“需人工判定”，不计入差异数：混进来会变成“去补一堆本不该存在的 VLAN”
  const unresolved = rows.filter((r) => r.audit.noOverlap)
  console.log(
    `核对 ${rows.length} 份配置，${diff.length} 份存在差异` +
      (unresolved.length > 0 ? `，${unresolved.length} 份需人工判定（未终结任何目录内 VLAN）` : '') +
      (skipped > 0 ? `，跳过 ${skipped} 份` : ''),
  )
}

// ———————————————— scan ————————————————

/** 允许扫描的文本后缀；xlsx 单独走工作簿扫描 */
const TEXT_EXTS = new Set(['.txt', '.cfg', '.conf', '.yaml', '.yml', '.csv', '.md', '.json', '.env'])

async function runScan(targets: string[]): Promise<void> {
  if (targets.length === 0) {
    console.error('错误：scan 需要至少一个文件或目录路径')
    console.log(USAGE)
    process.exit(1)
  }
  const wordlistPath = opt('--wordlist')
  if (rest.includes('--wordlist') && !wordlistPath) {
    console.error('错误：--wordlist 需要仓库外词表文件路径')
    process.exit(1)
  }
  const customerWords = wordlistPath
    ? parseCustomerWordlist(readFileSync(resolveUserPath(wordlistPath), 'utf-8'))
    : []

  const files: string[] = []
  for (const t of targets) {
    const p = resolveUserPath(t)
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p).sort()) {
        const full = join(p, f)
        if (statSync(full).isFile() && (TEXT_EXTS.has(extname(f).toLowerCase()) || extname(f).toLowerCase() === '.xlsx')) {
          files.push(full)
        }
      }
    } else {
      files.push(p)
    }
  }
  if (files.length === 0) {
    console.error('没有可扫描的文件（支持 .xlsx / .txt / .cfg / .yaml / .csv / .md / .json / .env）')
    process.exit(1)
  }

  const results: ScanSourceResult[] = []
  for (const f of files) {
    const name = basename(f)
    if (extname(f).toLowerCase() === '.xlsx') {
      const sheets = await scanWorkbook(new Uint8Array(readFileSync(f)), customerWords)
      if (sheets.length === 0) results.push({ source: name, hits: [] })
      else for (const s of sheets) results.push({ source: `${name}#${s.source}`, hits: s.hits, columns: s.columns })
    } else {
      const text = readFileSync(f, 'utf-8')
      const hits = scanText(text)
      if (customerWords.length > 0) {
        // 锁文件完整性哈希是随机字符，不是客户资料；只屏蔽词表匹配，其余内容与其他规则仍扫描。
        const customerText = name === 'package-lock.json'
          ? text.replace(/("integrity"\s*:\s*")[^"]*(")/g, '$1$2')
          : text
        hits.push(...scanCustomerWords(customerText, customerWords))
        hits.sort((a, b) => a.line - b.line || a.column - b.column)
      }
      results.push({ source: name, hits })
    }
  }

  const report = renderScanReport(results)
  writeOut(report, opt('-o'), '敏感值自查报告.md')
  const { hits, columns } = totalFindings(results)
  console.log(`扫描 ${files.length} 份材料：内容命中 ${hits} 处，敏感列 ${columns} 个`)
  // 默认不阻断：口令是配置的正常输入（产物明文，见 docs/规划数据与口令处理-v2.md）。
  // 只有显式 --strict 才把命中当检查失败，用来挂提交前钩子。
  if ((hits > 0 || columns > 0) && rest.includes('--strict') && !rest.includes('--allow')) {
    console.error('存在敏感值：先确认这些材料没有进仓库（口令进了 git 历史就取不回来了）')
    process.exit(1)
  }
}

// ———————————————— import ————————————————

/**
 * `--columns plane=1,vlan=2,...` → { plane: 1, vlan: 2 }
 * 列号按 Excel 原列号，不按“相对表头的偏移”：规划表常有合并标题行与分组列，
 * 用偏移量迟早错一列，而错一列的后果是把型号写进 SN 里。
 */
function parseColumns(text: string | undefined): Record<string, number> | undefined {
  if (!text) return undefined
  const out: Record<string, number> = {}
  for (const part of text.split(',')) {
    const [field, raw] = part.split('=').map((s) => s.trim())
    const col = Number(raw)
    if (!field || !Number.isInteger(col) || col < 1) return undefined
    out[field] = col
  }
  return Object.keys(out).length > 0 ? out : undefined
}

async function runImport(target: string): Promise<void> {
  const kind = opt('--kind')
  if (kind !== 'networks' && kind !== 'devices') {
    console.error('需要 --kind networks|devices（网段规划 / 设备台账）')
    process.exit(1)
  }
  const columns = parseColumns(opt('--columns'))
  if (!columns) {
    console.error('需要 --columns 字段=列号,...（列号按 Excel 原列号，A=1）')
    process.exit(1)
  }
  const headerRow = Number(opt('--header') ?? 1)
  if (!Number.isInteger(headerRow) || headerRow < 1) {
    console.error('--header 必须是 ≥1 的整数')
    process.exit(1)
  }

  const spec = { sheet: opt('--sheet') ?? 'Sheet1', headerRow, columns }
  const data = new Uint8Array(readFileSync(resolveUserPath(target)))

  let segments: NetworkSegment[] = []
  let devices: Device[] = []
  let issues: ValidationIssue[] = []
  let notes: string[] = []
  if (kind === 'networks') {
    const r = await importNetworks(data, spec)
    segments = r.rows
    issues = r.issues
    notes = r.notes
  } else {
    const r = await importDevices(data, spec)
    devices = r.rows
    issues = r.issues
    notes = r.notes
  }

  for (const n of notes) console.log(`[说明] ${n}`)
  for (const i of issues) console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)
  console.log(`读入 ${kind === 'networks' ? segments.length : devices.length} 行（${kind === 'networks' ? '网段' : '设备'}）`)
  if (issues.some((i) => i.level === 'error')) {
    console.error('存在错误，未写出任何文件')
    process.exit(1)
  }

  const projectPath = opt('--project')
  if (!projectPath) {
    console.log('未给 --project：本次只解析、不落盘。确认列映射无误后再带 --project 合并到项目')
    return
  }

  const parsed = parseProject(readFileSync(resolveUserPath(projectPath), 'utf-8'))
  for (const i of parsed.issues) console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)
  if (!parsed.project) {
    console.error(`原项目校验不通过，未合并：${projectPath}`)
    process.exit(1)
  }

  const merged = kind === 'networks'
    ? mergeIntoProject(parsed.project, { networks: segments })
    : mergeIntoProject(parsed.project, { devices })
  for (const n of merged.notes) console.log(`[说明] ${n}`)
  for (const i of merged.issues) console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)

  // 合并后再跑一次全量校验：导入进来的网段可能网关不在网段内、设备可能越界机柜，
  // 这些只有并进项目才能判定。有 error 就不写文件。
  const finalIssues = validateProject(merged.project)
  for (const i of finalIssues) console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)
  if (merged.issues.some((i) => i.level === 'error') || finalIssues.some((i) => i.level === 'error')) {
    console.error('合并后校验不通过，未写出（宁可报错，不给半份对不上的文件）')
    process.exit(1)
  }

  // 默认另存而不是原地改：导入表列映射经常要试两遍，覆盖原文件就没有回头路
  const out = opt('-o') ?? `${safe(merged.project.name)}-imported.yaml`
  writeFileSync(resolveUserPath(out), projectToYaml(merged.project))
  console.log(`已写出：${out}（原项目文件未改动）`)
}

function runImportTemplate(kind: string): void {
  if (kind !== 'networks' && kind !== 'devices') {
    console.error('用法：rdesign import-template networks|devices')
    process.exit(1)
  }
  const text = mappingTemplate(kind)
  const out = opt('-o')
  // 模板默认打到 stdout：它是给人改列号用的草稿，直接落盘反而多一个要清理的文件
  if (!out || out === '-') {
    process.stdout.write(text + '\n')
    return
  }
  writeFileSync(resolveUserPath(out), text)
  console.log(`已写出：${out}`)
}

/**
 * v2 环境配置检查：读采集 JSON → 跑规则 → 写报告。
 *
 * 只读采集文件本身，不连被测主机、不执行任何远程命令——采集是
 * `scripts/collect/collect-env.sh` 在目标机上跑的事，CLI 只做判定与排版。
 *
 * 退出码：有阻断项，或存在 error/warn 级的未采集项时返回 1。
 * 「数据不完整」也卡住是刻意的：验收时缺一项没采集，与该项不合格一样不能放行。
 */
function runEnvCheck(factsPath: string) {
  const { facts, issues } = parseEnvFacts(readFileSync(factsPath, 'utf-8'))
  for (const i of issues) {
    console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.path ? `${i.path}：` : ''}${i.message}`)
  }
  if (!facts) process.exit(1)

  // 台账是可选的：给了才能做「主机名一致」「盘数一致」两项
  let planned: ReturnType<typeof plannedFromProject>
  let projectName: string | undefined
  const projectPath = opt('--project')
  if (projectPath) {
    const parsed = parseProject(readFileSync(resolveUserPath(projectPath), 'utf-8'))
    for (const i of parsed.issues) {
      console.error(`[${i.level === 'error' ? '错误' : '警告'}] ${i.message}`)
    }
    if (!parsed.project) process.exit(1)
    projectName = parsed.project.name
    const host = facts.collector?.host ?? ''
    planned = plannedFromProject(parsed.project, host)
    if (!planned) {
      console.error(`[提示] 台账里没有主机名为 ${host || '(空)'} 的设备，依赖台账的检查项标为不适用`)
    }
  }

  const results = runEnvChecks(facts, { planned })
  const summary = summarizeEnvChecks(results)
  const md = renderEnvReport(facts, results, {
    source: basename(factsPath),
    projectName,
    issues,
  })

  console.error(
    `[结论] ${ENV_VERDICT_LABEL[summary.verdict]}（通过 ${summary.pass} / 阻断 ${summary.fail} / 提醒 ${summary.warn} / 记录 ${summary.recorded} / 未采集 ${summary.notCollected} / 不适用 ${summary.notApplicable}）`,
  )
  writeOut(md, opt('-o'), `环境检查-${safe(facts.collector?.host ?? 'unknown')}.md`)

  if (summary.fail > 0 || summary.verdict === 'incomplete') process.exit(1)
}

function writeOut(content: string, out: string | undefined, defaultName: string) {
  if (out === '-') {
    process.stdout.write(content + '\n')
    return
  }
  const target = out ?? defaultName
  writeFileSync(resolveUserPath(target), content)
  console.log(`已写出：${target}`)
}

const safe = (s: string) => basename(s).replace(/[\\/:*?"<>|]/g, '_')

main().catch((e) => {
  console.error(`执行失败：${e.message}`)
  process.exit(1)
})
