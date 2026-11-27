// 把生成好的配置文本切回段落 —— 供页面按平面导航、点击跳转到对应位置
//
// 为什么要切：一份完整设备配置有 8~11 段、四百多行，页面上只有一个 <pre> 的话，
// 想核对「路由平面到底配了什么」只能全文滚，滚过头就分不清段落边界。
// 段落标题本来就写在文本里（`# ---- 标题 ----`），这里**只做切分**，
// 不重新生成、不改一个字符：页面上看到的必须逐字等于下载/粘贴到设备的内容，
// 否则「看的」和「刷的」就是两份东西。
//
// 导航目录（`buildConfigOutline`）列的是**平面目录全集**，不是「这份文本里出现了哪几段」：
// 页面要能回答「这台设备覆盖了哪几段、跳过了哪几段」。只列出现过的段，跳过的段就无声消失了，
// 读者无法判断「路由平面没内容」还是「这台设备根本没做路由」。
//
// 分组只解决「导航怎么列」，不改变任何取值：
//   · aaa / service / snmp 是设备自身的登录与服务管理，不属于任何网络平面 → 「其他配置」；
//   · 文件头（设备信息与覆盖清单）、文末待补充清单同样不属于任何平面 → 「其他配置」。
// 认不出的段标题一律归「其他配置」而不是丢弃——生成器将来新增段落时，
// 页面上顶多多一项「其他」，不会静默少一段。

import { CONFIG_PLANES, planeOfSectionTitle } from './config-planes'
import { CONFIG_PLANE_LABEL, type ConfigPlaneId } from './types'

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
/**
 * 文末清单的起始行。
 * 骨架形态下首行是 `# 待补充（必备）：…`，旧配置模板仍可能写 `# 待补充清单（…`，
 * 两种都要认——认不出会把整段清单并进上一个平面段，导航里就少了一项。
 */
const MISSING_HEAD = /^#\s*(待补充清单|待补充（必备）)/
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

/** 文件头段的合成标题（首个段头之前的内容：设备、厂商、覆盖/不含清单） */
export const CONFIG_HEAD_TITLE = '设备信息'
/** 文末待补充清单的合成标题 */
export const CONFIG_MISSING_TITLE = '待补充清单'

export interface ConfigOutlineEntry {
  /** 稳定 key：平面用 id，其余段用标题 */
  key: string
  /** 导航显示名：平面用短名（`CONFIG_PLANE_LABEL`），其余段用原文标题 */
  label: string
  group: ConfigSectionGroup
  plane?: ConfigPlaneId
  /** 这份文本里有没有这一段；false 时 `index` 为 -1，页面置灰不可跳 */
  present: boolean
  /** 非空行数；同一平面出现多段时累加 */
  lines: number
  /** 段在 `sections` 里的下标，页面据此滚动定位；-1 = 未生成 */
  index: number
}

/**
 * 导航目录：平面目录全集（`CONFIG_PLANES`）∪ 这份文本里认不出的段。
 *
 * 顺序按「配置平面 → 其他配置」两组连续排列，与 `CONFIG_PLANE_LABEL` 的读法一致；
 * 文件头排在最前、待补充清单排在最后，中间是设备管理平面与认不出的段。
 * 同一平面出现多段时行数累加、定位取第一段——导航回答的是「跳去哪一段」，
 * 不是「这段被拆成了几块」。
 */
export function buildConfigOutline(sections: ConfigSection[]): ConfigOutlineEntry[] {
  const entries: ConfigOutlineEntry[] = []

  const headAt = sections.findIndex((s) => !s.plane && s.title === CONFIG_HEAD_TITLE)
  if (headAt >= 0) {
    entries.push({
      key: 'head',
      label: CONFIG_HEAD_TITLE,
      group: 'other',
      present: true,
      lines: sections[headAt].lines,
      index: headAt,
    })
  }

  const pushPlane = (id: ConfigPlaneId) => {
    const hits = sections.map((s, i) => ({ s, i })).filter((x) => x.s.plane === id)
    entries.push({
      key: id,
      label: CONFIG_PLANE_LABEL[id],
      group: groupOfPlane(id),
      plane: id,
      present: hits.length > 0,
      lines: hits.reduce((n, x) => n + x.s.lines, 0),
      index: hits.length > 0 ? hits[0].i : -1,
    })
  }

  for (const meta of CONFIG_PLANES) if (groupOfPlane(meta.id) === 'plane') pushPlane(meta.id)
  for (const meta of CONFIG_PLANES) if (groupOfPlane(meta.id) === 'other') pushPlane(meta.id)

  // 认不出的段（链路模板的「收尾」等）：按出现顺序列在设备管理平面之后、待补充清单之前
  for (let i = 0; i < sections.length; i++) {
    const s = sections[i]
    if (s.plane) continue
    if (s.title === CONFIG_HEAD_TITLE || s.title === CONFIG_MISSING_TITLE) continue
    entries.push({ key: `title:${s.title}`, label: s.title, group: 'other', present: true, lines: s.lines, index: i })
  }

  const missingAt = sections.findIndex((s) => !s.plane && s.title === CONFIG_MISSING_TITLE)
  if (missingAt >= 0) {
    entries.push({
      key: 'missing',
      label: CONFIG_MISSING_TITLE,
      group: 'other',
      present: true,
      lines: sections[missingAt].lines,
      index: missingAt,
    })
  }

  return entries
}
