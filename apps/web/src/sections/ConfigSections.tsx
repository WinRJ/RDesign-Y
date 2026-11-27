// 配置展示：整份配置连续呈现，平面目录常显，点击平面名跳到对应段落
//
// 三个决定：
// 1) **默认给整份，不切段**。一次只看一段会让人以为每段是独立文件——核对「上一段结尾与下一段开头
//    是否衔接」时还要来回切。切段只用来「跳」，不用来「藏」。
// 2) **目录列平面全集**（`buildConfigOutline`），不列「这份文本里出现了哪几段」。跳过的平面必须
//    可见并标成未生成，否则读者分不清「路由平面是空的」和「这台设备根本没做路由」。
// 3) **定位靠滚动，不靠重新渲染某一段**：正文始终是同一份 DOM，点击只改 scrollTop。
//    这样「看到的」与「复制的」不可能变成两份文本——切分本身不改字，滚动更不会。
//
// 两种导航形态，按可用宽度选：
//   · top  —— 顶部 chips。当前两个入口都用它：设备配置是「列表 + [意图] + 结果」多列、
//             批量通道是「表单 + 结果」双列，结果列都不宽，竖列再占 176px 会把文本挤成一条缝
//             （实测只剩约 90px）；chips 换行后限高滚动，照样把全部平面名摊开。
//   · side —— 左侧竖列。给「配置面板独占整行」的布局留着（面板独立成页时一列能列全平面，最直观）；
//             当前没有入口用它，删掉前先确认没有新布局会需要。

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import {
  CONFIG_HEAD_TITLE,
  CONFIG_MISSING_TITLE,
  buildConfigOutline,
  splitConfigSections,
  type ConfigOutlineEntry,
  type ConfigSection,
} from '@rdesign/core'
import { Button } from '@/components/ui/button'
import { toCrlf } from '@/lib/export'

/** 「整份配置」不是段，用 null 表示根节点，与平面 key 不冲突 */

const itemClass = (on: boolean, present: boolean) =>
  `flex w-full items-center gap-2 rounded px-2 py-1 text-left font-mono text-[11px] ${
    on
      ? 'bg-slate-700 text-white'
      : present
        ? 'text-slate-700 hover:bg-slate-100'
        : 'cursor-not-allowed text-slate-400'
  }`

const groupLabelClass = 'text-muted-foreground px-1 pt-1.5 pb-0.5 font-mono text-[10px] tracking-wide'

const chipClass = (on: boolean, present: boolean) =>
  // shrink-0 + nowrap：矮窗口下 chips 容器改成 nowrap 横向滚动，
  // 不给这两条 chip 会被压窄成竖排单字（“管理平面”竖着摞四行）
  `shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 font-mono text-[10px] ${
    on
      ? 'border-slate-700 bg-slate-700 text-white'
      : present
        ? 'border-[rgb(203_221_247)] bg-white text-slate-700 hover:bg-slate-100'
        : 'cursor-not-allowed border-dashed border-slate-300 text-slate-400'
  }`

/** 段 → 目录 key：与 `buildConfigOutline` 的命名保持一致，滚动时才能反查高亮项 */
function keyOfSection(s: ConfigSection): string {
  if (s.plane) return s.plane
  if (s.title === CONFIG_HEAD_TITLE) return 'head'
  if (s.title === CONFIG_MISSING_TITLE) return 'missing'
  return `title:${s.title}`
}

