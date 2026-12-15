jest.mock('dns/promises', () => ({ lookup: jest.fn() }))
jest.mock('axios', () => ({
  __esModule: true,
  default: { request: jest.fn() }
}))
const mockCanAccessPrivateNetwork = jest.fn((..._args: unknown[]) => false)
jest.mock('../../services/security/runtime-network-policy.service', () => ({
  canAccessPrivateNetwork: (...args: unknown[]) => mockCanAccessPrivateNetwork(...args)
}))

import { lookup } from 'dns/promises'
import { validateExternalUrl } from '../safe-http'

const lookupMock = lookup as jest.Mock

/** fake-IP / TUN 代理（Clash 等）会把公网域名解析到 198.18.0.0/15 保留段 */
const FAKE_IP = [{ address: '198.18.1.205', family: 4 }]

describe('safe-http SAFE_HTTP_TRUSTED_HOSTS', () => {
  const original = process.env.SAFE_HTTP_TRUSTED_HOSTS

  afterEach(() => {
    if (original === undefined) {
      delete process.env.SAFE_HTTP_TRUSTED_HOSTS
    } else {
      process.env.SAFE_HTTP_TRUSTED_HOSTS = original
    }
    lookupMock.mockReset()
    mockCanAccessPrivateNetwork.mockReset()
    mockCanAccessPrivateNetwork.mockReturnValue(false)
  })

  it('未配置白名单时，解析到保留地址的域名仍被拒绝（默认策略不变）', async () => {
    delete process.env.SAFE_HTTP_TRUSTED_HOSTS
    lookupMock.mockResolvedValue(FAKE_IP)

    await expect(validateExternalUrl('https://api.search.tinyfish.ai')).rejects.toThrow(/保留地址/)
  })

  it('白名单精确命中时放行 fake-IP 解析结果', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'api.search.tinyfish.ai'
    lookupMock.mockResolvedValue(FAKE_IP)

    await expect(validateExternalUrl('https://api.search.tinyfish.ai?query=x')).resolves.toEqual(
      expect.objectContaining({ address: '198.18.1.205', family: 4 })
    )
  })

  it('白名单不做子域泛化（非精确匹配仍被拒绝）', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'api.search.tinyfish.ai'
    lookupMock.mockResolvedValue(FAKE_IP)

    await expect(validateExternalUrl('https://evil.example.com')).rejects.toThrow(/保留地址/)
  })

  it('白名单大小写与空格容错', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = ' api.search.tinyfish.ai , other.example.com '
    lookupMock.mockResolvedValue(FAKE_IP)

    await expect(validateExternalUrl('https://API.Search.TinyFish.AI')).resolves.toEqual(
      expect.objectContaining({ address: '198.18.1.205' })
    )
  })

  it('白名单不得放行云元数据地址（169.254.169.254）', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'trusted.example.com'
    lookupMock.mockResolvedValue([{ address: '169.254.169.254', family: 4 }])

    await expect(validateExternalUrl('https://trusted.example.com', {
      privateNetworkPolicy: 'public-only'
    })).rejects.toThrow(/元数据|保留地址/)
  })

  it('白名单不得放行本机/局域网地址（127.0.0.1）', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'trusted.example.com'
    lookupMock.mockResolvedValue([{ address: '127.0.0.1', family: 4 }])

    await expect(validateExternalUrl('https://trusted.example.com', {
      privateNetworkPolicy: 'public-only'
    })).rejects.toThrow(/本机或局域网/)
  })

  it('白名单命中公网地址仍正常放行', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'trusted.example.com'
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])

    await expect(validateExternalUrl('https://trusted.example.com')).resolves.toEqual(
      expect.objectContaining({ address: '93.184.216.34', family: 4 })
    )
  })

  it('白名单 + 私网放行策略允许时，同批解析里的 fc00::/7 占位不再误杀，并优先连 198.18/15', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'newapi.wenflow.org'
    // Clash 一类 TUN 代理的实际返回：IPv6 占位在前、fake-IP 在后
    lookupMock.mockResolvedValue([
      { address: 'fc00::1c8', family: 6 },
      { address: '198.18.1.210', family: 4 }
    ])
    mockCanAccessPrivateNetwork.mockReturnValue(true)

    await expect(validateExternalUrl('https://newapi.wenflow.org/v1/embeddings')).resolves.toEqual(
      expect.objectContaining({ address: '198.18.1.210', family: 4 })
    )
  })

  it('私网放行策略拒绝时，白名单仍不得放行 fc00::/7 占位', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'newapi.wenflow.org'
    lookupMock.mockResolvedValue([
      { address: 'fc00::1c8', family: 6 },
      { address: '198.18.1.210', family: 4 }
    ])

    await expect(validateExternalUrl('https://newapi.wenflow.org/v1/embeddings')).rejects.toThrow(/本机或局域网/)
  })

  it('受信域名的私网闸门只看全局策略，不被 provider 自己的 public-only 一票否决', async () => {
    // 回归 2026-12-08：bge/tavily/tinyfish/exa 都硬写 privateNetworkPolicy='public-only'，
    // 叠加 Clash 的 fc00::/7 占位后连 SAFE_HTTP_ALLOW_PRIVATE_NETWORK=true 也放不进去。
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'newapi.wenflow.org'
    lookupMock.mockResolvedValue([
      { address: 'fc00::1c8', family: 6 },
      { address: '198.18.1.210', family: 4 }
    ])
    mockCanAccessPrivateNetwork.mockReturnValue(true)

    await expect(validateExternalUrl('https://newapi.wenflow.org/v1/embeddings', {
      privateNetworkPolicy: 'public-only'
    })).resolves.toEqual(expect.objectContaining({ address: '198.18.1.210', family: 4 }))
  })

  it('放行私网后仍不得放行云元数据地址', async () => {
    process.env.SAFE_HTTP_TRUSTED_HOSTS = 'trusted.example.com'
    lookupMock.mockResolvedValue([
      { address: '198.18.1.210', family: 4 },
      { address: '169.254.169.254', family: 4 }
    ])
    mockCanAccessPrivateNetwork.mockReturnValue(true)

    await expect(validateExternalUrl('https://trusted.example.com')).rejects.toThrow(/元数据|保留地址/)
  })
})
