import type { Request, Response } from 'express'
import {
  PROMPT_READ_ONLY_CODE,
  rejectAgentPromptMutation,
  rejectPromptLabFileMutation,
  rejectPromptMutation,
  rejectPromptOpsRuntimeMutation
} from '../prompt-file-truth.middleware'

interface MockResponse {
  statusCode: number
  body: unknown
  status(code: number): MockResponse
  json(body: unknown): MockResponse
}

function createResponse(): MockResponse {
  const res: MockResponse = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(body: unknown) {
      this.body = body
      return this
    }
  }
  return res
}

function asResponse(res: MockResponse): Response {
  return res as unknown as Response
}

describe('Prompt File-as-Truth mutation guards', () => {
  it('统一返回稳定的只读错误', () => {
    const res = createResponse()
    rejectPromptMutation({} as unknown as Request, asResponse(res), jest.fn())
    expect(res.statusCode).toBe(409)
    expect(res.body).toEqual(expect.objectContaining({
      success: false,
      code: PROMPT_READ_ONLY_CODE
    }))
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('agent-prompts 拒绝 %s', method => {
    const res = createResponse()
    const next = jest.fn()
    rejectAgentPromptMutation({ method } as unknown as Request, asResponse(res), next)
    expect(res.statusCode).toBe(409)
    expect(next).not.toHaveBeenCalled()
  })

  it('agent-prompts 允许 GET', () => {
    const next = jest.fn()
    rejectAgentPromptMutation({ method: 'GET' } as unknown as Request, asResponse(createResponse()), next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each([
    '/skill%3Agoal-conversation/source',
    '/skill%3Agoal-conversation/fields'
  ])('prompt-ops 拒绝直接改写 DB prompt %s', path => {
    const res = createResponse()
    const next = jest.fn()
    rejectPromptOpsRuntimeMutation({ method: 'POST', path } as unknown as Request, asResponse(res), next)
    expect(res.statusCode).toBe(409)
    expect(next).not.toHaveBeenCalled()
  })

  it.each(['/sync', '/skill%3Agoal-conversation/recompile'])('prompt-ops 放行 File-as-Truth 衍生操作 %s', path => {
    const next = jest.fn()
    rejectPromptOpsRuntimeMutation({ method: 'POST', path } as unknown as Request, asResponse(createResponse()), next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each(['/run-eval'])('保留评测操作 %s', path => {
    const next = jest.fn()
    rejectPromptOpsRuntimeMutation({ method: 'POST', path } as unknown as Request, asResponse(createResponse()), next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each([
    '/source/goal-conversation',
    '/manifest/goal-conversation',
    '/source/goal-conversation/create',
    '/publish'
  ])('prompt-lab 拒绝文件或发布写入 %s', path => {
    const res = createResponse()
    const next = jest.fn()
    rejectPromptLabFileMutation({ method: path.includes('/source/') && !path.endsWith('/create') ? 'PUT' : 'POST', path } as unknown as Request, asResponse(res), next)
    expect(res.statusCode).toBe(409)
    expect(next).not.toHaveBeenCalled()
  })

  it.each(['/compile-core'])('prompt-lab 允许 v4 编译预览 %s', path => {
    const next = jest.fn()
    rejectPromptLabFileMutation({ method: 'POST', path } as unknown as Request, asResponse(createResponse()), next)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it.each(['/source/goal-conversation', '/manifest/goal-conversation', '/goal-conversation/fields'])('只读 GET 继续放行 %s', path => {
    const next = jest.fn()
    const middleware = path.endsWith('/fields') ? rejectPromptOpsRuntimeMutation : rejectPromptLabFileMutation
    middleware({ method: 'GET', path } as unknown as Request, asResponse(createResponse()), next)
    expect(next).toHaveBeenCalledTimes(1)
  })
})
