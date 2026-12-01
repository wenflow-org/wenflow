/**
 * 批量命令栏按选中项实际状态置灰（2026-12-01 走查）：
 * 选中一条「从未运行」的虚拟学习者时，「停止自动驾驶 / 终止」此前仍亮着可点，
 * 点了什么都不会发生。锁住：没有在跑的会话时停自动驾驶禁用；没有任何未结束会话时终止禁用。
 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('../live', () => ({
  loadLiveData: vi.fn(),
  errMsg: (e: unknown) => String(e),
}))
vi.mock('../useConfirm', () => ({
  askConfirm: vi.fn(async () => true),
  doneConfirm: vi.fn(),
  failConfirm: vi.fn(),
}))
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('@/api/adminApi', () => ({ adminVirtualLearnersApi: new Proxy({}, { get: () => vi.fn(async () => ({ data: {} })) }) }))

import VirtualLearnerBatchBar from '../VirtualLearnerBatchBar.vue'

function sample(over: Record<string, unknown> = {}) {
  return {
    id: 's1',
    name: '零运行画像',
    goal: '',
    storyCount: 1,
    pathCount: 0,
    sessions: 0,
    runningCount: 0,
    pausedCount: 0,
    stalledCount: 0,
    failedCount: 0,
    abandonedCount: 0,
    runningSessionIds: [],
    currentStage: null,
    createdAt: '2026-12-01T00:00:00Z',
    created: '2026-12-01',
    ...over,
  }
}

const button = (w: ReturnType<typeof mount>, text: string) =>
  w.findAll('button').find((b) => b.text().trim() === text)

describe('VirtualLearnerBatchBar · 按选中项状态置灰', () => {
  it('从未运行：停止自动驾驶 / 终止 都禁用，并说明原因', () => {
    const w = mount(VirtualLearnerBatchBar, {
      props: { selected: ['s1'], samples: [sample()] as never },
    })
    const stop = button(w, '停止自动驾驶')!
    const terminate = button(w, '终止')!
    expect(stop.attributes('disabled')).toBeDefined()
    expect(stop.attributes('title')).toContain('没有正在推进的会话')
    expect(terminate.attributes('disabled')).toBeDefined()
    expect(terminate.attributes('title')).toContain('没有未结束的会话')
    w.unmount()
  })

  it('有在跑的会话：停止自动驾驶与终止都恢复可点', () => {
    const w = mount(VirtualLearnerBatchBar, {
      props: { selected: ['s1'], samples: [sample({ runningCount: 1, sessions: 1 })] as never },
    })
    expect(button(w, '停止自动驾驶')!.attributes('disabled')).toBeUndefined()
    expect(button(w, '终止')!.attributes('disabled')).toBeUndefined()
    w.unmount()
  })

  it('只剩已暂停会话：可终止，但没有在推进的会话时停止自动驾驶仍禁用', () => {
    const w = mount(VirtualLearnerBatchBar, {
      props: { selected: ['s1'], samples: [sample({ pausedCount: 1, sessions: 1 })] as never },
    })
    expect(button(w, '停止自动驾驶')!.attributes('disabled')).toBeDefined()
    expect(button(w, '终止')!.attributes('disabled')).toBeUndefined()
    w.unmount()
  })
})
