/**
 * 管理台 MCP 工具表单模型与提交载荷构造（纯 TS，无 Vue 依赖）。
 *
 * 语义对齐 backend/src/routes/admin/mcp.ts：
 * - apiKey 非空 = 设置、'' = 清空、省略 = 保留；
 * - allowedTools [] = 清空、省略 = 保留（表单始终提交数组，清空输入 => []）；
 * - config 字段 null = 清空、省略 = 保留；编辑时 env 留空则不提交，以保留已保存的变量值；
 * - OAuth 密钥省略 = 保留、空串 = 清空；refreshSkewSeconds null = 清空；
 * - transport=http 时不提交 auth / mcpTransport / stdio 专属字段（编辑态显式置 null 清掉旧值）。
 */
import type {
  McpAuthType,
  McpToolAuthInput,
  McpToolItem,
  McpToolRuntimeConfigInput,
  McpToolTransport,
  McpToolWritePayload,
  McpWireTransport,
} from '@wenflow/contracts'

export interface McpToolFormState {
  id: string
  name: string
  description: string
  transport: McpToolTransport
  endpoint: string
  enabled: boolean
  userAccessible: boolean
  /** 逗号或换行分隔的原始文本，提交时解析为 string[] */
  allowedTools: string
  apiKey: string
  clearApiKey: boolean
  mcpTransport: McpWireTransport
  command: string
  /** 每行一个参数 */
  args: string
  cwd: string
  /** KEY=VALUE 行或 JSON 对象文本 */
  env: string
  clearEnv: boolean
  /** 后端回显的已保存 env 键名（不回显值） */
  envKeys: string[]
  timeout: string | number
  toolsTtlMs: string | number
  authType: McpAuthType
  headerName: string
  tokenUrl: string
  clientId: string
  scope: string
  audience: string
  refreshSkewSeconds: string | number
  clientSecret: string
  refreshToken: string
  accessToken: string
  clearClientSecret: boolean
  clearRefreshToken: boolean
  clearAccessToken: boolean
  hasClientSecret: boolean
  hasRefreshToken: boolean
  hasAccessToken: boolean
}

export const MCP_RUNTIME_NUMBER_FIELDS = [
  { key: 'timeout', label: '超时 config.timeout（ms，可清空）', min: 100, max: 300000, placeholder: '例如 30000' },
  { key: 'toolsTtlMs', label: '工具缓存 config.toolsTtlMs（ms，可清空）', min: 0, max: 86400000, placeholder: '例如 60000' },
] as const

export const MCP_OAUTH_FIELDS = [
  { key: 'tokenUrl', label: 'Token URL（必填）', placeholder: 'https://auth.example.com/oauth/token' },
  { key: 'clientId', label: 'Client ID（必填）', placeholder: 'client_id' },
  { key: 'scope', label: 'Scope', placeholder: '可选，空格分隔' },
  { key: 'audience', label: 'Audience', placeholder: '可选' },
] as const

export const MCP_OAUTH_SECRETS = [
  { key: 'clientSecret', label: 'Client Secret', flag: 'hasClientSecret', clear: 'clearClientSecret' },
  { key: 'refreshToken', label: 'Refresh Token', flag: 'hasRefreshToken', clear: 'clearRefreshToken' },
  { key: 'accessToken', label: 'Access Token', flag: 'hasAccessToken', clear: 'clearAccessToken' },
] as const

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const HEADER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/
const TOOL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/

export function createInitialMcpToolForm(): McpToolFormState {
  return {
    id: '',
    name: '',
    description: '',
    transport: 'mcp',
    endpoint: '',
    enabled: true,
    userAccessible: false,
    allowedTools: '',
    apiKey: '',
    clearApiKey: false,
    mcpTransport: 'streamable-http',
    command: '',
    args: '',
    cwd: '',
    env: '',
    clearEnv: false,
    envKeys: [],
    timeout: '',
    toolsTtlMs: '',
    authType: 'bearer',
    headerName: '',
    tokenUrl: '',
    clientId: '',
    scope: '',
    audience: '',
    refreshSkewSeconds: '',
    clientSecret: '',
    refreshToken: '',
    accessToken: '',
    clearClientSecret: false,
    clearRefreshToken: false,
    clearAccessToken: false,
    hasClientSecret: false,
    hasRefreshToken: false,
    hasAccessToken: false,
  }
}

