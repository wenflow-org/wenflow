/**
 * 运行时网络策略的纯状态与判定（从 services/security/runtime-network-policy.service 下沉）。
 * 无 DB/日志依赖，供 utils/safe-http 与安全服务共享同一份策略快照。
 */
export type AdminAccessMode = 'loopback' | 'private' | 'any'

export type RuntimeNetworkPolicy = {
  adminAccessMode: AdminAccessMode
  adminAllowedIps: string[]
  allowPrivateNetwork: boolean
  privateNetworkHosts: string[]
  source: 'database' | 'environment'
}

export function parseList(value?: string | null): string[] {
  return Array.from(new Set(
    String(value || '')
      .split(',')
      .map(item => item.trim().toLowerCase().replace(/^\[|\]$/g, ''))
      .filter(Boolean)
  ))
}

export function parseAdminAccessMode(value?: string | null): AdminAccessMode {
  return value === 'loopback' || value === 'any' ? value : 'private'
}

/**
 * 生产环境访问范围门禁：'any'（不限制来源）在生产被降级为 'private'。
 * 说明：'private' 仍允许通过 ADMIN_ALLOWED_IPS 精确放行公网管理 IP，
 * 因此降级不阻断受控远程管理，只关闭“无限制来源”这一高风险姿态。
 * 纯函数、显式传入 isProduction，便于单测。
 */
export function applyProductionAccessGuard(mode: AdminAccessMode, isProduction: boolean): AdminAccessMode {
  return isProduction && mode === 'any' ? 'private' : mode
}

export function isProductionEnvironment(): boolean {
  return process.env.NODE_ENV === 'production'
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback
  return value.trim().toLowerCase() === 'true'
}

export function environmentDefaults(): RuntimeNetworkPolicy {
  const legacyMode = process.env.ADMIN_LOCALHOST_ONLY === 'false' ? 'any' : 'private'
  return {
    adminAccessMode: parseAdminAccessMode(process.env.ADMIN_ACCESS_MODE || legacyMode),
    adminAllowedIps: parseList(process.env.ADMIN_ALLOWED_IPS),
    allowPrivateNetwork: parseBoolean(
      process.env.SAFE_HTTP_ALLOW_PRIVATE_NETWORK,
      process.env.NODE_ENV !== 'production'
    ),
    privateNetworkHosts: parseList(process.env.SAFE_HTTP_PRIVATE_HOSTS),
    source: 'environment'
  }
}

let currentPolicy = environmentDefaults()

export function replaceRuntimeNetworkPolicy(policy: RuntimeNetworkPolicy): void {
  currentPolicy = {
    ...policy,
    adminAllowedIps: [...policy.adminAllowedIps],
    privateNetworkHosts: [...policy.privateNetworkHosts]
  }
}

export function getRuntimeNetworkPolicy(): RuntimeNetworkPolicy {
  return {
    ...currentPolicy,
    adminAllowedIps: [...currentPolicy.adminAllowedIps],
    privateNetworkHosts: [...currentPolicy.privateNetworkHosts]
  }
}

export function canAccessPrivateNetwork(hostname: string, address: string): boolean {
  if (currentPolicy.allowPrivateNetwork) return true
  const allowed = new Set(currentPolicy.privateNetworkHosts)
  return allowed.has(hostname.toLowerCase()) || allowed.has(address.toLowerCase())
}
