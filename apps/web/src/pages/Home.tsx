// 首页：整个应用的容器与唯一状态持有者
//
// 三栏结构：左侧菜单（项目列表，每个项目展开后是它的四个视图）、中间当前视图、
// 右侧编辑器（表单 / YAML 双通道）。三栏宽度可拖拽，比例不持久化——它跟屏幕尺寸走，
// 换台机器沿用旧比例反而会挤坏布局。
//
// 这里只做三件事：① 持有多项目状态（useProject）；② 按菜单项切换视图；
// ③ 顶栏的项目级操作（导入模板 / 导出 LLD / 导出 YAML / 导入 YAML / 保存配置 / 用示例覆盖）；
// 创建与删除项目在左侧菜单里，跟项目列表放在一起。
// 任何规划数据的计算都不在这里——渲染与校验一律调 @rdesign/core，
// 否则网页算一套、CLI 算一套，交出去的图与脚本会对不上。

import { useEffect, useRef, useState } from 'react'
import type { Link, Project } from '@rdesign/core'
import { useProject } from '@/hooks/useProject'
import {
  projectToYaml, parseProject, uid,
  renderImportTemplateXlsx, importWorkbook, mergeWorkbookIntoProject,
  renderLldXlsx, deriveIntents,
} from '@rdesign/core'
import { downloadFile, downloadXlsx } from '@/lib/export'
import { afterDeleteProject, toggleExpanded, withExpanded } from '@/lib/projectTree'
import EditorPanel, { type MainTab } from '@/sections/EditorPanel'
import TopologyCanvas from '@/sections/TopologyCanvas'
import RackView from '@/sections/RackView'
import LinkTable from '@/sections/LinkTable'
import ConfigView from '@/sections/ConfigView'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Group, Panel, Separator } from 'react-resizable-panels'
import {
  Network, LayoutGrid, Table2, Terminal, Upload, Download, RotateCcw,
  ChevronRight, Plus, Save, Trash2,
} from 'lucide-react'

// 菜单是两层：每个项目是一个一级项（展开后露出它的四个交付视图）。
// 这四份视图全部由该项目的数据派生——换项目，四份视图跟着换数据，所以它们是项目的子项而不是平级项。
// 平级排列会让人以为「拓扑」「连线表」是全局对象，切项目时找不到它们为什么变了。
const VIEW_ITEMS: { id: MainTab; label: string; icon: React.ReactNode }[] = [
  { id: 'topology', label: '拓扑', icon: <Network className="h-4 w-4" /> },
  { id: 'rack', label: '上架图', icon: <LayoutGrid className="h-4 w-4" /> },
  { id: 'links', label: '连线表', icon: <Table2 className="h-4 w-4" /> },
  { id: 'config', label: '配置脚本', icon: <Terminal className="h-4 w-4" /> },
]

/** 顶栏分组竖分隔线：把同作用域的按钮围在一起，让人扫一横排就知道边界在哪。
    用半透明白（跟随深色顶栏），不引入额外配色。 */
function Divider() {
  return <span aria-hidden className="mx-1.5 h-5 w-px shrink-0 bg-white/25" />
}

/** 概览页：项目的「首页」。
 *
 * 布局取舍：原来统计卡写死 max-w-lg(512px) 并左对齐，中栏在 1440 屏上有 1000px 宽，
 * 于是卡片只占左半、右侧整片空白，视觉重心偏到左上角，看着像没写完。
 * 现在改为 ① 容器居中限宽（max-w-5xl），② 统计卡宽屏一行 6 个、窄屏 3 个，
 * ③ 下方用三张并列引导卡替代原来那一大段 12px 说明文字——
 * 新用户第一眼要知道「下一步点哪」，一段密排小字没人读。 */
