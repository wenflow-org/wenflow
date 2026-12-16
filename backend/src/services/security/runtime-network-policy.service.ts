import systemPrisma from '../../config/system-database'
import { logger } from '../../utils/logger'
import {
  applyProductionAccessGuard,
  canAccessPrivateNetwork,
  environmentDefaults,
  getRuntimeNetworkPolicy,
  isProductionEnvironment,
  parseAdminAccessMode,
  parseList,
  replaceRuntimeNetworkPolicy,
  type AdminAccessMode,
  type RuntimeNetworkPolicy
} from '../../core/runtime-network-policy'

export { applyProductionAccessGuard, canAccessPrivateNetwork, getRuntimeNetworkPolicy }
export type { AdminAccessMode, RuntimeNetworkPolicy }

export async function refreshRuntimeNetworkPolicy(): Promise<RuntimeNetworkPolicy> {
  const defaults = environmentDefaults()
  let nextPolicy = defaults
  try {
    const config = await systemPrisma.platform_api_configs.findUnique({
      where: { id: 'platform' },
      select: {
        adminAccessMode: true,
        adminAllowedIps: true,
        allowPrivateNetwork: true,
        privateNetworkHosts: true
      }
    })

    nextPolicy = config
      ? {
          adminAccessMode: config.adminAccessMode
            ? parseAdminAccessMode(config.adminAccessMode)
            : defaults.adminAccessMode,
          adminAllowedIps: config.adminAllowedIps !== null
            ? parseList(config.adminAllowedIps)
            : defaults.adminAllowedIps,
          allowPrivateNetwork: config.allowPrivateNetwork ?? defaults.allowPrivateNetwork,
          privateNetworkHosts: config.privateNetworkHosts !== null
            ? parseList(config.privateNetworkHosts)
            : defaults.privateNetworkHosts,
          source: config.adminAccessMode !== null
            || config.adminAllowedIps !== null
            || config.allowPrivateNetwork !== null
            || config.privateNetworkHosts !== null
            ? 'database'
            : 'environment'
        }
      : defaults

    // 生产门禁：DB/env 解析出的 'any' 在生产强制降级为 'private'（QA 遗留项 4）
    const rawMode = nextPolicy.adminAccessMode
    const guardedMode = applyProductionAccessGuard(rawMode, isProductionEnvironment())
    if (guardedMode !== rawMode) {
      logger.warn('生产环境禁止 Admin 访问范围为 any，已自动降级为 private（如需远程管理请用 ADMIN_ALLOWED_IPS 精确放行）', {
        requested: rawMode,
        effective: guardedMode
      })
      nextPolicy = { ...nextPolicy, adminAccessMode: guardedMode }
    }
  } catch (error) {
    nextPolicy = defaults
    logger.warn('加载运行时网络策略失败，使用环境变量默认值', {
      error: error instanceof Error ? error.message : String(error)
    })
  }

  replaceRuntimeNetworkPolicy(nextPolicy)
  return getRuntimeNetworkPolicy()
}

export async function updateRuntimeNetworkPolicy(input: {
  adminAccessMode: AdminAccessMode
  adminAllowedIps: string[]
  allowPrivateNetwork: boolean
  privateNetworkHosts: string[]
}): Promise<RuntimeNetworkPolicy> {
  const normalized = {
    adminAccessMode: parseAdminAccessMode(input.adminAccessMode),
    adminAllowedIps: parseList(input.adminAllowedIps.join(',')),
    allowPrivateNetwork: Boolean(input.allowPrivateNetwork),
    privateNetworkHosts: parseList(input.privateNetworkHosts.join(','))
  }

  await systemPrisma.platform_api_configs.upsert({
    where: { id: 'platform' },
    update: {
      adminAccessMode: normalized.adminAccessMode,
      adminAllowedIps: normalized.adminAllowedIps.join(',') || null,
      allowPrivateNetwork: normalized.allowPrivateNetwork,
      privateNetworkHosts: normalized.privateNetworkHosts.join(',') || null,
      updatedAt: new Date()
    },
    create: {
      id: 'platform',
      adminAccessMode: normalized.adminAccessMode,
      adminAllowedIps: normalized.adminAllowedIps.join(',') || null,
      allowPrivateNetwork: normalized.allowPrivateNetwork,
      privateNetworkHosts: normalized.privateNetworkHosts.join(',') || null
    }
  })

  replaceRuntimeNetworkPolicy({ ...normalized, source: 'database' })
  const currentPolicy = getRuntimeNetworkPolicy()
  logger.info('运行时网络策略已更新', {
    adminAccessMode: currentPolicy.adminAccessMode,
    adminAllowedIpCount: currentPolicy.adminAllowedIps.length,
    allowPrivateNetwork: currentPolicy.allowPrivateNetwork,
    privateNetworkHostCount: currentPolicy.privateNetworkHosts.length
  })
  return currentPolicy
}
