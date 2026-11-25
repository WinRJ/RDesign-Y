// 敏感值自查 —— 只读检测，不产出副本、不改原文件
//
// 定位：提交前的自查工具。它只回答一个问题——「这堆材料里有没有口令类值、在第几行」，
// 用来确认「含真实口令的原始文件没被放进仓库」。它不决定、也不执行任何替换：
// 按 v2 规则（docs/规划数据与口令处理-v2.md），口令原样进意图、明文进配置，不做脱敏。
//
// 硬约束：
//  1. 命中值绝不回显：preview 只有字段名与固定掩码，连原值长度都不泄露（报告可能被分享）。
//  2. 占位符不算命中：`<待补充>`、`******`、`${ENV}` 这类明确无值写法跳过，避免清单噪音。
//  3. 只做确定性文本匹配，不靠模型判断——同一份文件每次结果必须一致。
//
// 规则来源：参考规划里的真实配置样例（华为 `$1c$` / H3C `%^%#` / Cisco `5`、`9`）、
// 客户甲存储地址规划里出现过的 token 与连接串形态、以及通用密钥材料特征。

/** 敏感值类别；报告里用它决定处置方式（丢弃 / 替换 / 联系提供方） */
export type SecretKind =
  | 'cipher-hash' // 设备侧可逆/不可逆密文（$1c$ / %^%# / Cisco 5|9）
  | 'plain-password' // 明文口令（password xxx、cipher 后跟明文）
  | 'token' // 访问令牌 / Bearer
  | 'apikey' // AK/SK
  | 'private-key' // 私钥材料
  | 'snmp-community' // SNMPv2c 团体名
  | 'connection-string' // 带凭据的连接串
  | 'customer-word' // 仓库外客户词表命中

/** 类别 → 中文说明（报告与 UI 共用，避免两处写不同说法） */
export const SECRET_KIND_LABEL: Record<SecretKind, string> = {
  'cipher-hash': '设备密文',
  'plain-password': '明文口令',
  token: '访问令牌',
  apikey: '访问密钥（AK/SK）',
  'private-key': '私钥材料',
  'snmp-community': 'SNMP 团体名',
  'connection-string': '带凭据连接串',
  'customer-word': '客户词表',
}

/**
 * 处置建议：注意这里说的是「提交前怎么处理这份材料」，不是脱敏动作——
 * v2 下口令原样使用（docs/规划数据与口令处理-v2.md）。
 */
export const SECRET_KIND_ACTION: Record<SecretKind, string> = {
  'cipher-hash': '保留原值（配置里本就是密文形态）；确认材料不进仓库',
  'plain-password': '保留原值，生成配置时明文输出；确认材料不进仓库',
  token: '与交换机配置无关，不入结构',
  apikey: '与交换机配置无关，不入结构',
  'private-key': '与交换机配置无关，不入结构',
  'snmp-community': '保留原值（v2c 配置需要它）',
  'connection-string': '保留原值；确认材料不进仓库',
  'customer-word': '替换为代号；真实词表保留在仓库外',
}

export interface SecretRule {
  id: string
  kind: SecretKind
  describe: string
  /** 命中后显示的固定掩码；绝不拼接原值 */
  mask: string
  re: RegExp
}

/**
 * 检测规则表。顺序即报告顺序；正则一律带长度下限，避免把 `password:` 这类空值当成命中。
 * 新增规则必须同时补「命中的样例」与「不该命中的样例」两条测试。
 */
