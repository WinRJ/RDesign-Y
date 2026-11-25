import { useState } from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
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
 * 型号选择器：可搜索下拉，同时允许手填未收录型号。
 *
 * 设计取舍：型号库会有几十条，平铺成标签会把表单撑爆（此前就是这么做的），
 * 所以改成下拉 + 过滤；而型号库永远不可能穷尽（项目会采购新型号），
 * 因此输入框里的内容在列表无匹配时可以直接采用，不强制从清单里选。
 */
export function ModelPicker({ models, value, onChange, placeholder = '选择型号', className }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const q = query.trim().toLowerCase()
  const list = q ? models.filter((m) => m.model.toLowerCase().includes(q)) : models
  const exact = list.some((m) => m.model.toLowerCase() === q)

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
          <ChevronsUpDown className="h-3 w-3 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-56 p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="搜索型号，或直接输入" value={query} onValueChange={setQuery} className="h-8 text-xs" />
          <CommandList className="max-h-64">
            <CommandEmpty className="py-3 text-center font-mono text-[11px]">无匹配型号</CommandEmpty>
            {q && !exact && (
              <CommandGroup heading="手填">
                <CommandItem value={`custom-${query}`} onSelect={() => pick(query.trim())} className="font-mono text-xs">
                  使用「{query.trim()}」
                </CommandItem>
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
