// F-06：admin feedback 详情不存在时返回 404（此前被兜底改写成 500）；未知异常仍 500 且不回显内部信息
import express from 'express'
import type { Server } from 'http'

const mockGetAdminFeedback = jest.fn()

jest.mock('../../services/feedback/feedback-collection.service', () => ({
  __esModule: true,
  FeedbackCollectionError: class FeedbackCollectionError extends Error {},
  feedbackCollectionService: {
    getAdminFeedback: (...args: unknown[]) => mockGetAdminFeedback(...args),
    updateAdminFeedback: jest.fn()
  }
}))

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}))

import { toErrorPayload } from '../../core/app-error'
import feedbackRouter from '../admin/feedback'

async function withServer(run: (base: string) => Promise<void>) {
  const app = express()
  app.use(express.json())
  app.use('/api/admin/feedback', feedbackRouter)
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const payload = toErrorPayload(error, false)
    res.status(payload.status).json(payload.body)
  })
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
  })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('测试服务器地址不可用')
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

describe('F-06：admin feedback 错误码映射', () => {
  beforeEach(() => jest.clearAllMocks())

  it('不存在的 feedbackId → 404 NOT_FOUND（不再 500）', async () => {
    mockGetAdminFeedback.mockResolvedValue(null)
    await withServer(async (base) => {
      const res = await fetch(`${base}/api/admin/feedback/missing-id`)
      expect(res.status).toBe(404)
      const body = await res.json() as { success: boolean; error: { code?: string; message: string } }
      expect(body.success).toBe(false)
      expect(body.error.code).toBe('NOT_FOUND')
      expect(body.error.message).toBe('反馈不存在')
    })
  })

  it('服务层未知异常 → 500 通用文案（不回显原始 error.message）', async () => {
    mockGetAdminFeedback.mockRejectedValue(new Error('E:\\secret\\path.ts:42 prisma boom'))
    await withServer(async (base) => {
      const res = await fetch(`${base}/api/admin/feedback/any-id`)
      expect(res.status).toBe(500)
      const body = await res.json() as { error: { code?: string; message: string } }
      expect(body.error.code).toBe('INTERNAL_ERROR')
      expect(body.error.message).toBe('获取反馈详情失败')
      expect(JSON.stringify(body)).not.toContain('secret')
    })
  })
})
