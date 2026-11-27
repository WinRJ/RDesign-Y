// 配置脚本视图：一台设备一份配置，数据来自项目本身
//
// 为什么只有「设备配置」一个主入口（2026-11-27 按 RJ 确认，设计见 §9.6）：
// 此前是「链路配置」与「设备级默认配置」两个 tab，都产出“某台交换机的配置”，
// 但一个从项目连线推导、只有接口层（无聚合口/三层口/M-LAG），另一个吃手写意图 YAML、
// 有整机 11 段却不知道项目里实际连了什么线。交付时得把两份手工拼起来，还得自己核对 VLAN。
// 现在统一走：项目 → deriveIntents（派生意图）→ 补最佳实践基线 → 整机生成器。
// 链路配置的能力（按链路出接口）并入「端口平面」段，没有丢。
//
// 派生的意图不出现在主界面上，收进「编辑意图」抽屉：派生值可覆盖，覆盖只存内存，
// 关掉抽屉回到派生值——项目数据是唯一事实源，手改只是临时覆盖，不该悄悄写成第二份台账。

import { useMemo, useState } from 'react'
import type { Project } from '@rdesign/core'
import {
  collectMissing,
  deriveIntents,
  generateSwitchDefaults,
  intentToYaml,
  parseSwitchIntent,
  withBestPracticeDefaults,
} from '@rdesign/core'
import SwitchBatchPanel from './SwitchBatchPanel'
import ConfigSections from './ConfigSections'
import { downloadFile, toCrlf } from '@/lib/export'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { Check, Copy, Download, Pencil, RotateCcw, WrapText } from 'lucide-react'

export default function ConfigView({ project }: { project: Project }) {
  const [mode, setMode] = useState<'device' | 'batch'>('device')

  return (
    <div className="flex h-full flex-col p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs value={mode} onValueChange={(v) => setMode(v as 'device' | 'batch')}>
          <TabsList>
            <TabsTrigger value="device" className="font-mono text-xs">
              设备配置
            </TabsTrigger>
            <TabsTrigger value="batch" className="font-mono text-xs">
              批量规划生成
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {mode === 'batch' ? (
        <div className="-m-4 min-h-0 flex-1">
          <SwitchBatchPanel projectName={project.name} />
        </div>
      ) : (
        // 内容层可滚动：窗口矮时面板按 min-height 撑开，整块能滚，而不是把配置正文压成一条缝
        <div className="-mt-1 min-h-0 flex-1 overflow-auto">
          <DeviceConfigPanel project={project} />
        </div>
      )}
    </div>
  )
}