export const SECRET_RULES: SecretRule[] = [
  {
    id: 'huawei-cipher',
    kind: 'cipher-hash',
    describe: '华为 VRP 密文（$1c$ 开头）',
    mask: '$1c$****',
    // 真实样例：local-user netadmin password irreversible-cipher $1c$.... 字符集为 base64 变体
    re: /\$1c\$[A-Za-z0-9+/=$*!.-]{8,}/g,
  },
  {
    id: 'h3c-cipher',
    kind: 'cipher-hash',
    describe: 'H3C Comware 密文（%^%# 包裹）',
    mask: '%^%#****%^%#',
    re: /%\^%#[^\s%]{4,}%\^%#/g,
  },
  {
    id: 'cisco-secret',
    kind: 'cipher-hash',
    describe: 'Cisco 类型 5/7/9 密文',
    mask: '****',
    re: /\b(?:password|secret)\s+[579]\s+[^\s]{4,}/gi,
  },
  {
    id: 'cipher-keyword',
    kind: 'plain-password',
    describe: 'password/cipher 关键字后跟口令值',
    mask: '****',
    // 覆盖 `password cipher xxx`、`set authentication password simple xxx`、`password: xxx`
    re: /\b(?:password|passwd|pwd)\s*(?:cipher|simple|irreversible-cipher)?\s*[:=：]?\s*([^\s,;]{4,})/gi,
  },
  {
    id: 'cn-password',
    kind: 'plain-password',
    describe: '中文「密码 / 口令 / 密钥：值」写法',
    mask: '****',
    // 真实表格里常见「页面密码：root/xxx」这种写法；值必须是 ASCII 串，
    // 否则「密码：必须 12 位」这类制度说明会被误报成口令
    re: /(?:密码|口令|密钥|凭据)\s*[:：=]\s*([A-Za-z0-9!@#$%^&*()_+.\/~-]{2,})/g,
  },
  {
    id: 'token',
    kind: 'token',
    describe: 'token / Bearer 令牌',
    mask: '****',
    re: /\b(?:access[_-]?token|auth[_-]?token|token|bearer)\b\s*[:=]?\s*([A-Za-z0-9._~+/=-]{12,})/gi,
  },
  {
    id: 'apikey',
    kind: 'apikey',
    describe: 'AK/SK 密钥对',
    mask: '****',
    re: /\b(?:access[_-]?key(?:[_-]?(?:id|secret))?|secret[_-]?key|api[_-]?key|ak|sk)\b\s*[:=]\s*([A-Za-z0-9/+._-]{8,})/gi,
  },
  {
    id: 'private-key',
    kind: 'private-key',
    describe: 'PEM 私钥块',
    mask: '-----BEGIN PRIVATE KEY----- ****',
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  },
  {
    id: 'snmp-community',
    kind: 'snmp-community',
    describe: 'SNMPv2c 团体名',
    mask: '****',
    // 只认带 read/write 后跟值的写法：`snmp-agent community read`（无值）不算命中
    re: /\bsnmp-agent\s+community\s+(?:(?:read|write)\s+)?(?:cipher\s+)?((?!read\b)(?!write\b)[^\s]{4,})/gi,
  },
  {
    id: 'connection-string',
    kind: 'connection-string',
    describe: '带凭据的连接串',
    mask: '<scheme>://****',
    // 只认带 user:pass@ 的连接串；不带凭据的 URL 不算敏感
    re: /\b(?:mysql|mariadb|postgres(?:ql)?|redis|mongodb(?:\+srv)?|amqp|ldap|jdbc:[a-z]+):\/\/[^\s:@/]+:[^\s@/]+@[^\s]+/gi,
  },
]

/**
 * 是否为「明确无值」的占位写法。
 * 这些不算命中：`<待补充>`、`******`、`${DB_PASSWORD}`、`{{ password }}`、`<your-password>`。
 */
export function isPlaceholderValue(value: string): boolean {
  const v = (value ?? '').trim()
  if (!v) return true
  if (v.startsWith('<') && v.endsWith('>')) return true
  if (/^\*+$/.test(v)) return true
  if (/^\$\{[^}]*\}$/.test(v)) return true
  if (/^\{\{[^}]*\}\}$/.test(v)) return true
  if (/^(?:x{1,6}|X{1,6})$/.test(v)) return true
  if (/^(?:none|null|nil|n\/a|待补充|待填|未填写)$/i.test(v)) return true
  return false
}

