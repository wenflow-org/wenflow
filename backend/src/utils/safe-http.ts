import axios, { AxiosRequestConfig, Method, ResponseType } from 'axios'
import { lookup } from 'dns/promises'
import http from 'http'
import https from 'https'
import { isIP } from 'net'
import { canAccessPrivateNetwork } from '../services/security/runtime-network-policy.service'

const DEFAULT_TIMEOUT_MS = 15_000
/**
 * 单请求超时硬上限。必须与网关执行器的单 attempt 上限保持一致：
 * `gateway/api-gateway/retry-budget.ts` 的 `RETRY_BUDGET_HARD_LIMITS.maxRequestTimeoutMs`（600s）。
 * 此处若小于该值，会把执行器/路由层显式放行的慢上游调用（skill/path-planning 覆盖到 600s）
 * 在传输层静默截断，且遥测 `effectiveTimeoutMs` 仍按未截断值记录（2026-09-24 对账修复）。
 * 不直接 import 的原因：utils 层不反向依赖 gateway 层；防漂移由 parity 测试锁定
 * （`utils/__tests__/safe-http.test.ts` 超时钳制对齐用例）。
 */
export const SAFE_HTTP_MAX_TIMEOUT_MS = 600_000
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const DEFAULT_MAX_REDIRECTS = 3
const SENSITIVE_REDIRECT_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization', 'x-api-key'])
const DNS_CACHE_TTL_MS = 20_000
const DNS_CACHE_MAX_ENTRIES = 256

type DnsLookupAddress = { address: string; family: number }
const dnsLookupCache = new Map<string, { addresses: DnsLookupAddress[]; expiresAt: number }>()

function isDnsCacheEnabled(): boolean {
  if (process.env.SAFE_HTTP_DNS_CACHE === '0') return false
  if (process.env.NODE_ENV === 'test' && process.env.SAFE_HTTP_DNS_CACHE !== '1') return false
  return true
}

export function clearSafeHttpDnsCache(): void {
  dnsLookupCache.clear()
}

async function resolveHostnameAddresses(
  hostname: string,
  signal?: AbortSignal
): Promise<DnsLookupAddress[]> {
  if (isDnsCacheEnabled()) {
    const key = hostname.toLowerCase()
    const cached = dnsLookupCache.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      return cached.addresses
    }
    if (cached) {
      dnsLookupCache.delete(key)
    }
    const addresses = await waitForAbortable(
      lookup(hostname, { all: true, verbatim: true }),
      signal
    )
    if (addresses.length > 0) {
      if (dnsLookupCache.size >= DNS_CACHE_MAX_ENTRIES) {
        const oldestKey = dnsLookupCache.keys().next().value
        if (oldestKey !== undefined) dnsLookupCache.delete(oldestKey)
      }
      dnsLookupCache.set(key, {
        addresses,
        expiresAt: Date.now() + DNS_CACHE_TTL_MS,
      })
    }
    return addresses
  }

  return waitForAbortable(
    lookup(hostname, { all: true, verbatim: true }),
    signal
  )
}

/**
 * 显式信任的域名白名单（SAFE_HTTP_TRUSTED_HOSTS，逗号分隔；精确匹配，不支持通配）。
 *
 * 命中时跳过“基于 DNS 解析地址”的 SSRF 拒绝。用途：fake-IP / TUN 代理的开发环境会把
 * 公网域名解析到 198.18.0.0/15 等保留段（Clash 等），按默认策略必然被拒，无法联外网。
 * 默认空 = 现有 SSRF 策略完全不变；生产环境如无特殊需要不要配置。
 */
function isTrustedHostname(hostname: string): boolean {
  const serialized = String(process.env.SAFE_HTTP_TRUSTED_HOSTS || '').trim()
  if (!serialized) return false
  return serialized
    .split(',')
    .map(item => item.trim().toLowerCase().replace(/^\[|\]$/g, ''))
    .some(item => item === hostname)
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UnsafeUrlError'
  }
}

