// 外部能力白名单（与后端 skill-component-catalog.ts 同步）。
//
// 2026-12-06 用户拍板：插件页签下线，联网搜索并入「模型与外部接入」。
// 生图从产品面下线；文件解析收回系统原生能力，MCP 不再作为外挂能力暴露。
// 联网是能力 bundle，成员是运行时 Skill；停用不改变主流程结构——失败时
// path-material-collect 显式返回 not_found，不用模型记忆冒充资料。
export type PluginId = 'web'

export interface PluginMember {
  id: string
  name: string
}

export interface PluginGroup {
  id: PluginId
  name: string
  glyph: string
  description: string
  members: readonly PluginMember[]
  /** 能力不可用时主流程怎么走（后端实际兜底） */
  fallback: string
  /** 详情/配置抽屉与日志的默认入口 */
  primary: string
}

export const PLUGIN_GROUPS: readonly PluginGroup[] = [
  {
    id: 'web',
    name: '联网搜索',
    glyph: '联',
    description: '在目标对话与资料采集时检索、抓取外部网页。',
    members: [
      { id: 'web-search', name: '网页搜索' },
      { id: 'web-fetch', name: '网页抓取' },
      { id: 'decision-gate', name: '决策门禁' },
      { id: 'path-material-collect', name: '资料采集' },
    ],
    fallback: '检索或抓取失败时资料包标为未找到，不用模型记忆冒充资料。路径按无外部资料继续生成。',
    primary: 'web-search',
  },
]

/** 能力成员 Skill（健康中心 / Skill 目录 / 运行时统计共用同一集合） */
export const EXTRA_CAPABILITY_SKILLS: readonly string[] = PLUGIN_GROUPS.flatMap(
  (group) => group.members.map((member) => member.id),
)

/** 能力展示名（外部接入配置与日志筛选共用，单一来源） */
export const EXTRA_CAPABILITY_META = Object.fromEntries(
  PLUGIN_GROUPS.flatMap((group) =>
    group.members.map((member) => [
      member.id,
      { name: member.name, type: 'capability' as const },
    ]),
  ),
) as Record<string, { name: string; type: 'capability' }>

export const EXTRA_COMPONENT_VISIBLE_SKILLS = new Set<string>(EXTRA_CAPABILITY_SKILLS)
