// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { formatBytes, parseSlimPayload, payloadView } from '../payload-format'

/* 2026-11-29 执行日志走查：后端成功行把 >4K 的 prompt 文本写成
   `{__slim:true,bytes,sha256,head}`。详情里若原样打印包装，读者只看到一屏
   转义字符；这里锁住「拆包 + head 还原真换行 + 原始 JSON 仍可回看」的契约。 */
describe('payloadView：瘦身标记解包', () => {
  const head = '第一行\n第二行 "带引号" 的内容'
  const marker = JSON.stringify({
    __slim: true,
    bytes: 10752,
    sha256: 'd2f3a8ed',
    head
  })

  it('识别 __slim 包装并解出 head', () => {
    const slim = parseSlimPayload(marker)
    expect(slim?.__slim).toBe(true)
    expect(slim?.bytes).toBe(10752)
    expect(slim?.head).toBe(head)
  })

  it('正文渲染 head 原文（\\n 是真的换行，不是两个字符）', () => {
    const view = payloadView(marker)
    expect(view.text).toBe(head)
    expect(view.text).toContain('\n')
    expect(view.text).not.toContain('\\n')
    expect(view.canToggle).toBe(true)
  })

  it('原始 JSON 视图仍保留包装与转义', () => {
    const view = payloadView(marker)
    expect(view.raw).toContain('"__slim":true')
    expect(view.raw).toContain('\\n')
    expect(view.raw).toContain('d2f3a8ed')
  })

  it('兼容历史单下划线 _slim 标记', () => {
    const legacy = JSON.stringify({ _slim: true, head: '旧标记正文' })
    expect(payloadView(legacy).text).toBe('旧标记正文')
  })

  it('普通 JSON 仍走两格缩进；非 JSON 原样', () => {
    expect(payloadView('{"a":1}').text).toBe('{\n  "a": 1\n}')
    expect(payloadView('纯文本\n第二行').text).toBe('纯文本\n第二行')
  })
})

describe('formatBytes', () => {
  it('按 B / KB / MB 给一位小数', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(10752)).toBe('10.5 KB')
    expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB')
  })

  it('缺值/非法值不造读数', () => {
    expect(formatBytes(null)).toBe('')
    expect(formatBytes(undefined)).toBe('')
    expect(formatBytes(-1)).toBe('')
    expect(formatBytes(Number.NaN)).toBe('')
  })
})
