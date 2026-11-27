// 配置分段展示：按「配置平面 / 其他配置」列段，一次只看一段
//
// 为什么不用折叠面板把所有段摊开：一份整机配置 8~11 段、四百多行，全展开等于没分，
// 而且滚动时永远不知道该段属于哪个平面。分段导航同时回答了「这台设备到底覆盖了哪几段」。
//
// 分段来自 core 的 `splitConfigSections`，它只切分不改字：显示内容逐字等于
// 下载/粘贴到设备的内容。这里不做任何 trim、重排或高亮替换。
//
// 两种导航形态，按可用宽度选：
//   · side —— 左侧竖列。链路配置通道独占整行宽度，一列能列出全部段，最直观；
//   · top  —— 顶部下拉。设备级默认配置与批量通道是「表单 + 结果」双列，结果列本就只有两百多像素，
//             再让竖列占去 176px 会把文本挤成一条缝（实测只剩约 90px），所以改成下拉，
//             版本不占宽度且分组（配置平面 / 其他配置）照样可见。

import { useMemo, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { CONFIG_PLANE_LABEL, splitConfigSections, type ConfigSection } from '@rdesign/core'
import { Button } from '@/components/ui/button'

const ALL = '__all__'

const itemClass = (on: boolean) =>
  `flex w-full items-center gap-2 rounded px-2 py-1 text-left font-mono text-[11px] ${
    on ? 'bg-slate-700 text-white' : 'text-slate-700 hover:bg-slate-100'
  }`

const groupLabelClass = 'text-muted-foreground px-1 pt-1.5 pb-0.5 font-mono text-[10px] tracking-wide'

/** 导航用平面短名：链路模板的标题带着「（网段/网关待补充…）」这类说明，窄栏里必然截断 */
const labelOf = (s: ConfigSection) => (s.plane ? CONFIG_PLANE_LABEL[s.plane] : s.title)

export default function ConfigSections({
  text,
  emptyHint,
  nav = 'side',
}: {
  text: string
  emptyHint?: string
  nav?: 'side' | 'top'
}) {
  const sections = useMemo(() => splitConfigSections(text), [text])
  const [active, setActive] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const total = text.split('\n').filter((l) => l.trim() !== '').length

  if (!text.trim()) {
    return (
      <pre className="form-card form-card--config min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-slate-700">
        {emptyHint ?? ''}
      </pre>
    )
  }

  const planes = sections.filter((s) => s.group === 'plane')
  const others = sections.filter((s) => s.group === 'other')
  // 默认不选「整份」：进来就想按平面看，摊开全文等于回到改之前
  const current = active === ALL ? null : (sections.find((s) => s.title === active) ?? planes[0] ?? sections[0])

  const copy = async () => {
    await navigator.clipboard.writeText(current ? current.text : text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const copyButton = (
    <Button variant="ghost" size="sm" className="h-6 shrink-0 gap-1 px-1.5 font-mono text-[11px]" onClick={copy}>
      {copied ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
      {copied ? '已复制' : '复制本段'}
    </Button>
  )

  const body = (
    <pre className="form-card form-card--config min-h-0 flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-slate-700">
      {current ? current.text : text}
    </pre>
  )

  if (nav === 'top') {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2">
          <select
            className="border-input h-7 min-w-0 flex-1 rounded-md border bg-white px-1.5 font-mono text-[11px] text-slate-700"
            value={active === ALL ? ALL : (current?.title ?? '')}
            onChange={(e) => setActive(e.target.value)}
            title="按配置平面切换要看的段落"
          >
            <option value={ALL}>整份配置（{total} 行）</option>
            {planes.length > 0 && (
              <optgroup label="配置平面">
                {planes.map((s) => (
                  <option key={s.title} value={s.title}>
                    {labelOf(s)}（{s.lines} 行）
                  </option>
                ))}
              </optgroup>
            )}
            {others.length > 0 && (
              <optgroup label="其他配置">
                {others.map((s) => (
                  <option key={s.title} value={s.title}>
                    {labelOf(s)}（{s.lines} 行）
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          {copyButton}
        </div>
        {body}
      </div>
    )
  }

  const renderItem = (s: ConfigSection, on: boolean, onClick: () => void) => (
    <button key={s.title} type="button" title={s.title} className={itemClass(on)} onClick={onClick}>
      <span className="truncate">{labelOf(s)}</span>
      <span className={`ml-auto shrink-0 text-[10px] ${on ? 'text-white/60' : 'text-muted-foreground/70'}`}>
        {s.lines}
      </span>
    </button>
  )

  return (
    <div className="flex min-h-0 flex-1 gap-2">
      <nav className="flex w-44 shrink-0 flex-col gap-0.5 overflow-auto rounded-md border border-[rgb(203_221_247)] bg-white/70 p-2">
        {renderItem({ title: '整份配置', group: 'other', text, lines: total }, active === ALL, () => setActive(ALL))}
        {planes.length > 0 && (
          <>
            <p className={groupLabelClass}>配置平面</p>
            {planes.map((s) => renderItem(s, current?.title === s.title, () => setActive(s.title)))}
          </>
        )}
        {others.length > 0 && (
          <>
            <p className={groupLabelClass}>其他配置</p>
            {others.map((s) => renderItem(s, current?.title === s.title, () => setActive(s.title)))}
          </>
        )}
      </nav>

      <div className="flex min-h-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] text-slate-700">{current ? labelOf(current) : '整份配置'}</span>
          <span className="text-muted-foreground font-mono text-[10px]">
            {current ? `${current.lines} 行` : `${total} 行`}
          </span>
          <div className="ml-auto">{copyButton}</div>
        </div>
        {body}
      </div>
    </div>
  )
}