export class SafeHttpTimeoutError extends Error {
  code = 'ETIMEDOUT'

  constructor() {
    super('HTTP 请求超时')
    this.name = 'SafeHttpTimeoutError'
  }
}

export class SafeHttpAbortError extends Error {
  code = 'ERR_CANCELED'

  constructor() {
    super('HTTP 请求已取消')
    this.name = 'SafeHttpAbortError'
  }
}

export class SafeHttpBodyLimitError extends Error {
  code = 'BODY_LIMIT_EXCEEDED'

  constructor(maxResponseBytes: number) {
    super(`流式响应超过最大字节限制 ${maxResponseBytes}`)
    this.name = 'SafeHttpBodyLimitError'
  }
}

export type SafeHttpRequestOptions = {
  method?: Method
  headers?: Record<string, string>
  body?: unknown
  timeoutMs?: number
  maxResponseBytes?: number
  maxRedirects?: number
  responseType?: ResponseType
  privateNetworkPolicy?: 'runtime' | 'public-only'
  signal?: AbortSignal
}

export type SafeHttpResponse<T> = {
  status: number
  statusText: string
  headers: Record<string, string>
  data: T
  url: string
}

export type SafeHttpStreamRequestOptions = {
  method?: Method
  headers?: Record<string, string>
  body?: unknown
  /** 响应头（首字节）超时预算；达到该预算仍未返回响应头即判定超时 */
  timeoutMs?: number
  /** 空闲超时：两次响应体数据块的最大间隔，收到数据即重置 */
  idleTimeoutMs?: number
  /** 流总时长上限：响应头到达后开始计时，涵盖整个响应体。缺省=不设上限（旧行为）。
   *  防御「细水长流」坏流——每几百毫秒一滴数据让 idle 永不触发、timeoutMs 又只管首字节，
   *  单个槽位可被钉住 10 分钟以上（2026-10-03 网关实测 3 t/s 拖 12m18s）。 */
  totalTimeoutMs?: number
  /** 累计响应体字节上限，超过则中断并抛 SafeHttpBodyLimitError */
  maxResponseBytes?: number
  privateNetworkPolicy?: 'runtime' | 'public-only'
  signal?: AbortSignal
  /** 响应头就绪时回调（在响应体数据之前同步触发） */
  onHeaders?: (status: number, headers: Record<string, string>) => void
  /** 每个响应体数据块回调 */
  onChunk?: (chunk: Buffer) => void
}

export type SafeHttpStreamResult = {
  status: number
  statusText: string
  headers: Record<string, string>
  url: string
  totalBytes: number
}

function buildPinnedLookup(validated: { address: string; family: 4 | 6 }) {
  return (
    _hostname: string,
    lookupOptions: { all?: boolean } | undefined,
    callback: (...args: any[]) => void
  ) => {
    if (lookupOptions?.all) {
      callback(null, [{ address: validated.address, family: validated.family }])
      return
    }
    callback(null, validated.address, validated.family)
  }
}

/**
 * 按「已校验地址」复用的 keep-alive 连接池。
 *
 * 键为 family+address 而非域名:Agent 的 lookup 始终钉住该地址,每次调用仍先过
 * validateExternalUrl 重校验,DNS pinning / 防重绑定语义与逐次新建 Agent 完全一致;
 * 收益是同源重复调用(重试、fallback、重定向跳、高频对话)复用 TCP+TLS 连接,
 * 省去每次 1-2 个握手 RTT(TTFT 直接受益)。
 */
const pinnedAgentPool = new Map<string, { httpAgent: http.Agent; httpsAgent: https.Agent }>()
const PINNED_AGENT_POOL_MAX = 128

