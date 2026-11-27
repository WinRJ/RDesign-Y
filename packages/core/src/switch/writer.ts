// 配置文本输出工具 —— 五厂商生成器共用，保证分节、缩进、待补充清单样式一致
//
// 约定：
//  · 注释一律独占一行，行内不写注释（华为/H3C/锐捷等设备粘贴时行内注释会报错）
//  · 分节用 “# ---- 标题 ----” 包裹，便于人工定位与后续 diff
//  · 未提供参数输出 `{字段名}`（如 `{mgmtIp}`），文件末尾逐项列清单
//
// 为什么配置用 `{字段名}` 而 LLD 表格仍用 `<待补充>`：
//  配置是要填完刷进设备的底稿，占位符必须能一一对应到意图字段、能全文搜到、能成批替换；
//  LLD 是给人看的交付表，`<待补充>` 是被甲方模板接受的写法，改花括号反而破坏版式。
//  两套形态各服务一个消费方，不做统一。

import { collectMissing, usesBestPracticeVlans } from './presets'
import { collectSkeletonGaps } from './skeleton-gaps'
import type { MissingItem } from './types'
import type { PlaceholderKey } from './placeholder'
import {
  ROLE_LABEL,
  STRUCTURE_LABEL,
  VENDOR_LABEL,
  type ConfigPlaneId,
  type SwitchIntent,
} from './types'
import { planeLabel, planeOfSectionTitle, planesLabel, type PlaneComposition } from './config-planes'

export const SEP = '#'

/** 缓冲行：字符串立即定稿；函数在 toString() 时求值（用于“覆盖清单”这类要等全文写完才知道的内容） */
type CfgLine = string | (() => string)

/** 行缓冲器；链式调用，最后 toString() */
export class CfgWriter {
  private readonly buf: CfgLine[] = []
  private readonly stack: number[] = []
  private depth = 0
  /** 当前段被装配层略过时不落地，但缩进与块栈仍要照常演进，否则后续段缩进会错 */
  private suppressed = false
  /** 实际输出的平面（按出现顺序）；文件头的“覆盖”以它为准，不以计划清单为准 */
  private readonly emitted: ConfigPlaneId[] = []
  /** 装配结果；未传入则所有段落照常输出（测试与临时拼接场景） */
  readonly composition?: PlaneComposition

  constructor(composition?: PlaneComposition) {
    this.composition = composition
  }

  private emit(...lines: string[]): void {
    if (this.suppressed) return
    for (const l of lines) this.buf.push(l)
  }

  /** 追加若干行（自动套用当前缩进） */
  add(...lines: string[]): this {
    for (const l of lines) this.emit(this.depth ? ' '.repeat(this.depth) + l : l)
    return this
  }

  /**
   * 追加一行“稍后求值”的内容。
   * 用途：文件头要写“本文件实际覆盖哪些平面”，而这句话只有在全文写完时才知道真假——
   * 计划输出的段落可能因为没有内容而整段不落地，写死清单就会出现“覆盖写了、正文没有”。
   */
  defer(fn: () => string): this {
    if (!this.suppressed) this.buf.push(fn)
    return this
  }

  /** 实际输出的平面清单（按出现顺序，去重） */
  emittedPlanes(): ConfigPlaneId[] {
    return [...this.emitted]
  }

  /** 空行 */
  blank(): this {
    this.emit('')
    return this
  }

  /** 独占一行的注释（多行自动逐行加 #） */
  comment(...lines: string[]): this {
    for (const l of lines) this.emit(l ? `# ${l}` : '#')
    return this
  }

  /**
   * 分节头： # / # ---- 标题 ---- / #
   *
   * 标题同时是“这段属于哪个平面”的声明——装配层没列入的平面，整段连标题一起不输出。
   * 认不出的标题按“始终输出”处理，并由 config-planes.test.ts 兜底拦截（新增段落必须登记）。
   */
  section(title: string): this {
    const plane = planeOfSectionTitle(title)
    if (this.composition && plane && !this.composition.included.includes(plane)) {
      this.suppressed = true
      return this
    }
    this.suppressed = false
    if (plane && !this.emitted.includes(plane)) this.emitted.push(plane)
    this.emit(SEP, `# ---- ${title} ----`, SEP)
    return this
  }

  /** 进入配置块：写头行并缩进 */
  open(head: string, indent = 4): this {
    this.emit(head)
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
    this.emit(this.depth ? ' '.repeat(this.depth) + head : head)
    this.depth += step
    return this
  }

  /** 退出嵌套块；closeLine 用于 `$` / `exit` / `quit` 一类结束行 */
  leave(closeLine?: string): this {
    if (closeLine) this.emit(' '.repeat(this.depth) + closeLine)
    this.depth = this.stack.pop() ?? 0
    return this
  }

  /**
   * 显式结束平面区：文件尾（return / save / 待补充清单）不属于任何平面，必须写出来。
   *
   * 为什么需要它：抑制状态是“持续到下一个 section”的，而各段的辅助函数在没有内容时会
   * **提前 return、连 section 都不调用**。若最后被抑制的段落之后恰好全是这种空段，
   * 状态就没人解封，文件尾会被整段吞掉——待补充清单消失，恰恰是最危险的那种“看起来完整”。
   */
  endPlanes(): this {
    this.suppressed = false
    return this
  }

