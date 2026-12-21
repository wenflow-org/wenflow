import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getMock } = vi.hoisted(() => ({ getMock: vi.fn() }))
vi.mock('@/api/admin/client', () => ({ adminAxios: { get: getMock } }))

import { adminAnswerExposureLogsApi, compactAnswerExposureLogQuery } from '../admin/answerExposureLogs'

describe('adminAnswerExposureLogsApi（C7 管理端只读）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getMock.mockResolvedValue({ data: { success: true, data: { items: [], count: 0 } } })
  })

  it('调用 /admin/ops/answer-exposure-logs 并透传 trim 后的过滤参数', async () => {
    const response = await adminAnswerExposureLogsApi.list({ userId: ' u-1 ', pathId: ' p-1 ', sessionId: ' s-1 ', limit: 20 })
    expect(getMock).toHaveBeenCalledTimes(1)
    expect(getMock).toHaveBeenCalledWith('/admin/ops/answer-exposure-logs', {
      params: { userId: 'u-1', pathId: 'p-1', sessionId: 's-1', limit: 20 },
    })
    expect(response).toEqual({ data: { success: true, data: { items: [], count: 0 } } })
  })

  it('未填/空串过滤不发送；limit 默认由页面传入', async () => {
    await adminAnswerExposureLogsApi.list()
    expect(getMock).toHaveBeenLastCalledWith('/admin/ops/answer-exposure-logs', { params: {} })
    await adminAnswerExposureLogsApi.list({ limit: 50 })
    expect(getMock).toHaveBeenLastCalledWith('/admin/ops/answer-exposure-logs', { params: { limit: 50 } })
    expect(compactAnswerExposureLogQuery({ userId: '  ', pathId: '', sessionId: '', limit: Number.NaN })).toEqual({})
  })
})
