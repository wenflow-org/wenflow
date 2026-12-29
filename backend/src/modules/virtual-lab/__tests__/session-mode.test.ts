import {
  assertBlackboxSessionMode,
  getVirtualSessionMode
} from '../session-mode'

describe('virtual session mode', () => {
  it('区分正式 Blackbox 与历史辅助只读会话', () => {
    const blackbox = { experiment: { mode: 'blackbox-api' } }
    const assisted = { simulationConfig: { frictionBudget: 'normal' } }

    expect(getVirtualSessionMode(blackbox)).toBe('blackbox-api')
    expect(getVirtualSessionMode(assisted)).toBe('assisted')
    expect(() => assertBlackboxSessionMode(blackbox)).not.toThrow()
    expect(() => assertBlackboxSessionMode(assisted)).toThrow('当前会话不是 blackbox-api 实验（历史辅助模式会话仅支持只读回看）')
  })
})
