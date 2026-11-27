// 右侧编辑面板：表单 / YAML 双通道
//
// 两个通道改的是同一份 Project：
//  · 表单按 activeTab 显示对应模块的字段（项目 / 上架图 / 连线表 …），适合逐项录入；
//  · YAML 直接编辑全文，适合粘贴已有规划或批量改。
// 表单输入即时写回（受控组件 + setProject），没有「保存」按钮：中间视图与导出物
// 都从同一份数据派生，多一个保存状态就多一个「看到的是旧值」的机会。
//
// 服务器主机名在这里就转小写（输入即转、失焦再规整），不等到校验才报错：
// 大写主机名在 core 里是 error，早一步修正比事后找错省事。

import { useEffect, useMemo, useState } from 'react'
import type { AswKind, Device, Link, NetworkSegment, NetPlane, NetworkStructure, Project, Rack, Uplink } from '@rdesign/core'
import {
  uid,
  ASW_KINDS,
  ASW_KIND_LABEL,
  datacentersOfAz,
  defaultHeightOf,
  DEVICE_CATEGORIES,
  ensureDatacenter,
  NET_PLANES,
  NET_PLANE_LABEL,
  NETWORK_STRUCTURES,
  buildSwitchWiringRows,
  addUplink,
  updateUplink,
  removeUplink,
  uplinkLinkId,
  UPLINK_LINK_PREFIX,
  rackTree,
  removeAz,
  removeDatacenter,
  renameDatacenter,
  resolveUplinkPorts,
  setDatacenterRoom,
  STRUCTURE_LABEL,
  asHostnameInput,
  findRoleOption,
  findVendorOption,
  findOccupant,
  getCategoryByType,
  inCidr,
  isAccessSwitch,
  isOobSwitch,
  modelsOf,
  normalizeServerHostname,
  placeDevice,
  MEDIA_HINTS,
  parseIpCidr,
  parseIpv4,
  MAX_RACK_UNITS,
  MIN_RACK_UNITS,
  MAX_VLAN_ID,
  MIN_VLAN_ID,
  MAX_CABLE_LENGTH_M,
  isValidRackUnits,
  isValidVlanId,
  isValidCableLength,
} from '@rdesign/core'
import { parseProject, projectToYaml, type ValidationIssue } from '@rdesign/core'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Plus, Trash2, RefreshCw, Check, ChevronDown, ChevronRight } from 'lucide-react'
import { ModelPicker } from '@/components/model-picker'

export type MainTab = 'project' | 'topology' | 'rack' | 'links' | 'config'

interface Props {
  project: Project
  setProject: (p: Project) => void
  activeTab: MainTab
}

/**
 * 字段级输入框。边框用中性浅灰而不是主题蓝：
 * 卡片框也是淡蓝，两者同色时卡片内一堆矩形与卡片边界糊成一片；
 * 换成更浅的中性灰，输入框退到「字段」这一层，卡片的边界就出来了。
 */
const inputCls = 'h-7 border-slate-200 px-2 font-mono text-xs'
/**
 * 卡片头里的「名称」输入：常态无框，hover / 聚焦才显出边框。
 *
 * 卡片头已经有色条与白底，再套一个和字段同一个颜色的输入框边框，就成了「框里有框」——
 * 一串资源列下来全是横条，看不出哪些是结构、哪些是字段。
 */
const headInputCls = 'h-6 border-transparent bg-transparent px-1 font-mono text-xs font-semibold text-slate-800 hover:border-border'
/**
 * 层级短标签（AZ / 机房）：右栏只有几百像素，再给每层加一条标题栏就吃掉整整一行。
 * 用一个 9px 小签说明「这行是哪一层」——名称输入框长得都一样，没有标签时
 * 三层缩进看下来只知道「有从属」，说不出谁是谁。
 */
const levelTagCls = 'shrink-0 rounded bg-slate-100 px-1 py-0.5 font-mono text-[9px] leading-none text-slate-500'
const levelTagAzCls = 'shrink-0 rounded bg-primary/10 px-1 py-0.5 font-mono text-[9px] leading-none text-primary'
/** 格式不对时立刻变红框：IP/网段这类字段等提交才报错，等于让人把错值抄进下一层 */
const badCls = 'border-red-400 bg-red-50'

/** 全空的子对象不落进模型：`hardware: {cpu: ''}` 会以空串出现在导出的 YAML 里 */
function dropEmpty<T extends Record<string, unknown>>(o: T | undefined): T | undefined {
  if (!o) return undefined
  const kept = Object.entries(o).filter(([, v]) => typeof v === 'string' && v.trim() !== '')
  return kept.length ? (Object.fromEntries(kept) as T) : undefined
}

/** Select 的「清空」项：Radix 不接受空串作为 item value，只能用一个不会被设备名占用的哨兵 */
const NONE = '__none__'

/**
 * 除管理网之外的平面。管理网地址在设备卡第三行有独立输入框（对应 Device.mgmtIp），
 * 不再在多平面里重复一份——两个输入框写同一个字段，迟早会填出两个值。
 */
const PLANE_ADDRS: NetPlane[] = NET_PLANES.filter((p) => p !== 'mgmt')

/**
 * 需要标平面的交换机角色：接入层服务某一个平面。
 * 汇聚（PSW）与核心（CSW）跨平面承载，给它们选一个平面是错的信息，
 * 所以这两类不显示平面选择器，而不是显示出来让人随便挑。
 */
const PLANE_ROLES = ['ASW', 'OSW', 'OASW']

// ———————————————— 通用 ————————————————

/**
 * 一级分区：一个功能模块（项目信息 / 机房·机柜 / 设备 / 链路 / 网段 / 配置）。
 *
 * 分区不画卡片框——它是「章节」不是「条目」。层级靠标题左侧那道 3px 主色竖条与
 * 分区之间的分隔线表达；卡片框留给真正的同级资源（见 form-card）。
 *
 * 可折叠：设备 40 台、链路 30 条时，整区占三四屏，想改机房要一路滚过去。
 * 收起后只留标题条，分区之间可以互相「躲开」。添加资源时自动展开——
 * 折叠状态下点「添加」，新卡在折叠区里生成，等于让它凭空消失。
 */
function Section({ title, onAdd, children, titleClassName }: { title: string; onAdd?: () => void; children: React.ReactNode; titleClassName?: string }) {
  const [open, setOpen] = useState(true)
  return (
    <section className="form-section">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="group flex min-w-0 items-center gap-1.5 rounded text-left"
            title={open ? '收起本区' : '展开本区'}
          >
            <span className="block h-3 w-[3px] shrink-0 rounded-sm bg-primary/50" aria-hidden />
            <span className={`font-mono font-semibold tracking-widest text-slate-500 uppercase group-hover:text-slate-700 ${titleClassName ?? 'text-[11px]'}`}>
              {title}
            </span>
            {open
              ? <ChevronDown className="h-3 w-3 shrink-0 text-slate-400 group-hover:text-slate-600" />
              : <ChevronRight className="h-3 w-3 shrink-0 text-slate-400 group-hover:text-slate-600" />}
          </button>
        </h3>
        {onAdd && (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 gap-1 px-2 text-xs"
            onClick={() => {
              setOpen(true)
              onAdd()
            }}
          >
            <Plus className="h-3 w-3" /> 添加
          </Button>
        )}
      </div>
      {/* 同级资源之间 10px：比卡内行距（6px）大一档，卡片才能被看成「一个整体」 */}
      {open && <div className="space-y-2.5">{children}</div>}
    </section>
  )
}

function YamlEditor({ project, setProject }: Omit<Props, 'activeTab'>) {
  const [text, setText] = useState(() => projectToYaml(project))
  const [issues, setIssues] = useState<ValidationIssue[]>([])
  const [applied, setApplied] = useState(false)

  useEffect(() => {
    setText(projectToYaml(project))
  }, [project])

  const apply = () => {
    const { project: parsed, issues } = parseProject(text)
    setIssues(issues)
    setApplied(false)
    if (parsed) {
      setProject(parsed)
      setApplied(true)
      setTimeout(() => setApplied(false), 1500)
    }
  }

  return (
    <div className="flex h-full flex-col p-3">
      <div className="mb-2 flex items-center gap-2">
        <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={apply}>
          {applied ? <Check className="h-3.5 w-3.5" /> : null}
          {applied ? '已应用' : '应用 YAML'}
        </Button>
        <Button variant="ghost" size="sm" className="h-7 gap-1 text-xs" onClick={() => { setText(projectToYaml(project)); setIssues([]) }}>
          <RefreshCw className="h-3 w-3" /> 放弃修改，从模型重载
        </Button>
      </div>
      {issues.length > 0 && (
        <div className="mb-2 max-h-32 space-y-1 overflow-auto rounded border border-red-200 bg-red-50 p-2">
          {issues.map((i, idx) => (
            <p key={idx} className={`font-mono text-[11px] ${i.level === 'error' ? 'text-red-600' : 'text-amber-600'}`}>
              [{i.level === 'error' ? '错误' : '警告'}] {i.message}
            </p>
          ))}
        </div>
      )}
      <Textarea
        className="flex-1 resize-none font-mono text-xs leading-relaxed"
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
      />
    </div>
  )
}

function SubPanel({ project, setProject, form }: Omit<Props, 'activeTab'> & { form: React.ReactNode }) {
  return (
    <Tabs defaultValue="form" className="flex h-full flex-col">
      <div className="border-border border-b px-3 pt-2">
        <TabsList className="w-full">
          <TabsTrigger value="form" className="flex-1 font-mono text-xs">表单</TabsTrigger>
          <TabsTrigger value="yaml" className="flex-1 font-mono text-xs">YAML</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="form" className="mt-0 flex-1 overflow-auto">
        {form}
      </TabsContent>
      <TabsContent value="yaml" className="mt-0 flex-1 overflow-hidden">
        <YamlEditor project={project} setProject={setProject} />
      </TabsContent>
    </Tabs>
  )
}

// ———————————————— 网段规划 ————————————————

/**
 * 网段是项目级数据，不挂在设备卡里：
 * 一台设备在多个平面各有地址，一个网段也可能被多台设备共用（M-LAG 对），
 * 挂在任一设备下都会变成「另一台看不到」。
 *
 * 终结设备用下拉而不是自由输入：core 按主机名精确匹配（交换机名大小写有含义），
 * 手填拼错就是一条 error，下拉从源头消掉拼写错。导入的台账里若有对不上的名字，
 * 这里点名报出来，不静默清空——那是别人的规划数据，替人删掉比留着更糟。
 *
 * 已知限制：`terminatedBy` 只记一台代表设备，M-LAG 对里对端那台要自己写网关地址。
 *
 * 提示文案不点 LLD 表名：LLD 九张表（说明 / 设备上架规划 / 设备命名规范 / 服务器接线表 /
 * 交换机接线表 / 服务器信息表 / 网络设备信息表 / 互联地址表 / 按角色设备明细）里没有
 * 「网络规划表」这个名字。网段最终会体现在互联地址表与网络设备信息表的取数上，
 * 但那是接线逻辑，写进表单提示只会随改动过期。
 */