function getPinnedAgentPair(address: string, family: 4 | 6): { httpAgent: http.Agent; httpsAgent: https.Agent } {
  const key = `${family}:${address}`
  let pair = pinnedAgentPool.get(key)
  if (!pair) {
    // 防御上限(仅多上游网关场景可能触达):整体重建,keep-alive 短暂降级但语义不变
    if (pinnedAgentPool.size >= PINNED_AGENT_POOL_MAX) {
      for (const stale of pinnedAgentPool.values()) {
        stale.httpAgent.destroy()
        stale.httpsAgent.destroy()
      }
      pinnedAgentPool.clear()
    }
    const lookup = buildPinnedLookup({ address, family })
    pair = {
      httpAgent: new http.Agent({ lookup, keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 64, maxFreeSockets: 8 }),
      httpsAgent: new https.Agent({ lookup, keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 64, maxFreeSockets: 8 })
    }
    pinnedAgentPool.set(key, pair)
  }
  return pair
}

function parseIpv4(address: string): number[] | null {
  if (isIP(address) !== 4) return null
  const parts = address.split('.').map(Number)
  return parts.length === 4 && parts.every(part => Number.isInteger(part) && part >= 0 && part <= 255)
    ? parts
    : null
}

function isLocalOrPrivateIpv4(address: string): boolean {
  const parts = parseIpv4(address)
  if (!parts) return false
  const [a, b] = parts

  return a === 10
    || a === 127
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
}

/** fake-IP / TUN 代理（Clash 等）的标准占位段 198.18.0.0/15；仅这段允许受信域名放行。 */
function isFakeIpPlaceholderAddress(address: string): boolean {
  const parts = parseIpv4(address)
  if (!parts) return false
  return parts[0] === 198 && (parts[1] === 18 || parts[1] === 19)
}

function isAlwaysBlockedIpv4(address: string): boolean {
  const parts = parseIpv4(address)
  if (!parts) return false
  const [a, b, c] = parts

  return a === 0
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 192 && b === 88 && c === 99)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224
}