/** 单台设备的整份配置：派生意图 → 生成 → 平面目录跳转；意图可临时改写 */
function DeviceConfigPanel({ project }: { project: Project }) {
  const derived = useMemo(() => deriveIntents(project), [project])
  const [activeName, setActiveName] = useState<string | null>(null)
  /** 意图覆盖：hostname → YAML。只存内存，清掉即回到派生值 */
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [showIntent, setShowIntent] = useState(false)
  const [softWrap, setSoftWrap] = useState(false)
  const [showWarn, setShowWarn] = useState(false)
  const [copied, setCopied] = useState(false)

  const names = derived.intents.map((i) => i.hostname)
  const currentName = activeName && names.includes(activeName) ? activeName : (names[0] ?? null)
  const base = derived.intents.find((i) => i.hostname === currentName)
  const device = project.devices.find((d) => d.name === currentName)
  const derivedYaml = useMemo(() => (base ? intentToYaml(base) : ''), [base])
  const yaml = currentName && overrides[currentName] !== undefined ? overrides[currentName]! : derivedYaml
  const edited = currentName !== null && overrides[currentName] !== undefined

  const parsed = useMemo(() => (yaml.trim() ? parseSwitchIntent(yaml) : null), [yaml])
  const errors = parsed?.issues.filter((i) => i.level === 'error') ?? []
  const warnings = parsed?.issues.filter((i) => i.level === 'warn') ?? []

  /**
   * 生成结果与生成异常分开。
   *
   * 以前异常被拼成 `# 生成失败：…` 塞进配置正文——而正文是 `<pre>`（不折行），
   * 一条十几项的端口冲突就变成一整行横着拉到底、右边全被裁掉，根本没法读。
   * 异常属于错误信息，应该在错误区按条显示。
   */
  const result = useMemo((): { text: string | null; error: string | null } => {
    if (!parsed?.intent || errors.length > 0) return { text: null, error: null }
    try {
      return { text: generateSwitchDefaults(withBestPracticeDefaults(parsed.intent)), error: null }
    } catch (err) {
      return { text: null, error: (err as Error).message }
    }
  }, [parsed?.intent, errors.length])
  const generated = result.text

  /**
   * 错误逐条拆开：生成的校验消息用 `；` 串起十几项冲突，整条显示等于没显示。
   * 拆开之后每行一个具体端口，配合 `break-words` 自动折行。
   */
  const errorLines = useMemo(() => {
    const split = (msg: string): string[] => msg.split('；').map((s) => s.trim()).filter(Boolean)
    const out: string[] = []
    for (const e of errors) out.push(...split(e.message))
    if (result.error) out.push(...split(result.error))
    return out
  }, [errors, result.error])

  const missing = useMemo(
    () => (parsed?.intent && errors.length === 0 ? collectMissing(withBestPracticeDefaults(parsed.intent)) : []),
    [parsed?.intent, errors.length],
  )

  const copy = async () => {
    if (!generated) return
    await navigator.clipboard.writeText(toCrlf(generated))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const downloadAll = () => {
    const parts: string[] = []
    for (const item of derived.intents) {
      const y = overrides[item.hostname] ?? intentToYaml(item)
      const p = parseSwitchIntent(y)
      if (!p.intent || p.issues.some((i) => i.level === 'error')) continue
      try {
        parts.push(generateSwitchDefaults(withBestPracticeDefaults(p.intent)))
      } catch {
        /* 单台失败不影响其余：失败的那台在列表里仍能看到原因 */
      }
    }
    if (parts.length > 0) downloadFile(`${project.name}-交换机配置汇总.txt`, parts.join('\n\n\n'))
  }

  const setYaml = (next: string) => {
    if (!currentName) return
    setOverrides((prev) => ({ ...prev, [currentName]: next }))
  }

  if (project.devices.filter((d) => d.type === 'switch').length === 0) {
    return (
      <p className="text-muted-foreground p-4 font-mono text-xs">
        当前项目没有交换机。先在「表单」或「YAML」里登记设备，配置会按台账与连线派生。
      </p>
    )
  }

  if (names.length === 0) {
    return (
      <div className="space-y-1 p-4 font-mono text-xs">
        <p className="text-amber-600">没有可生成配置的交换机，逐台原因：</p>
        {derived.skipped.map((s) => (
          <p key={s.hostname} className="text-muted-foreground">
            {s.hostname}：{s.reason}
          </p>
        ))}
        {derived.issues.map((i, k) => (
          <p key={k} className={i.level === 'error' ? 'text-red-600' : 'text-amber-600'}>
            {i.level === 'error' ? '错误' : '警告'}：{i.message}
          </p>
        ))}
      </div>
    )
  }

  return (
    // min-h：配置正文是这页的主体，窗口再矮也要留出能读几行的空间；
    // 不加的话 flex 会把它压到 20 多像素甚至挤出视口，表现就是“配置没显示”
    <div className="flex h-full min-h-[340px] flex-col gap-2">
      {/* 说明压成一行：矮窗口下这段话要吃掉两行，而配置正文才是这页的主体 */}
      <p
        className="config-hint text-muted-foreground line-clamp-1 font-mono text-[11px]"
        title="配置按项目台账与连线派生（与 rdesign derive 同一条路径），11 个平面全部输出；缺参数写 {字段名} 占位，文件末尾分「必备 / 骨架可选」两节。台账里没有的地址（loopback、互联地址、BGP 邻居）只能在这里填或改意图。"
      >
        按台账与连线派生（<span className="text-slate-700">rdesign derive</span> 同一条路径）·
        11 个平面全出 · 缺参数写 <span className="text-slate-700">{'{字段名}'}</span> 占位
      </p>

      <div
        className={`grid min-h-0 flex-1 gap-2 ${
          showIntent ? 'grid-cols-[200px_360px_minmax(0,1fr)]' : 'grid-cols-[200px_minmax(0,1fr)]'
        }`}
      >
        <aside className="flex min-h-0 flex-col gap-1 overflow-auto">
          <span className="text-muted-foreground font-mono text-[11px]">交换机（{names.length}）</span>
          {derived.intents.map((item) => {
            const d = project.devices.find((x) => x.name === item.hostname)
            const on = item.hostname === currentName
            return (
              <button
                key={item.hostname}
                onClick={() => setActiveName(item.hostname)}
                className={`rounded border px-2 py-1 text-left font-mono text-[11px] ${
                  on
                    ? 'border-sky-400 bg-sky-50 text-slate-900'
                    : 'border-slate-200 text-slate-600 hover:border-slate-300'
                }`}
              >
                <span className="block truncate">{item.hostname}</span>
                <span className="text-muted-foreground block truncate text-[10px]">
                  {d?.vendor ?? item.vendor} · {item.role}
                  {overrides[item.hostname] !== undefined ? ' · 意图已改' : ''}
                </span>
              </button>
            )
          })}
          {derived.skipped.length > 0 && (
            <>
              <span className="text-muted-foreground mt-2 font-mono text-[11px]">未生成（{derived.skipped.length}）</span>
              {derived.skipped.map((s) => (
                <div key={s.hostname} className="rounded border border-dashed border-slate-200 px-2 py-1 font-mono text-[10px]">
                  <span className="block truncate text-slate-500">{s.hostname}</span>
                  <span className="text-muted-foreground block">{s.reason}</span>
                </div>
              ))}
            </>
          )}
        </aside>

        {showIntent && (
          <div className="flex min-h-0 flex-col gap-1">
            <div className="flex items-center gap-1">
              <span className="text-muted-foreground font-mono text-[11px]">意图（改了就覆盖派生值）</span>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto h-6 gap-1 px-1.5 font-mono text-[10px]"
                disabled={!edited}
                onClick={() => currentName && setOverrides((prev) => {
                  const next = { ...prev }
                  delete next[currentName]
                  return next
                })}
                title="清掉这台的改动，回到项目派生值"
              >
                <RotateCcw className="h-3 w-3" /> 恢复派生
              </Button>
            </div>
            <Textarea
              value={yaml}
              onChange={(e) => setYaml(e.target.value)}
              spellCheck={false}
              // 意图里行较长（description 带对端设备与端口），自动折行会把一行拆成三行，
              // 反而看不出层级；不折行 + 横向滚动，与 YAML 编辑器一致
              wrap="off"
              className="min-h-0 flex-1 resize-none overflow-auto font-mono text-[11px] leading-relaxed"
            />
          </div>
        )}

        <section className="flex min-h-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-muted-foreground font-mono text-[11px]">
              {device?.name ?? currentName}
              {generated ? ` · 必备待补 ${missing.length} 项` : result.error ? ' · 生成失败，原因见下' : ' · 意图有错误，未生成'}
            </span>
            {/* 窄主区（左栏展开 + 设备名占位）下 5 个按钮会溢出被裁，允许换行而不是隐藏 */}
            <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
              <Button
                variant={showIntent ? 'default' : 'outline'}
                size="sm"
                className="gap-1.5"
                onClick={() => setShowIntent((v) => !v)}
                title="临时改这一台的意图，不改项目数据"
              >
                <Pencil className="h-3.5 w-3.5" /> 编辑意图
              </Button>
              <Button
                variant={softWrap ? 'default' : 'outline'}
                size="sm"
                className="gap-1.5"
                onClick={() => setSoftWrap((v) => !v)}
                title="长行自动折行。默认关：配置靠空格缩进，折行会让收尾的 quit 看着像属于别的块"
              >
                <WrapText className="h-3.5 w-3.5" /> 折行
              </Button>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={copy} disabled={!generated}>
                {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? '已复制' : '复制'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => generated && downloadFile(`${currentName ?? 'switch'}-配置.txt`, generated)}
              >
                <Download className="h-3.5 w-3.5" /> 下载本台
              </Button>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={downloadAll}>
                <Download className="h-3.5 w-3.5" /> 下载全部
              </Button>
            </div>
          </div>

          {(errorLines.length > 0 || warnings.length > 0) && (
            <div
              className={`form-card form-card--config space-y-0.5 overflow-auto p-2 font-mono text-[11px] ${
                // 生成失败时这里就是全部内容，让它占满剩余高度；只是解析告警时收在 160px 内，
                // 别把配置正文挤走
                result.error ? 'min-h-[220px] flex-1' : 'max-h-40'
              }`}
            >
              {errorLines.length > 0 && (
                <p className="text-red-600">
                  生成失败，共 {errorLines.length} 项（逐条列出，按提示改完再生成）：
                </p>
              )}
              {errorLines.map((line, i) => (
                <p key={`e${i}`} className="break-words whitespace-pre-wrap pl-2 text-red-600">
                  · {line}
                </p>
              ))}
              {/* 警告默认折叠：命名规范这类提示不影响生成，却要占掉两行高度，
                  矮窗口下正是它把配置正文挤没的 */}
              {warnings.length > 0 && !showWarn && (
                <button
                  type="button"
                  className="text-amber-600 underline-offset-2 hover:underline"
                  onClick={() => setShowWarn(true)}
                >
                  {warnings.length} 条警告（不影响生成，点击展开）
                </button>
              )}
              {showWarn &&
                warnings.map((w, i) => (
                  <p key={`w${i}`} className="text-amber-600">
                    警告：{w.message}
                  </p>
                ))}
            </div>
          )}

          {/* 生成失败时没有配置可看，错误块已经占满这块，不再渲染空的配置区 */}
          {!result.error && (
            <ConfigSections
              text={generated ?? ''}
              emptyHint="# 先修正意图里的错误"
              nav="top"
              softWrap={softWrap}
            />
          )}
        </section>
      </div>
    </div>
  )
}
