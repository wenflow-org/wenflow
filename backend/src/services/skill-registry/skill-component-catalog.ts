// 外挂能力白名单（系统设置「模型与外部接入」里联网搜索的展示口径）。
// 2026-12-06：插件页签下线。生图与 MCP 本机文件读取不再作为外挂能力暴露——
// 文件解析是系统原生能力；MCP 扩展口等出现真实外部系统需求再回来。
// 联网搜索 / 抓取 / 资料采集仍在此登记，供健康中心与运行时统计共用。
export const EXTRA_CAPABILITY_SKILLS: readonly string[] = [
  'web-search',
  'web-fetch',
  'decision-gate',
  'path-material-collect',
] as const;

const EXTRA_CAPABILITY_SKILL_SET = new Set<string>(EXTRA_CAPABILITY_SKILLS);

export function isExtraCapabilitySkill(skillId: string): boolean {
  return EXTRA_CAPABILITY_SKILL_SET.has(skillId);
}
