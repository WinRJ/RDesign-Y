// IPv4 / CIDR 工具：解析、网段计算、同网段判断
//
// 为什么单独一个文件：这三件事在三个域里都要用——YAML 校验（网关是否在网段内）、
// LLD 渲染（互联地址配对）、交换机规划（邻居走哪个直连口）。原先 LLD 与 switch/plan
// 各写了一份 `ipToInt`，两处对前导空格的处理还不一样。校验器若再补第三份，
// 「同一份规划在校验时合法、生成时算错」就很难查了。放中立模块后三处共用一套判定。
//
// 纯函数、无 Node 依赖（core 不碰 net 模块）；非法输入一律返回 undefined/false，
// 不抛异常——校验器要把它们变成给人看的 issue 列表，而不是中断解析。

/** 严格解析点分十进制 IPv4；非法返回 undefined */
export function parseIpv4(input: string): number | undefined {
  if (typeof input !== 'string') return undefined
  const parts = input.trim().split('.')
  if (parts.length !== 4) return undefined
  let n = 0
  for (const p of parts) {
    // 拒绝前导零："010" 在部分 YAML 解析器里是八进制，同一份规划读出不同地址。
    // 也拒绝空段与字母，否则 "10..0.1"、"10.0.0.1x" 会被误判成合法地址
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return undefined
    const v = Number(p)
    if (!Number.isInteger(v) || v < 0 || v > 255) return undefined
    n = ((n << 8) | v) >>> 0
  }
  return n
}

export function formatIpv4(n: number): string {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
}

export function validPrefix(prefix: number): boolean {
  return Number.isInteger(prefix) && prefix >= 0 && prefix <= 32
}

/** 掩码；prefix 非法时返回 undefined，不用 0 兜底（0 会把所有网段都算成同一个） */
function maskOf(prefix: number): number | undefined {
  if (!validPrefix(prefix)) return undefined
  if (prefix === 0) return 0
  return (0xffffffff << (32 - prefix)) >>> 0
}

/** 由「地址 + 前缀」算网段文本，如 169.254.255.10/31 → 169.254.255.10/31 */
export function cidrOf(ip: string, prefix: number | undefined): string | undefined {
  const x = parseIpv4(ip)
  const mask = prefix === undefined ? undefined : maskOf(prefix)
  if (x === undefined || mask === undefined || prefix === undefined) return undefined
  return `${formatIpv4((x & mask) >>> 0)}/${prefix}`
}

/** 两个地址是否同网段；任一非法或前缀越界都返回 false（不猜） */
export function sameSubnet(a: string, b: string, prefix: number): boolean {
  const x = parseIpv4(a)
  const y = parseIpv4(b)
  const mask = maskOf(prefix)
  if (x === undefined || y === undefined || mask === undefined) return false
  return ((x & mask) >>> 0) === ((y & mask) >>> 0)
}

/** 解析 CIDR 文本为「网络地址 + 前缀」；严格 a.b.c.d/n，不带 n 视为非法（网段规划必须写前缀） */
export function parseIpCidr(cidr: string): { network: number; prefix: number } | undefined {
  if (typeof cidr !== 'string') return undefined
  const [ip, p, ...rest] = cidr.trim().split('/')
  if (rest.length > 0 || !p || !/^(0|[1-9]\d?)$/.test(p)) return undefined
  const x = parseIpv4(ip)
  const prefix = Number(p)
  const mask = maskOf(prefix)
  if (x === undefined || mask === undefined) return undefined
  return { network: (x & mask) >>> 0, prefix }
}

/** 地址是否落在网段内 */
export function inCidr(ip: string, cidr: string): boolean {
  const x = parseIpv4(ip)
  const seg = parseIpCidr(cidr)
  if (x === undefined || seg === undefined) return false
  const mask = maskOf(seg.prefix)
  if (mask === undefined) return false
  return ((x & mask) >>> 0) === seg.network
}
