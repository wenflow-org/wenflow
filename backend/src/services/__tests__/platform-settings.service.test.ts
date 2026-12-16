const mockSystemPrisma: {
  platform_settings: {
    findUnique: jest.Mock
    upsert: jest.Mock
  }
} = {
  platform_settings: {
    findUnique: jest.fn(),
    upsert: jest.fn()
  }
}
const readFile = jest.fn()
const { existsSync } = jest.requireActual('fs') as typeof import('fs')
const path = jest.requireActual('path') as typeof import('path')

jest.mock('../../config/system-database', () => ({ __esModule: true, default: mockSystemPrisma }))
jest.mock('fs/promises', () => ({
  __esModule: true,
  default: { readFile },
  readFile
}))

import {
  getPlatformSettings,
  PlatformSettingsUnavailableError,
  updatePlatformSettings
} from '../platform/platform-settings.service'

/** registerIpQuota* 默认值（未配置时开关关、额度 5）+ 应用时区（日界口径，默认 Asia/Shanghai） */
const QUOTA_DEFAULTS = { registerIpQuotaEnabled: false, registerIpDailyQuota: 5, timezone: expect.stringContaining('') }

describe('platform settings service', () => {
  beforeEach(() => {
    // 用 reset（而非 clear）清掉实现，避免上一个用例的 readFile mockResolvedValue 泄漏到下一个
    jest.resetAllMocks()
    // 默认旧 JSON 设置文件不存在（ENOENT）
    readFile.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOENT' }))
  })

  it('优先从 System DB 读取注册开关', async () => {
    mockSystemPrisma.platform_settings.findUnique.mockResolvedValue({ value: 'false' })

    await expect(getPlatformSettings()).resolves.toEqual({ registrationEnabled: false, ...QUOTA_DEFAULTS })
    expect(readFile).not.toHaveBeenCalled()
  })

  it('首次读取时迁移旧 JSON 设置', async () => {
    mockSystemPrisma.platform_settings.findUnique.mockResolvedValue(null)
    readFile.mockResolvedValue(JSON.stringify({ registrationEnabled: true }))
    mockSystemPrisma.platform_settings.upsert.mockResolvedValue({})

    await expect(getPlatformSettings()).resolves.toEqual({ registrationEnabled: true, ...QUOTA_DEFAULTS })
    expect(mockSystemPrisma.platform_settings.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { key: 'registrationEnabled' },
      create: expect.objectContaining({ value: 'true' })
    }))
  })

  it('旧 JSON 回退路径指向包根 config/platform-settings.json（ts-node 与 dist 同构）', async () => {
    mockSystemPrisma.platform_settings.findUnique.mockResolvedValue(null)
    readFile.mockResolvedValue(JSON.stringify({ registrationEnabled: true }))
    mockSystemPrisma.platform_settings.upsert.mockResolvedValue({})

    await getPlatformSettings()

    const expected = path.resolve(__dirname, '../../../config/platform-settings.json')
    expect(readFile).toHaveBeenCalledWith(expected, 'utf-8')
    expect(existsSync(expected)).toBe(true)
  })

  it('设置存储不可用时失败关闭，不默认开放注册', async () => {
    mockSystemPrisma.platform_settings.findUnique.mockRejectedValue(new Error('database unavailable'))

    await expect(getPlatformSettings()).rejects.toBeInstanceOf(PlatformSettingsUnavailableError)
  })

  it('更新注册开关写入 System DB', async () => {
    mockSystemPrisma.platform_settings.upsert.mockResolvedValue({})
    mockSystemPrisma.platform_settings.findUnique.mockResolvedValue({ value: 'false' })

    await expect(updatePlatformSettings({ registrationEnabled: false })).resolves.toEqual({ registrationEnabled: false, ...QUOTA_DEFAULTS })
    expect(mockSystemPrisma.platform_settings.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: { value: 'false' }
    }))
  })
})
