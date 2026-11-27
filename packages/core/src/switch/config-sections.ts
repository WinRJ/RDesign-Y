// 把生成好的配置文本切回段落 —— 供页面按「配置平面 / 其他配置」分组展示
//
// 为什么要切：一份完整设备配置有 8~11 段、四百多行，页面上只有一个 <pre> 的话，
// 想核对「路由平面到底配了什么」只能全文滚，滚过头就分不清段落边界。
// 段落标题本来就写在文本里（`# ---- 标题 ----`），这里**只做切分**，
// 不重新生成、不改一个字符：页面上看到的必须逐字等于下载/粘贴到设备的内容，
// 否则「看的」和「刷的」就是两份东西。
//
// 分组只解决「导航怎么列」，不改变任何取值：
//   · aaa / service / snmp 是设备自身的登录与服务管理，不属于任何网络平面 → 「其他配置」；
//   · 文件头（设备信息与覆盖清单）、文末待补充清单同样不属于任何平面 → 「其他配置」。
// 认不出的段标题一律归「其他配置」而不是丢弃——生成器将来新增段落时，
// 页面上顶多多一项「其他」，不会静默少一段。

import { planeOfSectionTitle } from './config-planes'
import type { ConfigPlaneId } from './types'

/**
 * 设备自身管理类平面：不属于网络平面。
 * 依据是它们改的是「怎么登录设备 / 设备对外报什么」，与转发面无关——
 * 混在「配置平面」组里会让人以为它们也是业务平面之一。
 */
export const DEVICE_MGMT_PLANES: readonly ConfigPlaneId[] = ['aaa', 'service', 'snmp']

export type ConfigSectionGroup = 'plane' | 'other'

export interface ConfigSection {
  /** 段标题；文件头与待补充清单是合成标题 */
  title: string
  /** 认出的配置平面；认不出（文件头、待补充清单、链路模板的「收尾」等）为 undefined */
  plane?: ConfigPlaneId
  group: ConfigSectionGroup
  /** 段内全文（含段头三行本身）；按序拼回即原文 */
  text: string
  /** 非空行数，导航上用来判断这段有多长 */
  lines: number
}

/**
 * 链路配置模板（`vendors/huawei.ts`）用的是另一套段标题，与整机默认配置的 11 段不同名。
 * 只为导航分组认前缀，不参与生成：认错最多归错一组，不会改产物。
 */
const LEGACY_TITLE_PREFIX: ReadonlyArray<readonly [string, ConfigPlaneId]> = [
  ['管理地址', 'mgmt'],
  ['VLAN', 'vlan'],
  ['端口', 'ports'],
]

/** 段标题 → 平面：先按整机默认配置的目录精确查，再按链路模板的旧标题认前缀 */
export function planOfSectionTitleLoose(title: string): ConfigPlaneId | undefined {
  const exact = planeOfSectionTitle(title)
  if (exact) return exact
  for (const [prefix, id] of LEGACY_TITLE_PREFIX) {
    if (title.startsWith(prefix)) return id
  }
  return undefined
}

export function groupOfPlane(plane: ConfigPlaneId | undefined): ConfigSectionGroup {
  if (!plane) return 'other'
  return DEVICE_MGMT_PLANES.includes(plane) ? 'other' : 'plane'
}

interface Draft {
  title: string
  plane?: ConfigPlaneId
  body: string[]
}

// 结尾的空格可有可无：链路配置模板写的是 `# ---- 管理地址（…）----`（`----` 前没有空格），
// 整机默认配置写的是 `# ---- 管理平面 ----`。只认一种就会漏掉整段，页面上看着像没这一段。
const SECTION_HEAD = /^# ---- (.+?) *----$/
/** 文末清单的起始行（`writeFooter`：`# 待补充清单（生成时未提供…`） */
const MISSING_HEAD = /^#\s*待补充清单[（(]/
const RULE = '# ================================================================'

/**
 * 从段尾找分隔线：`# ====` 是下一个段的开头时才切。
 * 只切不删——被切下的部分整体作为新段开头，拼回原文才等值。
 */
function cutAtRule(body: string[]): { keep: string[]; moved: string[] } {
  let i = body.length - 1
  while (i >= 0 && body[i].trim() === '') i--
  if (i >= 0 && body[i].trim() === RULE) return { keep: body.slice(0, i), moved: body.slice(i) }
  return { keep: body, moved: [] }
}

/**
 * 按段头切分。`sections.map(s => s.text).join('\n')` 必须等于入参原文——
 * 每个换行只归一个段，不 trim、不合并空行，就是为了守住这条。
 * 唯一的例外是末尾的空行与空段被过滤（`lines === 0`），空段本来也没有可展示的内容。
 */
export function splitConfigSections(text: string): ConfigSection[] {
  if (!text) return []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const drafts: Draft[] = []
  let cur: Draft | null = null

  // open 只建段、不碰 cur：若它顺手把 cur 改掉，TS 在 `cur ?? open(...)` 这种写法里
  // 会因为闭包改写了 cur 而无法推断类型（TS7022）
  const open = (title: string, plane?: ConfigPlaneId): Draft => {
    const d: Draft = { title, plane, body: [] }
    drafts.push(d)
    return d
  }

  for (const line of lines) {
    const head = SECTION_HEAD.exec(line)
    if (head) {
      // 段头三行是 `#` / `# ---- T ----` / `#`：上一段末尾那个单独的 `#` 属于本段，挪过来
      const moved: string[] = []
      if (cur && cur.body[cur.body.length - 1]?.trim() === '#') moved.push(cur.body.pop() as string)
      const d = open(head[1], planOfSectionTitleLoose(head[1]))
      cur = d
      d.body.push(...moved, line)
      continue
    }

    if (MISSING_HEAD.test(line)) {
      const moved: string[] = []
      if (cur) {
        const cut = cutAtRule(cur.body)
        cur.body = cut.keep
        moved.push(...cut.moved)
      }
      const d = open('待补充清单')
      cur = d
      d.body.push(...moved, line)
      continue
    }

    // 首个段头之前的内容：文件头（设备、厂商、覆盖/不含清单）
    if (!cur) cur = open('设备信息')
    cur.body.push(line)
  }

  return drafts
    .map((d) => ({
      title: d.title,
      plane: d.plane,
      group: groupOfPlane(d.plane),
      text: d.body.join('\n'),
      lines: d.body.filter((l) => l.trim() !== '').length,
    }))
    .filter((s) => s.lines > 0)
}
