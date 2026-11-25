// 配置脚本视图：三个通道，产物用途不同，别混着看
//
// ① 链路配置（link）：按 Project 里的链路推每个接口的 access/trunk、VLAN、描述。
//    只覆盖接口层，只有华为 VRP 有模板（vendors/huawei.ts）。
// ② 设备级默认配置（default）：吃一份交换机意图 YAML，生成整机默认标准配置
//    （管理平面 / AAA / SSH / SNMPv3 / VLAN / 二层防护 / M-LAG / 端口 / 路由）。
//    与 CLI `rdesign switch` 走同一个 generateSwitchDefaults，五厂商都支持。
// ③ 批量规划生成（batch）：地址池 + 设备组按数量展开，复用同一五厂商生成器。
//
// 共同约束：最佳实践只补缺失的可编辑基线；IP、端口、口令不编造，意图有 error 时不生成，
// 因为半份配置刷到设备上比没有更危险。

import { useEffect, useMemo, useState } from 'react'
import type { Device, Project } from '@rdesign/core'
import {
  buildContext,
  collectMissing,
  findVendorOption,
  generateSwitchDefaults,
  getCategoryByType,
  getProfile,
  getSwitchGenerator,
  parseSwitchIntent,
  registeredVendors,
  switchIntentTemplate,
  vendorCapability,
  withBestPracticeDefaults,
} from '@rdesign/core'
import SwitchBatchPanel from './SwitchBatchPanel'
import { downloadFile } from '@/lib/export'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { Copy, Download, Check, RotateCcw } from 'lucide-react'

/** device.vendor 可能是模板 id（huawei）也可能是历史 YAML 里的中文名（华为），统一取模板 id */
function vendorIdOf(device: Device): string | undefined {
  const option = findVendorOption(getCategoryByType(device.type), device.vendor)
  return option?.vendorId ?? device.vendor
}

/**
 * 单台设备的链路配置文本。
 * 没有「链路/端口配置」模板时不静默回落华为，而是说明该厂商已支持到哪一层。
 */
function renderDevice(project: Project, device: Device): { text: string; supported: boolean } {
  const option = findVendorOption(getCategoryByType(device.type), device.vendor)
  const vendorId = vendorIdOf(device)
  const label = option?.vendor ?? device.vendor ?? '未填写'

  const profile = getProfile(vendorId)
  if (profile) return { text: profile.generate(buildContext(project, device)), supported: true }

  const switchGen = getSwitchGenerator(vendorId)
  if (vendorCapability(vendorId) === 'switch-only' && switchGen) {
    return {
      supported: false,
      text: [
        `# 设备 ${device.name}：厂商「${switchGen.label}」暂无“链路/端口配置”模板`,
        '# 该厂商已支持设备级默认标准配置（管理平面 / AAA / SSH / SNMPv3 / VLAN / 二层防护 / M-LAG / 端口 / 路由）',
        '# 请切到上方「设备级默认配置」通道，填意图文件后生成',
      ].join('\n'),
    }
  }
  return {
    supported: false,
    text: [
      `# 设备 ${device.name}：厂商「${label}」暂无配置模板`,
      `# 目前有链路/端口配置模板的厂商：${registeredVendors().join(' / ')}`,
    ].join('\n'),
  }
}

const INTENT_STORAGE_KEY = 'rdesign:switch-intent'