function ProjectOverview({ project }: { project: Project }) {
  const stats = [
    { label: 'Region', value: project.regions.length },
    { label: 'AZ', value: project.azs.length },
    { label: '机柜', value: project.racks.length },
    { label: '设备', value: project.devices.length },
    { label: '链路', value: project.links.length },
    { label: '网段', value: project.networks?.length ?? 0 },
  ]
  const steps = [
    {
      title: '定机房与机柜',
      body: '在「上架图」里按 Region → AZ → 机房 → 机柜 建好骨架，再往机柜里落设备。',
    },
    {
      title: '录设备台账',
      body: '在右侧「表单」补 SN、CPU/内存/磁盘、BMC 与多平面地址，或下载模板批量导入。',
    },
    {
      title: '连线与出图',
      body: '在「连线表」加链路，切到「配置脚本」与「导出 LLD」即可生成交付物。',
    },
  ]
  return (
    <div className="mx-auto max-w-5xl p-8">
      <p className="text-muted-foreground font-mono text-xs">项目概览</p>
      <h2 className="mt-1 font-mono text-xl font-semibold text-slate-900">{project.name}</h2>

      <div className="mt-7 grid grid-cols-3 gap-3 lg:grid-cols-6 lg:gap-4">
        {stats.map((s) => (
          <div key={s.label} className="bg-panel rounded-lg px-3 py-4 text-center">
            <div className="font-mono text-2xl font-semibold text-primary">{s.value}</div>
            <div className="text-muted-foreground mt-1 font-mono text-xs">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="mt-9 grid gap-4 md:grid-cols-3">
        {steps.map((s, i) => (
          <div key={s.title} className="bg-panel rounded-lg p-4">
            <div className="flex items-center gap-2">
              <span className="bg-secondary text-primary flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[11px] font-semibold">
                {i + 1}
              </span>
              <span className="font-mono text-xs font-semibold text-slate-800">{s.title}</span>
            </div>
            <p className="text-muted-foreground mt-2 font-mono text-xs leading-relaxed">{s.body}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

export default function Home() {
  const {
    project, projectList, currentId,
    setProject, createProject, switchProject, deleteProject, saveProject, resetSample, updateDevicePos,
  } = useProject()
  const [activeTab, setActiveTab] = useState<MainTab>('project')
  const [importError, setImportError] = useState<string | null>(null)
  const [importNote, setImportNote] = useState<string | null>(null)
  const [newProjectName, setNewProjectName] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  // 待删除的项目 id：确认框删的是「列表里点中的那个」，不一定是当前项目
  const [deletingId, setDeletingId] = useState<string | null>(null)
  // 待覆盖的当前项目：上传 YAML / 用示例覆盖都会冲掉当前项目全部数据，
  // 二次确认报清会丢什么、留档怎么留——不确认直接执行会让人莫名其妙丢掉一整天的规划
  const [confirmOverride, setConfirmOverride] = useState<null | 'yaml' | 'sample'>(null)
  // 左侧哪几个项目展开着——是集合不是单值。多个项目时用户常要对照两个项目的视图，
  // 展开 A 就收起 B 会让他每次都在「看一眼」和「切回来」之间来回点。
  // 切项目只往集合里加，不替换：切过去自动展开新的，原来那个保持原样。
  const [expandedIds, setExpandedIds] = useState<string[]>(() => [currentId])
  const [saved, setSaved] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const excelRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setExpandedIds((prev) => withExpanded(prev, currentId))
  }, [currentId])

  const toggleProjectExpanded = (id: string) =>
    setExpandedIds((prev) => toggleExpanded(prev, id))

  const deleting = deletingId ? projectList.find((p) => p.id === deletingId)?.project : undefined

  // 导入 YAML：校验不通过就只提示、不覆盖当前项目——半份模型比旧数据更危险
  const onImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    file.text().then((text) => {
      const { project: parsed, issues } = parseProject(text)
      if (parsed) {
        setProject(parsed)
        setImportError(null)
      } else {
        setImportError(issues.map((i) => i.message).join('；'))
        setTimeout(() => setImportError(null), 5000)
      }
    })
  }

  // Excel 导入：按 sheet 名识别台账与连线，合并进当前项目。
  // 与 YAML 导入同样「先看问题再覆盖」：有 error 就不写，避免半份规划把好数据冲掉。
  const onImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const data = new Uint8Array(await file.arrayBuffer())
      const result = await importWorkbook(data)
      const errors = result.issues.filter((i) => i.level === 'error')
      if (errors.length > 0) {
        setImportError(errors.map((i) => i.message).slice(0, 3).join('；'))
        setTimeout(() => setImportError(null), 8000)
        return
      }
      const merged = mergeWorkbookIntoProject(project, result)
      setProject(merged.project)
      setImportError(null)
      const note = `${result.rows.length} 台设备、${result.links.length} 条连线已导入${result.notes.length ? `（${result.notes[0]}）` : ''}`
      setImportNote(note)
      setTimeout(() => setImportNote(null), 8000)
      setActiveTab('rack')
    } catch (error) {
      setImportError(`Excel 导入失败：${(error as Error).message}`)
      setTimeout(() => setImportError(null), 8000)
    }
  }

  // LLD 导出：传 deriveIntents 派生出的意图，补齐 VLAN/网关等配置相关表；
  // 派生失败不阻断导出——台账版 LLD 仍可用，缺的表会写 <待补充> 并进缺口清单。
  const onExportLld = async () => {
    let intents: ReturnType<typeof deriveIntents>['intents'] = []
    try {
      intents = deriveIntents(project).intents
    } catch {
      intents = []
    }
    await downloadXlsx(`${project.name}-LLD.xlsx`, await renderLldXlsx(project, intents))
  }

  // 端口使用与余量：只在 CLI（rdesign ports）里提供，页面不再放入口。
  // 页面顶栏已经挤了八个动作，这个报表是上线前自检用的、交付时机也不同，占一个位子不值。

  const handleCreate = () => {
    const name = newProjectName.trim()
    if (!name) return
    createProject(name)
    setNewProjectName('')
    setCreateOpen(false)
    setActiveTab('project')
  }

  const handleSave = () => {
    if (saveProject()) {
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    }
  }

  // 画布上拖出来的链路只有两端设备，端口留空——端口名必须照设备面板填，
  // 以前只能到「连线表」补；现在点中连线就地改（TopologyCanvas 的浮层），
  // 但端口本身仍然留空：空端口是诚实的缺口，不是遗漏
  const addLink = (aDevice: string, bDevice: string) => {
    setProject({
      ...project,
      links: [
        ...project.links,
        { id: uid('lk'), a: { device: aDevice, port: '' }, b: { device: bDevice, port: '' }, media: 'DAC' },
      ],
    })
  }

  const updateLink = (id: string, patch: Partial<Link>) => {
    setProject({ ...project, links: project.links.map((l) => (l.id === id ? { ...l, ...patch } : l)) })
  }

  const deleteLink = (id: string) => {
    setProject({ ...project, links: project.links.filter((l) => l.id !== id) })
  }

  const handleDeleteProject = () => {
    if (!deletingId) return
    const removed = deletingId
    deleteProject(removed)
    // 删掉的项目要退出展开集合：留着它，将来重新导入同 id 的 YAML 会自己展开
    setExpandedIds((prev) => afterDeleteProject(prev, removed))
    setDeletingId(null)
    setActiveTab('project')
  }

  // 点项目名：切到它并看概览。展开/收起交给左边的箭头单独控制——
  // 两件事挤在一个按钮上，就会出现「想切项目却把菜单收起来了」
  const selectProject = (projectId: string) => {
    if (projectId !== currentId) switchProject(projectId)
    setActiveTab('project')
  }

  // 点子项：先确保在该项目上，再切视图。展开着的若是别的项目，点子项的意思就是
  // 「切到那个项目的这个视图」，不该先切项目再让用户点第二下
  const openView = (projectId: string, tab: MainTab) => {
    if (projectId !== currentId) switchProject(projectId)
    setActiveTab(tab)
  }

  // 视图切换：五个视图各自从同一份 project 派生，不缓存中间结果，
  // 所以右侧表单改一个字，中间视图立刻跟着变
  const renderView = () => {
    switch (activeTab) {
      case 'project':
        return <ProjectOverview project={project} />
      case 'topology':
        return (
          <TopologyCanvas
            project={project}
            onMoveNode={updateDevicePos}
            onAddLink={addLink}
            onUpdateLink={updateLink}
            onDeleteLink={deleteLink}
            onResetLayout={() =>
              setProject({ ...project, devices: project.devices.map(({ pos: _pos, ...d }) => d) })
            }
          />
        )
      case 'rack':
        return (
          <RackView
            project={project}
            // 上架图里拖动落位：换柜与改 U 位是一个动作，必须一次写回，
            // 分两次写会出现「柜改了、U 还是旧的」的中间态被持久化到 localStorage
            onMoveDevice={(deviceId, rackId, u) =>
              setProject({
                ...project,
                devices: project.devices.map((d) => (d.id === deviceId ? { ...d, rack: rackId, u } : d)),
              })
            }
          />
        )
      case 'links':
        return <LinkTable project={project} />
      case 'config':
        return <ConfigView project={project} />
    }
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      {/* 顶栏：Logo + 当前项目名 + 项目级操作。
          项目切换与增删都在左侧菜单里，这里不再放下拉框——同一件事两处入口，
          两边的选中态迟早对不上 */}
      <header className="bg-tech-header flex h-12 shrink-0 items-center gap-3 px-4 text-white">
        <div className="flex shrink-0 items-center gap-2">
          <Network className="h-4 w-4 text-white" />
          {/* 窄窗口只留「RDesign」：七个动作的文案加起来约 620px，全称标题会把
              最右边的「重置示例」挤出可视区（900px 下实测溢出 22px） */}
          <h1 className="font-mono text-sm font-semibold tracking-wide">RDesign<span className="hidden lg:inline"> 云平台交付规划系统</span></h1>
        </div>
        {/* 只作上下文提示：现在改的是哪个项目。长名截断，不挤右侧按钮 */}
        <span className="max-w-[16rem] truncate font-mono text-xs text-white/70" title={project.name}>
          / {project.name}
        </span>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <input ref={fileRef} type="file" accept=".yaml,.yml,.txt" className="hidden" onChange={onImport} />
          <input ref={excelRef} type="file" accept=".xlsx" className="hidden" onChange={onImportExcel} />
          {/* 顶栏按作用域分三组，组间用竖分隔线隔开，让人一眼看出每个按钮作用在哪：
              ① 模板（不依赖项目，静态文件）② 当前项目·导出（只读、不改数据）
              ③ 当前项目·覆盖与本地（会改/覆盖当前项目）。文案写对象与后果，
                 不只写动作——「上传模板」看不出合并到哪、「LLD」看不出是导出。 */}
          {/* 组 ① 模板：不依赖项目，下载空模板 / 导回合并进当前项目 */}
          <Button variant="ghost" size="sm" title="下载 Excel 导入模板（服务器信息 / 网络设备信息 / 交换机连线 / 带外连线），不依赖任何项目" className="h-8 gap-1.5 px-2 font-mono text-xs text-white hover:bg-white/10 hover:text-white" onClick={async () => downloadXlsx('RDesign-导入模板.xlsx', await renderImportTemplateXlsx())}>
            <Download className="h-3.5 w-3.5" /> 下载模板
          </Button>
          <Button variant="ghost" size="sm" title="把填好的模板合并进当前项目（只并设备与连线，机房与机柜要自己建）" className="h-8 gap-1.5 px-2 font-mono text-xs text-white hover:bg-white/10 hover:text-white" onClick={() => excelRef.current?.click()}>
            <Upload className="h-3.5 w-3.5" /> 导入模板
          </Button>
          <Divider />
          {/* 组 ② 当前项目·导出：只读、不改当前项目数据 */}
          <Button variant="ghost" size="sm" title="导出当前项目的 LLD Excel（含上架图、接线表、设备信息）" className="h-8 gap-1.5 px-2 font-mono text-xs text-white hover:bg-white/10 hover:text-white" onClick={onExportLld}>
            <Download className="h-3.5 w-3.5" /> 导出 LLD
          </Button>
          <Button variant="ghost" size="sm" title="把当前项目导出为 YAML 文件（设备、链路、机柜、网段等全部规划数据）" className="h-8 gap-1.5 px-2 font-mono text-xs text-white hover:bg-white/10 hover:text-white"
            onClick={() => downloadFile(`${project.name}.yaml`, projectToYaml(project), 'text/yaml')}>
            <Download className="h-3.5 w-3.5" /> 导出 YAML
          </Button>
          <Divider />
          {/* 组 ③ 当前项目·覆盖与本地：会改/覆盖当前项目 */}
          {/* 覆盖型操作（上传 YAML / 重置示例）先弹确认再执行——两者都会冲掉当前项目全部数据，
              二次确认报清会丢什么、留档怎么留。不确认直接执行会让人莫名其妙丢掉一整天的规划。
              上传 YAML 的确认在**选文件之前**：先让人知道要覆盖什么、有没有留档，再让它挑文件。 */}
          <Button variant="ghost" size="sm" title="用 YAML 文件整体覆盖当前项目（会冲掉当前全部数据；校验不通过只提示、不覆盖）" className="h-8 gap-1.5 px-2 font-mono text-xs text-white hover:bg-white/10 hover:text-white" onClick={() => setConfirmOverride('yaml')}>
            <Upload className="h-3.5 w-3.5" /> 导入 YAML
          </Button>
          {/* 「保存配置」只写浏览器本地，不产生文件——与「导出 YAML」是两件事，
              所以它不叫「保存 YAML」，也不与上面那对排在一起 */}
          <Button variant="ghost" size="sm" title="保存到浏览器本地（关掉页面不丢）；导出文件请用「导出 YAML」" className="h-8 gap-1.5 px-2 font-mono text-xs text-white hover:bg-white/10 hover:text-white" onClick={handleSave}>
            <Save className="h-3.5 w-3.5" /> {saved ? '已保存' : '保存配置'}
          </Button>
          <Button variant="ghost" size="sm" title="用示例数据整体覆盖当前项目（会冲掉当前全部数据；项目只存浏览器本地，无法恢复）" className="h-8 gap-1.5 px-2 font-mono text-xs text-white hover:bg-white/10 hover:text-white" onClick={() => setConfirmOverride('sample')}>
            <RotateCcw className="h-3.5 w-3.5" /> 用示例覆盖
          </Button>
        </div>
      </header>

      {/* 创建项目：入口在左侧列表顶部，这里只留确认框 */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">创建新项目</DialogTitle>
          </DialogHeader>
          <Input
            className="font-mono text-xs"
            placeholder="请输入项目名称"
            value={newProjectName}
            onChange={(e) => setNewProjectName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
          />
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button size="sm" onClick={handleCreate}>创建</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除项目：只存 localStorage，删了就真没了——所以要报清「删掉什么」并要求二次确认。
          删的不一定是当前项目：左侧每行都有自己的删除入口，标题与条数按 deletingId 取 */}
      <Dialog open={deletingId !== null} onOpenChange={(open) => { if (!open) setDeletingId(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">删除项目「{deleting?.name ?? ''}」</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 font-mono text-xs leading-relaxed text-slate-600">
            <p>
              将删除 {deleting?.devices.length ?? 0} 台设备、{deleting?.links.length ?? 0} 条链路、
              {deleting?.racks.length ?? 0} 个机柜、{deleting?.networks?.length ?? 0} 条网段。
            </p>
            <p className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-red-600">
              项目只存在本机浏览器（localStorage）里，删除后无法恢复，也没有服务端备份。
              需要留档请先点顶栏「下载配置」导出一份 YAML。
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeletingId(null)}>取消</Button>
            <Button size="sm" className="bg-red-600 hover:bg-red-700" onClick={handleDeleteProject}>
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {importError && (
        <div className="border-b border-red-200 bg-red-50 px-4 py-1.5 font-mono text-xs text-red-600">
          导入失败：{importError}
        </div>
      )}
      {importNote && (
        <div className="border-b border-green-200 bg-green-50 px-4 py-1.5 font-mono text-xs text-green-700">
          {importNote}
        </div>
      )}

      {/* 覆盖当前项目：上传 YAML / 用示例覆盖都会冲掉当前全部数据，二次确认报清会丢什么、留档怎么留。
          两个动作共用一个确认框，按 confirmOverride 切文案与确认后的动作。 */}
      <Dialog open={confirmOverride !== null} onOpenChange={(open) => { if (!open) setConfirmOverride(null) }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-mono text-sm">
              {confirmOverride === 'yaml' ? '用 YAML 覆盖当前项目「' : '用示例数据覆盖当前项目「'}{project.name}」？
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2 font-mono text-xs leading-relaxed text-slate-600">
            <p>
              当前项目有 {project.devices.length} 台设备、{project.links.length} 条链路、
              {project.racks.length} 个机柜、{project.networks?.length ?? 0} 条网段，
              确认后**全部被替换掉**。
            </p>
            <p className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-red-600">
              项目只存在本机浏览器（localStorage）里，覆盖后无法恢复，也没有服务端备份。
              {confirmOverride === 'yaml'
                ? '上传后按 YAML 内容重建项目；校验不通过只提示、不覆盖旧数据。'
                : '示例数据是一份演示规划，不是你的真实项目。'}
              需要留档请先点顶栏「导出 YAML」。
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmOverride(null)}>取消</Button>
            <Button
              size="sm"
              className="bg-red-600 hover:bg-red-700"
              onClick={() => {
                if (confirmOverride === 'yaml') fileRef.current?.click()
                else if (confirmOverride === 'sample') resetSample()
                setConfirmOverride(null)
              }}
            >
              {confirmOverride === 'yaml' ? '选 YAML 文件覆盖' : '用示例覆盖'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 主体：左菜单 + 中视图 + 右表单（可拖拽） */}
      <Group orientation="horizontal" className="min-h-0 flex-1">
        {/* 最小宽度用像素而不是百分比：菜单是导航，两行文字（「配置脚本」）加缩进后
            在窄窗口下按百分比会被压到只露出「配…」，看不出层级 */}
        <Panel defaultSize="12" minSize="150px" maxSize="22">
          <aside className="border-border bg-panel flex h-full flex-col border-r p-2">
            {/* 创建项目放在列表**顶部**、滚动区之外：放在底部时项目一多就要滚到最下面
                才看得见，等于多了一步「先找入口」。放外面而不是放列表第一项里，
                是为了滚动长列表时它始终停在原位 */}
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="mb-1 flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-dashed border-slate-300 px-2 py-1.5 font-mono text-xs text-slate-600 hover:border-primary hover:text-primary"
            >
              <Plus className="h-3.5 w-3.5" /> 创建项目
            </button>
            {/* 项目列表：每个项目是一个一级项，展开后露出该项目的四个视图。
                多项目时这一列就是项目清单，不再靠顶栏下拉框选 */}
            <div className="min-h-0 flex-1 overflow-auto">
              {projectList.map((p) => {
                const isCurrent = p.id === currentId
                const isExpanded = expandedIds.includes(p.id)
                return (
                  <div key={p.id} className="group mb-0.5">
                    {/* relative 必须在这一层（项目行），不能放外层 group 上：
                        外层还包着子项列表，top-1/2 会把删除按钮定到「行 + 四个子项」的中点 */}
                    <div
                      className={`relative flex items-center gap-0.5 rounded-md ${
                        isCurrent ? 'bg-blue-50' : 'hover:bg-slate-100'
                      }`}
                    >
                      {/* 箭头只管展开/收起，项目名只管切项目。挤在一个按钮上，
                          会出现「想切项目却把菜单收起来」。展开是各项目独立的，
                          展开一个不影响其他项目的展开态 */}
                      <button
                        type="button"
                        onClick={() => toggleProjectExpanded(p.id)}
                        aria-expanded={isExpanded}
                        aria-label={isExpanded ? `收起 ${p.name}` : `展开 ${p.name}`}
                        className="shrink-0 rounded p-1 text-slate-400 hover:text-primary"
                      >
                        <ChevronRight className={`h-3.5 w-3.5 transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => selectProject(p.id)}
                        title={p.name}
                        className={`min-w-0 flex-1 truncate py-1.5 pr-1 text-left font-mono text-xs ${
                          isCurrent ? 'font-semibold text-primary' : 'text-slate-700'
                        }`}
                      >
                        {p.name}
                      </button>
                      {/* 删除入口绝对定位浮在行右端：常态不占名字的宽度（左侧栏只有 150~190px，
                          常驻占位会把项目名截成「示例：XX 数据…」），hover 时盖住名字末尾，可接受 */}
                      <button
                        type="button"
                        onClick={() => setDeletingId(p.id)}
                        aria-label={`删除项目 ${p.name}`}
                        className={`invisible absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 group-hover:visible hover:text-red-600 ${
                          isCurrent ? 'bg-blue-50' : 'bg-white group-hover:bg-slate-100'
                        }`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="mt-0.5 ml-[1.15rem] border-l-2 border-blue-200 pl-1.5">
                        {VIEW_ITEMS.map((item) => {
                          const active = isCurrent && activeTab === item.id
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => openView(p.id, item.id)}
                              className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-xs transition-colors ${
                                active ? 'bg-primary text-white' : 'text-slate-600 hover:bg-blue-50 hover:text-primary'
                              }`}
                            >
                              {item.icon}
                              <span className="truncate">{item.label}</span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </aside>
        </Panel>

        <Separator className="w-1 cursor-col-resize bg-blue-100 transition-colors hover:bg-blue-400" />

        <Panel>
          {/* 内容区统一浅蓝灰底：白卡片与白代码块才能从背景里浮出来。
              拓扑画布自带 bg-tech-canvas 网格底，会盖住这一层，互不影响 */}
          <main className="bg-form-panel h-full min-w-0 overflow-auto">
            {renderView()}
          </main>
        </Panel>

        <Separator className="w-1 cursor-col-resize bg-blue-100 transition-colors hover:bg-blue-400" />

        <Panel defaultSize="25" minSize="18" maxSize="40">
          {/* 右栏底色比白卡片浅一档：卡片靠「白块 vs 浅底」浮起来，
              不再单靠那条与输入框同色的 1px 边框（见 index.css 的三级容器规则） */}
          <aside className="bg-form-panel border-border h-full overflow-hidden border-l">
            <EditorPanel project={project} setProject={setProject} activeTab={activeTab} />
          </aside>
        </Panel>
      </Group>
    </div>
  )
}