function parseIpv6Words(address: string): number[] | null {
  let normalized = address.toLowerCase().split('%')[0]
  if (isIP(normalized) !== 6) return null

  const lastColon = normalized.lastIndexOf(':')
  const dottedTail = normalized.slice(lastColon + 1)
  if (dottedTail.includes('.')) {
    const ipv4 = parseIpv4(dottedTail)
    if (!ipv4) return null
    const [a, b, c, d] = ipv4
    normalized = `${normalized.slice(0, lastColon)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }

  const halves = normalized.split('::')
  if (halves.length > 2) return null
  const parseHalf = (value: string): number[] | null => {
    if (!value) return []
    const groups = value.split(':')
    if (groups.some(group => !/^[0-9a-f]{1,4}$/.test(group))) return null
    return groups.map(group => Number.parseInt(group, 16))
  }
  const left = parseHalf(halves[0])
  const right = parseHalf(halves[1] || '')
  if (!left || !right) return null

  if (halves.length === 1) return left.length === 8 ? left : null
  const omitted = 8 - left.length - right.length
  if (omitted < 1) return null
  return [...left, ...Array(omitted).fill(0), ...right]
}

function ipv6WordsToBytes(words: number[]): number[] {
  return words.flatMap(word => [word >> 8, word & 0xff])
}

type Nat64Prefix = { bytes: number[]; prefixLength: 32 | 40 | 48 | 56 | 64 | 96 }

function getConfiguredNat64Prefixes(): Nat64Prefix[] {
  const serialized = String(process.env.SAFE_HTTP_NAT64_PREFIXES || '').trim()
  if (!serialized) return []

  return serialized.split(',').map(rawEntry => {
    const entry = rawEntry.trim().toLowerCase()
    const [rawAddress, rawLength, ...extra] = entry.split('/')
    const prefixLength = Number(rawLength)
    const words = parseIpv6Words(rawAddress)
    const bytes = words ? ipv6WordsToBytes(words) : []
    const prefixBytes = prefixLength / 8
    if (extra.length > 0
      || !words
      || ![32, 40, 48, 56, 64, 96].includes(prefixLength)
      || bytes.slice(prefixBytes).some(byte => byte !== 0)) {
      throw new UnsafeUrlError(`SAFE_HTTP_NAT64_PREFIXES 配置无效: ${rawEntry.trim()}`)
    }
    return {
      bytes,
      prefixLength: prefixLength as Nat64Prefix['prefixLength']
    }
  }).sort((left, right) => right.prefixLength - left.prefixLength)
}

export function validateSafeHttpConfig(): void {
  getConfiguredNat64Prefixes()
}

function extractConfiguredNat64Ipv4(words: number[]): string | null {
  const addressBytes = ipv6WordsToBytes(words)
  for (const prefix of getConfiguredNat64Prefixes()) {
    const prefixBytes = prefix.prefixLength / 8
    if (!prefix.bytes.slice(0, prefixBytes).every((byte, index) => addressBytes[index] === byte)) {
      continue
    }

    let ipv4: number[]
    if (prefix.prefixLength === 96) {
      ipv4 = addressBytes.slice(12, 16)
    } else {
      if (addressBytes[8] !== 0) continue
      const beforeReservedOctet = (64 - prefix.prefixLength) / 8
      ipv4 = [
        ...addressBytes.slice(prefixBytes, prefixBytes + beforeReservedOctet),
        ...addressBytes.slice(9, 9 + (4 - beforeReservedOctet))
      ]
    }
    return ipv4.join('.')
  }
  return null
}

function extractEmbeddedIpv4(address: string): string | null {
  const words = parseIpv6Words(address)
  if (!words) return null

  const ipv4Compatible = words.slice(0, 6).every(word => word === 0)
    && (words[6] !== 0 || words[7] > 1)
  const ipv4Mapped = words.slice(0, 5).every(word => word === 0) && words[5] === 0xffff
  const ipv4Translatable = words.slice(0, 4).every(word => word === 0)
    && words[4] === 0xffff
    && words[5] === 0
  const nat64WellKnown = words[0] === 0x64
    && words[1] === 0xff9b
    && words.slice(2, 6).every(word => word === 0)
  const isatap = (words[4] === 0 || words[4] === 0x200) && words[5] === 0x5efe
  if (!ipv4Compatible && !ipv4Mapped && !ipv4Translatable && !nat64WellKnown && !isatap) {
    return extractConfiguredNat64Ipv4(words)
  }

  return [
    words[6] >> 8,
    words[6] & 0xff,
    words[7] >> 8,
    words[7] & 0xff
  ].join('.')
}

function isLocalOrPrivateIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0]
  const embeddedIpv4 = extractEmbeddedIpv4(normalized)
  if (embeddedIpv4 && isLocalOrPrivateIpv4(embeddedIpv4)) return true

  return normalized === '::1'
    || normalized.startsWith('fc')
    || normalized.startsWith('fd')
}

function isAlwaysBlockedIpv6(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0]
  const embeddedIpv4 = extractEmbeddedIpv4(normalized)
  if (embeddedIpv4 && isAlwaysBlockedIpv4(embeddedIpv4)) return true
  const words = parseIpv6Words(normalized)
  if (!words) return true

  return normalized === '::'
    || /^fe[89ab]/.test(normalized)
    || /^fe[c-f]/.test(normalized)
    || (words[0] === 0x64 && words[1] === 0xff9b && words[2] === 1)
    || (words[0] === 0x100 && words.slice(1, 4).every(word => word === 0))
    || (words[0] === 0x2001 && words[1] === 0)
    || normalized.startsWith('2001:db8:')
    || words[0] === 0x2002
    || normalized.startsWith('ff')
}

export function isLocalOrPrivateAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) return isLocalOrPrivateIpv4(address)
  if (version === 6) return isLocalOrPrivateIpv6(address)
  return false
}

export function isAlwaysBlockedAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) return isAlwaysBlockedIpv4(address)
  if (version === 6) return isAlwaysBlockedIpv6(address)
  return true
}

export function isPrivateNetworkAddress(address: string): boolean {
  return isLocalOrPrivateAddress(address) || isAlwaysBlockedAddress(address)
}

function canAccessPrivateAddress(
  hostname: string,
  address: string,
  privateNetworkPolicy: SafeHttpRequestOptions['privateNetworkPolicy'] = 'runtime'
): boolean {
  if (privateNetworkPolicy === 'public-only') return false
  return canAccessPrivateNetwork(hostname, address)
}

function privateAddressDeniedMessage(
  privateNetworkPolicy: SafeHttpRequestOptions['privateNetworkPolicy'],
  resolvedFromDomain = false
): string {
  if (privateNetworkPolicy === 'public-only') {
    return resolvedFromDomain
      ? '域名解析到了当前调用不允许访问的本机或局域网地址'
      : '当前调用不允许访问本机或局域网地址'
  }
  return resolvedFromDomain
    ? '域名解析到了未授权的本机或局域网地址'
    : '生产环境不允许访问未授权的本机或局域网地址'
}

function normalizeHeaders(headers: unknown): Record<string, string> {
  if (!headers || typeof headers !== 'object') return {}
  return Object.fromEntries(
    Object.entries(headers as Record<string, unknown>)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [key.toLowerCase(), Array.isArray(value) ? value.join(', ') : String(value)])
  )
}

function waitForAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(new SafeHttpAbortError())

  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new SafeHttpAbortError())
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', abort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', abort)
        reject(error)
      }
    )
  })
}

export async function validateExternalUrl(
  rawUrl: string,
  options: Pick<SafeHttpRequestOptions, 'privateNetworkPolicy' | 'signal'> = {}
): Promise<{ url: URL; address: string; family: 4 | 6 }> {
  if (options.signal?.aborted) throw new SafeHttpAbortError()
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new UnsafeUrlError('URL 格式无效')
  }

  // 协议白名单：生产强制 HTTPS；非生产允许 HTTP（明文仅限公网目标——
  // 私网/本机/链路本地由下方 IP 校验拦截，SSRF 防护不降级）。
  // 背景：newapi 等第三方网关普遍以明文 HTTP 部署，用户自带 key 场景必须可接入。
  const allowedProtocols = process.env.NODE_ENV === 'production'
    ? new Set(['https:'])
    : new Set(['http:', 'https:'])
  if (!allowedProtocols.has(url.protocol)) {
    throw new UnsafeUrlError(
      process.env.NODE_ENV === 'production'
        ? '当前调用仅允许 HTTPS URL'
        : '仅允许 HTTP 或 HTTPS URL'
    )
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('URL 不允许包含用户名或密码')
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    const address = '127.0.0.1'
    if (!canAccessPrivateAddress(hostname, address, options.privateNetworkPolicy)) {
      throw new UnsafeUrlError(privateAddressDeniedMessage(options.privateNetworkPolicy))
    }
    return { url, address, family: 4 }
  }

  const literalVersion = isIP(hostname)
  if (literalVersion) {
    if (isAlwaysBlockedAddress(hostname)) {
      throw new UnsafeUrlError('不允许访问 Link-local、元数据或保留地址')
    }
    if (isLocalOrPrivateAddress(hostname) && !canAccessPrivateAddress(hostname, hostname, options.privateNetworkPolicy)) {
      throw new UnsafeUrlError(privateAddressDeniedMessage(options.privateNetworkPolicy))
    }
    return { url, address: hostname, family: literalVersion as 4 | 6 }
  }

  const addresses = await resolveHostnameAddresses(hostname, options.signal)
  if (!addresses.length) {
    throw new UnsafeUrlError('域名未解析到可用地址')
  }
  // 显式信任的域名只跳过「fake-IP 代理导致保留段误判」，不能成为元数据/内网后门。
  // 旧实现把这段放在 isAlwaysBlockedAddress / 私网校验之前，白名单域名解析到
  // 169.254.169.254、127.0.0.1 或 198.18/15 外的保留段都会直接放行（public-only 也不拦）。
  if (isTrustedHostname(hostname)) {
    // 受信域名仍要过「本机/局域网」闸门，但闸门口径取**全局**私网放行策略：
    // SAFE_HTTP_TRUSTED_HOSTS 是运维显式写下的域名白名单，而 `public-only` 只是
    // 各家 provider 自己保守的默认值（bge/tavily/tinyfish/exa 都硬写它）。
    // 两者叠加时旧实现让 provider 的默认值一票否决，于是
    // SAFE_HTTP_ALLOW_PRIVATE_NETWORK=true（开发默认）也放不进 fake-IP/TUN 环境。
    // 2026-12-08 实测：Clash 把 newapi.wenflow.org 解析成 fc00::1c8 + 198.18.1.210，
    // fc00::/7 属私网 → 被 public-only 拒 → embedding:check 报 EMBEDDING_UPSTREAM_UNAVAILABLE，
    // 只能靠 hosts 钉 IP 绕过。这里改为受信域名只认全局策略。
    if (addresses.some(item => isLocalOrPrivateAddress(item.address)
      && !canAccessPrivateNetwork(hostname, item.address))) {
      throw new UnsafeUrlError(
        '受信域名解析到了未授权的本机或局域网地址；请开启 SAFE_HTTP_ALLOW_PRIVATE_NETWORK 或在平台的「连接与安全」里登记该主机'
      )
    }
    if (addresses.some(item => isAlwaysBlockedAddress(item.address) && !isFakeIpPlaceholderAddress(item.address))) {
      throw new UnsafeUrlError(
        '受信域名解析到了 Link-local、元数据或保留地址，拒绝放行；SAFE_HTTP_TRUSTED_HOSTS 仅用于 fake-IP/TUN 代理'
      )
    }
    // fake-IP 场景优先连 198.18/15 的占位地址：该段一定被 TUN 接管；
    // 同一批解析里的 fc00::/7 占位按数组顺序直连未必可达。
    const chosen = addresses.find(item => isFakeIpPlaceholderAddress(item.address)) ?? addresses[0]
    return {
      url,
      address: chosen.address,
      family: chosen.family as 4 | 6
    }
  }
  if (addresses.some(item => isAlwaysBlockedAddress(item.address))) {
    // 带出可行动提示：fake-IP/TUN 代理（Clash 等）会把公网域名解析到 198.18.0.0/15，
    // 管理员不知道该改什么，只会看到「解析到了保留地址」。
    throw new UnsafeUrlError(
      '域名解析到了 Link-local、元数据或保留地址；若本机使用 fake-IP/TUN 代理，请在受控环境把该域名加入 SAFE_HTTP_TRUSTED_HOSTS 后重试'
    )
  }
  if (addresses.some(item => isLocalOrPrivateAddress(item.address)
    && !canAccessPrivateAddress(hostname, item.address, options.privateNetworkPolicy))) {
    throw new UnsafeUrlError(privateAddressDeniedMessage(options.privateNetworkPolicy, true))
  }

  return {
    url,
    address: addresses[0].address,
    family: addresses[0].family as 4 | 6
  }
}

export async function safeHttpRequest<T = unknown>(
  rawUrl: string,
  options: SafeHttpRequestOptions = {}
): Promise<SafeHttpResponse<T>> {
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS
  const timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0
    ? Math.min(Math.floor(Number(options.timeoutMs)), SAFE_HTTP_MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  const abortController = new AbortController()
  let timedOut = false
  let abortedByCaller = Boolean(options.signal?.aborted)
  const abortFromCaller = () => {
    abortedByCaller = true
    abortController.abort()
  }
  options.signal?.addEventListener('abort', abortFromCaller, { once: true })
  if (abortedByCaller) abortController.abort()
  const timeout = setTimeout(() => {
    timedOut = true
    abortController.abort()
  }, timeoutMs)
  timeout.unref?.()
  let currentUrl = rawUrl

  try {
    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
      const validated = await validateExternalUrl(currentUrl, {
        privateNetworkPolicy: options.privateNetworkPolicy,
        signal: abortController.signal
      })
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) throw new SafeHttpTimeoutError()
      const config: AxiosRequestConfig = {
        method: options.method || 'GET',
        url: validated.url.toString(),
        headers: options.headers,
        data: options.body,
        timeout: remainingMs,
        signal: abortController.signal,
        responseType: options.responseType || 'json',
        maxContentLength: options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
        maxBodyLength: options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
        maxRedirects: 0,
        validateStatus: () => true,
        proxy: false,
        ...getPinnedAgentPair(validated.address, validated.family)
      }

      const response = await waitForAbortable(
        axios.request<T>(config),
        abortController.signal
      )
      if (Date.now() >= deadline) throw new SafeHttpTimeoutError()
      const headers = normalizeHeaders(response.headers)

      if (response.status >= 300 && response.status < 400 && headers.location) {
        if (redirectCount >= maxRedirects) {
          throw new UnsafeUrlError('重定向次数过多')
        }
        const redirectUrl = new URL(headers.location, validated.url)
        const requestHasSensitiveHeaders = Object.keys(options.headers || {})
          .some(header => SENSITIVE_REDIRECT_HEADERS.has(header.toLowerCase()))
        if (requestHasSensitiveHeaders && redirectUrl.origin !== validated.url.origin) {
          throw new UnsafeUrlError('携带敏感凭证的请求不允许跨源重定向')
        }
        currentUrl = redirectUrl.toString()
        continue
      }

      return {
        status: response.status,
        statusText: response.statusText,
        headers,
        data: response.data,
        url: validated.url.toString()
      }
    }

    throw new UnsafeUrlError('重定向次数过多')
  } catch (error) {
    if (timedOut || Date.now() >= deadline) throw new SafeHttpTimeoutError()
    if (abortedByCaller) throw new SafeHttpAbortError()
    throw error
  } finally {
    clearTimeout(timeout)
    options.signal?.removeEventListener('abort', abortFromCaller)
  }
}

/**
 * 流式 HTTP 请求（SSE / chunked 透传）。
 *
 * 与 safeHttpRequest 保持同等安全基线：validateExternalUrl 校验、
 * DNS pinning（防重绑定）、私网策略、调用方 AbortSignal 传播、禁止跨源重定向。
 *
 * 超时模型区别于缓冲式请求的单死线：
 * - timeoutMs 覆盖「请求发出 → 响应头就绪」（TTFT 预算）
 * - idleTimeoutMs 覆盖「响应体数据块之间的最大间隔」，收到数据即重置
 * - 累计字节超过 maxResponseBytes 时中断并抛 SafeHttpBodyLimitError
 *
 * 响应头先于响应体到达：onHeaders 在首个数据块前同步触发，调用方可在
 * 收到错误状态码时决定是否继续消费响应体。
 */
export async function safeHttpStreamRequest(
  rawUrl: string,
  options: SafeHttpStreamRequestOptions = {}
): Promise<SafeHttpStreamResult> {
  const timeoutMs = Number.isFinite(options.timeoutMs) && Number(options.timeoutMs) > 0
    ? Math.min(Math.floor(Number(options.timeoutMs)), SAFE_HTTP_MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS
  const idleTimeoutMs = Number.isFinite(options.idleTimeoutMs) && Number(options.idleTimeoutMs) > 0
    ? Math.min(Math.floor(Number(options.idleTimeoutMs)), SAFE_HTTP_MAX_TIMEOUT_MS)
    : 60_000
  const totalTimeoutMs = Number.isFinite(options.totalTimeoutMs) && Number(options.totalTimeoutMs) > 0
    ? Math.min(Math.floor(Number(options.totalTimeoutMs)), SAFE_HTTP_MAX_TIMEOUT_MS)
    : null
  const maxResponseBytes = Number.isFinite(options.maxResponseBytes) && Number(options.maxResponseBytes) > 0
    ? Math.floor(Number(options.maxResponseBytes))
    : 20 * 1024 * 1024

  const abortController = new AbortController()
  let timedOut = false
  let abortedByCaller = Boolean(options.signal?.aborted)
  let bodyLimitExceeded = false
  let totalTimer: NodeJS.Timeout | null = null
  const abortFromCaller = () => {
    abortedByCaller = true
    abortController.abort()
  }
  options.signal?.addEventListener('abort', abortFromCaller, { once: true })
  if (abortedByCaller) abortController.abort()

  const ttftTimer = setTimeout(() => {
    timedOut = true
    abortController.abort()
  }, timeoutMs)
  ttftTimer.unref?.()

  try {
    const validated = await validateExternalUrl(rawUrl, {
      privateNetworkPolicy: options.privateNetworkPolicy,
      signal: abortController.signal
    })
    const config: AxiosRequestConfig = {
      method: options.method || 'POST',
      url: validated.url.toString(),
      headers: options.headers,
      data: options.body,
      signal: abortController.signal,
      responseType: 'stream',
      maxRedirects: 0,
      validateStatus: () => true,
      proxy: false,
      ...getPinnedAgentPair(validated.address, validated.family)
    }

    const response = await waitForAbortable(
      axios.request(config),
      abortController.signal
    )
    clearTimeout(ttftTimer)
    const headers = normalizeHeaders(response.headers)
    options.onHeaders?.(response.status, headers)

    // 流总时长看门狗：响应头到达后才开始计全程。trickle 坏流（持续有数据、速率极低）
    // 骗得过 idle（无间隙）与 ttft（只管首字节），唯有总时长能拦住
    if (totalTimeoutMs != null) {
      totalTimer = setTimeout(() => {
        timedOut = true
        abortController.abort()
      }, totalTimeoutMs)
      totalTimer.unref?.()
    }

    const stream: NodeJS.ReadableStream = response.data
    return await new Promise<SafeHttpStreamResult>((resolve, reject) => {
      let idleTimer: NodeJS.Timeout | null = null
      let totalBytes = 0
      let settled = false

      const cleanup = () => {
        if (idleTimer) clearTimeout(idleTimer)
        if (totalTimer) clearTimeout(totalTimer)
        abortController.signal.removeEventListener('abort', onAbort)
      }
      const settle = (action: () => void) => {
        if (settled) return
        settled = true
        action()
      }
      const fail = (error: Error) => settle(() => {
        cleanup()
        if (timedOut) reject(new SafeHttpTimeoutError())
        else if (abortedByCaller) reject(new SafeHttpAbortError())
        else if (bodyLimitExceeded) reject(new SafeHttpBodyLimitError(maxResponseBytes))
        else reject(error)
      })
      const resetIdle = () => {
        if (idleTimer) clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          timedOut = true
          abortController.abort()
        }, idleTimeoutMs)
        idleTimer.unref?.()
      }
      const onAbort = () => fail(new SafeHttpAbortError())

      abortController.signal.addEventListener('abort', onAbort)
      resetIdle()
      stream.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length
        if (totalBytes > maxResponseBytes) {
          bodyLimitExceeded = true
          abortController.abort()
          return
        }
        options.onChunk?.(chunk)
        resetIdle()
      })
      stream.on('end', () => {
        settle(() => {
          cleanup()
          resolve({
            status: response.status,
            statusText: response.statusText,
            headers,
            url: validated.url.toString(),
            totalBytes
          })
        })
      })
      stream.on('error', (error) => fail(error))
    })
  } catch (error) {
    if (timedOut) throw new SafeHttpTimeoutError()
    if (abortedByCaller) throw new SafeHttpAbortError()
    if (bodyLimitExceeded) throw new SafeHttpBodyLimitError(maxResponseBytes)
    throw error
  } finally {
    clearTimeout(ttftTimer)
    if (totalTimer) clearTimeout(totalTimer)
    options.signal?.removeEventListener('abort', abortFromCaller)
  }
}
