import type { Project } from '@rdesign/core'
import {
  TODO, buildCableBom, buildSwitchWiring, effectiveLinks, renderLinksCsv, renderLinksMarkdown, renderLinksXlsx,
} from '@rdesign/core'
import { downloadFile, downloadXlsx } from '@/lib/export'
import { Button } from '@/components/ui/button'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { Download, FileText } from 'lucide-react'

// 连线表视图：一台交换机一块，对端可能是服务器、存储或另一台交换机。
//
// 不再单列「服务器接线表」——服务器在连线关系里永远是被动的对端，它接在哪台交换机的
// 哪个口，只有从交换机侧才能确定；两张表各写一次同一根线，改一处忘一处就变成
// 两份互相矛盾的施工依据。分组与筛选在 core 的 buildSwitchWiring 里，页面只负责画。
//
// 末尾接「辅材汇总」（buildCableBom）：这张表要拿去报料，网页上看不到就得等导出。
const NA = '—'

function cellClass(v: string | number): string {
  if (v === TODO) return 'text-amber-600'
  if (v === NA) return 'text-muted-foreground/60'
  if (typeof v === 'number') return 'text-muted-foreground'
  return 'text-slate-700'
}

export default function LinkTable({ project }: { project: Project }) {
  const view = buildSwitchWiring(project)
  const bom = buildCableBom(project)
  const derived = effectiveLinks(project).length - project.links.length
  // 辅材根数取自汇总的「数量」列求和，与接线行数应当一致（不一致说明有链路没算出线缆）
  const cableCount = bom.rows.reduce((n, r) => n + Number(r[3] ?? 0), 0)

  return (
    <div className="p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="gap-1.5"
          onClick={async () => downloadXlsx(`${project.name}-接线表.xlsx`, await renderLinksXlsx(project))}>
          <Download className="h-3.5 w-3.5" /> 导出 Excel
        </Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => downloadFile(`${project.name}-接线表.csv`, renderLinksCsv(project), 'text/csv')}>
          <Download className="h-3.5 w-3.5" /> CSV
        </Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => downloadFile(`${project.name}-接线表.md`, renderLinksMarkdown(project), 'text/markdown')}>
          <FileText className="h-3.5 w-3.5" /> Markdown
        </Button>
        <span className="text-muted-foreground font-mono text-xs">
          共 {view.total} 条链路{derived > 0 ? `（含上联派生 ${derived}）` : ''} · 交换机 {view.blocks.length} 台 · 接线 {view.lines} 行
          {view.switchToSwitch > 0 ? `（交换机之间 ${view.switchToSwitch} 条两端各列一次）` : ''} · 辅材 {cableCount} 根 / {bom.rows.length} 种规格
        </span>
      </div>

      {view.dangling > 0 && (
        <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 font-mono text-xs text-amber-700">
          {view.dangling} 条链路端点设备不存在，未写入接线表（悬空链路，请先修设备引用）
        </p>
      )}
      {view.switchesWithoutLink.length > 0 && (
        <p className="mb-2 rounded border border-amber-200 bg-amber-50 px-2 py-1 font-mono text-xs text-amber-700">
          {view.switchesWithoutLink.length} 台交换机没有任何链路，本页不出现：{view.switchesWithoutLink.join('、')}
        </p>
      )}

      {view.blocks.length === 0 ? (
        <p className="text-muted-foreground font-mono text-sm">
          {view.total === 0 ? '尚未定义链路，请在左侧「表单」中添加。' : '现有链路两端都不是交换机，按交换机分块后没有可展示的行。'}
        </p>
      ) : (
        <div className="space-y-6">
          {view.blocks.map((t) => (
            <div key={t.switchId}>
              <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h3 className="font-mono text-sm font-semibold text-slate-800">{t.name}</h3>
                <span className="text-muted-foreground font-mono text-xs">
                  {t.switchRole} · {t.rack}-{t.u}U
                </span>
                <span className="text-muted-foreground font-mono text-xs">· {t.rows.length} 条</span>
              </div>
              <div className="border-border overflow-x-auto rounded-md border bg-white">
                <Table>
                  <TableHeader>
                    <TableRow className="border-border hover:bg-transparent">
                      {t.columns.map((c) => (
                        <TableHead key={c} className="whitespace-nowrap font-mono text-xs">{c}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {t.rows.map((cells, i) => (
                      <TableRow key={i} className="border-border">
                        {cells.map((v, ci) => (
                          <TableCell key={ci} className={`whitespace-nowrap font-mono text-xs ${cellClass(v)}`}>
                            {v}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ))}

          <div>
            <div className="mb-2 flex items-baseline gap-2">
              <h3 className="text-sm font-semibold text-slate-700">{bom.name}</h3>
              <span className="text-muted-foreground font-mono text-xs">{bom.rows.length} 种规格 · {cableCount} 根</span>
            </div>
            <div className="border-border overflow-x-auto rounded-md border bg-white">
              <Table>
                <TableHeader>
                  <TableRow className="border-border hover:bg-transparent">
                    {bom.columns.map((c) => (
                      <TableHead key={c} className="whitespace-nowrap font-mono text-xs">{c}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bom.rows.map((cells, i) => (
                    <TableRow key={i} className="border-border">
                      {cells.map((v, ci) => (
                        <TableCell key={ci} className={`whitespace-nowrap font-mono text-xs ${cellClass(v)}`}>
                          {v}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
