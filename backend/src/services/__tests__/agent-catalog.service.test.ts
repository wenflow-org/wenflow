import { existsSync } from 'fs'
import path from 'path'

const readFile = jest.fn()
const writeFile = jest.fn()

jest.mock('fs/promises', () => ({
  __esModule: true,
  default: { readFile, writeFile },
  readFile,
  writeFile
}))

import { logger } from '../../utils/logger'
import { getAgentCatalog } from '../agents/agent-catalog.service'

describe('agent-catalog：BOM 容错与失败留痕', () => {
  beforeEach(() => {
    jest.resetAllMocks()
  })
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('读取带 BOM 的目录文件仍能解析出非默认状态', async () => {
    const record = { status: 'draft', updatedAt: '2026-12-01T00:00:00.000Z' }
    readFile.mockResolvedValue('\uFEFF' + JSON.stringify({ 'fake-agent': record }))

    const catalog = await getAgentCatalog()

    expect(catalog['fake-agent']).toEqual(record)
    // F-02：必须读包根 backend/config/agent-catalog.json（不是 src/config 或 dist/config）
    const expectedPath = path.resolve(__dirname, '..', '..', '..', 'config', 'agent-catalog.json')
    expect(readFile).toHaveBeenCalledWith(expectedPath, 'utf-8')
    expect(existsSync(expectedPath)).toBe(true)
  })

  it('损坏的 JSON 不抛错，回退默认目录但记录错误（不再静默）', async () => {
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger)
    readFile.mockResolvedValue('{ broken')

    await expect(getAgentCatalog()).resolves.toBeDefined()

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[agent-catalog] 目录文件解析失败'),
      expect.anything()
    )
  })

  it('首次启动文件不存在时安静回退（ENOENT 不是故障）', async () => {
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger)
    readFile.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }))

    await expect(getAgentCatalog()).resolves.toBeDefined()

    expect(errorSpy).not.toHaveBeenCalled()
  })
})
