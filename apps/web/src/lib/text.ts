// 纯文本处理：不碰 DOM，能直接在 Node 里单测
//
// 为什么单独一个文件：`lib/export.ts` 里全是浏览器 API（Blob / document / SVGSVGElement），
// 测试项目（tsconfig.node.json，lib 只有 ES2023）一旦 import 它就会报「Cannot find name 'document'」。
// 换行归一这类纯函数放在这里，测试可以放心引，不用给测试环境塞 DOM 类型。

/**
 * 换行统一成 CRLF。
 *
 * core 产出的是 LF。下载或复制到 Windows 记事本时 LF 不被当作换行，整份 400 多行配置会连成一行——
 * 用户看到的就是“配置没换行”。转换放在最后一步（写文件 / 进剪贴板），core 的产物与快照断言不受影响。
 * 先归一 LF 再转 CRLF：同一段文本重复调用不会变成 `\r\r\n`。
 */
export function toCrlf(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
}
