// Web 壳的 IO 工具：浏览器下载（core 只产数据，写文件是壳的职责）
//
// 三个函数对应三类产物：文本（YAML / CSV / Markdown / 配置脚本）、SVG（直接序列化 DOM 里的节点）、
// xlsx（core 返回 Uint8Array，这里只负责触发下载）。
// 下载用 Blob + 临时 <a>：不依赖服务器，离线可用；URL 用完必须 revoke，否则内存不释放。

// 换行归一放在 `text.ts`：它是纯函数，测试要能直接 import，而本文件带着 DOM API
import { toCrlf } from './text'

export { toCrlf }

export function downloadFile(filename: string, content: string | Blob | Uint8Array, mime = 'text/plain'): void {
  const body = typeof content === 'string' ? toCrlf(content) : content
  const blob =
    content instanceof Blob
      ? content
      : new Blob([body as BlobPart], { type: typeof content === 'string' ? `${mime};charset=utf-8` : 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// 导出画布上的 SVG：先克隆再加 xmlns——页面内的 <svg> 可以省略命名空间，
// 独立成文件后必须显式声明，否则看图软件打不开
export function downloadSvg(filename: string, svgEl: SVGSVGElement): void {
  const clone = svgEl.cloneNode(true) as SVGSVGElement
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  downloadFile(filename, `<?xml version="1.0" encoding="UTF-8"?>\n${clone.outerHTML}`, 'image/svg+xml')
}

export function downloadXlsx(filename: string, data: Uint8Array): void {
  downloadFile(filename, new Blob([data as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
}
