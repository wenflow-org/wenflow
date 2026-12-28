import jwt from 'jsonwebtoken'
import { SESSION_TOKEN_ISSUER } from './session-token'

export type ProjectionScope = 'dashboard' | 'full'

export type ProjectionGrantSource = 'virtual-learner' | 'access-grant' | 'synthetic'

export const SYNTHETIC_CAPABILITIES = [
  'goal:read',
  'goal:write',
  'path:read',
  /**
   * 路径失败恢复（2026-11-30）：真人遇到「生成失败」会在路径页点重试，
   * 合成用户必须能走同一动作，否则一次 LLM 抖动就把整场实验判死，
   * 与真实用户体验不符（也测不到平台的恢复路径）。
   */
  'path:write',
  'teaching:write',
  'task:write',
  /**
   * 学习台视角（2026-11-30 全流程 VL）：
   * 真实用户每学完一节会回到学习台看今日进度、路径、学习状态与到期复习，
   * 再从那里进入下一课。合成用户需要同一组只读接口，否则「回学习台」
   * 只能直接读 DB，测不到真实页面口径。
   */
  'dashboard:read',
] as const

export type SyntheticCapability = typeof SYNTHETIC_CAPABILITIES[number]

export type ProjectionTokenPayload = {
  targetUserId: string
  issuedByAdminId: string
  sourceProfileId?: string | null
  grantSource?: ProjectionGrantSource
  grantId?: string | null
  storyId?: string | null
  virtualSessionId?: string | null
  scopeDefinition?: string | null
  capabilities?: SyntheticCapability[]
  experimentId?: string | null
  runId?: string | null
  scope: ProjectionScope
  type: 'projection'
}

const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET
  if (!secret) {
    throw new Error('JWT_SECRET 环境变量未设置')
  }
  return secret
}

const JWT_SECRET = getJwtSecret()
const PROJECTION_TOKEN_AUDIENCE = 'wenflow:projection'

export const signProjectionToken = (payload: ProjectionTokenPayload) => {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: '30m',
    algorithm: 'HS256',
    issuer: SESSION_TOKEN_ISSUER,
    audience: PROJECTION_TOKEN_AUDIENCE
  })
}

export const verifyProjectionToken = (token: string): ProjectionTokenPayload => {
  let decoded: ProjectionTokenPayload
  try {
    decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: SESSION_TOKEN_ISSUER,
      audience: PROJECTION_TOKEN_AUDIENCE
    }) as ProjectionTokenPayload
  } catch (strictError) {
    decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as ProjectionTokenPayload
    const claims = decoded as ProjectionTokenPayload & jwt.JwtPayload
    if (claims.iss !== undefined || claims.aud !== undefined) throw strictError
    // 兼容路径收紧（安全审计 M4）：legacy 投影 token 必须自带 exp，拒绝永不过期的存量令牌
    if (!claims.exp) throw new jwt.TokenExpiredError('legacy 投影 token 缺少 exp 声明，已拒绝', new Date(0))
  }
  if (decoded.type !== 'projection' || !decoded.targetUserId || !decoded.issuedByAdminId) {
    throw new jwt.JsonWebTokenError('无效的投影 token')
  }

  const grantSource = decoded.grantSource || 'virtual-learner'
  if (grantSource === 'virtual-learner' && !decoded.sourceProfileId) {
    throw new jwt.JsonWebTokenError('无效的投影 token')
  }

  if (grantSource === 'access-grant' && !decoded.grantId) {
    throw new jwt.JsonWebTokenError('无效的投影 token')
  }

  if (grantSource === 'synthetic') {
    const allowed = new Set<string>(SYNTHETIC_CAPABILITIES)
    if (!decoded.sourceProfileId || !decoded.experimentId || !decoded.runId) {
      throw new jwt.JsonWebTokenError('无效的合成用户 token')
    }
    if (!Array.isArray(decoded.capabilities) || !decoded.capabilities.length || decoded.capabilities.some(item => !allowed.has(item))) {
      throw new jwt.JsonWebTokenError('合成用户 token capability 无效')
    }
  }

  return decoded
}
