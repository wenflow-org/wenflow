/**
 * 系统设置宿主页签的单一数据源（2026-12-18 B-F2）：
 * 视图页签渲染 / URL 规范化 / 路由守卫共用一份键表，避免出现第二份合法页签清单。
 *
 * 2026-12-06 插件页签下线后，`?tab=addons` 不再是合法页签；2026-12-18 前它只会被页面
 * 静默回落成 api 而地址栏仍留着 addons（URL 与内容不一致）。这里把「合法键」收成
 * 一个共享判定：合法键原样保留，缺失/未知（含 addons）一律规范化为首页签 api。
 * 运维工具页签 tools 自 2026-12-17 起重新成为合法成员，必须保留。
 */
export const SYSTEM_SETTINGS_TABS = [
  { key: 'api', label: '模型与外部接入' },
  // 2026-12-06：插件页签下线。联网搜索并入「模型与外部接入」，
  // 生图下线，MCP 本机文件读取收回系统原生文件解析。
  { key: 'export', label: '数据导出' },
  { key: 'security', label: '会话安全' },
  // 2026-11-29：注册限制并入本页，页签从「网络与安全」扩为「访问与安全」——
  // 三块正好回答「谁能建号 / 谁能进管理台 / 后端能连哪」。
  // 页签键保留 access，老深链 / 书签不受影响。
  { key: 'access', label: '访问与安全' },
  // 2026-12-17：运维工具从侧栏「观测排查」收起，暂放系统设置最后一个低频页签；
  // 旧 /admin/ops-tools 与 /admin/devtools 由路由改投 ?tab=tools，会话座舱重试入口也指向这里。
  { key: 'tools', label: '运维工具' }
 ] as const

export type SystemSettingsTab = (typeof SYSTEM_SETTINGS_TABS)[number]['key']

/** 合法页签键（按渲染顺序：api → export → security → access → tools） */
export const SYSTEM_SETTINGS_TAB_KEYS: readonly SystemSettingsTab[] = SYSTEM_SETTINGS_TABS.map(
  (t) => t.key
)

export const DEFAULT_SYSTEM_SETTINGS_TAB: SystemSettingsTab = 'api'

export const SYSTEM_SETTINGS_PATH = '/admin/system-settings'

/** 带/不带尾斜杠的本页路径都认（不把尾斜杠当成另一个场景） */
export function isSystemSettingsPath(path: string | null | undefined): boolean {
  return path === SYSTEM_SETTINGS_PATH || path === `${SYSTEM_SETTINGS_PATH}/`
}

/**
 * 任意 `?tab=` 输入 → 规范的合法页签键。
 * - 缺失、非字符串、空串、未知值（含已下线的 addons）→ 首页签 api；
 * - api | export | security | access | tools 五个合法键原样返回。
 */
export function canonicalSystemSettingsTab(raw: unknown): SystemSettingsTab {
  const key = typeof raw === 'string' ? raw.trim() : ''
  return (SYSTEM_SETTINGS_TAB_KEYS as readonly string[]).includes(key)
    ? (key as SystemSettingsTab)
    : DEFAULT_SYSTEM_SETTINGS_TAB
}