/** 由 GET /admin/mcp 的工具项生成编辑态表单（密钥值不回显，仅保留 has* 标记） */
export function formFromMcpTool(tool: McpToolItem): McpToolFormState {
  const config = tool.config
  const auth = tool.auth
  return {
    ...createInitialMcpToolForm(),
    id: tool.id,
    name: tool.name,
    description: tool.description || '',
    transport: tool.transport === 'mcp' ? 'mcp' : 'http',
    endpoint: tool.endpoint || '',
    enabled: tool.enabled !== false,
    userAccessible: Boolean(tool.userAccessible),
    allowedTools: (tool.allowedTools || []).join('\n'),
    mcpTransport: config?.mcpTransport || 'streamable-http',
    command: config?.command || '',
    args: (config?.args || []).join('\n'),
    cwd: config?.cwd || '',
    envKeys: config?.envKeys || [],
    timeout: typeof config?.timeout === 'number' ? config.timeout : '',
    toolsTtlMs: typeof config?.toolsTtlMs === 'number' ? config.toolsTtlMs : '',
    authType: auth?.type || 'bearer',
    headerName: auth?.headerName || (auth?.type === 'header' ? 'X-API-Key' : ''),
    tokenUrl: auth?.tokenUrl || '',
    clientId: auth?.clientId || '',
    scope: auth?.scope || '',
    audience: auth?.audience || '',
    refreshSkewSeconds: typeof auth?.refreshSkewSeconds === 'number' ? auth.refreshSkewSeconds : '',
    hasClientSecret: Boolean(auth?.hasClientSecret),
    hasRefreshToken: Boolean(auth?.hasRefreshToken),
    hasAccessToken: Boolean(auth?.hasAccessToken),
  }
}

/** allowedTools 输入解析：逗号/换行分隔，去空白、去重，空输入 => [] */
export function parseAllowedTools(raw: string): string[] {
  const names: string[] = []
  for (const part of raw.split(/[\n,，]+/)) {
    const name = part.trim()
    if (name && !names.includes(name)) names.push(name)
  }
  return names
}

function parseArgs(raw: string): string[] {
  return raw.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
}

/** config.env 解析：KEY=VALUE 行（# 开头为注释）或 JSON 对象文本；值必须为字符串 */
function parseEnv(raw: string): Record<string, string> {
  const text = raw.trim()
  const env: Record<string, string> = {}
  if (!text) return env
  if (text.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('config.env JSON 解析失败，请检查格式')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config.env JSON 必须是对象（键值均为字符串）')
    }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!ENV_KEY_PATTERN.test(key)) throw new Error('config.env 键名无效：' + key)
      if (typeof value !== 'string') throw new Error('config.env.' + key + ' 的值必须是字符串')
      env[key] = value
    }
    return env
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) throw new Error('config.env 每行需为 KEY=VALUE：' + line)
    const key = line.slice(0, eq).trim()
    if (!ENV_KEY_PATTERN.test(key)) throw new Error('config.env 键名无效：' + key)
    env[key] = line.slice(eq + 1).trim()
  }
  return env
}

function readText(value: string | number): string {
  return String(value ?? '').trim()
}

function parseInteger(value: string | number, label: string, min: number, max: number): number | null {
  const text = readText(value)
  if (!text) return null
  const parsed = Number(text)
  if (!Number.isInteger(parsed)) throw new Error(label + ' 必须是整数')
  if (parsed < min || parsed > max) throw new Error(label + ' 需在 ' + min + '–' + max + ' 之间')
  return parsed
}