export default function ConfigSections({
  text,
  emptyHint,
  nav = 'side',
  softWrap = false,
}: {
  text: string
  emptyHint?: string
  nav?: 'side' | 'top'
  /** 长行是否自动折行。默认关：配置用空格缩进，折行会让 `quit` 看着像属于别的块 */
  softWrap?: boolean
}) {
  const sections = useMemo(() => splitConfigSections(text), [text])
  const outline = useMemo(() => buildConfigOutline(sections), [sections])
  const [active, setActive] = useState<string | null>(null)
  const [copied, setCopied] = useState<'all' | 'one' | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const rafRef = useRef(0)
  /** 点击跳转期间锁住滚动高亮：平滑滚动会经过中间段落，不锁的话高亮会先跳到隔壁再回来 */
  const lockUntil = useRef(0)

  /** 正文分块：每段一个 pre，块间不加任何间距，视觉上是连续的一份文件 */
  const blocks = useMemo(() => {
    if (sections.length === 0) return []
    const parts = sections.map((s) => s.text)
    const norm = text.replace(/\r\n/g, '\n')
    const joined = parts.join('\n')
    if (joined !== norm && norm.startsWith(joined)) {
      // 切分只会在末尾丢掉纯空段（`lines === 0` 被过滤）。补回来，保证显示逐字等于原文
      parts[parts.length - 1] += norm.slice(joined.length)
    }
    return parts
  }, [sections, text])

  useEffect(() => () => cancelAnimationFrame(rafRef.current), [])

  const total = text.split('\n').filter((l) => l.trim() !== '').length
  const planes = outline.filter((e) => e.group === 'plane')
  const others = outline.filter((e) => e.group === 'other')
  const current = active ? (outline.find((e) => e.key === active && e.present) ?? null) : null
  const currentSection = current ? sections[current.index] : null

  const jump = (entry: ConfigOutlineEntry | null) => {
    const el = scrollRef.current
    if (!el) return
    if (!entry) {
      lockUntil.current = Date.now() + 150
      setActive(null)
      el.scrollTo({ top: 0 })
      return
    }
    if (!entry.present || entry.index < 0) return
    const node = el.querySelector<HTMLElement>(`[data-idx="${entry.index}"]`)
    if (!node) return
    // 用 rect 差算绝对位置：`offsetTop` 相对的是容器 padding box，直接用会让段头
    // 停在视口 28px 处（少算 padding + 预留空白），看着像是「跳到了上一段的尾巴」
    const offset = node.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 16
    // 用瞬时滚动而不是 smooth：正文动辄四千像素，平滑滚动要滑一两秒，
    // 点击后既不跟手，也会让「是否跳到位」变得难判断
    lockUntil.current = Date.now() + 150
    setActive(entry.key)
    el.scrollTo({ top: Math.max(0, offset) })
  }

  // 滚动时高亮跟随：找最后一个「段首已越过顶部」的段。只在跨段时 setState，
  // 一屏滚动最多十几次，不会因每帧重渲染把四百多行 DOM 拖慢。
  const onScroll = () => {
    if (rafRef.current !== 0) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      const el = scrollRef.current
      if (!el) return
      if (Date.now() < lockUntil.current) return
      if (el.scrollTop < 4) {
        setActive(null)
        return
      }
      const top = el.scrollTop + 16
      let hit: string | null = null
      for (const node of el.querySelectorAll<HTMLElement>('[data-idx]')) {
        if (node.offsetTop <= top) hit = node.dataset.key ?? null
      }
      setActive(hit)
    })
  }

  const copy = async () => {
    const payload = currentSection ? currentSection.text : text
    await navigator.clipboard.writeText(toCrlf(payload))
    setCopied(currentSection ? 'one' : 'all')
    setTimeout(() => setCopied(null), 1500)
  }

  if (!text.trim()) {
    return (
      <pre className="form-card form-card--config min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-slate-700">
        {emptyHint ?? ''}
      </pre>
    )
  }

  const copyLabel = currentSection ? '复制此平面' : '复制整份'
  const copyButton = (
    <Button variant="ghost" size="sm" className="h-6 shrink-0 gap-1 px-1.5 font-mono text-[11px]" onClick={copy}>
      {copied ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
      {copied ? '已复制' : copyLabel}
    </Button>
  )

  const header = (
    <div className="flex shrink-0 items-center gap-2">
      <span className="font-mono text-[11px] text-slate-700">{current ? current.label : '整份配置'}</span>
      <span className="text-muted-foreground font-mono text-[10px]">
        {current ? `${current.lines} 行` : `${total} 行`}
      </span>
      <div className="ml-auto">{copyButton}</div>
    </div>
  )

  const body = (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      // 保底高度：窗口矮时 flex 会把这个容器一路压到二十几像素，配置看着就是「没显示」；
      // 压到 220px 以下就不再压，改由外层滚动——正文是这页的主体，不能为其它区块让路
      className="form-card form-card--config relative min-h-[220px] flex-1 overflow-auto p-3"
    >
      {blocks.map((t, i) => (
        <pre
          key={i}
          data-idx={i}
          data-key={keyOfSection(sections[i])}
          className={`m-0 font-mono text-[11px] leading-relaxed text-slate-700 ${
            softWrap ? 'whitespace-pre-wrap break-words' : ''
          }`}
        >
          {t}
        </pre>
      ))}
    </div>
  )

  if (nav === 'top') {
    const chip = (entry: ConfigOutlineEntry) => (
      <button
        key={entry.key}
        type="button"
        className={chipClass(active === entry.key, entry.present)}
        disabled={!entry.present}
        title={entry.present ? entry.label : `${entry.label}：本机未生成该段`}
        onClick={() => jump(entry)}
      >
        {entry.label}
      </button>
    )
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-1">
        <div
          data-outline="chips"
          className="flex max-h-[45vh] shrink-0 flex-wrap items-center gap-1 overflow-y-auto rounded-md border border-[rgb(203_221_247)] bg-white/70 p-1.5"
        >
          <button
            type="button"
            className={chipClass(active === null, true)}
            title="回到整份配置开头"
            onClick={() => jump(null)}
          >
            整份配置
          </button>
          {planes.map(chip)}
          <span className="mx-0.5 h-3 w-px shrink-0 bg-[rgb(203_221_247)]" aria-hidden />
          {others.map(chip)}
        </div>
        {/* 没选中具体平面时不显示行数/复制条：外层工具条已经有设备名、待补项与复制下载，
            两个都显示只是重复占用纵向空间 */}
        {current ? header : null}
        {body}
      </div>
    )
  }

  const item = (entry: ConfigOutlineEntry) => (
    <button
      key={entry.key}
      type="button"
      title={entry.present ? entry.label : `${entry.label}：本机未生成该段`}
      className={itemClass(active === entry.key, entry.present)}
      disabled={!entry.present}
      onClick={() => jump(entry)}
    >
      <span className="truncate">{entry.label}</span>
      <span
        className={`ml-auto shrink-0 text-[10px] ${
          active === entry.key ? 'text-white/60' : entry.present ? 'text-muted-foreground/70' : 'text-slate-300'
        }`}
      >
        {entry.present ? entry.lines : '—'}
      </span>
    </button>
  )

  return (
    <div className="flex min-h-0 flex-1 gap-2">
      <nav
        data-outline="side"
        className="flex w-44 shrink-0 flex-col gap-0.5 overflow-auto rounded-md border border-[rgb(203_221_247)] bg-white/70 p-2"
      >
        <button
          type="button"
          className={itemClass(active === null, true)}
          title="回到整份配置开头"
          onClick={() => jump(null)}
        >
          <span className="truncate font-semibold">整份配置</span>
          <span className="ml-auto shrink-0 text-[10px] text-muted-foreground/70">{total}</span>
        </button>
        <p className={groupLabelClass}>配置平面</p>
        {planes.map(item)}
        <p className={groupLabelClass}>其他配置</p>
        {others.map(item)}
      </nav>

      <div className="flex min-h-0 flex-1 flex-col gap-1">
        {header}
        {body}
      </div>
    </div>
  )
}
