// 配置文本输出工具 —— 五厂商生成器共用，保证分节、缩进、待补充清单样式一致
//
// 约定：
//  · 注释一律独占一行，行内不写注释（华为/H3C/锐捷等设备粘贴时行内注释会报错）
//  · 分节用 “# ---- 标题 ----” 包裹，便于人工定位与后续 diff
//  · 未提供参数输出 <待补充>，文件末尾统一列清单，避免“看着像配好了”

import { TODO, collectMissing, usesBestPracticeVlans } from './presets'
import { ROLE_LABEL, STRUCTURE_LABEL, VENDOR_LABEL, type SwitchIntent } from './types'

export const SEP = '#'

/** 行缓冲器；链式调用，最后 toString() */
export class CfgWriter {
  private readonly buf: string[] = []
  private readonly stack: number[] = []
  private depth = 0

  /** 追加若干行（自动套用当前缩进） */
  add(...lines: string[]): this {
    for (const l of lines) this.buf.push(this.depth ? ' '.repeat(this.depth) + l : l)
    return this
  }

  /** 空行 */
  blank(): this {
    this.buf.push('')
    return this
  }

  /** 独占一行的注释（多行自动逐行加 #） */
  comment(...lines: string[]): this {
    for (const l of lines) this.buf.push(l ? `# ${l}` : '#')
    return this
  }

  /** 分节头： # / # ---- 标题 ---- / # */
  section(title: string): this {
    this.buf.push(SEP, `# ---- ${title} ----`, SEP)
    return this
  }

  /** 进入配置块：写头行并缩进 */
  open(head: string, indent = 4): this {
    this.buf.push(head)
    this.depth = indent
    return this
  }

  /** 退出当前配置块 */
  close(): this {
    this.depth = 0
    return this
  }

  /** 进入可嵌套的配置块（中兴等厂商存在多层子模式） */
  enter(head: string, step = 4): this {
    this.stack.push(this.depth)
    this.buf.push(this.depth ? ' '.repeat(this.depth) + head : head)
    this.depth += step
    return this
  }

  /** 退出嵌套块；closeLine 用于 `$` / `exit` / `quit` 一类结束行 */
  leave(closeLine?: string): this {
    if (closeLine) this.buf.push(' '.repeat(this.depth) + closeLine)
    this.depth = this.stack.pop() ?? 0
    return this
  }

  toString(): string {
    // 合并连续空行，去掉首尾空行
    const out: string[] = []
    for (const l of this.buf) {
      if (l === '' && out[out.length - 1] === '') continue
      out.push(l)
    }
    while (out.length && out[0] === '') out.shift()
    while (out.length && out[out.length - 1] === '') out.pop()
    return out.join('\n')
  }
}

/** 生成时间戳（本地时区可读格式，精确到秒） */
export function timestamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export interface HeaderOptions {
  /** 本文件覆盖的平面，如 “管理平面 / VLAN / 二层防护 / M-LAG” */
  scope: string
  /** 明确不覆盖的部分，避免误认为完整配置 */
  outOfScope?: string
}

/** 统一文件头 */
export function writeHeader(w: CfgWriter, intent: SwitchIntent, opts: HeaderOptions): void {
  const missing = collectMissing(intent)
  w.add('# ================================================================')
  w.add(`# 设备：${intent.hostname}（型号：${intent.model ?? TODO}）`)
  w.add(`# 厂商：${VENDOR_LABEL[intent.vendor]}　角色：${intent.role} ${ROLE_LABEL[intent.role]}`)
  w.add(`# 网络结构：${STRUCTURE_LABEL[intent.structure]}`)
  w.add(`# 生成：RDesign ${timestamp()}`)
  w.add(`# 覆盖：${opts.scope}`)
  if (opts.outOfScope) w.add(`# 不含：${opts.outOfScope}`)
  if (missing.length > 0) {
    w.add(`# 待补充：${missing.length} 项（见文件末尾清单）；未提供参数一律标注 ${TODO}，未填充任何臆测默认值`)
  }
  w.add('# ================================================================')
}

/** 统一文件尾：待补充清单 */
export function writeFooter(w: CfgWriter, intent: SwitchIntent): void {
  const missing = collectMissing(intent)
  if (missing.length > 0) {
    w.blank()
    w.add('# ================================================================')
    w.comment(`待补充清单（生成时未提供，严禁臆测；刷入前必须补齐，全文检索 ${TODO} 可逐项定位）`)
    missing.forEach((m, i) => {
      w.comment(`${String(i + 1).padStart(2, ' ')}. ${m.field} — ${m.hint}`)
    })
    w.add('# ================================================================')
  }
}

/**
 * VLAN 清单来源提示。
 * 结构（哪个角色该有哪几个 VLAN）取自 Y云 基础网络最佳实践；
 * 地址与 VLAN ID 归属仍需按本项目 IP 规划核对。
 */
export function noteReferenceVlans(w: CfgWriter, intent: SwitchIntent): void {
  if (usesBestPracticeVlans(intent)) {
    w.comment('VLAN 集合按 Y云 最佳实践的“角色—平面”归属推导，需按本项目 IP 规划核对 VLAN ID')
  }
}

/** 把 undefined / 空串统一成 <待补充> */
export function orTodo(v: string | number | undefined | null): string {
  if (v === undefined || v === null || v === '') return TODO
  return String(v)
}

/**
 * 时区偏移（'08:00:00' → '8'）。迈普/锐捷/中兴模板用整小时数字写法；
 * 无法从给定值推出时返回 <待补充>，不假设东八区。
 */
export function hourOffset(offset: string | undefined): string {
  if (!offset || !/^\d{1,2}:\d{2}(:\d{2})?$/.test(offset)) return TODO
  return String(parseInt(offset.slice(0, 2), 10))
}

/**
 * 前缀长度 → 点分掩码（24 → 255.255.255.0）。
 * H3C/迈普/锐捷模板用点分掩码，华为用前缀长度；这是格式换算，不引入任何取值假设。
 */
export function prefixToMask(prefix: number | undefined): string {
  if (prefix === undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return TODO
  const bits = prefix === 0 ? 0 : 0xffffffff << (32 - prefix)
  return [24, 16, 8, 0].map((shift) => (bits >>> shift) & 0xff).join('.')
}
