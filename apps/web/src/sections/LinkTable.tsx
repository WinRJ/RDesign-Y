import type { Project } from '@rdesign/core'
import {
  TODO, buildCableBom, buildWiringTables, effectiveLinks, renderLinksCsv, renderLinksMarkdown, renderLinksXlsx,
} from '@rdesign/core'
import { downloadFile, downloadXlsx } from '@/lib/export'
import { Button } from '@/components/ui/button'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import { Download, FileText } from 'lucide-react'

// 连线表视图：列与 LLD 的「服务器接线表」「交换机接线表」同源（buildWiringTables），
// 只是换了个渲染器。施工照着网页找端口，和照着 LLD 找，看到必须是同一张表。
// 末尾接「辅材汇总」（buildCableBom）：这张表要拿去报料，网页上看不到就得等导出。
const NA = '—'

function cellClass(v: string | number): string {
  if (v === TODO) return 'text-amber-600'
  if (v === NA) return 'text-muted-foreground/60'
  if (typeof v === 'number') return 'text-muted-foreground'
  return 'text-slate-700'
}

export default function LinkTable({ project }: { project: Project }) {
  const wiring = buildWiringTables(project)
  const bom = buildCableBom(project)
  const tables = [...wiring, bom]
  const listed = wiring.reduce((n, t) => n + t.rows.length, 0)
  // 总数取有效链路（手工 + 上联归属派生）：只数手工的话，「共 10 条」而表里 11 行，
  // 会被当成渲染漏了数据
  const all = effectiveLinks(project)
  const derived = all.length - project.links.length
  // 端点设备不存在的链路两张表都不收，这里必须点名，否则「共 11 条」而表里 10 行
  const dangling = all.length - listed
  const countOf = (key: 'serverWiring' | 'switchWiring'): number =>
    wiring.find((t) => t.key === key)?.rows.length ?? 0
  // 辅材根数取自汇总的「数量」列求和，与接线表行数应当一致（不一致说明有链路没算出线缆）
  const cableCount = bom.rows.reduce((n, r) => n + Number(r[3] ?? 0), 0)

  return (
    <div className="p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="gap-1.5"
          onClick={async () => downloadXlsx(`${project.name}-连线表.xlsx`, await renderLinksXlsx(project))}>
          <Download className="h-3.5 w-3.5" /> 导出 Excel
        </Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => downloadFile(`${project.name}-连线表.csv`, renderLinksCsv(project), 'text/csv')}>
          <Download className="h-3.5 w-3.5" /> CSV
        </Button>
        <Button variant="outline" size="sm" className="gap-1.5" onClick={() => downloadFile(`${project.name}-连线表.md`, renderLinksMarkdown(project), 'text/markdown')}>
          <FileText className="h-3.5 w-3.5" /> Markdown
        </Button>
        <span className="text-muted-foreground font-mono text-xs">
          共 {all.length} 条链路{derived > 0 ? `（含上联派生 ${derived}）` : ''} · 服务器接线 {countOf('serverWiring')} / 交换机接线 {countOf('switchWiring')} · 辅材 {cableCount} 根 / {bom.rows.length} 种规格
        </span>
      </div>

      {dangling > 0 && (
        <p className="mb-3 rounded border border-amber-200 bg-amber-50 px-2 py-1 font-mono text-xs text-amber-700">
          {dangling} 条链路端点设备不存在，未写入接线表（悬空链路，请先修设备引用）
        </p>
      )}

      {listed === 0 ? (
        <p className="text-muted-foreground font-mono text-sm">尚未定义链路，请在左侧「表单」中添加。</p>
      ) : (
        <div className="space-y-6">
          {tables.map((t) => (
            <div key={t.key}>
              <div className="mb-2 flex items-baseline gap-2">
                <h3 className="text-sm font-semibold text-slate-700">{t.name}</h3>
                <span className="text-muted-foreground font-mono text-xs">{t.rows.length} 条</span>
              </div>
              {t.rows.length === 0 ? (
                <p className="text-muted-foreground font-mono text-xs">本表无链路。</p>
              ) : (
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
                            <TableCell
                              key={ci}
                              className={`whitespace-nowrap font-mono text-xs ${cellClass(v)}`}
                            >
                              {v}
                            </TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
