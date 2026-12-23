/**
 * Payload 稳定前缀 SSOT（Context Mechanism §2/§4 收口）
 *
 * 目标：把「稳定键前置、逐次变化键后置」从**各 skill 的手写约定**升级为
 * **单源声明 + 门禁**，防止后续改动把易变键挪回前缀位置（前缀缓存能力回归）。
 *
 * - 本文件声明每个 skill payload 的 **leading 稳定键**（按实际输出顺序）；
 * - 门禁 `prompts:payload-prefix:check` 用**真实遥测**校验最近 payload 的首键是否落在声明内。
 *
 * 维护：新增/调整某 skill 的键序时，同步更新本表（否则门禁会报不一致）。
 */
export interface PayloadStabilitySpec {
  /** 期望出现在 payload 最前面的稳定键（按声明顺序） */
  readonly stable: readonly string[];
  /** 为什么这些键稳定（供人审阅） */
  readonly note: string;
  /**
   * 迁移窗口：上一版声明（键已从载荷删除，但存量遥测仍是旧键序）。
   *
   * 门禁拿**真实遥测**判定，而遥测由**已部署的代码**产出——代码改了、实例没换的这段时间里，
   * 最新一条遥测必然是旧键序。若只在 stable 里写新声明，门禁会在整个迁移窗口里恒红，
   * 既拦不住真回归、又逼人把声明改回说谎状态。故显式登记旧稳定段：
   * 命中其一即算合规（真回归 = 两段都不匹配，仍被拦住）。
   *
   * **上线后必须删除本字段**（遥测全部刷新为新键序后即为死配置）。
   */
  readonly retiredStable?: readonly string[];
}

export const PAYLOAD_STABILITY: Readonly<Record<string, PayloadStabilitySpec>> = {
  'teaching-turn': {
    // 2026-11-08 全 skill 载荷审计：删掉零引用键 promptDirectives
    // （见 skills/teaching-turn/index.ts 的载荷审计注释），稳定前缀由三键收窄为两键。
    // retiredStable = 旧键序，供存量遥测过渡；上线并刷新遥测后删除。
    stable: ['scenario', 'learner'],
    retiredStable: ['scenario', 'promptDirectives', 'learner'],
    note: 'scenario(洁)/learner 跨回合稳定；controls/knowledge/对话等逐回合变化后置',
  },
  'path-task-design': {
    stable: ['cognitiveCore', 'normalizedInput', 'materials', 'pathStageMap', 'schoolAnchor', 'firstDeliverable', 'successCriteria', 'pathTopology'],
    retiredStable: ['cognitiveCore', 'normalizedInput', 'materials'],
    note: '整条路径级常量前置跨里程碑共享 KV 前缀；milestone/previousMilestone/repairHints 等逐里程碑变化项后置',
  },
  'path-reviewer': {
    stable: ['prerequisiteTree', 'goalContext'],
    note: '整条路径不变的前提知识树与目标上下文；pathPlan 后置',
  },
  'profile-adaptive-copy': {
    stable: ['view', 'path'],
    note: '视图名与路径投影逐次稳定；learner/learningState/wrapup/advisory 后置',
  },
  'simulation-learn-turn': {
    // 2026-11-08 全 skill 载荷审计：删掉零引用键 task；
    // 2026-12-13 前缀缓存优化：currentTask/turnBudget/learnerMemory 前移到 currentPhase/previousLearnerState 之前，
    // 必选稳定前缀由三键扩到四键（retiredStable 兼容旧遥测窗口）。
    stable: ['personaAnchorHint', 'story', 'learner', 'currentTask'],
    retiredStable: ['personaAnchorHint', 'story', 'learner'],
    note: '人设锚点/故事/画像/当前任务及记忆在任务内恒定前置；回合状态后置',
  },
  'simulation-goal-dialogue': {
    // 2026-11-22 字段联动审查：删掉零数据键 task（只装 legacy task.requirements，其中
    // "apply friction.guidance to decide…" 与编排层已采样的 friction.triggered 双权威打架），
    // 稳定前缀由四键收窄为三键。
    stable: ['personaAnchorHint', 'learner', 'story'],
    retiredStable: ['personaAnchorHint', 'task', 'learner', 'story'],
    note: '人设锚点/画像/故事稳定；可见对话与回合状态后置',
  },
  'simulation-path-evaluate': {
    // 2026-11-22 字段联动审查：删掉零声明键 task（yaml inputs 从未声明，只装 legacy
    // requirements），稳定前缀由四键收窄为三键。
    stable: ['personaAnchorHint', 'goalState', 'learner'],
    retiredStable: ['task', 'personaAnchorHint', 'goalState', 'learner'],
    note: '锚点/目标态/画像稳定；路径提案与回合状态后置',
  },
  'simulation-persona-designer': {
    stable: ['candidatePersonas', 'preferredLevels', 'recentPersonaHints', 'existingPersonaSeed'],
    note: '候选池/偏好/提示稳定；已有种子后置',
  },
  'teaching-opening': {
    stable: ['learner', 'openingMode'],
    note: '学习者摘要与开场模式跨回合稳定；任务上下文后置',
  },
  'goal-conversation': {
    stable: ['task'],
    note: 'task 常量前置；conversationContext 是追加式历史，state/userInput 每轮重写后置',
  },
  'profile-learning-predict': {
    stable: ['fatigueSignal', 'knowledgeStateSummary'],
    note: '疲劳信号与历史摘要稳定；taskContext 与硬证据键（contractGaps/checkpointEvidence/retentionHints/paceMode，声明序）后置',
  },
  'simulation-epistemic-grounding': {
    stable: ['learner', 'currentTask'],
    note: '去易变概念数组后的学习者画像与当前任务恒定前置；知识看板/概念数组/可见对话后置',
  },
  'teaching-board-design': {
    stable: ['task', 'scenario'],
    note: '任务与场景恒定前置（lessonAnchor 紧随其后）；学生发言/教师回复/旧板面后置',
  },
};