/** 一次命中。行号/列号用于定位，preview 为安全预览（不含原值） */
export interface SecretHit {
  /** 1 起始的行号（文本）或表格行号 */
  line: number
  /** 1 起始的列号；文本命中时是字符列，表格命中时是列序 */
  column: number
  kind: SecretKind
  ruleId: string
  describe: string
  /** 命中值前面的字段名（能判定时），如 password / token */
  field?: string
  /** 安全预览：字段名 + 固定掩码，无原值 */
  preview: string
}

/**
 * 取命中位置前面最近的「标识符=」片段，作为字段名提示。
 * 跳过 `cipher` / `simple` / `read` 这类算法与权限关键字，避免把
 * `password irreversible-cipher $1c$…` 的字段名报成 `irreversible-cipher`。
 */
const FIELD_STOP_WORDS = new Set(['cipher', 'irreversible-cipher', 'simple', 'read', 'write', 'bearer'])

function fieldBefore(line: string, index: number): string | undefined {
  let head = line.slice(0, Math.max(0, index))
  for (let depth = 0; depth < 3; depth++) {
    const m = /([A-Za-z_][A-Za-z0-9_.-]{1,40})\s*[:=：]?\s*$/.exec(head)
    if (!m) return undefined
    if (!FIELD_STOP_WORDS.has(m[1].toLowerCase())) return m[1]
    head = head.slice(0, m.index)
  }
  return undefined
}

/** 解析仓库外客户词表：UTF-8 文本，每行一词，忽略空行、注释与重复项。 */
export function parseCustomerWordlist(text: string): string[] {
  return [
    ...new Set(
      (text ?? '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#')),
    ),
  ]
}

/**
 * 扫描客户词表。只报告位置与固定掩码，不把词表词写进命中对象或报告。
 * 同一行同一词只报第一处；不同词分别计数。
 */
export function scanCustomerWords(text: string, customerWords: string[]): SecretHit[] {
  const hits: SecretHit[] = []
  const words = [...new Set(customerWords.map((word) => word.trim()).filter((word) => word && !word.startsWith('#')))]
  for (const [i, line] of (text ?? '').split(/\r?\n/).entries()) {
    for (const word of words) {
      const index = line.indexOf(word)
      if (index < 0) continue
      hits.push({
        line: i + 1,
        column: index + 1,
        kind: 'customer-word',
        ruleId: 'customer-word',
        describe: '客户词表命中',
        preview: '****',
      })
    }
  }
  return hits.sort((a, b) => a.line - b.line || a.column - b.column)
}

/**
 * 扫描一段文本（多行）。同一行同一口令规则只报第一处，避免一份口令刷出十几条。
 * 命中值不回显：preview 由「规则掩码」拼成。未传客户词表时行为与原来一致。
 */
export function scanText(text: string, customerWords: string[] = []): SecretHit[] {
  const hits: SecretHit[] = []
  const lines = (text ?? '').split(/\r?\n/)

  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    const lineHits: SecretHit[] = []
    // 注释行里出现 `<待补充>` 之类说明不算；但注释里出现真实密文仍要报（配置文件常把它注释掉）
    for (const rule of SECRET_RULES) {
      rule.re.lastIndex = 0
      const m = rule.re.exec(line)
      if (!m) continue
      const raw = m[0]
      const value = m[1] ?? raw
      if (isPlaceholderValue(value)) continue
      const field = fieldBefore(line, m.index)
      lineHits.push({
        line: i + 1,
        column: m.index + 1,
        kind: rule.kind,
        ruleId: rule.id,
        describe: rule.describe,
        field,
        preview: field ? `${field}=${rule.mask}` : rule.mask,
      })
    }
    // 同一行已有更精确的规则命中时，丢掉通用的 `password xxx` 命中 —— 否则一行密文会报两条，
    // 报告显得比实际严重，反而掩盖真实问题。
    const specific = lineHits.filter((h) => h.ruleId !== 'cipher-keyword')
    hits.push(...(specific.length > 0 ? specific : lineHits))
  }
  if (customerWords.length > 0) hits.push(...scanCustomerWords(text, customerWords))

  return hits.sort((a, b) => a.line - b.line || a.column - b.column)
}