function isHttpUrl(text: string): boolean {
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function buildConfigPayload(form: McpToolFormState, editing: boolean): McpToolRuntimeConfigInput | undefined {
  const config: McpToolRuntimeConfigInput = {}
  const timeout = parseInteger(form.timeout, 'config.timeout（毫秒）', 100, 300000)
  const ttl = parseInteger(form.toolsTtlMs, 'config.toolsTtlMs（毫秒）', 0, 86400000)
  if (timeout !== null) config.timeout = timeout
  else if (editing) config.timeout = null
  if (ttl !== null) config.toolsTtlMs = ttl
  else if (editing) config.toolsTtlMs = null
  if (form.transport === 'mcp') {
    config.mcpTransport = form.mcpTransport
    if (form.mcpTransport === 'stdio') {
      const command = form.command.trim()
      if (!command) throw new Error('stdio 传输需要填写 config.command（可执行文件路径）')
      config.command = command
      const args = parseArgs(form.args)
      if (args.length > 0) config.args = args
      else if (editing) config.args = null
      const cwd = form.cwd.trim()
      if (cwd) config.cwd = cwd
      else if (editing) config.cwd = null
      if (form.clearEnv) config.env = null
      else if (form.env.trim()) config.env = parseEnv(form.env)
    } else if (editing) {
      // 从 stdio 切到其他传输：清掉 stdio 专属键，否则后端校验会拒绝
      Object.assign(config, { command: null, args: null, cwd: null, env: null })
    }
  } else if (editing) {
    // 从 mcp 切到 http：清掉 MCP 专属键，否则后端校验会拒绝
    Object.assign(config, { mcpTransport: null, command: null, args: null, cwd: null, env: null })
  }
  return Object.keys(config).length > 0 ? config : undefined
}

function buildAuthPayload(form: McpToolFormState, editing: boolean): McpToolAuthInput | undefined {
  if (form.transport !== 'mcp') return undefined
  if (form.authType === 'bearer' || form.authType === 'none') return { type: form.authType }
  if (form.authType === 'header') {
    const headerName = form.headerName.trim() || 'X-API-Key'
    if (!HEADER_NAME_PATTERN.test(headerName)) {
      throw new Error('auth.headerName 无效（仅允许字母开头的字母/数字/下划线/连字符）')
    }
    return { type: 'header', headerName }
  }
  const tokenUrl = form.tokenUrl.trim()
  if (!tokenUrl) throw new Error('OAuth 需要 auth.tokenUrl')
  if (!isHttpUrl(tokenUrl)) throw new Error('auth.tokenUrl 必须是合法的 http(s) URL')
  const clientId = form.clientId.trim()
  if (!clientId) throw new Error('OAuth 需要 auth.clientId')
  const auth: McpToolAuthInput = {
    type: 'oauth',
    tokenUrl,
    clientId,
    scope: form.scope.trim(),
    audience: form.audience.trim(),
  }
  const skew = parseInteger(form.refreshSkewSeconds, 'auth.refreshSkewSeconds', 0, 3600)
  if (skew !== null) auth.refreshSkewSeconds = skew
  else if (editing) auth.refreshSkewSeconds = null
  let hasSecret = false
  for (const secret of MCP_OAUTH_SECRETS) {
    const value = form[secret.key]
    if (form[secret.clear]) {
      auth[secret.key] = ''
    } else if (value.trim()) {
      auth[secret.key] = value
      hasSecret = true
    } else if (form[secret.flag]) {
      hasSecret = true
    }
  }
  if (!hasSecret) throw new Error('OAuth 需要 auth.clientSecret、auth.refreshToken 或 auth.accessToken 之一')
  return auth
}

/**
 * 校验并构造创建/更新载荷；校验失败抛出带中文文案的 Error。
 * editing=true 时按后端“省略=保留 / null=清空 / 空串=清空”语义补齐字段。
 */
export function buildMcpToolPayload(form: McpToolFormState, editing: boolean): McpToolWritePayload {
  const name = form.name.trim()
  if (!name) throw new Error('名称必填')
  if (!editing) {
    const id = form.id.trim()
    if (!TOOL_ID_PATTERN.test(id)) throw new Error('工具 ID 必填，仅允许字母数字与 . _ : -')
    if (id.startsWith('mcp:')) throw new Error('工具 ID 不能以 mcp: 开头（保留给 MCP 引用前缀）')
    if (form.transport === 'mcp' && id.includes(':')) throw new Error('MCP server 的 ID 不能包含冒号（:）')
  }
  const endpoint = form.endpoint.trim()
  const stdio = form.transport === 'mcp' && form.mcpTransport === 'stdio'
  if (stdio) {
    if (endpoint.toLowerCase() === 'local') {
      throw new Error('本机文件读取已收回系统原生能力，MCP 不再接受 local 端点')
    }
  } else {
    if (!endpoint) throw new Error('endpoint 必填')
    if (!isHttpUrl(endpoint)) throw new Error('endpoint 必须是合法的 http(s) URL')
  }
  const config = buildConfigPayload(form, editing)
  const auth = buildAuthPayload(form, editing)
  const payload: McpToolWritePayload = {
    name,
    transport: form.transport,
    endpoint,
    description: form.description.trim(),
    enabled: form.enabled,
    userAccessible: form.userAccessible,
    allowedTools: parseAllowedTools(form.allowedTools),
    ...(config ? { config } : {}),
    ...(auth ? { auth } : {}),
  }
  if (form.clearApiKey && editing) payload.apiKey = ''
  else if (form.apiKey.trim()) payload.apiKey = form.apiKey.trim()
  return payload
}