function NetworksList({ project, patch }: { project: Project; patch: (fn: (p: Project) => Project) => void }) {
  const segments = project.networks ?? []
  const deviceNames = project.devices.map((d) => d.name)

  const update = (id: string, kv: Partial<NetworkSegment>) =>
    patch((p) => ({ ...p, networks: (p.networks ?? []).map((s) => (s.id === id ? { ...s, ...kv } : s)) }))

  const add = () =>
    patch((p) => ({
      ...p,
      networks: [...(p.networks ?? []), { id: uid('net'), plane: 'mgmt' as NetPlane, cidr: '' }],
    }))

  return (
    <>
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground font-mono text-[11px]">网段 {segments.length}</span>
        <Button variant="ghost" size="sm" className="h-6 gap-1 px-2 text-xs" onClick={add}>
          <Plus className="h-3 w-3" /> 网段
        </Button>
      </div>
      {segments.length === 0 && (
        <p className="text-muted-foreground font-mono text-[11px] leading-relaxed">
          还没有网段。一个网段一行：平面、VLAN、CIDR、网关、由哪台设备终结。
          按 IP 地址规划原表填，地址与网关推不出来的留空，不要编。
        </p>
      )}
      {segments.map((s) => {
        const cidrOk = !!s.cidr && !!parseIpCidr(s.cidr)
        const gatewayBad = !!s.gateway && cidrOk && inCidr(s.gateway, s.cidr) === false
        const orphan = !!s.terminatedBy && !deviceNames.includes(s.terminatedBy)
        return (
          <div key={s.id} className="form-card form-card--net space-y-1.5 p-2">
            {/* 地址单独一行：面板只有 300px，网络信息又是三级缩进，把 CIDR 塞在
                「平面 + VLAN + 删除」同一行只剩 40px——「10.10.0.0/24」显示成「10.10」，
                而这恰恰是最不能看错的一列 */}
            <div className="flex items-center gap-1.5">
              <Input
                className={`${inputCls} min-w-0 flex-1 ${s.cidr && !cidrOk ? badCls : ''}`}
                value={s.cidr}
                placeholder="10.89.12.0/24"
                title={s.cidr || 'CIDR'}
                onChange={(e) => update(s.id, { cidr: e.target.value })}
              />
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
                onClick={() => patch((p) => ({ ...p, networks: (p.networks ?? []).filter((x) => x.id !== s.id) }))}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
            <div className="flex items-center gap-1.5">
              <Select value={s.plane} onValueChange={(v) => update(s.id, { plane: v as NetPlane })}>
                <SelectTrigger className={`${inputCls} w-20 shrink-0`} title={NET_PLANE_LABEL[s.plane]}>
                  {/* 触发器只显示平面代号：中文标签描述长（「管理网（融合结构含…）」），
                      塞进 80px 会把同一行的 VLAN 挤没。下拉里给全称。
                      80px 是「biz-inner」这种最长代号的宽度，再窄就只剩「biz-inn」 */}
                  <SelectValue>{s.plane}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {NET_PLANES.map((p) => (
                    <SelectItem key={p} value={p} className="font-mono text-xs">
                      {p} · {NET_PLANE_LABEL[p]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                className={`${inputCls} w-14 shrink-0`}
                type="number"
                min={MIN_VLAN_ID}
                max={MAX_VLAN_ID}
                step={1}
                value={s.vlan ?? ''}
                placeholder="VLAN"
                title={`VLAN（${MIN_VLAN_ID}-${MAX_VLAN_ID}）`}
                onChange={(e) => {
                  const raw = e.target.value
                  if (raw.trim() === '') { update(s.id, { vlan: undefined }); return }
                  const n = Number(raw)
                  // 超范围不写回，输入框会回弹到原值：HTML 的 min/max 只管 spinner 与表单校验，
                  // 手输 99999 仍会触发 onChange，不在这里挡就会把非法 VLAN 存进项目
                  if (isValidVlanId(n)) update(s.id, { vlan: n })
                }}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Input
                className={`${inputCls} min-w-0 flex-1 ${gatewayBad ? badCls : ''}`}
                value={s.gateway ?? ''}
                placeholder="网关"
                onChange={(e) => update(s.id, { gateway: e.target.value || undefined })}
              />
              <Select
                value={s.terminatedBy ?? NONE}
                onValueChange={(v) => update(s.id, { terminatedBy: v === NONE ? undefined : v })}
              >
                <SelectTrigger className={`${inputCls} min-w-0 flex-1`}><SelectValue placeholder="终结设备" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE} className="font-mono text-xs">未指定</SelectItem>
                  {deviceNames.map((n) => (
                    <SelectItem key={n} value={n} className="font-mono text-xs">{n}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* 用途与备注各占一半：用途是中文短语（「服务器带内管理」），
                挤在平面+VLAN 那一行只剩 70px，显示成「服务器带」 */}
            <div className="flex items-center gap-1.5">
              <Input
                className={`${inputCls} min-w-0 flex-1`}
                value={s.usage ?? ''}
                placeholder="用途（进 LLD）"
                onChange={(e) => update(s.id, { usage: e.target.value || undefined })}
              />
              <Input
                className={`${inputCls} min-w-0 flex-1`}
                value={s.desc ?? ''}
                placeholder="备注"
                onChange={(e) => update(s.id, { desc: e.target.value || undefined })}
              />
            </div>
            {s.cidr && !cidrOk && (
              <p className="font-mono text-[10px] text-red-600">网段要写成 a.b.c.d/n（掩码 0–32）</p>
            )}
            {gatewayBad && (
              <p className="font-mono text-[10px] text-red-600">网关 {s.gateway} 不在 {s.cidr} 内</p>
            )}
            {orphan && (
              <p className="font-mono text-[10px] text-amber-600">
                终结设备「{s.terminatedBy}」不在本项目设备清单（按主机名精确匹配，大小写敏感）
              </p>
            )}
          </div>
        )
      })}
    </>
  )
}

// ———————————————— 项目 ————————————————

/** 删 AZ 的统一说明：两个页签都调它，避免一处说「机房没了」另一处说「机柜没了」。
 *  机柜不会被删（柜里有设备台账），失去 AZ 后落到「未知 AZ」组等重新指定。 */
function azRemovalNotice(azName: string, datacenters: number, racks: Rack[]): string {
  return (
    `AZ「${azName}」已删除：${datacenters} 个机房目录一并移除` +
    (racks.length
      ? `；${racks.length} 个机柜（${racks.map((r) => r.name).join('、')}）失去所属 AZ，需重新指定（柜内设备未动）`
      : '')
  )
}

/**
 * 表单里的层级节点：Region（二级）→ AZ（三级）→ 机房（四级），网络信息与 AZ 同级。
 *
 * 为什么用「缩进 + 折叠」而不是每层加一条标题横条：右侧栏只有 300px 宽，
 * 一条横条（内边距 + 大字 + 边框）就要吃掉 30px，三层叠下来字段就没地方放了。
 * 缩进本身已经在说从属关系，横条只保留在项目级。
 *
 * 默认展开：层级是用来「看清楚现在有什么」的，一进来全折叠等于多一次点击。
 */
function FormNode({
  level,
  title,
  meta,
  actions,
  children,
  defaultOpen = true,
}: {
  level: 2 | 3 | 4
  title: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  // 二级（Region）是一张卡：白底 + 左主色条。三级（AZ）与四级（机房）同样是白底卡，
  // 但去阴影、色条更淡、层层缩进——一层有卡一层没卡，同一栏看起来就像只画了一半
  // （2026-11-25 RJ 反馈：AZ / 机房那块跟下面设备卡的风格不一致）。
  const shell =
    level === 2
      ? 'form-card form-card--struct'
      : level === 3
        ? 'form-card form-card--struct form-card--nested'
        : 'form-card form-card--nested form-card--leaf'
  const indent = level === 4 ? 'ml-1.5' : ''
  return (
    <div className={`${indent} ${shell}`}>
      <div className="flex items-center gap-1 px-1 py-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={open ? '收起' : '展开'}
          className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-1">{title}</div>
        {meta}
        {actions}
      </div>
      {open && <div className="space-y-1.5 px-1.5 pb-1.5">{children}</div>}
    </div>
  )
}

function ProjectForm({ project, setProject }: Omit<Props, 'activeTab'>) {
  const patch = (fn: (p: Project) => Project) => setProject(fn(project))
  // 删除 Region / AZ 之后要说清楚「哪些东西失去了归属」。表单即时写回、没有撤销，
  // 只把行删掉而不说明，用户无法判断那几台机柜是丢了还是变成待指定。
  const [notice, setNotice] = useState('')

  const regionIds = new Set(project.regions.map((r) => r.id))
  // AZ 的 region 为空或指向已删除的 Region 时不兜住，这几条 AZ 连同上挂的机房、机柜
  // 会从表单里整块消失，页面也不报错——与「设备没有机柜」同一类：用户只会以为数据丢了。
  const orphanAzs = project.azs.filter((az) => !regionIds.has(az.region))
  const firstRegion = project.regions[0]
  const azsOfRegion = (region: string) => project.azs.filter((a) => a.region === region)
  const racksOfAz = (az: string) => project.racks.filter((r) => r.az === az)

  const addRegion = () =>
    patch((p) => ({ ...p, regions: [...p.regions, { id: uid('region'), name: `Region-${p.regions.length + 1}` }] }))

  const deleteRegion = (id: string, name: string) => {
    const azs = azsOfRegion(id)
    patch((p) => ({ ...p, regions: p.regions.filter((r) => r.id !== id) }))
    setNotice(
      azs.length
        ? `Region「${name}」已删除：${azs.length} 个 AZ（${azs.map((a) => a.name).join('、')}）失去归属，已列在「未归属 Region」下，需重新指定`
        : `Region「${name}」已删除`,
    )
  }

  const addAz = (region: string) =>
    patch((p) => ({ ...p, azs: [...p.azs, { id: uid('az'), name: `AZ-${p.azs.length + 1}`, region }] }))

  const deleteAz = (azId: string, azName: string) => {
    const { project: next, datacenters, racks } = removeAz(project, azId)
    setProject(next)
    setNotice(azRemovalNotice(azName, datacenters, racks))
  }

  const addDatacenter = (az: string) =>
    patch((p) => ensureDatacenter(p, az, `机房-${datacentersOfAz(project, az).length + 1}`))

  const deleteDatacenter = (az: string, name: string) => {
    const { project: next, cleared } = removeDatacenter(project, az, name)
    setProject(next)
    setNotice(
      cleared
        ? `机房「${name}」已删除：${cleared} 个机柜改为未分配机房（柜内设备未动）`
        : `机房「${name}」已删除`,
    )
  }

  /** 一个 AZ 节点连同它的机房行。写成闭包函数而不是组件：内联组件每次渲染都是新类型，输入框会失焦 */
  const renderAz = (az: { id: string; name: string; region: string }) => {
    const dcs = datacentersOfAz(project, az.id)
    const racks = racksOfAz(az.id)
    const loose = racks.filter((r) => !(r.datacenter ?? '').trim()).length
    return (
      <FormNode
        key={az.id}
        level={3}
        title={
          <>
            <span className={levelTagAzCls}>AZ</span>
            <Input
              className={`${headInputCls} min-w-0 flex-1`}
              value={az.name}
              onChange={(e) => patch((p) => ({ ...p, azs: p.azs.map((x) => (x.id === az.id ? { ...x, name: e.target.value } : x)) }))}
              placeholder="AZ 编号"
            />
          </>
        }
        meta={<span className="text-muted-foreground shrink-0 font-mono text-[10px]">{dcs.length} 机房</span>}
        actions={
          <>
            <Button variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs" onClick={() => addDatacenter(az.id)}>
              <Plus className="h-3 w-3" /> 机房
            </Button>
            <Button variant="ghost" size="sm" className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
              onClick={() => deleteAz(az.id, az.name)}>
              <Trash2 className="h-3 w-3" />
            </Button>
          </>
        }
      >
        {dcs.length === 0 && (
          <p className="text-muted-foreground font-mono text-[10px]">还没有机房：点上面的「+ 机房」添加</p>
        )}
        {/* 归属 Region：树里已经表达了从属，但这个下拉是两个用途——把 AZ 挪到别的 Region，
            以及给「未归属 Region」里的 AZ 重新指定归属。只有一个 Region 且已归属时不必出现，
            那是重复信息；一个 Region 都没有时也不出现（没有可选项，下拉会是空的）。 */}
        {(project.regions.length > 1 || !regionIds.has(az.region)) && project.regions.length > 0 && (
          <div className="ml-4 flex items-center gap-1.5">
            <span className="text-muted-foreground shrink-0 font-mono text-[10px]">归属</span>
            <Select
              value={regionIds.has(az.region) ? az.region : NONE}
              onValueChange={(v) =>
                patch((p) => ({ ...p, azs: p.azs.map((x) => (x.id === az.id ? { ...x, region: v === NONE ? '' : v } : x)) }))
              }
            >
              <SelectTrigger className={`${inputCls} min-w-0 flex-1`}><SelectValue placeholder="未归属" /></SelectTrigger>
              <SelectContent>
                {project.regions.map((r) => (
                  <SelectItem key={r.id} value={r.id} className="font-mono text-xs">{r.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {dcs.map((name) => {
          const n = racks.filter((r) => (r.datacenter ?? '').trim() === name).length
          return (
            <div key={name} className="ml-4 flex items-center gap-1.5">
              <span className={levelTagCls}>机房</span>
              <DatacenterNameField
                value={name}
                onCommit={(v) => {
                  patch((p) => renameDatacenter(p, az.id, name, v))
                  setNotice(`机房「${name}」改名为「${v}」，该机房下 ${n} 个机柜已同步`)
                }}
              />
              <span className="text-muted-foreground shrink-0 font-mono text-[10px]">{n} 柜</span>
              <Button variant="ghost" size="sm" className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
                onClick={() => deleteDatacenter(az.id, name)}>
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          )
        })}
        {loose > 0 && (
          <p className="ml-4 font-mono text-[10px] text-amber-600">
            {loose} 个机柜未分配机房（在上架图里给机柜指定）
          </p>
        )}
      </FormNode>
    )
  }

  /** 网络信息：结构 + 网段。数据是平台级的（`project.structure` / `project.networks`），
   *  挂一个节点而不是每层复制一份——同一字段出现两个输入框，迟早填出两个值。
   *  level 传参：正常挂在 Region 下（三级），没有 Region 时退到二级，不能跟着消失 */
  const renderNetworkInfo = (level: 2 | 3) => (
    <FormNode
      level={level}
      title={<span className="font-mono text-[11px] font-semibold text-slate-600">网络信息</span>}
      meta={<span className="text-muted-foreground shrink-0 font-mono text-[10px]">平台级</span>}
    >
      {/* 网络结构是 VLAN 集合的判据，缺了就只能报缺口——不按角色名猜 */}
      <Select
        value={project.structure ?? NONE}
        onValueChange={(v) => patch((p) => ({ ...p, structure: v === NONE ? undefined : (v as NetworkStructure) }))}
      >
        <SelectTrigger className={`${inputCls} w-full`}>
          <SelectValue placeholder="网络结构（未指定）" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE} className="font-mono text-xs">未指定</SelectItem>
          {NETWORK_STRUCTURES.map((s) => (
            <SelectItem key={s} value={s} className="font-mono text-xs">
              {STRUCTURE_LABEL[s]}（{s}）
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="text-muted-foreground font-mono text-[10px] leading-relaxed">
        结构决定 VLAN 组织：三网分离时管理网接入交换机只有 89/91，融合才带业务与存储 VLAN。
        全项目共用一份，不随 Region 分叉。
      </p>
      <NetworksList project={project} patch={patch} />
    </FormNode>
  )

  return (
    <div>
      <Section title="项目信息">
        <Input
          className={inputCls}
          value={project.name}
          onChange={(e) => patch((p) => ({ ...p, name: e.target.value }))}
          placeholder="项目名称"
        />
        <p className="text-muted-foreground font-mono text-[11px] leading-relaxed">
          项目名称会显示在拓扑图、上架图、连线表和配置脚本的标题中。
          网络结构与地址规划在下面的「网络信息」里。
        </p>
      </Section>

      <Section title={`Region ${project.regions.length}`} onAdd={addRegion}>
        {notice && (
          <p className="rounded border border-amber-200 bg-amber-50 p-1.5 font-mono text-[10px] leading-relaxed text-amber-700">
            {notice}
          </p>
        )}
        {project.regions.length === 0 && (
          <p className="text-muted-foreground font-mono text-[11px] leading-relaxed">
            还没有 Region：先加 Region，再在它下面加 AZ、机房。
          </p>
        )}
        {project.regions.map((r, idx) => (
          <FormNode
            key={r.id}
            level={2}
            title={
              <Input
                className={`${headInputCls} min-w-0 flex-1`}
                value={r.name}
                onChange={(e) => patch((p) => ({ ...p, regions: p.regions.map((x) => (x.id === r.id ? { ...x, name: e.target.value } : x)) }))}
                placeholder="Region 名称"
              />
            }
            meta={<span className="text-muted-foreground shrink-0 font-mono text-[10px]">{azsOfRegion(r.id).length} AZ</span>}
            actions={
              <>
                <Button variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs" onClick={() => addAz(r.id)}>
                  <Plus className="h-3 w-3" /> AZ
                </Button>
                <Button variant="ghost" size="sm" className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
                  onClick={() => deleteRegion(r.id, r.name)}>
                  <Trash2 className="h-3 w-3" />
                </Button>
              </>
            }
          >
            {azsOfRegion(r.id).map((az) => renderAz(az))}
            {azsOfRegion(r.id).length === 0 && (
              <p className="text-muted-foreground ml-2 font-mono text-[10px]">还没有 AZ：点上面的「+ AZ」添加</p>
            )}
            {/* 网络信息与 AZ 同级，但只有一份（数据在项目上）。
                放在第一个 Region 下：用户按「Region 下挂 AZ 与网络信息」的顺序找得到；
                其余 Region 只留一行指引，避免同一份地址规划被复制成多份。 */}
            {idx === 0 && renderNetworkInfo(3)}
            {idx > 0 && (
              <p className="ml-2 font-mono text-[10px] text-slate-400">
                网络信息（结构 / 网段）是平台级的，统一在「{firstRegion?.name ?? 'Region 1'}」下维护
              </p>
            )}
          </FormNode>
        ))}

        {orphanAzs.length > 0 && (
          <FormNode
            level={2}
            title={<span className="font-mono text-[11px] text-amber-700">未归属 Region</span>}
            meta={<span className="text-muted-foreground shrink-0 font-mono text-[10px]">{orphanAzs.length} AZ</span>}
          >
            <p className="font-mono text-[10px] leading-relaxed text-amber-700">
              这些 AZ 的所属 Region 已被删除：机房与机柜都还在，把它们改挂到某个 Region 下即可。
            </p>
            {orphanAzs.map((az) => renderAz(az))}
          </FormNode>
        )}

        {/* 没有 Region 时网络信息不能跟着消失——结构缺了，VLAN 只能报缺口 */}
        {project.regions.length === 0 && renderNetworkInfo(2)}
      </Section>
    </div>
  )
}

// ———————————————— 拓扑 ————————————————

function TopologyForm() {
  return (
    <div className="p-4">
      <p className="text-muted-foreground font-mono text-xs leading-relaxed">
        拓扑图根据「上架图」中的设备与「连线表」中的链路自动生成。
        <br /><br />
        在中间画布中可以拖拽节点调整位置、Shift+拖拽创建连线、滚轮缩放、点击节点查看关联链路。
      </p>
    </div>
  )
}

// ———————————————— 上架图（机柜 + 设备） ————————————————

type DeviceCategoryId = 'switch' | 'server' | 'security' | 'other'

/** 新增设备的默认名前缀。服务器主机名必须全小写，所以不能再用 DEV-n。 */
function defaultDeviceName(type: Device['type'], n: number): string {
  switch (type) {
    case 'server':
      return `srv-${n}`
    case 'switch':
      return `sw-${n}`
    case 'firewall':
      return `fw-${n}`
    default:
      return `dev-${n}`
  }
}

/**
 * 机房名输入：草稿 + 失焦/回车提交。
 *
 * 为什么不能逐键写回：改名会批量改该机房下所有机柜的 `datacenter`，逐键提交等于
 * 每敲一个字就把全部机柜改一次；中间态（只敲了半个名字）还会进数据、进导出。
 * 失焦时读 `currentTarget.value` 而不是 state 草稿——同一帧内输入即失焦时闭包里还是旧值。
 */
function DatacenterNameField({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <Input
      className={`${headInputCls} flex-1`}
      value={draft ?? value}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        const next = e.currentTarget.value.trim()
        setDraft(null)
        if (next && next !== value) onCommit(next)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      placeholder="机房名（如 中卫 A 楼）"
    />
  )
}

function RackForm({ project, setProject }: Omit<Props, 'activeTab'>) {
  const patch = (fn: (p: Project) => Project) => setProject(fn(project))
  const [deviceCategory, setDeviceCategory] = useState<DeviceCategoryId>('switch')
  // 最近一次被拒绝的落位尝试。表单即时写回、没有「保存」按钮，
  // 若只是拒绝写入而不说明，用户看到的就只是「输进去的数自己弹回去了」。
  const [notice, setNotice] = useState('')

  const updateDevice = (id: string, kv: Partial<Device>) =>
    patch((p) => ({ ...p, devices: p.devices.map((d) => (d.id === id ? { ...d, ...kv } : d)) }))

  /**
   * 机柜 / U 位 / 高度的唯一写入口：先判定放不放得下，再决定是否落库。
   *
   * 为什么不在「导出/生成配置」时才拦：那是最后一道，用户已经按错的上架图干完了活。
   * 上架图按 rack id 取设备、按 u 画方块，重叠只会画成两块叠在一起，
   * 少一台设备只会显示一块空白——界面上看不出任何异常，必须在录入时就挡住。
   */
  /**
   * 与 commitSlot 同一入口，但允许换 U：型号从 1U 换成 2U 时当前位置往往放不下，
   * 直接拒绝等于「换个高型号就换不了」，所以这里退到最低空位并说明（不静默挪）。
   */
  const commitSlot = (
    d: Device,
    kv: { rack?: string; u?: number; height?: number },
    extra: Partial<Device> = {},
    relocate = false,
  ) => {
    const rackId = kv.rack ?? d.rack
    const u = kv.u ?? d.u
    const height = kv.height ?? d.height
    const rack = project.racks.find((r) => r.id === rackId)
    if (!rack) {
      setNotice(`设备 ${d.name} 还没有机柜：先建机柜，再选柜与 U 位`)
      return
    }
    if (!Number.isInteger(u) || u < 1 || !Number.isInteger(height) || height < 1) {
      setNotice(`U 位与高度都必须是正整数（收到 U${u} / ${height}U），未保存`)
      return
    }
    // 物理上限先于机柜 U 数判：老数据里机柜 U 数本身写了大数时，两者都大看着「自洽」，
    // 但机柜装不下、上架图也画不出来。上限与 limits.ts 同源，不在这里另写 60。
    if (u + height - 1 > MAX_RACK_UNITS) {
      setNotice(`U${u} 起 ${height}U 超过机柜物理上限 ${MAX_RACK_UNITS}U，未保存`)
      return
    }
    if (u + height - 1 > rack.units) {
      setNotice(`U${u} 起 ${height}U 超出机柜 ${rack.name} 的 ${rack.units}U（最多 ${MAX_RACK_UNITS}U），未保存`)
      return
    }
    const occupant = findOccupant(project, rackId, u, height, d.id)
    if (occupant) {
      if (relocate) {
        const res = placeDevice(project, rackId, height, d.id, u)
        if (res.ok) {
          setNotice(`机柜 ${rack.name} 的 U${u} 已被 ${occupant.name} 占用，已放到 U${res.u}`)
          updateDevice(d.id, { ...extra, rack: rackId, u: res.u, height })
          return
        }
      }
      const span = height > 1 ? `U${u}~U${u + height - 1}` : `U${u}`
      setNotice(`机柜 ${rack.name} 的 ${span} 已被 ${occupant.name} 占用，未保存`)
      return
    }
    setNotice('')
    updateDevice(d.id, { ...extra, rack: rackId, u, height })
  }

  /** 换机柜：U 位可能被别人占了，按「留在原 U → 退到最低空位」给一个结论并说明，不静默挪 */
  const changeRack = (d: Device, rackId: string) => {
    const target = project.racks.find((r) => r.id === rackId)
    if (!target) return
    const res = placeDevice(project, rackId, d.height, d.id, d.u)
    if (!res.ok) {
      setNotice(
        res.reason === 'no-room'
          ? `机柜 ${target.name} 没有连续 ${d.height}U 空位，未切换`
          : `机柜 ${rackId} 不存在，未切换`,
      )
      return
    }
    if (res.moved) {
      setNotice(`机柜 ${target.name} 的 U${d.u} 已被 ${res.occupant ?? '其他设备'} 占用，已放到 U${res.u}`)
    } else {
      setNotice('')
    }
    updateDevice(d.id, { rack: rackId, u: res.u })
  }

  const currentCategory = DEVICE_CATEGORIES.find((c) => c.id === deviceCategory) ?? DEVICE_CATEGORIES[0]
  const categoryDevices = project.devices.filter((d) => getCategoryByType(d.type).id === deviceCategory)

  const addDevice = () => {
    // 先找第一个放得下 1U 的机柜：新增设备落在 U1 必然与上一台撞，
    // 早先的默认值就是 U1，于是每加一台都重叠一层，上架图上后画的把先画的盖住。
    let target: { rackId: string; u: number } | undefined
    for (const r of project.racks) {
      const res = placeDevice(project, r.id, 1)
      if (res.ok) {
        target = { rackId: r.id, u: res.u }
        break
      }
    }
    if (!target) {
      setNotice(
        project.racks.length === 0
          ? '还没有机柜：设备要落在具体机柜的具体 U 位上，先建机柜'
          : '所有机柜都没有空余 U 位：先加机柜或加大机柜 U 数',
      )
      return
    }
    setNotice('')
    patch((p) => ({
      ...p,
      devices: [
        ...p.devices,
        {
          id: uid('dev'),
          name: defaultDeviceName(currentCategory.type, p.devices.length + 1),
          type: currentCategory.type,
          model: '',
          rack: target.rackId,
          u: target.u,
          height: 1,
        },
      ],
    }))
  }

  // ———— 机房 → 机柜 ————
  // 层级定为 Region → AZ → 机房 → 机柜 → 设备。AZ 是独立一层（节点标题就是 AZ 编号），
  // 机柜收在它下面的机房里；不再让每个机柜各填一个机房名、也不把 AZ 挤成机房卡右上角的小字。
  // 分组规则整份来自 core 的 `rackTree`（内部只用 `datacenterGroups`），这里不另写一套，
  // 否则「界面上几个机房」会和 LLD 印出来的对不上。
  const tree = useMemo(() => rackTree(project), [project])
  const datacenterCount = useMemo(
    () => project.azs.reduce((n, az) => n + datacentersOfAz(project, az.id).length, 0),
    [project],
  )
  const firstAz = project.azs[0]?.id ?? ''
  // 未知 AZ 组的 az 是 ''，不能真的用它去写数据
  const unknownAzKey = '__unknown__'

  /** 新机柜名取第一个没被占用的 RNN：按数量 +1 在删过机柜后会撞名 */
  const nextRackName = () => {
    const used = new Set(project.racks.map((r) => r.name))
    let n = project.racks.length + 1
    while (used.has(`R${String(n).padStart(2, '0')}`)) n++
    return `R${String(n).padStart(2, '0')}`
  }

  /** 在指定 AZ 下新建机房（AZ 节点上的「+ 机房」调它） */
  const addDatacenter = (az: string) => {
    if (!az) {
      setNotice('先建 AZ：机房必须挂在某个 AZ 下')
      return
    }
    const name = `机房-${datacenterCount + 1}`
    setNotice(`已在 AZ 下新增机房「${name}」：可改名，再点它下面的「+ 机柜」加机柜`)
    patch((p) => ensureDatacenter(p, az, name))
  }

  /** 删 AZ：AZ 与机房目录一起移除，机柜留着失去归属（柜里有设备，不能连柜删） */
  const deleteAz = (azId: string, azName: string) => {
    const { project: next, datacenters, racks } = removeAz(project, azId)
    setProject(next)
    setNotice(azRemovalNotice(azName, datacenters, racks))
  }

  /** 新增机柜：落到指定机房（未分配机房组则不带机房名） */
  const addRack = (az: string, datacenter?: string) => {
    if (!az) {
      setNotice('先建 AZ：机柜必须挂在某个 AZ 下')
      return
    }
    setNotice('')
    patch((p) => ({ ...p, racks: [...p.racks, { id: uid('rack'), name: nextRackName(), units: 42, az, datacenter }] }))
  }

  /** 删机房：只清机房名，机柜与设备都不动——删机柜会把柜里的设备台账一起带走 */
  const deleteDatacenter = (az: string, name: string) => {
    const { project: next, cleared } = removeDatacenter(project, az, name)
    setProject(next)
    setNotice(
      cleared > 0
        ? `机房「${name}」已删除：${cleared} 个机柜改为「未分配机房」，需重新指定（柜内设备未动）`
        : `机房「${name}」已删除`,
    )
  }

  /** 换 AZ：原机房不属于新 AZ 时一并清空并说明，不留「跨 AZ 的机房名」这种脏数据 */
  const changeRackAz = (r: Rack, az: string) => {
    const keep = Boolean(r.datacenter && datacentersOfAz(project, az).includes(r.datacenter))
    patch((p) => ({
      ...p,
      racks: p.racks.map((x) => (x.id === r.id ? { ...x, az, datacenter: keep ? x.datacenter : undefined } : x)),
    }))
    if (r.datacenter && !keep) {
      setNotice(`机柜 ${r.name} 已移到 ${az}：原机房「${r.datacenter}」不在该 AZ 下，已清空，需重新指定机房`)
    } else {
      setNotice('')
    }
  }

  const assignDatacenter = (r: Rack, name: string) => {
    setNotice('')
    patch((p) => ensureDatacenter({ ...p, racks: p.racks.map((x) => (x.id === r.id ? { ...x, datacenter: name } : x)) }, r.az, name))
  }

  /**
   * 还带逐柜房间号（`Rack.room`）的机柜名。房间号已改到机房级，柜级字段只为老 YAML 兜底；
   * 界面上点名出来，让人知道「这条柜还挂着一个不再起作用的旧值」，而不是悄悄以机房为准。
   */
  const legacyRoomsOf = (racks: Rack[]): string[] =>
    racks.filter((r) => (r.room ?? '').trim()).map((r) => `${r.name}=${r.room}`)

  /**
   * 一行机柜：**机柜名 → U 数**。
   *
   * 房间号不在这一行（2026-11-25 RJ 反馈）：一个机房十几台机柜，逐行印同一个
   * `A-201` 既重复又让人误以为每台柜各有一个房间号。房间号已提到机房级
   * （`Datacenter.room`，见上方机房节点的房间号输入），机柜行只留柜名与 U 数。
   *
   * 写成闭包而不是组件：内联组件每次渲染都是新类型，输入框会失焦。
   * mode：`dc` 挂在机房下（不出现机房下拉）/ `loose` 未分配机房（给「指定机房」）/
   * `orphan` 未知 AZ（给「AZ」下拉——不给自己就永远回不到正常分组）。
   */
  const rackRow = (r: Rack, mode: 'dc' | 'loose' | 'orphan') => (
    <div key={r.id} className="flex flex-wrap items-center gap-1.5">
      <Input
        className={`${inputCls} w-24`}
        value={r.name}
        onChange={(e) => patch((p) => ({ ...p, racks: p.racks.map((x) => (x.id === r.id ? { ...x, name: e.target.value } : x)) }))}
        placeholder="机柜名"
      />
      <Input
        className={`${inputCls} w-14`}
        type="number"
        min={MIN_RACK_UNITS}
        max={MAX_RACK_UNITS}
        step={1}
        value={r.units}
        title={`机柜总 U 数（${MIN_RACK_UNITS}-${MAX_RACK_UNITS}，真实机柜最大 60U）`}
        onChange={(e) => {
          const raw = e.target.value
          // 清空输入框不落库：原写法 parseInt('') || 42 会把「删掉数字」静默改成 42U。
          // 更重要的是上限——上架图逐 U 渲染，一个很大的数会生成几十万个节点把页面卡死，
          // 这必须在录入时就挡住，不能等校验或导出。
          if (raw.trim() === '') return
          const next = Number(raw)
          if (!isValidRackUnits(next)) {
            setNotice(`机柜 U 数须为 ${MIN_RACK_UNITS}-${MAX_RACK_UNITS} 的整数（收到 ${raw}），未保存；上架图逐 U 渲染，超限会把页面卡死`)
            return
          }
          // 缩容到设备顶部以下 = 设备被挤出柜外，上架图会画到框外、校验报 error。
          // 与 U 位重叠同一类：先挡住，别等导出才发现
          // reduce 而不是 Math.max(...arr)：设备清单很大时展开参数会栈溢出（同类「量大卡死」）
          const top = project.devices.reduce((m, d) => (d.rack === r.id ? Math.max(m, d.u + d.height - 1) : m), 0)
          if (next < top) {
            setNotice(`机柜 ${r.name} 的设备已占到 U${top}，不能缩到 ${next}U，未保存`)
            return
          }
          // 上一条「超限未保存」的提示要主动清掉：否则改成合法值后提示还挂着，
          // 用户会以为这次也没保存成功（实测 60U 已生效、提示却仍写着「收到 61」）。
          setNotice('')
          patch((p) => ({ ...p, racks: p.racks.map((x) => (x.id === r.id ? { ...x, units: next } : x)) }))
        }}
        placeholder="U 数"
      />
      <span className="text-muted-foreground font-mono text-[10px]" title={`上限 ${MAX_RACK_UNITS}U`}>U</span>
      {mode === 'orphan' && (
        <Select value={r.az} onValueChange={(v) => changeRackAz(r, v)}>
          <SelectTrigger className={`${inputCls} w-24`}><SelectValue placeholder="选 AZ" /></SelectTrigger>
          <SelectContent>
            {project.azs.map((az) => (
              <SelectItem key={az.id} value={az.id} className="font-mono text-xs">{az.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {/* 没归到机房的柜才要选机房；该 AZ 一个机房都没有时不给空下拉 */}
      {mode === 'loose' && datacentersOfAz(project, r.az).length > 0 && (
        <Select value={r.datacenter ?? ''} onValueChange={(v) => assignDatacenter(r, v)}>
          <SelectTrigger className={`${inputCls} w-24`}><SelectValue placeholder="指定机房" /></SelectTrigger>
          <SelectContent>
            {datacentersOfAz(project, r.az).map((n) => (
              <SelectItem key={n} value={n} className="font-mono text-xs">{n}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="ml-auto h-6 w-6 p-0 text-slate-400 hover:text-red-600"
        onClick={() => {
          // 设备的 rack 指向被删的 id 就会从所有机柜里消失（上架图按 id 取设备）。
          // 这里把设备改成「未分配」而不是保留死 id：上架图的「未分配」区会点名它们，
          // 用户看得见「我这两台服务器没柜子」，而不是以为数据丢了。
          const orphans = project.devices.filter((d) => d.rack === r.id)
          patch((p) => ({
            ...p,
            racks: p.racks.filter((x) => x.id !== r.id),
            devices: p.devices.map((d) => (d.rack === r.id ? { ...d, rack: '' } : d)),
          }))
          setNotice(
            orphans.length > 0
              ? `机柜 ${r.name} 已删除：${orphans.length} 台设备（${orphans.map((d) => d.name).join('、')}）改为未分配机柜，需重新选柜与 U 位`
              : '',
          )
        }}
      >
        <Trash2 className="h-3 w-3" />
      </Button>
    </div>
  )

  return (
    <div>
      <Section
        title={`机房 ${datacenterCount} · 机柜 ${project.racks.length}`}
        onAdd={() => addDatacenter(firstAz)}
      >
        {/* 层级 Region → AZ → 机房 → 机柜：AZ 编号是节点标题，机柜收在它下面的机房里。
            以前机房名逐个机柜手填——同一机房写成「A 楼」「A栋」「A楼机房」三种，
            LLD 的机房列就分不清是几个机房；改名要挨个柜改，漏一个就多出一个机房。 */}
        <p className="text-muted-foreground font-mono text-[10px] leading-relaxed">
          AZ → 机房 → 机柜：点 AZ 展开机房，再展开机柜。机房改名一次同步该组全部机柜。
        </p>

        {tree.length === 0 && (
          <p className="text-muted-foreground py-2 text-center font-mono text-[11px]">
            还没有 AZ：先在「项目」页签里加 AZ，机房与机柜都挂在 AZ 下面
          </p>
        )}

        {tree.map((block) => {
          // 未知 AZ：机柜的 az 指向已删除的 AZ。这里只做「让它们能回到正常分组」——
          // 改 AZ 用机柜行的下拉；不给加机房/加机柜（该挂哪个 AZ 还没定，加了也是错的）
          if (!block.az) {
            return (
              <FormNode
                key={unknownAzKey}
                level={3}
                title={
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-semibold text-amber-700">（未知 AZ）</span>
                }
                meta={<span className="text-muted-foreground shrink-0 font-mono text-[10px]">{block.racks.length} 柜</span>}
              >
                <p className="font-mono text-[10px] leading-relaxed text-amber-700">
                  这些机柜的 AZ 已被删除：给每台柜重新选 AZ，它就会回到对应分组（柜内设备未动）
                </p>
                {block.racks.map((r) => rackRow(r, 'orphan'))}
              </FormNode>
            )
          }

          const az = project.azs.find((a) => a.id === block.az)
          const named = block.datacenters.filter((d) => d.name !== '')
          return (
            <FormNode
              key={block.az}
              level={3}
              title={
                <>
                  <span className={levelTagAzCls}>AZ</span>
                  <Input
                    className={`${headInputCls} min-w-0 flex-1`}
                    value={az?.name ?? block.azName}
                    onChange={(e) =>
                      patch((p) => ({ ...p, azs: p.azs.map((x) => (x.id === block.az ? { ...x, name: e.target.value } : x)) }))
                    }
                    placeholder="AZ 编号"
                  />
                </>
              }
              meta={<span className="text-muted-foreground shrink-0 font-mono text-[10px]">{named.length} 机房</span>}
              actions={
                <>
                  <Button variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs" onClick={() => addDatacenter(block.az)}>
                    <Plus className="h-3 w-3" /> 机房
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
                    onClick={() => deleteAz(block.az, az?.name ?? block.azName)}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </>
              }
            >
              {named.length === 0 && (
                <p className="text-muted-foreground font-mono text-[10px]">还没有机房：点上面的「+ 机房」添加</p>
              )}

              {block.datacenters.map((dc) =>
                dc.name ? (
                  <FormNode
                    key={dc.name}
                    level={4}
                    title={
                      <>
                        <span className={levelTagCls}>机房</span>
                        <DatacenterNameField
                          value={dc.name}
                          onCommit={(v) => {
                            patch((p) => renameDatacenter(p, block.az, dc.name, v))
                            setNotice(`机房「${dc.name}」改名为「${v}」，该机房下 ${dc.racks.length} 个机柜已同步`)
                          }}
                        />
                      </>
                    }
                    meta={<span className="text-muted-foreground shrink-0 font-mono text-[10px]">{dc.racks.length} 柜</span>}
                    actions={
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 gap-1 px-1.5 text-xs"
                          onClick={() => addRack(block.az, dc.name)}
                        >
                          <Plus className="h-3 w-3" /> 机柜
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
                          onClick={() => deleteDatacenter(block.az, dc.name)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </>
                    }
                  >
                    {dc.racks.length === 0 && (
                      <p className="text-muted-foreground font-mono text-[10px]">还没有机柜：点上面的「+ 机柜」添加</p>
                    )}
                    {/* 房间号在机房这一级（2026-11-25 RJ 定）：一个机房一个房间号，
                        填一次整组机柜共用。逐柜窗口里再也没有这一列——同一串 A-201
                        在十几行里重复，改一处漏一处就凭空多出一个房间。 */}
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground shrink-0 font-mono text-[10px]">房间号</span>
                      <Input
                        className={`${inputCls} w-24`}
                        value={(project.datacenters ?? []).find((d) => d.az === block.az && d.name === dc.name)?.room ?? ''}
                        placeholder="如 A-201"
                        title="房间号：该机房下所有机柜共用，进 LLD 的「房间号」列"
                        onChange={(e) => patch((p) => setDatacenterRoom(p, block.az, dc.name, e.target.value))}
                      />
                      <span className="text-muted-foreground font-mono text-[10px]">
                        {dc.racks.length > 0 ? `${dc.racks.length} 个机柜共用` : '该机房还没有机柜'}
                      </span>
                    </div>
                    {legacyRoomsOf(dc.racks).length > 0 && (
                      <p className="font-mono text-[10px] leading-relaxed text-amber-700">
                        本机房有 {legacyRoomsOf(dc.racks).length} 个机柜还带着逐柜房间号（
                        {legacyRoomsOf(dc.racks).slice(0, 3).join('、')}
                        {legacyRoomsOf(dc.racks).length > 3 ? ' 等' : ''}）：房间号以机房为准，填上面的房间号即覆盖
                      </p>
                    )}
                    {dc.racks.map((r) => rackRow(r, 'dc'))}
                  </FormNode>
                ) : (
                  // 未分配机房：柜还在，只是没挂到机房上。就地给「指定机房」，不走开再回来
                  <div key="__loose__" className="ml-1.5 space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-muted-foreground shrink-0 font-mono text-[10px]">未分配机房</span>
                      <span className="text-muted-foreground font-mono text-[10px]">{dc.racks.length} 柜</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="ml-auto h-6 gap-1 px-1.5 text-xs"
                        onClick={() => addRack(block.az, undefined)}
                      >
                        <Plus className="h-3 w-3" /> 机柜
                      </Button>
                    </div>
                    {dc.racks.map((r) => rackRow(r, 'loose'))}
                  </div>
                ),
              )}
            </FormNode>
          )
        })}
      </Section>

      <Section title="设备">
        {notice && (
          <div className="border-destructive/40 bg-destructive/10 text-destructive rounded border px-2 py-1.5 font-mono text-[11px] leading-relaxed">
            {notice}
          </div>
        )}
        <Tabs value={deviceCategory} onValueChange={(v) => setDeviceCategory(v as DeviceCategoryId)}>
          <TabsList className="grid w-full grid-cols-4">
            {DEVICE_CATEGORIES.map((c) => (
              <TabsTrigger key={c.id} value={c.id} className="font-mono text-xs">
                {c.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="flex items-center justify-between">
          <span className="text-muted-foreground font-mono text-[11px]">
            {currentCategory.label} {categoryDevices.length} 台
          </span>
          <Button variant="ghost" size="sm" className="h-6 gap-1 px-2 text-xs" onClick={addDevice}>
            <Plus className="h-3 w-3" /> 添加{currentCategory.label}
          </Button>
        </div>

        {categoryDevices.length === 0 ? (
          <p className="text-muted-foreground py-4 text-center font-mono text-xs">暂无{currentCategory.label}设备</p>
        ) : (
          categoryDevices.map((d) => (
            <DeviceCard
              key={d.id}
              device={d}
              project={project}
              onChange={(kv) => updateDevice(d.id, kv)}
              onSlotChange={(kv, extra, relocate) => commitSlot(d, kv, extra, relocate)}
              onRackChange={(rackId) => changeRack(d, rackId)}
              onDelete={() => patch((p) => ({ ...p, devices: p.devices.filter((x) => x.id !== d.id) }))}
              onUplink={(fn) => patch(fn)}
            />
          ))
        )}
      </Section>
    </div>
  )
}

/**
 * 上联归属：这台设备接到哪几台交换机。
 *
 * 为什么值得单独一块而不是让人逐条去链路页签建线：规划时先定「谁进哪个接入组」，
 * 端口是这一步的产物。带外口的写法就是 `IPMI`、业务口是 `T1/T2/T3`，逐条手敲既慢
 * 又容易写成 `T0`、`GE1`。归属填好后接线表自动出这几行（`effectiveLinks`），
 * 交换机侧端口与介质仍留给人——那两项按面板与现场定，推导必错。
 */
function UplinkBlock({ device, project, onUplink }: {
  device: Device
  project: Project
  onUplink: (fn: (p: Project) => Project) => void
}) {
  // 默认收起：几十台服务器全展开，每台多三四行，右栏会被拉成一条长卷。
  // 收起时标题里直接写清「接到哪几台 + 端口」，扫一眼就能核对。
  const [open, setOpen] = useState(false)
  const uplinks = device.uplinks ?? []
  const switches = project.devices.filter((d) => d.type === 'switch')
  const nameOf = (id: string) => project.devices.find((d) => d.id === id)?.name ?? '（设备已删除）'
  const ports = resolveUplinkPorts(project, device)
  // 端口以链路里实际写的为准：归属只给默认值，连线表里人工改过的端口不能被推导冲掉
  const linkOf = (switchId: string) => project.links.find((lk) => lk.id === uplinkLinkId(device.id, switchId))
  const portOf = (u: Uplink, i: number) => linkOf(u.switch)?.a.port || u.port || ports[i]
  // 这条线是用户自己建的（不是归属派生的）：端口/介质以那条链路为准，这里只提示
  const manualLinkOf = (switchId: string) =>
    project.links.find(
      (lk) =>
        !lk.id.startsWith(UPLINK_LINK_PREFIX) &&
        ((lk.a.device === device.id && lk.b.device === switchId) ||
          (lk.b.device === device.id && lk.a.device === switchId)),
    )

  const add = () => {
    const taken = new Set(uplinks.map((u) => u.switch))
    // 默认给「最可能想连的那台」：接入 ASW/ISW 在前，带外次之，汇聚/核心最后。
    // 按 devices 顺序取第一台会把 PSW 排在前面，而 PSW 推不出端口，等于每次都要手改
    const rank = (s: Device) => (isAccessSwitch(s) ? 0 : isOobSwitch(s) ? 1 : 2)
    const next = [...switches].sort((a, b) => rank(a) - rank(b)).find((s) => !taken.has(s.id))
    if (!next) {
      setOpen(true)
      return
    }
    onUplink((p) => addUplink(p, device.id, { switch: next.id }))
  }

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="text-muted-foreground flex w-full items-center gap-1 border-t border-dashed border-border pt-1.5 font-mono text-[10px] hover:text-primary"
        aria-expanded={open}
      >
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <span>上联交换机</span>
        <span className="ml-auto truncate">
          {uplinks.length === 0
            ? '未设置'
            : uplinks.map((u, i) => `${nameOf(u.switch)}:${portOf(u, i) || '—'}`).join(' · ')}
        </span>
      </button>

      {open && (
        <div className="space-y-1.5">
          {uplinks.length === 0 && (
            <p className="text-muted-foreground font-mono text-[10px] leading-relaxed">
              还没有归属：点下面的「+ 交换机」选它接到哪台交换机
            </p>
          )}
          {uplinks.map((u, i) => (
            <div key={`${u.switch}-${i}`} className="flex items-center gap-1.5">
              <Select
                value={u.switch}
                onValueChange={(v) => onUplink((p) => updateUplink(p, device.id, i, { ...u, switch: v }))}
              >
                <SelectTrigger className={`${inputCls} flex-1`} title="所属交换机">
                  <SelectValue placeholder="交换机" />
                </SelectTrigger>
                <SelectContent>
                  {switches.map((s) => (
                    <SelectItem key={s.id} value={s.id} className="font-mono text-xs">
                      {s.name}{s.role ? ` · ${s.role}` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                className={`${inputCls} w-16`}
                value={u.port ?? ''}
                placeholder={portOf(u, i) || '端口'}
                title={`设备侧端口：留空按类型自动（带外交换机 → IPMI，接入 ASW/ISW → T1/T2…）；当前为「${portOf(u, i) || '推不出，请手填'}」`}
                onChange={(e) => onUplink((p) => updateUplink(p, device.id, i, { ...u, port: e.target.value || undefined }))}
              />
              <Input
                className={`${inputCls} w-24`}
                value={u.switchPort ?? ''}
                placeholder="交换机口"
                title="交换机侧端口（如 10GE1/0/1）：不自动推导——端口排布按面板与规划人工定"
                onChange={(e) => onUplink((p) => updateUplink(p, device.id, i, { ...u, switchPort: e.target.value || undefined }))}
              />
              {manualLinkOf(u.switch) && (
                <span
                  className="shrink-0 font-mono text-[9px] text-slate-400"
                  title="这条线在「连线表」里已手工建立：接线表的端口、介质、长度以那条链路为准，这里的端口不覆盖它"
                >
                  已有链路
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
                title="移除这条上联（派生出的接线行一并消失）"
                onClick={() => onUplink((p) => removeUplink(p, device.id, i))}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          ))}
          <div className="flex items-center gap-1.5">
            <Button variant="ghost" size="sm" className="h-6 gap-1 px-1.5 text-xs" onClick={add}>
              <Plus className="h-3 w-3" /> 交换机
            </Button>
            <span className="text-muted-foreground font-mono text-[10px]">
              带外 → IPMI，接入 ASW/ISW → T1/T2…
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

function DeviceCard({ device, project, onChange, onSlotChange, onRackChange, onDelete, onUplink }: {
  device: Device
  project: Project
  onChange: (kv: Partial<Device>) => void
  onSlotChange: (kv: { u?: number; height?: number }, extra?: Partial<Device>, relocate?: boolean) => void
  onRackChange: (rackId: string) => void
  onDelete: () => void
  onUplink: (fn: (p: Project) => Project) => void
}) {
  const category = getCategoryByType(device.type)
  const [vendor, setVendor] = useState<string>('')
  const [ledgerOpen, setLedgerOpen] = useState(false)
  /**
   * 整卡折叠。设备 40 台时每张卡至少 4 行，展开态就是一条几十屏的长卷，
   * 想改下面某台的机柜得一路滚过去。收起后只剩卡头一行（名称 + 型号 + 机柜 U 位），
   * 一屏能扫完几十台，定位到目标再展开。
   *
   * 默认展开：新建一台设备要立刻录字段，默认收起会变成「先点开再填」。
   */
  const [open, setOpen] = useState(true)
  const rack = project.racks.find((r) => r.id === device.rack)
  // U 位与高度用草稿：每敲一个键就写回会在多位数上打架——输入「12」时先写进 1，
  // 若 U1 已被占就被拒、输入框弹回原值，再敲 2 变成「102」。改成失焦/回车提交一次。
  const [uDraft, setUDraft] = useState<string | null>(null)
  const [hDraft, setHDraft] = useState<string | null>(null)

  // 厂商下拉：本地刚改过的优先；否则按 device.vendor（可能是模板 id、中文名或别名）回填
  const vendorOption = useMemo(
    () => (vendor ? category.vendors.find((v) => v.vendor === vendor) : findVendorOption(category, device.vendor)),
    [category, vendor, device.vendor],
  )
  const currentVendor = useMemo(() => vendorOption ?? category.vendors[0], [vendorOption, category])
  // 目录外的厂商**不能**回落到第一个条目：那会把「中科曙光」显示成「华为」，
  // 用户以为数据还在，实际一保存就被改成华为了。宁可显示原值并标未收录。
  const vendorUnlisted = !vendorOption && !!device.vendor?.trim()

  const currentRole = useMemo(() => findRoleOption(category, device.role), [category, device.role])

  // 型号库跟着当前厂商走；vendorId 与中文名都支持。厂商未收录时没有可信的型号集，
  // 给空数组——显示别家厂商的型号比空列表更容易选错。
  const models = useMemo(
    () => (vendorUnlisted ? [] : modelsOf(device.type, currentVendor?.vendorId ?? currentVendor?.vendor)),
    [device.type, currentVendor, vendorUnlisted],
  )
  const modelInLibrary = models.some((m) => m.model === device.model)

  const handleCategoryChange = (categoryId: string) => {
    const cat = DEVICE_CATEGORIES.find((c) => c.id === categoryId)
    if (!cat) return
    setVendor('')
    // 换类目后原厂商与角色都可能不属于新类目，一并清掉，避免下拉显示与落库值不一致；
    // 平面与下挂用途只对交换机成立，换走就清，否则会在服务器上留一条无意义的 warnings
    onChange({ type: cat.type, model: '', vendor: undefined, role: undefined, plane: undefined, aswKind: undefined })
  }

  const handleVendorChange = (label: string) => {
    setVendor(label)
    // 必须落到 device.vendor，否则配置生成会静默按华为出语法
    const opt = category.vendors.find((v) => v.vendor === label)
    onChange({ vendor: opt?.vendorId ?? label, model: '' })
  }

  const applyModel = (model: string, height?: number) => {
    // 预置库没给高度时再查公开规格表；仍查不到就不动原高度，由用户手填。
    // 1U 换 2U 常常在原地放不下，走落位入口让它给出「放到哪、为什么」，
    // 而不是先写进数据再让上架图去重叠。
    height = height ?? defaultHeightOf(device.vendor, model)
    if (!height || height === device.height) {
      onChange({ model })
      return
    }
    onSlotChange({ height }, { model }, true)
  }

  const handleNameChange = (raw: string) => {
    // 服务器主机名必须全小写：输入即归一（用户看得见），不是事后静默改名
    onChange({ name: device.type === 'server' ? asHostnameInput(raw) : raw })
  }

  // ———— 台账：硬件 / 带外 / 多平面地址 ————
  // 管理 IP 有两个字段（历史 mgmtIp 与 ips.mgmt），校验规则是「同时出现且不同即 error」。
  // 表单只认一个输入框：写 mgmtIp 时顺手把 ips.mgmt 摘掉，避免同一个人在两处填出两个值。
  const mgmtAddr = device.mgmtIp ?? device.ips?.mgmt ?? ''
  const setMgmtAddr = (v: string) => {
    const { mgmt: _dropped, ...rest } = device.ips ?? {}
    onChange({ mgmtIp: v || undefined, ips: Object.keys(rest).length ? rest : undefined })
  }
  const setPlaneAddr = (plane: NetPlane, v: string) => {
    const next = { ...(device.ips ?? {}) }
    if (v) next[plane] = v
    else delete next[plane]
    onChange({ ips: Object.keys(next).length ? next : undefined })
  }
  const setHardware = (kv: Partial<NonNullable<Device['hardware']>>) =>
    onChange({ hardware: dropEmpty({ ...device.hardware, ...kv }) })
  const setBmc = (kv: Partial<NonNullable<Device['bmc']>>) =>
    onChange({ bmc: dropEmpty({ ...device.bmc, ...kv }) })

  const hasHardwareColumns = device.type === 'server' || device.type === 'storage'
  const ledgerFilled = [
    device.sn,
    device.hardware?.cpu,
    device.hardware?.memory,
    device.hardware?.systemDisk,
    device.hardware?.dataDisk,
    device.bmc?.ip,
    device.bmc?.user,
    device.bmc?.password,
    device.bmc?.biosPassword,
    ...PLANE_ADDRS.map((p) => device.ips?.[p]),
  ].filter((v) => typeof v === 'string' && v.trim() !== '').length

  return (
    <div className={`form-card form-card--device p-2 ${open ? 'space-y-2' : ''}`}>
      {/* 卡头：折叠 + 名称 + 机柜 U 位 + 删除。名称从卡体挪到这里——
          收起后仍能看清是哪台、仍能改名与删除；否则收起等于把设备藏了 */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={open ? '收起设备' : '展开设备'}
          className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
        <Input
          className={`${headInputCls} min-w-0 flex-1`}
          value={device.name}
          placeholder={device.type === 'server' ? '主机名（全小写）' : '设备名称'}
          onChange={(e) => handleNameChange(e.target.value)}
          onBlur={() => {
            // 离开输入框时做一次完整规整（去尾部连字符、压重复连字符），脏值不留在模型里
            if (device.type !== 'server') return
            const fixed = normalizeServerHostname(device.name)
            if (fixed && fixed !== device.name) onChange({ name: fixed })
          }}
        />
        <span
          className="text-muted-foreground max-w-[5.5rem] shrink-0 truncate font-mono text-[10px]"
          title={`${device.model || '未选型号'} · ${rack ? `${rack.name} U${device.u}~U${device.u + device.height - 1}` : '未分配机柜'}`}
        >
          {rack ? `${rack.name} U${device.u}` : '未分配'}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
          onClick={onDelete}
          title="删除设备"
        >
          <Trash2 className="h-3 w-3" />
        </Button>
      </div>

      {open && (
        <>
      {/* 第一行：设备类型、厂商、型号 */}
      <div className="flex items-center gap-1.5">
        <Select value={category.id} onValueChange={handleCategoryChange}>
          <SelectTrigger className={`${inputCls} w-20`}><SelectValue /></SelectTrigger>
          <SelectContent>
            {DEVICE_CATEGORIES.map((c) => (
              <SelectItem key={c.id} value={c.id} className="font-mono text-xs">{c.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={vendorUnlisted ? (device.vendor as string) : currentVendor?.vendor ?? ''} onValueChange={handleVendorChange}>
          <SelectTrigger className={`${inputCls} w-20`}><SelectValue placeholder="厂商" /></SelectTrigger>
          <SelectContent>
            {vendorUnlisted && (
              <SelectItem value={device.vendor as string} className="font-mono text-xs">
                {device.vendor}（未收录）
              </SelectItem>
            )}
            {category.vendors.map((v) => (
              <SelectItem key={v.vendor} value={v.vendor} className="font-mono text-xs">{v.vendor}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ModelPicker
          className="flex-1"
          models={models}
          value={device.model}
          onChange={applyModel}
          placeholder="型号"
        />
      </div>

      {/* 角色（设备名称在卡头，这里只剩角色与平面） */}
      <div className="flex items-center gap-1.5">
        <Select
          value={device.role ?? ''}
          // 角色不再是 ASW 时清掉下挂用途：留着会导出「PSW + compute」这种自相矛盾的数据
          onValueChange={(v) => onChange({ role: v, ...(v === 'ASW' ? {} : { aswKind: undefined }) })}
        >
          <SelectTrigger
            className={`${inputCls} flex-1`}
            title={currentRole ? `${currentRole.id} ${currentRole.label}` : '设备角色'}
          >
            <SelectValue placeholder="角色" />
          </SelectTrigger>
          <SelectContent>
            {category.roles.map((r) => (
              <SelectItem key={r.id} value={r.id} className="font-mono text-xs">
                {r.id} {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* 角色说明 + 型号来源提示 */}
      {(currentRole || vendorUnlisted || (device.model && !modelInLibrary)) && (
        <p className="text-muted-foreground font-mono text-[10px] leading-relaxed">
          {currentRole ? `${currentRole.id} · ${currentRole.desc ?? currentRole.label}` : ''}
          {currentRole?.switchConfigured === false
            ? ' · 暂无交换机默认配置归属规则，生成配置前需按项目补充'
            : ''}
          {vendorUnlisted
            ? `${currentRole ? ' · ' : ''}厂商 ${device.vendor} 不在设备目录，型号与配置模板均无法按目录匹配`
            : ''}
          {device.model && !modelInLibrary
            ? `${currentRole || vendorUnlisted ? ' · ' : ''}型号 ${device.model} 未收录，导出 LLD 时标注待确认`
            : ''}
        </p>
      )}

      {/* 第三行：机柜、U 位、高度、管理 IP */}
      <div className="flex items-center gap-1.5">
        <Select value={device.rack} onValueChange={onRackChange}>
          <SelectTrigger className={`${inputCls} w-20`}><SelectValue placeholder="未选机柜" /></SelectTrigger>
          <SelectContent>
            {project.racks.map((r) => (
              <SelectItem key={r.id} value={r.id} className="font-mono text-xs">{r.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          className={`${inputCls} w-14`}
          type="number"
          min={1}
          max={MAX_RACK_UNITS}
          step={1}
          value={uDraft ?? String(device.u)}
          placeholder="U 位"
          title={`起始 U 位（从机柜底部数，1-${MAX_RACK_UNITS}）；失焦或回车时校验是否被占用`}
          onChange={(e) => setUDraft(e.target.value)}
          onBlur={(e) => {
            // 读 currentTarget 而不是读 uDraft：草稿是 state，同一帧里改完就失焦时
            // 闭包里还是旧值，会静默不提交（人手动操作碰不到，但脚本/自动化一定踩）
            const raw = e.currentTarget.value
            setUDraft(null)
            if (raw.trim() === '' || Number(raw) === device.u) return
            onSlotChange({ u: Number(raw) })
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
        <Input
          className={`${inputCls} w-14`}
          type="number"
          min={1}
          max={MAX_RACK_UNITS}
          step={1}
          value={hDraft ?? String(device.height)}
          placeholder="高"
          title={`占用 U 数（1-${MAX_RACK_UNITS}）`}
          onChange={(e) => setHDraft(e.target.value)}
          onBlur={(e) => {
            const raw = e.currentTarget.value
            setHDraft(null)
            if (raw.trim() === '' || Number(raw) === device.height) return
            onSlotChange({ height: Number(raw) })
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
        />
        <Input className={`${inputCls} flex-1 ${mgmtAddr && !parseIpv4(mgmtAddr) ? badCls : ''}`} value={mgmtAddr} placeholder="管理 IP"
          onChange={(e) => setMgmtAddr(e.target.value)} />
      </div>

      {/* 交换机：平面与下挂用途。这两项决定 VLAN 集合，缺了后续派生意图只能报缺口，不能猜 */}
      {device.type === 'switch' && (
        <div className="flex items-center gap-1.5">
          {PLANE_ROLES.includes(device.role ?? '') ? (
            <Select
              value={device.plane ?? NONE}
              onValueChange={(v) => onChange({ plane: v === NONE ? undefined : (v as NetPlane) })}
            >
              <SelectTrigger className={`${inputCls} w-32`} title="交换机服务的网络平面">
                <SelectValue placeholder="平面">{device.plane ?? '未标平面'}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE} className="font-mono text-xs">未标平面</SelectItem>
                {NET_PLANES.map((p) => (
                  <SelectItem key={p} value={p} className="font-mono text-xs">
                    {p} · {NET_PLANE_LABEL[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-muted-foreground font-mono text-[10px]">汇聚/核心跨平面承载，不标平面</span>
          )}
          {device.role === 'ASW' && (
            <Select
              value={device.aswKind ?? NONE}
              onValueChange={(v) => onChange({ aswKind: v === NONE ? undefined : (v as AswKind) })}
            >
              <SelectTrigger className={`${inputCls} flex-1`} title="接入交换机下挂用途（决定 VLAN 集合）">
                <SelectValue placeholder="下挂用途">{device.aswKind ?? '未标用途'}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE} className="font-mono text-xs">未标用途</SelectItem>
                {ASW_KINDS.map((k) => (
                  <SelectItem key={k} value={k} className="font-mono text-xs">{ASW_KIND_LABEL[k]}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {/* 上联归属：只有非交换机才有「属于哪台交换机」这回事。交换机之间的互联走链路页签
          （M-LAG / 堆叠 / 交叉上联用一条「属于」表达不了） */}
      {device.type !== 'switch' && <UplinkBlock device={device} project={project} onUplink={onUplink} />}

      {/* 第四行：台账折叠区。默认收起——真实项目几十台设备，全展开会把右侧面板拉成一条长卷 */}
      <button
        type="button"
        onClick={() => setLedgerOpen((v) => !v)}
        className="text-muted-foreground flex w-full items-center gap-1 border-t border-dashed border-border pt-1.5 font-mono text-[10px] hover:text-primary"
      >
        {ledgerOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        <span>台账 · 带外 · 多平面</span>
        <span className="ml-auto">{ledgerFilled > 0 ? `${ledgerFilled} 项已填` : '未填'}</span>
      </button>

      {ledgerOpen && (
        <div className="space-y-1.5">
          <Input className={`${inputCls} w-full`} value={device.sn ?? ''} placeholder="SN 序列号"
            onChange={(e) => onChange({ sn: e.target.value || undefined })} />

          {hasHardwareColumns && (
            <>
              <div className="flex items-center gap-1.5">
                <Input className={`${inputCls} flex-1`} value={device.hardware?.cpu ?? ''} placeholder="CPU"
                  onChange={(e) => setHardware({ cpu: e.target.value })} />
                <Input className={`${inputCls} w-24`} value={device.hardware?.memory ?? ''} placeholder="内存"
                  onChange={(e) => setHardware({ memory: e.target.value })} />
              </div>
              <div className="flex items-center gap-1.5">
                <Input className={`${inputCls} flex-1`} value={device.hardware?.systemDisk ?? ''} placeholder="系统盘"
                  onChange={(e) => setHardware({ systemDisk: e.target.value })} />
                <Input className={`${inputCls} flex-1`} value={device.hardware?.dataDisk ?? ''} placeholder="数据盘"
                  onChange={(e) => setHardware({ dataDisk: e.target.value })} />
              </div>
            </>
          )}

          <div className="flex items-center gap-1.5">
            <Input className={`${inputCls} flex-1 ${device.bmc?.ip && !parseIpv4(device.bmc.ip) ? badCls : ''}`}
              value={device.bmc?.ip ?? ''} placeholder="BMC/IPMI 地址"
              onChange={(e) => setBmc({ ip: e.target.value })} />
            <Input className={`${inputCls} w-24`} value={device.bmc?.user ?? ''} placeholder="用户名"
              onChange={(e) => setBmc({ user: e.target.value })} />
          </div>
          <div className="flex items-center gap-1.5">
            <Input className={`${inputCls} flex-1`} value={device.bmc?.password ?? ''} placeholder="BMC 密码"
              onChange={(e) => setBmc({ password: e.target.value })} />
            <Input className={`${inputCls} flex-1`} value={device.bmc?.biosPassword ?? ''} placeholder="BIOS 密码"
              onChange={(e) => setBmc({ biosPassword: e.target.value })} />
          </div>

          {PLANE_ADDRS.map((plane) => {
            const value = device.ips?.[plane] ?? ''
            return (
              <div key={plane} className="flex items-center gap-1.5">
                <span className="text-muted-foreground w-16 shrink-0 font-mono text-[10px]">{plane}</span>
                <Input
                  className={`${inputCls} flex-1 ${value && !parseIpv4(value) ? badCls : ''}`}
                  value={value}
                  placeholder={NET_PLANE_LABEL[plane]}
                  onChange={(e) => setPlaneAddr(plane, e.target.value)}
                />
              </div>
            )
          })}
        </div>
      )}
        </>
      )}
    </div>
  )
}

// ———————————————— 连线表 ————————————————

/**
 * 以交换机为主体的连线编辑（右侧表单，与连线表页签配套）。
 *
 * 为什么每台交换机一个折叠区而不是像旧版那样平铺全部链路：连线表页签（右侧对应表单）以交换机
 * 为单位分块展示之后，编辑侧仍按链路平铺，就会跟中间那张表对不上——同一根线在两处方向相反，
 * 排查问题时「表里写 srv-01 / 表单里写 SW-ACC-01」这种错位极难发现。改成同一台交换机同一方向，
 * 表里看哪块、表单里就编辑那块，行序也走布线序（对端机柜 → U 位 → 对端 → 本端端口），
 * 与中间表一致。
 *
 * RJ 2026-11-26 再定：不要「下拉选一台」的单选，所有交换机都作为一级菜单展开，
 * 每台一块、各自可折叠、各自可添加——与中间表每台交换机一节的展示完全对齐。
 *
 * 派生链路（归属自动生成的上联）只读：它的端口由设备卡的「上联交换机」决定，
 * 这里改了会被下次派生覆盖；改成设备卡是唯一入口，与「表单、YAML、导出、配置生成共用一条实现」对齐。
 */
function LinksForm({ project, setProject }: Omit<Props, 'activeTab'>) {
  const patch = (fn: (p: Project) => Project) => setProject(fn(project))
  const switches = useMemo(
    () => project.devices.filter((d) => d.type === 'switch'),
    [project.devices],
  )
  // 每个交换机各自的连线行。键是交换机 id，值是 buildSwitchWiringRows 的结果。
  // 为什么不直接 buildSwitchWiring(project)：那是中间表的分块视图（含交换机↔交换机两端各一次），
  // 而这里一行一个可编辑卡片，需要按交换机 id 取到对应的行，逐台独立。
  const rowsBySwitch = useMemo(
    () => Object.fromEntries(switches.map((s) => [s.id, buildSwitchWiringRows(project, s.id)])),
    [project, switches],
  )

  // 一条链路从某台交换机这一侧看是 a 还是 b，决定 patch 打在哪一端。
  // switchId 必须显式传——同一根线可能连着两台交换机（SW↔SW），两侧各编辑一次、方向各自判定。
  const patchLink = (switchId: string, linkId: string, fn: (self: 'a' | 'b', lk: Link) => Partial<Link>) =>
    patch((p) => ({
      ...p,
      links: p.links.map((l) => {
        if (l.id !== linkId) return l
        const self = l.a.device === switchId ? 'a' : l.b.device === switchId ? 'b' : null
        if (!self) return l
        return { ...l, ...fn(self, l) }
      }),
    }))

  // 「添加链路」默认把对端填成本项目第一台非交换机设备：交换机↔交换机是少数，服务器 / 存储 / 防火墙才是常态
  const firstNonSwitch = project.devices.find((d) => d.type !== 'switch')
  const nameOf = (id: string) => project.devices.find((d) => d.id === id)?.name ?? '未选设备'

  if (switches.length === 0) {
    return (
      <p className="text-muted-foreground font-mono text-xs leading-relaxed">
        本项目还没有交换机，先到设备页签添加。
      </p>
    )
  }

  return (
    <div className="space-y-2.5">
      {switches.map((sw) => {
        const rows = rowsBySwitch[sw.id] ?? []
        const rackName = project.racks.find((r) => r.id === sw.rack)?.name ?? sw.rack ?? '未分配'
        return (
          <Section
            key={sw.id}
            title={sw.name}
            titleClassName="text-sm"
            onAdd={() =>
              patch((p) => ({
                ...p,
                links: [
                  ...p.links,
                  {
                    id: uid('lk'),
                    a: { device: sw.id, port: '' },
                    b: { device: firstNonSwitch?.id ?? '', port: '' },
                    media: 'DAC',
                  },
                ],
              }))
            }
          >
            {/* 一级菜单是交换机名；角色 / 机柜 / U 位放展开后首行，折叠态标题才干净 */}
            <p className="text-muted-foreground font-mono text-[10px]">
              {sw.role} · 机柜 {rackName} · U{sw.u ?? '—'} · 共 {rows.length} 条连线
            </p>
            {rows.length === 0 ? (
              <p className="text-muted-foreground font-mono text-xs leading-relaxed">
                这台交换机暂无连线。点上方「+ 添加」建线，或在左侧设备卡设置「上联交换机」自动派生上联。
              </p>
            ) : (
              rows.map((row) => {
                const isDerived = row.derived
                return (
                  <div key={row.linkId} className="form-card form-card--link space-y-1.5 p-2">
                    {/* 卡头：本端端口 + 对端设备 + 对端端口。与连线表「本端端口 / 对端设备 / 对端端口」三列同源 */}
                    <div className="flex items-center gap-1">
                      <span className="text-muted-foreground shrink-0 font-mono text-[10px]">本端</span>
                      <Input
                        className={`${inputCls} w-20 shrink-0`}
                        value={row.selfPort}
                        placeholder="端口"
                        title="本端端口（交换机侧）：照面板填，接线表「本端端口」与此同步"
                        disabled={isDerived}
                        onChange={(e) =>
                          patchLink(sw.id, row.linkId, (self) => ({ [self]: { port: e.target.value } }) as Partial<Link>)
                        }
                      />
                      <ChevronRight className="h-3 w-3 shrink-0 text-slate-400" />
                      <Select
                        value={row.peerId}
                        disabled={isDerived}
                        onValueChange={(v) =>
                          patchLink(sw.id, row.linkId, (self) => ({
                            [self === 'a' ? 'b' : 'a']: { device: v, port: '' },
                          }) as Partial<Link>)
                        }
                      >
                        <SelectTrigger className={`${inputCls} min-w-0 flex-1 font-mono text-xs`}>
                          <SelectValue placeholder="对端设备" />
                        </SelectTrigger>
                        <SelectContent>
                          {project.devices.map((d) => (
                            <SelectItem key={d.id} value={d.id} className="font-mono text-xs">
                              {d.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Input
                        className={`${inputCls} w-20 shrink-0`}
                        value={row.peerPort}
                        placeholder="对端口"
                        title="对端端口（设备侧）：照对端面板填"
                        disabled={isDerived}
                        onChange={(e) =>
                          patchLink(sw.id, row.linkId, (self) => ({
                            [self === 'a' ? 'b' : 'a']: { port: e.target.value },
                          }) as Partial<Link>)
                        }
                      />
                      {!isDerived && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 w-6 shrink-0 p-0 text-slate-400 hover:text-red-600"
                          onClick={() =>
                            patch((p) => ({ ...p, links: p.links.filter((x) => x.id !== row.linkId) }))
                          }
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      )}
                    </div>
                    {/* 第二行：介质 / 长度 / VLAN / 说明。派生链路只读——这些字段派生时不带，改了会被覆盖 */}
                    {isDerived ? (
                      <p className="text-muted-foreground font-mono text-[10px] leading-relaxed">
                        <span className="text-amber-600">归属派生</span> · 对端 {nameOf(row.peerId)}（{row.peerRole}）
                        {row.desc ? ` · ${row.desc}` : ''} · 端口与介质在左侧设备卡「上联交换机」里维护
                      </p>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <Input
                          className={`${inputCls} w-24 shrink-0`}
                          value={row.media}
                          placeholder="介质"
                          list={`media-${row.linkId}`}
                          title="介质（MPO-OM3 / MMF-OM3 / SMF-OS2 / CAT6 / CAT5E / DAC / AOC）决定接线表的线缆类型"
                          onChange={(e) => patchLink(sw.id, row.linkId, () => ({ media: e.target.value }))}
                        />
                        <datalist id={`media-${row.linkId}`}>
                          {MEDIA_HINTS.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                        <Input
                          className={`${inputCls} w-20 shrink-0`}
                          type="number"
                          step="0.5"
                          min="0.5"
                          max={MAX_CABLE_LENGTH_M}
                          value={row.lengthM ?? ''}
                          placeholder="长度"
                          title={`线缆长度（米）：领料与验收用，只填现场实测值；留空则接线表写 <待补充>；上限 ${MAX_CABLE_LENGTH_M} 米`}
                          onChange={(e) => {
                            const raw = e.target.value
                            if (raw.trim() === '') {
                              patchLink(sw.id, row.linkId, () => ({ lengthM: undefined }))
                              return
                            }
                            const n = Number(raw)
                            if (isValidCableLength(n)) patchLink(sw.id, row.linkId, () => ({ lengthM: n }))
                          }}
                        />
                        <Input
                          className={`${inputCls} w-16 shrink-0`}
                          type="number"
                          min={MIN_VLAN_ID}
                          max={MAX_VLAN_ID}
                          step={1}
                          value={row.vlan ?? ''}
                          placeholder="VLAN"
                          title={`access VLAN（${MIN_VLAN_ID}-${MAX_VLAN_ID}）：决定该端口 pvid 并参与交换机 VLAN 集合推导；交付接线表不列 VLAN`}
                          onChange={(e) => {
                            const raw = e.target.value
                            if (raw.trim() === '') {
                              patchLink(sw.id, row.linkId, () => ({ vlan: undefined }))
                              return
                            }
                            const n = Number(raw)
                            if (isValidVlanId(n)) patchLink(sw.id, row.linkId, () => ({ vlan: n }))
                          }}
                        />
                        <Input
                          className={`${inputCls} min-w-0 flex-1`}
                          value={row.desc}
                          placeholder="说明"
                          onChange={(e) => patchLink(sw.id, row.linkId, () => ({ desc: e.target.value || undefined }))}
                        />
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </Section>
        )
      })}
    </div>
  )
}

// ———————————————— 配置脚本 ————————————————

function ConfigForm() {
  return (
    <div className="p-4">
      <p className="text-muted-foreground font-mono text-xs leading-relaxed">
        中间区域提供链路配置、单台设备意图和地址池 + 设备组批量规划三个通道。
        <br /><br />
        五厂商均可生成设备级配置；最佳实践基线可编辑且显式值优先，IP、端口、口令等未建模参数标注「待补充」。
      </p>
    </div>
  )
}

// ———————————————— 主面板 ————————————————

export default function EditorPanel({ project, setProject, activeTab }: Props) {
  const form = (() => {
    switch (activeTab) {
      case 'project':
        return <ProjectForm project={project} setProject={setProject} />
      case 'topology':
        return <TopologyForm />
      case 'rack':
        return <RackForm project={project} setProject={setProject} />
      case 'links':
        return <LinksForm project={project} setProject={setProject} />
      case 'config':
        return <ConfigForm />
    }
  })()

  return <SubPanel project={project} setProject={setProject} form={form} />
}