export interface PayloadStabilityIssue {
  skillId: string;
  kind: 'map-invalid' | 'first-key-violation';
  detail: string;
}

/** 校验声明表本身的一致性（非空、无重复键） */
export function validateStabilityMap(
  map: Readonly<Record<string, PayloadStabilitySpec>> = PAYLOAD_STABILITY
): PayloadStabilityIssue[] {
  const issues: PayloadStabilityIssue[] = [];
  for (const [skillId, spec] of Object.entries(map)) {
    if (!spec || !Array.isArray(spec.stable) || spec.stable.length === 0) {
      issues.push({ skillId, kind: 'map-invalid', detail: 'stable 为空' });
      continue;
    }
    const dupes = spec.stable.filter((key, index) => spec.stable.indexOf(key) !== index);
    if (dupes.length > 0) {
      issues.push({ skillId, kind: 'map-invalid', detail: `stable 含重复键：${[...new Set(dupes)].join(',')}` });
    }
  }
  return issues;
}

/** 单条 payload 的首键是否落在声明的稳定段内 */
export function isFirstKeyStable(skillId: string, firstKey: string | undefined): boolean {
  const spec = PAYLOAD_STABILITY[skillId];
  if (!spec) return true; // 未声明的 skill 不参与护栏
  if (!firstKey) return false;
  return spec.stable.includes(firstKey);
}

/**
 * 单条 payload 的**完整稳定段**是否按声明顺序出现在最前面（2026-10-20）。
 *
 * 首键检查只防「把易变键挪到第一位」；把稳定段里的第二、三个键挪走仍会漏过。
 * 本函数要求 payload 的前 N 个键与声明逐一相等（N = 声明长度）。
 *
 * 遥测瘦身时拿不到完整键序——调用方应对瘦身行回退到 isFirstKeyStable（见门禁脚本）。
 */
export function isStablePrefix(skillId: string, keys: readonly string[]): boolean {
  const spec = PAYLOAD_STABILITY[skillId];
  if (!spec) return true;
  if (!Array.isArray(keys)) return false;
  const matches = (declared: readonly string[]) =>
    keys.length >= declared.length && declared.every((key, index) => keys[index] === key);
  if (matches(spec.stable)) return true;
  // 迁移窗口：存量遥测仍是旧键序（见 retiredStable 文档），上线后删除该字段。
  return spec.retiredStable ? matches(spec.retiredStable) : false;
}