/** 一行的单元格：用于表格扫描（不依赖 ExcelJS 类型，测试可直接构造） */
export interface ScanRow {
  /** 表格行号（1 起始） */
  row: number
  cells: string[]
  /** 可选工作表名，报告里带上便于定位 */
  sheet?: string
}

/** 扫描表格行；列号来自单元格序号，便于直接在 Excel 里定位 */
export function scanRows(rows: ScanRow[], customerWords: string[] = []): SecretHit[] {
  const hits: SecretHit[] = []
  for (const r of rows) {
    for (const [ci, cell] of r.cells.entries()) {
      if (!cell) continue
      for (const hit of scanText(String(cell), customerWords)) {
        hits.push({ ...hit, line: r.row, column: ci + 1 })
      }
    }
  }
  return hits
}

/** 命中数量按类别汇总，供报告抬头 */
export function countByKind(hits: SecretHit[]): Array<{ kind: SecretKind; count: number }> {
  const map = new Map<SecretKind, number>()
  for (const h of hits) map.set(h.kind, (map.get(h.kind) ?? 0) + 1)
  return [...map.entries()]
    .map(([kind, count]) => ({ kind, count }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind))
}

/** 单份材料的扫描结果 */
export interface ScanSourceResult {
  /** 材料名（文件名或工作表名） */
  source: string
  hits: SecretHit[]
  /** 表头命中的敏感列；表格才有 */
  columns?: SensitiveColumn[]
}

/**
 * 敏感列表头关键词。
 * 为什么必须有这一层：真实规划表的列名是「操作系统用户名/密码」「带外账号/密码」，
 * 单元格里只有 `root/xxxx` 这样的裸值——内容匹配永远抓不到，只有认表头才能整列丢弃。
 */
export const SECRET_HEADER_RE = /密码|口令|密钥|凭据|token|secret|password|passwd|pwd|api[_-]?key/i

export interface SensitiveColumn {
  /** 列序（1 起始，对应 Excel 的列号） */
  column: number
  /** 表头原文 */
  header: string
  /** 表头所在行（同一列出现多次重复表头时取最后一次） */
  headerRow: number
  kind: SecretKind
  /** 表头下方非空且非表头的单元格数 */
  dataCells: number
  /** 其中未被内容规则命中的样例行号（最多 5 个）：这些是「看不出是密码」的裸值，最危险 */
  sampleRows: number[]
}

function kindOfHeader(header: string): SecretKind {
  if (/token/i.test(header)) return 'token'
  if (/密钥|secret|api[_-]?key|access[_-]?key/i.test(header)) return 'apikey'
  return 'plain-password'
}

/**
 * 识别敏感列。逐列找「表头命中」的行，取最后一次出现作为表头，
 * 其下方非空、且本身不是表头的单元格计为数据格。
 */
export function detectSensitiveColumns(rows: ScanRow[]): SensitiveColumn[] {
  const byColumn = new Map<number, { header: string; headerRow: number }>()
  for (const r of rows) {
    for (const [ci, cell] of r.cells.entries()) {
      const text = (cell ?? '').trim()
      if (!text || text.length > 40) continue // 表头不会是一整段说明
      if (!SECRET_HEADER_RE.test(text)) continue
      const column = ci + 1
      const prev = byColumn.get(column)
      // 同一列反复出现表头（分块表格），用最后一块
      if (!prev || r.row > prev.headerRow) byColumn.set(column, { header: text, headerRow: r.row })
    }
  }

  const out: SensitiveColumn[] = []
  for (const [column, { header, headerRow }] of [...byColumn.entries()].sort((a, b) => a[0] - b[0])) {
    let dataCells = 0
    const sampleRows: number[] = []
    for (const r of rows) {
      if (r.row <= headerRow) continue
      const text = (r.cells[column - 1] ?? '').trim()
      if (!text) continue
      if (SECRET_HEADER_RE.test(text) && text.length <= 40) continue // 下一块表头
      dataCells++
      if (sampleRows.length < 5) sampleRows.push(r.row)
    }
    out.push({ column, header, headerRow, kind: kindOfHeader(header), dataCells, sampleRows })
  }
  return out
}

