/**
 * 技能级可靠性预算（2026-12-01）。
 *
 * 背景：平台默认「单次 600s + 5 次上游尝试」是为长文/慢上游留的，但结构化技能
 * （path-kc-mapping / path-task-design …）也吃同一份预算。实测 path-kc-mapping
 * 连续 4 次 ~330s 超时，把一条路径拖到 22 分钟，最后仍以 success 收尾、图谱降级。
 *
 * 这里按「这次调用值不值得等」分档：
 * - essential（路径骨架/阶段任务）：允许较长单次与 2 次尝试；
 * - enrichment（KC 映射/评审/开场）：收紧到 1–2 分钟、最多 1 次重试，失败就降级；
 * - dialogue（教学回合）：保留 5 分钟墙钟，但只允许多一次传输重试。
 *
 * 只做**向下收敛**：调用方（skill_model_configs / 平台设置）显式配置更小时以更小者为准。
 */
export interface SkillReliabilityProfile {
  /** 单次上游调用的 header/first-byte 超时（毫秒） */
  requestTimeoutMs?: number;
  /** 单次 prompt 调用内允许的上游尝试总数（含首次） */
  maxUpstreamAttempts?: number;
  /** 传输层重试次数（不含首次） */
  maxTransportRetries?: number;
  /** 逻辑/校验重试次数 */
  maxLogicalRetries?: number;
  /** 未显式配置 thinkingMode 时的默认思考模式（管理员在 skill_model_configs 显式配置优先） */
  defaultThinkingMode?: 'disabled' | 'enabled';
}

export const SKILL_RELIABILITY_PROFILES: Readonly<Record<string, SkillReliabilityProfile>> = {
  // 路径骨架：值得等，但不超过 2 次尝试
  'path-planning': { requestTimeoutMs: 300_000, maxUpstreamAttempts: 3, maxTransportRetries: 2, maxLogicalRetries: 1 },

  // 阶段任务：路径能不能上课的关键；保留 5 分钟单次，最多 2 次尝试
  'path-task-design': { requestTimeoutMs: 300_000, maxUpstreamAttempts: 2, maxTransportRetries: 1, maxLogicalRetries: 1 },

  // KC 映射是 enrichment：中位 88s，120s 足够正常调用；失败直接降级，不再 4 连撞
  'path-kc-mapping': { requestTimeoutMs: 120_000, maxUpstreamAttempts: 2, maxTransportRetries: 1, maxLogicalRetries: 1 },

  // 路径评审可降级：1 次重试后跳过，不拖住主链
  'path-reviewer': { requestTimeoutMs: 180_000, maxUpstreamAttempts: 2, maxTransportRetries: 1, maxLogicalRetries: 1 },

  // 首课开场：服务层已有 60s 墙钟；这里把网关重试也压到 1 次
  'teaching-opening': { requestTimeoutMs: 90_000, maxUpstreamAttempts: 2, maxTransportRetries: 1, maxLogicalRetries: 1 },

  // 教学回合：保留 5 分钟，但重试只多一次
  'teaching-turn': { requestTimeoutMs: 300_000, maxUpstreamAttempts: 2, maxTransportRetries: 1, maxLogicalRetries: 1 },

  // 白板绘图是纯结构/SVG 视觉翻译器，默认关闭思考模式以避免 15k+ reasoning tokens 拖垮课堂；
  // 若管理员在 skill_model_configs 显式指定了 thinkingMode，则以管理员配置为准。
  'teaching-board-design': {
    requestTimeoutMs: 45_000,
    maxUpstreamAttempts: 2,
    maxTransportRetries: 1,
    maxLogicalRetries: 1,
    defaultThinkingMode: 'disabled',
  }
};

export function getSkillReliabilityProfile(skillId: string | null | undefined): SkillReliabilityProfile | null {
  if (!skillId) return null;
  return SKILL_RELIABILITY_PROFILES[skillId] ?? null;
}
