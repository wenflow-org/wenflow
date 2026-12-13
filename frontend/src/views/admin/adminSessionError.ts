/**
 * 控制台启动失败的分类（2026-11-11 用户截图：诊断写着「会话已吊销或过期」，
 * 正文却说「数据服务没有正常响应」——把登录态问题误报成服务故障，用户只会反复点重试）。
 *
 * live 层失败只保留后端 message，HTTP 状态在进入 bootError 前已丢失，所以按文案判定。
 * 登录态问题的出口是重新登录；其余才是重试 / 排查服务。
 */
const AUTH_ERROR_RE = /权限|登录|401|403|unauthori[sz]ed|forbidden|会话|吊销|过期|失效|session|token/i
/** 403 里的「已登录但无权」与「会话失效」是两种出口：前者不能引导重新登录 */
const PERMISSION_ERROR_RE = /需要管理员权限|管理员权限已失效|权限已失效|投影视角不允许|无权访问|403|forbidden/i
/** 管理台网络白名单拦截：既不是登录失效，也不是普通服务故障 */
const NETWORK_RESTRICTED_RE = /ADMIN_NETWORK_RESTRICTED|管理员接口仅允许/i

export function isAdminAuthError(message: string): boolean {
  return AUTH_ERROR_RE.test(String(message || ''))
}

export function isAdminPermissionError(message: string): boolean {
  const text = String(message || '')
  if (/会话|吊销|过期|登录|session|token/i.test(text)) return false
  return PERMISSION_ERROR_RE.test(text)
}

export function isAdminNetworkRestricted(message: string): boolean {
  return NETWORK_RESTRICTED_RE.test(String(message || ''))
}