/** 内容命中 + 敏感列合计，用于退出码与报告抬头 */
export function totalFindings(results: ScanSourceResult[]): { hits: number; columns: number } {
  return {
    hits: results.reduce((n, r) => n + r.hits.length, 0),
    columns: results.reduce((n, r) => n + (r.columns?.length ?? 0), 0),
  }
}

/**
 * 生成 markdown 报告。
 * 只写「位置 + 类别 + 字段名 + 掩码」，不写原值——报告本身可以进仓库。
 */
export function renderScanReport(results: ScanSourceResult[]): string {
  const { hits: totalHits, columns: totalColumns } = totalFindings(results)
  const out: string[] = []
  out.push('# 敏感值自查报告')
  out.push('')
  out.push('只读检测：未修改任何原文件，也未产出任何副本。命中值一律不回显（报告本身可以被分享）。')
  out.push('')
  out.push(`- 扫描材料：${results.length} 份`)
  out.push(`- 内容命中：${totalHits} 处`)
  out.push(`- 敏感列：${totalColumns} 个`)
  if (totalHits === 0 && totalColumns === 0) {
    out.push('')
    out.push('未发现敏感值。')
    return out.join('\n')
  }

  const kinds = countByKind(results.flatMap((r) => r.hits))
  if (kinds.length > 0) {
    out.push('')
    out.push('## 内容命中（按类别）')
    out.push('')
    out.push('| 类别 | 命中数 | 处置 |')
    out.push('| --- | --- | --- |')
    for (const { kind, count } of kinds) {
      out.push(`| ${SECRET_KIND_LABEL[kind]} | ${count} | ${SECRET_KIND_ACTION[kind]} |`)
    }
  }

  const cols = results.flatMap((r) => (r.columns ?? []).map((c) => ({ source: r.source, ...c })))
  if (cols.length > 0) {
    out.push('')
    out.push('## 敏感列（按表头识别）')
    out.push('')
    out.push('单元格里只有裸值（如 `root/xxxx`），内容匹配抓不到，只能认表头看整列。')
    out.push('')
    out.push('| 材料 | 列 | 表头 | 类别 | 非空数据格 | 样例行号 | 处置 |')
    out.push('| --- | --- | --- | --- | --- | --- | --- |')
    for (const c of cols) {
      out.push(
        `| ${c.source} | 第 ${c.column} 列 | ${c.header} | ${SECRET_KIND_LABEL[c.kind]} | ${c.dataCells} | ${
          c.sampleRows.length > 0 ? c.sampleRows.join(' / ') : '—'
        } | ${SECRET_KIND_ACTION[c.kind]} |`,
      )
    }
  }

  for (const r of results) {
    if (r.hits.length === 0) continue
    out.push('')
    out.push(`## ${r.source} 的内容命中`)
    out.push('')
    out.push('| 位置 | 类别 | 规则 | 字段 | 安全预览 |')
    out.push('| --- | --- | --- | --- | --- |')
    for (const h of r.hits) {
      out.push(
        `| 第 ${h.line} 行第 ${h.column} 列 | ${SECRET_KIND_LABEL[h.kind]} | ${h.describe} | ${h.field ?? '—'} | \`${h.preview}\` |`,
      )
    }
  }

  out.push('')
  out.push('## 怎么处理')
  out.push('')
  out.push('1. **这些值不用脱敏**：导入后原样进入意图，生成配置时明文输出——施工要能直接粘贴执行。')
  out.push('2. 要确认的只有一件事：**含这些值的原始材料不进仓库**。口令进了 git 历史，删掉 commit 也取不回来。')
  out.push('3. 原始文件放仓库外；本报告只含位置与字段名，可以入库。')
  out.push('4. 需要挂到提交前检查时用 `--strict`：有命中即退出码 1。')
  return out.join('\n')
}
