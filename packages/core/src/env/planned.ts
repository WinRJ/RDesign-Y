// 从规划台账取「与采集主机同名的那台设备」
//
// 只搬事实：台账里写了什么就是什么，台账没写的字段留 undefined，
// 让依赖它的规则落成 `not-applicable`，而不是拿型号字符串去猜盘数、猜网卡数。
//
// 主机名匹配是精确匹配。采集脚本可能带回 FQDN（`hostname -f`），
// 所以精确匹配不上时再按第一个 `.` 之前的短名匹配一次——这一步是容错，
// 不是模糊匹配：不做大小写归一（交换机名大小写有含义），不做前缀/后缀包含。

import type { Project } from '../model'
import type { PlannedDevice } from './types'

/**
 * 从硬件描述里数盘数。
 *
 * 真实台账写的是 `2*480G SSD`、`2×960G SSD + 4*1.92T NVMe` 这类原样描述。
 * 只认「N × 容量」写法并把 N 累加；没有乘号（`480G SSD`）返回 undefined——
 * 一块还是两块在中文描述里说不清，猜错会让盘数核对变成假阳性。
 *
 * 只应传入 `hardware.systemDisk` / `hardware.dataDisk`：内存描述同样是
 * `16*32GB`，混进来会把内存条数当成盘数。
 */
export function parseDiskCount(text?: string): number | undefined {
  if (!text) return undefined
  // 单位后缀的 B 是可选的：真实台账写 `2*480G SSD`、`4*1.92T NVMe`，
  // 很少写全 `GB`。要求带 B 会让绝大多数描述解析不出来。
  const re = /(\d+)\s*[×xX*]\s*(\d+(?:\.\d+)?)\s*[TGMK]i?B?/g
  let total = 0
  let hit = false
  for (const m of text.matchAll(re)) {
    total += Number(m[1])
    hit = true
  }
  return hit ? total : undefined
}

/** 按主机名在台账里找设备；找不到返回 undefined（规则据此判 not-applicable）。 */
export function plannedFromProject(project: Project, host: string): PlannedDevice | undefined {
  const name = host.trim()
  if (!name) return undefined

  const exact = project.devices.find((d) => d.name === name)
  const short = exact ?? project.devices.find((d) => d.name === name.split('.')[0])
  if (!short) return undefined

  const disks = [parseDiskCount(short.hardware?.systemDisk), parseDiskCount(short.hardware?.dataDisk)].filter(
    (n): n is number => n !== undefined,
  )
  const plannedDisks = disks.length > 0 ? disks.reduce((a, b) => a + b, 0) : undefined

  return {
    name: short.name,
    type: short.type,
    role: short.role,
    model: short.model,
    plannedDisks,
  }
}
