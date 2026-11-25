// 主机名规则 —— 由真实 LLD 反推，不做臆造
//
// 实证来源：
//  · LLD-A LLD「服务器设备信息表」主机名列：master1-a01-01u-101-xx、xgw1-a01-02u-101-xx、
//    computer1-a02-04u-101-xx、ebs1-a02-05u-101-xx、oss1-a02-06u-101-xx
//    → 结构为 <角色><序号>-<机柜>-<U位>-<机房>-<站点>，全部小写。
//  · LLD-C「设备命名规范」：设备命名由 角色、机柜号、U位、区域、机房、Region、城市
//    组成，样例 ASW1_1-A01-40U-roomA-001-siteA。
//
// RJ 的硬规定（2026-11-23）：服务器主机名必须全小写。因此这里把「小写」定为 error 级校验，
// 并提供 normalizeServerHostname 供表单在输入时归一（可见的即时变化，不是静默改名）。
// 交换机名不受此约束：它按 switch/naming.ts 的 <角色>[-<用途>]-<组>.<序号>，大小写有含义（ASW-StorMgmt-1.1）。

/** 服务器主机名规范的一句话说明，供 UI 提示与文档引用 */
export const SERVER_HOSTNAME_RULE =
  '<角色><序号>-<机柜>-<U位>-<机房>-<站点>，全小写；例如 master1-a01-01u-101-xx'

/** 单段 label 与整体长度上限（RFC 1123 / DNS） */
const LABEL_MAX = 63
const TOTAL_MAX = 253

/** 合法主机名字符（小写）：字母、数字、连字符，段间用点 */
const HOSTNAME_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/

/**
 * 表单输入归一：去空格、下划线转连字符、压掉重复连字符、去首尾连字符、转小写。
 * 只做「可见的书写规范化」，不改语义（不动角色前缀与序号）。
 */
export function normalizeServerHostname(name: string): string {
  return (name ?? '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
}

/**
 * 表单输入过程中的即时归一：只转小写、空格转连字符，**不修剪尾部连字符**。
 * 否则用户输入 `master-` 会被立刻吃成 `master`，连字符永远打不进去。
 */
export function asHostnameInput(value: string): string {
  return (value ?? '').replace(/\s+/g, '-').toLowerCase()
}

/** 是否为合法的小写主机名（不区分长度以外的语义） */
export function isValidServerHostname(name: string): boolean {
  return HOSTNAME_RE.test((name ?? '').trim())
}

/** 名字里是否含大写字母（最常见的错法，单独给出可操作的修改建议） */
export function hasUppercase(name: string): boolean {
  return /[A-Z]/.test(name ?? '')
}

/**
 * 主机名里是否写着「这个机柜 + 这个 U 位」。
 *
 * 用途只有一个：上架图里把设备拖到别的柜/U 位之后，名字不会跟着改。
 * `<角色><序号>-<机柜>-<U位>-<机房>-<站点>` 里带着位置，改位置不改名就是交付物里的
 * 自相矛盾（LLD 主机名列写 a01-01u，设备实际装在 a02-U20）。这里只做「能不能对上」的
 * 判定并让界面点名，**不自动改名字**：机柜/机房/站点段怎么缩写是项目口径，猜错就改坏了。
 *
 * 只认分段精确匹配：`a01` 不等于 `a011`，`01u` 与 `1u` 视为同一个 U 位（LLD 有补零写法）。
 */
export function hostnameEncodesSlot(name: string, rackName: string, u: number): boolean {
  const raw = (name ?? '').trim().toLowerCase()
  const rack = (rackName ?? '').trim().toLowerCase()
  if (!raw || !rack || !Number.isInteger(u)) return false
  const parts = raw.split('-')
  if (!parts.includes(rack)) return false
  return parts.some((p) => {
    const m = /^0*(\d+)u$/.exec(p)
    return m !== null && Number(m[1]) === u
  })
}

/**
 * 服务器主机名问题清单；空数组表示合规。
 * 文案面向用户：直接给出「改成什么」，不只说「不合法」。
 */
export function serverHostnameIssues(name: string): string[] {
  const raw = (name ?? '').trim()
  if (!raw) return ['服务器主机名为空']
  const issues: string[] = []
  const lower = normalizeServerHostname(raw)

  if (hasUppercase(raw)) {
    issues.push(`服务器主机名必须全小写：${raw} → ${lower}`)
  }
  if (/[\u4e00-\u9fa5]/.test(raw)) {
    issues.push(`服务器主机名不能含中文：${raw}`)
  }
  if (/[^A-Za-z0-9.\-_]/.test(raw)) {
    issues.push(`服务器主机名含非法字符（只允许字母、数字、连字符、点）：${raw}`)
  }
  if (/[_\s]/.test(raw)) {
    const fixed = normalizeServerHostname(raw)
    issues.push(`服务器主机名不能含下划线或空格（规范写法 ${fixed}）`)
  }
  if (raw !== lower && !issues.length) {
    issues.push(`服务器主机名应为规范写法 ${lower}`)
  }
  if (/^-|-$/.test(raw) || /\.\./.test(raw)) {
    issues.push(`服务器主机名不能以连字符开头/结尾，也不能出现连续的点：${raw}`)
  }
  const labels = raw.split('.')
  if (labels.some((l) => l.length > LABEL_MAX)) {
    issues.push(`服务器主机名单段超过 ${LABEL_MAX} 个字符：${raw}`)
  }
  if (raw.length > TOTAL_MAX) {
    issues.push(`服务器主机名超过 ${TOTAL_MAX} 个字符：${raw}`)
  }
  if (!issues.length && !isValidServerHostname(raw)) {
    issues.push(`服务器主机名不符合主机名规则：${raw}（应为 ${SERVER_HOSTNAME_RULE}）`)
  }
  return issues
}
