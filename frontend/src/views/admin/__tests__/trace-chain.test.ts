import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import TraceChain from '../TraceChain.vue'
import type { TraceSpan } from '../store'

const h = vi.hoisted(() => ({ getLogs: vi.fn() }))

vi.mock('@/api/adminApi', () => ({
  adminAgentsApi: { getLogs: h.getLogs }
}))

function span(over: Partial<TraceSpan> = {}): TraceSpan {
  return {
    id: 's1',
    traceId: 'tr-x',
    kind: 'call',
    agent: 'path-planning',
    stage: 'path-planning',
    title: '调用',
    startMs: 0,
    durationMs: 1000,
    status: 'ok',
    detail: '',
    ...over,
  }
}

function raw(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    agentId: 'skill:path-planning',
    agentName: 'path-planning',
    traceId: 'tr-x',
    createdAt: '2026-12-02T10:00:00.000Z',
    durationMs: 1000,
    executionLayer: 'skill',
    status: 'success',
    success: true,
    ...over,
  }
}

describe('TraceChain 抽屉内链路瀑布', () => {
  beforeEach(() => {
    h.getLogs.mockReset()
    h.getLogs.mockResolvedValue({ data: { data: { logs: [] } } })
  })

  it('按 traceId 聚合全部 span，并标出当前 span 与失败行', async () => {
    h.getLogs.mockResolvedValue({
      data: {
        data: {
          logs: [
            raw('a'),
            raw('b', {
              agentId: 'skill:teaching-turn',
              agentName: 'teaching-turn',
              createdAt: '2026-12-02T10:00:01.000Z',
              durationMs: 2400,
              status: 'error',
              success: false,
              errorCode: 'provider_timeout',
              error: 'upstream timeout',
            }),
          ],
        },
      },
    })

    const w = mount(TraceChain, {
      props: {
        traceId: 'tr-x',
        currentSpanId: 'a',
        currentLog: span(),
      },
    })
    await flushPromises()

    expect(h.getLogs).toHaveBeenCalledWith({ traceId: 'tr-x', timeRange: 'all', limit: 200, page: 1 })
    expect(w.findAll('.trace-chain__row')).toHaveLength(2)
    const head = w.find('.trace-chain__head').text()
    expect(head).toContain('2 个 span')
    expect(head).toContain('1 失败')
    expect(w.find('.trace-chain__row--current').exists()).toBe(true)
    expect(w.find('.trace-chain__row--current').text()).toContain('当前')
    expect(w.find('.trace-chain__err').text()).toContain('upstream timeout')
    expect(w.emitted('loaded')?.at(-1)).toEqual([2])
    w.unmount()
  })

  it('合成 traceId（log:<id>）不请求服务端，只展示当前行', async () => {
    const w = mount(TraceChain, {
      props: {
        traceId: 'log:abc',
        currentSpanId: 'abc',
        currentLog: span({ id: 'abc', traceId: 'log:abc' }),
      },
    })
    await flushPromises()

    expect(h.getLogs).not.toHaveBeenCalled()
    expect(w.findAll('.trace-chain__row')).toHaveLength(1)
    expect(w.emitted('loaded')?.at(-1)).toEqual([1])
    w.unmount()
  })
})