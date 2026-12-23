/**
 * 2026-12-21 r4：lesson2 开课骨架屏 18s+ 的根因之一是 TeachingContextBuilder 无条件 await
 * emergent feed gate（默认 shadow，deadline 25s，会真实调 LLM）。shadow 的 candidates 恒等于
 * fieldFeed、不参与决策，只应旁路执行/落账；on 模式才需要等待其 keep 决策。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = readFileSync(resolve(__dirname, '../TeachingContextBuilder.ts'), 'utf8')

describe('TeachingContextBuilder · emergent feed gate shadow 不阻塞开课', () => {
  it('shadow 分支不 await gatePromise，只旁路执行并接住错误；on 分支才取 candidates', () => {
    expect(source).toContain('resolveEmergentFeedGateMode')
    expect(source).toMatch(/if \(gateMode === 'shadow'\) \{/)
    expect(source).toMatch(/void gatePromise\.catch\(\(error\) => \{/)
    expect(source).toMatch(/\} else \{\s*const gateApplied = await gatePromise\s*emergentCandidates = gateApplied\.candidates/)
  })

  it('不再有无条件 await applyEmergentFeedGate 的旧写法', () => {
    expect(source).not.toMatch(/const gateApplied = await applyEmergentFeedGate\(\{/)
  })
})
