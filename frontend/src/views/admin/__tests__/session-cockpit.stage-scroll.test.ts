import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 会话座舱「学习 / 总结」长内容滚不动回归（2026-12-18 用户反馈「我无法滚动」）。
 *
 * 根因：fill 壳把 .cp 锁在视口高，.cp-body/.cp-main/.mk-card 的 flex:1 + min-height:0 让学习/总结页
 * 也被钉成视口高；长对话 / 长总结被 .mk-card 的 overflow:clip 裁掉，.cp 的 scrollHeight 却仍等于
 * clientHeight，页面与正文都没有可滚动容器。修法：只在 learning/wrapup 取消拉伸、让卡片按内容长高，
 * 由 .cp 根这一条滚动条滚动；目标 / 路径仍保留原来的各自内滚。
 */
const source = readFileSync(resolve(process.cwd(), 'src/views/admin/SessionCockpit.vue'), 'utf8')

function rule(selector: string): string {
  const at = source.indexOf(`${selector} {`)
  expect(at, `找不到 ${selector} 样式块`).toBeGreaterThan(-1)
  return source.slice(at, source.indexOf('}', at) + 1)
}

describe('SessionCockpit 学习/总结页整页滚动', () => {
  it('仅 learning / wrapup 挂 cp--stage-flow，目标与路径不挂', () => {
    expect(source).toContain(":class=\"{ 'cp--stage-flow': activeTab === 'learning' || activeTab === 'wrapup' }\"")
  })

  it('stage-flow 取消 body/main/card 的填充拉伸，卡片按内容长高', () => {
    expect(rule('.cp.mk-page--fill.cp--stage-flow .cp-body')).toContain('flex: 0 0 auto')
    const main = rule('.cp.mk-page--fill.cp--stage-flow .cp-main')
    expect(main).toContain('flex: 0 0 auto')
    expect(main).toContain('align-self: start')
    expect(rule('.cp.mk-page--fill.cp--stage-flow .cp-main > .mk-card')).toContain('flex: 0 0 auto')
  })

  it('整页滚动权仍在 .cp 根：其它页签的 fill 内滚规则未被改掉', () => {
    expect(rule('.cp.mk-page--fill')).toContain('overflow-y: auto')
    expect(rule('.cp.mk-page--fill .cp-main')).toContain('align-self: stretch')
    expect(rule('.cp.mk-page--fill .cp-goal-convo')).toContain('overflow-y: auto')
    expect(rule('.cp.mk-page--fill .cp-main > .mk-card > .pjp')).toContain('overflow: hidden')
  })
})
