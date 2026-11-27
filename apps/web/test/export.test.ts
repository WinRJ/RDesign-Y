// 文本产物换行：LF → CRLF
//
// 为什么值得单测：core 产出 LF（快照与 CSV 断言都按 LF），但用户在 Windows 记事本里打开下载的
// 配置时，LF 不算换行——整份四百多行配置会挤成一行，看起来像“生成器没换行”。转换必须放在壳层
// 最后一步（写文件 / 进剪贴板），不能改 core，否则快照全变、CLI 输出也跟着变。
//
// 这条测试同时钉住两件事：① LF 必须转 CRLF；② 已经是 CRLF 的文本不能变成 `\r\r\n`。

import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { toCrlf } from '../src/lib/text'

test('LF 转成 CRLF', () => {
  assert.equal(toCrlf('a\nb\nc'), 'a\r\nb\r\nc')
})

test('已经是 CRLF 的文本不重复加回车', () => {
  assert.equal(toCrlf('a\r\nb'), 'a\r\nb')
})

test('混合换行归一成 CRLF', () => {
  assert.equal(toCrlf('a\r\nb\nc\rd'), 'a\r\nb\r\nc\rd')
})

test('空串与单行不变形', () => {
  assert.equal(toCrlf(''), '')
  assert.equal(toCrlf('sysname dc-asw-1.1'), 'sysname dc-asw-1.1')
})