/** 设备级默认标准配置通道：意图 YAML → 生成，与 CLI `switch` 完全同一条代码路径 */
function SwitchDefaultsPanel({ project }: { project: Project }) {
  const [yaml, setYaml] = useState<string>(() => {
    try {
      return localStorage.getItem(INTENT_STORAGE_KEY) ?? switchIntentTemplate()
    } catch {
      return switchIntentTemplate()
    }
  })
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    try {
      localStorage.setItem(INTENT_STORAGE_KEY, yaml)
    } catch {
      /* 隐私模式下 localStorage 不可用，忽略 */
    }
  }, [yaml])

  const parsed = useMemo(() => parseSwitchIntent(yaml), [yaml])
  const errors = parsed.issues.filter((i) => i.level === 'error')
  const warnings = parsed.issues.filter((i) => i.level === 'warn')

  const generated = useMemo(() => {
    if (!parsed.intent || errors.length > 0) return null
    try {
      // 与 CLI 一致：意图未给 VLAN 清单时，按最佳实践归属推导
      return generateSwitchDefaults(withBestPracticeDefaults(parsed.intent))
    } catch (err) {
      return `# 生成失败：${(err as Error).message}`
    }
  }, [parsed.intent, errors.length])

  const missing = useMemo(
    () => (parsed.intent && errors.length === 0 ? collectMissing(withBestPracticeDefaults(parsed.intent)) : []),
    [parsed.intent, errors.length],
  )

  const copy = async () => {
    if (!generated) return
    await navigator.clipboard.writeText(generated)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const hostname = parsed.intent?.hostname ?? 'switch-intent'

  return (
    <div className="flex h-full flex-col gap-2 p-4">
      <p className="text-muted-foreground font-mono text-xs">
        设备级默认标准配置（管理平面 / AAA / SSH / SNMPv3 / VLAN / 二层防护 / M-LAG / 端口 / 路由）。
        与命令行 <span className="text-slate-700">rdesign switch &lt;intent.yaml&gt;</span> 走同一条生成路径；
        最佳实践基线可编辑且显式值优先；IP、端口、口令等未提供时输出 <span className="text-slate-700">&lt;待补充&gt;</span>。
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground font-mono text-[11px]">
          当前项目：{project.name}（{project.devices.length} 台设备）
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="gap-1.5"
            onClick={() => setYaml(switchIntentTemplate())}
            title="恢复为模板（会覆盖当前输入）"
          >
            <RotateCcw className="h-3.5 w-3.5" /> 恢复模板
          </Button>
          <Button variant="outline" size="sm" className="gap-1.5" onClick={copy} disabled={!generated}>
            {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? '已复制' : '复制'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="gap-1.5"
            disabled={!generated}
            onClick={() => generated && downloadFile(`${hostname}-默认配置.txt`, generated)}
          >
            <Download className="h-3.5 w-3.5" /> 下载
          </Button>
        </div>
      </div>

      {(errors.length > 0 || warnings.length > 0) && (
        <div className="border-border max-h-24 space-y-0.5 overflow-auto rounded border p-2 font-mono text-[11px]">
          {errors.map((e, i) => (
            <p key={`e${i}`} className="text-red-600">
              错误：{e.message}
            </p>
          ))}
          {warnings.map((w, i) => (
            <p key={`w${i}`} className="text-amber-600">
              警告：{w.message}
            </p>
          ))}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-2 gap-2">
        <div className="flex min-h-0 flex-col gap-1">
          <span className="text-muted-foreground font-mono text-[11px]">意图（YAML）</span>
          <Textarea
            value={yaml}
            onChange={(e) => setYaml(e.target.value)}
            spellCheck={false}
            className="min-h-0 flex-1 resize-none font-mono text-[11px] leading-relaxed"
          />
        </div>
        <div className="flex min-h-0 flex-col gap-1">
          <span className="text-muted-foreground font-mono text-[11px]">
            {generated
              ? `生成结果${missing.length > 0 ? ` · 待补充 ${missing.length} 项（见文末清单）` : ' · 无待补充项'}`
              : '生成结果（意图有错误时不生成）'}
          </span>
          <pre className="border-border bg-panel min-h-0 flex-1 overflow-auto rounded-md border p-3 font-mono text-[11px] leading-relaxed text-slate-700">
            {generated ?? '# 先修正左侧意图文件的错误'}
          </pre>
        </div>
      </div>
    </div>
  )
}

// 配置脚本视图：链路配置按设备分 Tab；设备级默认配置按意图文件生成
export default function ConfigView({ project }: { project: Project }) {
  const switches = project.devices.filter((d) => d.type === 'switch')
  const [mode, setMode] = useState<'link' | 'default' | 'batch'>('link')
  const [active, setActive] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const current = switches.find((s) => s.id === active) ?? switches[0]

  const generated = useMemo(() => {
    if (!current) return null
    return renderDevice(project, current)
  }, [project, current])

  const copy = async () => {
    if (!generated) return
    await navigator.clipboard.writeText(generated.text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const downloadAll = () => {
    const parts = switches.map((s) => renderDevice(project, s).text)
    downloadFile(`${project.name}-交换机配置汇总.txt`, parts.join('\n\n\n'))
  }

  const profileLabel = current ? getProfile(vendorIdOf(current))?.label : undefined

  return (
    <div className="flex h-full flex-col p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Tabs value={mode} onValueChange={(v) => setMode(v as 'link' | 'default' | 'batch')}>
          <TabsList>
            <TabsTrigger value="link" className="font-mono text-xs">
              链路配置
            </TabsTrigger>
            <TabsTrigger value="default" className="font-mono text-xs">
              设备级默认配置
            </TabsTrigger>
            <TabsTrigger value="batch" className="font-mono text-xs">
              批量规划生成
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {mode === 'link' && (
          <>
            <Tabs value={current?.id} onValueChange={setActive}>
              <TabsList>
                {switches.map((s) => (
                  <TabsTrigger key={s.id} value={s.id} className="font-mono text-xs">
                    {s.name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <div className="ml-auto flex items-center gap-2">
              <Button variant="outline" size="sm" className="gap-1.5" onClick={copy}>
                {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? '已复制' : '复制'}
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => current && generated && downloadFile(`${current.name}.txt`, generated.text)}
              >
                <Download className="h-3.5 w-3.5" /> 下载本台
              </Button>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={downloadAll}>
                <Download className="h-3.5 w-3.5" /> 下载全部
              </Button>
            </div>
          </>
        )}
      </div>

      {mode === 'batch' ? (
        <div className="-m-4 min-h-0 flex-1">
          <SwitchBatchPanel projectName={project.name} />
        </div>
      ) : mode === 'default' ? (
        <div className="-m-4 min-h-0 flex-1">
          <SwitchDefaultsPanel project={project} />
        </div>
      ) : (
        <>
          <p className="text-muted-foreground mb-2 font-mono text-xs">
            {profileLabel
              ? `模板：${profileLabel} · 生成内容含「待补充」项（掩码、Eth-Trunk、路由等），刷入前请人工核对`
              : '当前设备没有链路/端口配置模板，下方说明该厂商已支持的能力层级'}
          </p>
          <pre className="border-border bg-panel flex-1 overflow-auto rounded-md border p-4 font-mono text-xs leading-relaxed text-slate-700">
            {generated?.text}
          </pre>
        </>
      )}
    </div>
  )
}
