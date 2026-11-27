import { useState } from 'react'
import { Check, ChevronsUpDown, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

export interface ModelOption {
  model: string
  height?: number
}

interface Props {
  models: ModelOption[]
  value: string
  onChange: (model: string, height?: number) => void
  placeholder?: string
  className?: string
}

/**
 * 型号选择器：可搜索下拉，清单外型号需**显式申报**才能录入。
 *
 * 设计取舍：型号库会有几十条，平铺成标签会把表单撑爆（此前就是这么做的），
 * 所以改成下拉 + 过滤。但「清单外可自由输入」和「枚举」是两件事——
 * 前者会让参考值悄悄变成规划事实（数据诚实红线），后者会让采购新型号时无法录入。
 * 折中是：默认路径只有清单内型号；输入不匹配时提供一条**带警示的申报项**，
 * 选中后值照旧写入（不阻断录入），但触发器和卡片都会标「未收录」，
 * 导出 LLD 时该行标注待确认。选择动作从「默认」变成「显式」。
 */
export function ModelPicker({ models, value, onChange, placeholder = '选择型号', className }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const q = query.trim().toLowerCase()
  const list = q ? models.filter((m) => m.model.toLowerCase().includes(q)) : models
  const exact = list.some((m) => m.model.toLowerCase() === q)
  const unlisted = !!value && !models.some((m) => m.model === value)

  const pick = (model: string, height?: number) => {
    onChange(model, height)
    setQuery('')
    setOpen(false)
  }

  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) setQuery('') }}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn('h-7 justify-between gap-1 px-2 font-mono text-xs font-normal', className)}
        >
          <span className={cn('truncate', !value && 'text-muted-foreground')}>{value || placeholder}</span>
          {unlisted && (
            <span title="未收录型号：不在预置清单，导出 LLD 时标注待确认" className="shrink-0 text-amber-600">
              <TriangleAlert className="h-3 w-3" />
            </span>
          )}
          <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-56 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="搜索型号" value={query} onValueChange={setQuery} className="h-8 text-xs" />
          <CommandList className="max-h-64">
            <CommandEmpty className="py-3 text-center font-mono text-[11px]">
              {models.length === 0 ? '该厂商暂无预置型号，下发申报' : '无匹配型号，下发申报'}
            </CommandEmpty>
            {q && !exact && (
              <CommandGroup heading="清单外">
                <CommandItem value={`unlisted-${q}`} onSelect={() => pick(query.trim())} className="font-mono text-xs">
                  <TriangleAlert className="h-3 w-3 shrink-0 text-amber-600" />
                  <span className="truncate">申报未收录型号「{query.trim()}」</span>
                </CommandItem>
                <div className="text-muted-foreground px-2 pb-1.5 pl-8 text-[10px] leading-snug">
                  高度与端口不会被预填，导出 LLD 时该行标注待确认
                </div>
              </CommandGroup>
            )}
            {list.length > 0 && (
              <CommandGroup heading={`${models.length} 个预置型号`}>
                {list.map((m) => (
                  <CommandItem
                    key={m.model}
                    value={m.model}
                    onSelect={() => pick(m.model, m.height)}
                    className="font-mono text-xs"
                  >
                    <Check className={cn('h-3 w-3', value === m.model ? 'opacity-100' : 'opacity-0')} />
                    <span className="truncate">{m.model}</span>
                    <span className="text-muted-foreground ml-auto shrink-0 pl-2 text-[10px]">
                      {m.height ? `${m.height}U` : 'U 待填'}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