  toString(): string {
    // 合并连续空行，去掉首尾空行
    const out: string[] = []
    for (const entry of this.buf) {
      const l = typeof entry === 'function' ? entry() : entry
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
  /** 覆盖的平面清单；缺省取装配结果（推荐留空，避免与装配结果说两套话） */
  scope?: string
  /** 明确不覆盖的部分，避免误认为完整配置 */
  outOfScope?: string
}

/** 统一文件头 */
export function writeHeader(w: CfgWriter, intent: SwitchIntent, opts: HeaderOptions = {}): void {
  const missing = collectMissing(intent)
  const comp = w.composition
  w.add('# ================================================================')
  w.add(`# 设备：${intent.hostname}（型号：${intent.model ?? '{model}'}）`)
  w.add(`# 厂商：${VENDOR_LABEL[intent.vendor]}　角色：${intent.role} ${ROLE_LABEL[intent.role]}`)
  w.add(`# 网络结构：${STRUCTURE_LABEL[intent.structure]}`)
  w.add(`# 生成：RDesign ${timestamp()}`)

  // 覆盖 / 不含 两行延后求值：它们的真实性只有全文写完才能确定。
  // “计划输出”和“实际输出”是两件事——段落在没有内容时会整段不落地（如无端口清单就没有端口段），
  // 若照计划书写，就会出现“覆盖里写了这段、正文里找不到”，比不写更误导。
  if (opts.scope) {
    w.add(`# 覆盖：${opts.scope}`)
  } else if (comp) {
    w.defer(() => {
      const emitted = w.emittedPlanes()
      return `# 覆盖：${emitted.length ? planesLabel(emitted, intent.vendor) : '（无）'}`
    })
  }

  if (comp) {
    w.defer(() => {
      const emitted = new Set(w.emittedPlanes())
      const parts: string[] = []
      for (const s of comp.skipped) parts.push(`${planeLabel(s.id, intent.vendor)}（${s.reason}）`)
      // 计划了却没落地：本设备没有该段内容（不是装配排除）
      for (const id of comp.included) {
        if (!emitted.has(id)) parts.push(`${planeLabel(id, intent.vendor)}（本设备无该段内容）`)
      }
      if (opts.outOfScope) parts.push(opts.outOfScope)
      return parts.length ? `# 不含：${parts.join('；')}` : ''
    })
  } else if (opts.outOfScope) {
    w.add(`# 不含：${opts.outOfScope}`)
  }

  for (const note of comp?.notes ?? []) w.add(`# 装配说明：${note}`)
  const form =
    comp?.mode === 'explicit'
      ? '# 形态：按意图 planes 裁剪　未提供参数写作 {字段名}（如 {mgmtIp}），全文检索 “{” 可定位'
      : '# 形态：全平面骨架　未提供参数写作 {字段名}（如 {mgmtIp}），全文检索 “{” 可定位；本机用不到的段整段删除'
  w.add(form)
  if (missing.length > 0) {
    w.add(`# 待补充：${missing.length} 项（见文件末尾清单）；未提供参数一律留占位符，未填充任何臆测默认值`)
  }
  w.add('# ================================================================')
}

/** 统一文件尾：待补充清单（必备 / 骨架可选两节） */
export function writeFooter(w: CfgWriter, intent: SwitchIntent): void {
  const missing = collectMissing(intent)
  const optional = collectSkeletonGaps(intent)
  if (missing.length === 0 && optional.length === 0) return

  const line = (m: MissingItem, i: number): string => {
    const names = m.placeholder === undefined ? [] : Array.isArray(m.placeholder) ? m.placeholder : [m.placeholder]
    const at = names.length > 0 ? names.map((n) => `{${n}}`).join(' / ') : m.field
    return `${String(i + 1).padStart(2, ' ')}. ${at} — ${m.hint}（意图字段 ${m.field}）`
  }

  w.blank()
  w.add('# ================================================================')
  if (missing.length > 0) {
    w.comment('待补充（必备）：未提供即无法刷入，按占位符回填后删除本清单')
    missing.forEach((m, i) => w.comment(line(m, i)))
  }
  if (optional.length > 0) {
    if (missing.length > 0) w.comment('')
    w.comment('骨架可选：仅在保留对应平面时才需要填，删掉那一段就不用填')
    optional.forEach((m, i) => w.comment(line(m, i)))
  }
  w.add('# ================================================================')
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

/** 把 undefined / 空串统一成 `{字段名}` 占位符 */
export function ph(
  v: string | number | undefined | null,
  field: PlaceholderKey | `${string}Password`,
): string {
  if (v === undefined || v === null || v === '') return `{${field}}`
  return String(v)
}

/**
 * 时区偏移（'08:00:00' → '8'）。迈普/锐捷/中兴模板用整小时数字写法；
 * 无法从给定值推出时返回占位符，不假设东八区。
 */
export function hourOffset(offset: string | undefined, field: PlaceholderKey = 'timezoneOffset'): string {
  if (!offset || !/^\d{1,2}:\d{2}(:\d{2})?$/.test(offset)) return `{${field}}`
  return String(parseInt(offset.slice(0, 2), 10))
}

/**
 * 前缀长度 → 点分掩码（24 → 255.255.255.0）。
 * H3C/迈普/锐捷模板用点分掩码，华为用前缀长度；这是格式换算，不引入任何取值假设。
 *
 * 缺值时占位符按「掩码位」命名（`{prefixMask}`），不能沿用 `{xxxPrefix}`：
 * 该位置要的是 255.255.255.0，照抄前缀数字会配出非法掩码。
 */
export function prefixToMask(prefix: number | undefined, field: PlaceholderKey = 'prefixMask'): string {
  if (prefix === undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return `{${field}}`
  const bits = prefix === 0 ? 0 : 0xffffffff << (32 - prefix)
  return [24, 16, 8, 0].map((shift) => (bits >>> shift) & 0xff).join('.')
}
