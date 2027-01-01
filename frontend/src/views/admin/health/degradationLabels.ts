/**
 * 健康中心 · 运行时降级事件明细本地化（OPS-04 / OPS-05，2027-01-01 B 端审查）。
 *
 * 后端聚合口径是「来源/类别 × 次数」（health-center-summary.service.ts），类别是内部英文枚举
 * （全量声明见 backend/src/skills/degradation-telemetry.ts 的 DegradationFaultCategory）。
 * 列表若直接印原码，管理员读不出是什么问题；只印类别又会把「同类别、不同来源」的两行
 * 印成完全相同的文本（OPS-05）。这里做两件事：
 *   1. 全量类别 → 中文人话（含 MODEL_BOARD_REFERENCE_MISMATCH，旧表漏收导致原码直出）；
 *   2. 来源（source，形如 `ai-teaching/teaching-turn-engine`）→ 中文短名，未知来源回落原串。
 *
 * 输出形如：`路径语义护栏命中观测（仅留痕，未触发重试） × 2（来源：学习路径规划）`。
 * 原始 `来源/类别 × 次数` 仍逐字保留在「查看原始来源」抽屉里（排查时以原码为准）。
 */

/** 降级类别 → 中文人话（覆盖 backend DegradationFaultCategory 全量枚举 + UNKNOWN）。 */
export const DEGRADATION_FAULT_LABELS: Record<string, string> = {
  NETWORK_TIMEOUT: '上游请求超时',
  SCHEMA_VIOLATION: '返回的数据结构不符合约定',
  RATE_LIMITED: '被上游限流',
  UPSTREAM_EMPTY: '上游返回空内容',
  DB_READ_FAILED: '数据库读取失败',
  DB_WRITE_FAILED: '数据库写入失败',
  PARSE_FAILED: '返回内容解析失败',
  MODEL_ARITHMETIC_MISMATCH: '模型算式与判分结果不一致',
  MODEL_ANSWER_LEAK: '模型把答案写进了学生可见的文本',
  MODEL_AFFIRMATION_MISMATCH: '判错的作答回合里老师回复仍出现肯定语',
  MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT: '判分失败后的回合仍出现肯定语',
  MODEL_NEGATION_ON_PASSED_CHECKPOINT: '判对的作答回合里老师回复仍出现否定语',
  MODEL_OUTPUT_REWRITTEN: '模型输出已按规则自动改写（非故障，仅留痕）',
  MODEL_ANSWER_KEY_WEAK: '简答答案键判分力偏弱',
  MODEL_ANSWER_KEY_MISSING: '检查点缺少可用答案键（已跳过展示）',
  MODEL_CHECKPOINT_MISSING_OPTIONS: '检查点题目缺少选项或材料（已跳过展示）',
  MODEL_CONTRADICTED_ANSWER_CLAIM: '判错回合回复指认了正确答案',
  MODEL_QUESTION_UNFURNISHED: '题目缺少必要前置信息',
  MODEL_QUESTION_REPEATED: '教师重复了同一问句',
  MODEL_BOARD_REFERENCE_MISMATCH: '回复/板面指认找不到对应内容（仅留痕）',
  WRAPUP_MASTERY_CONTRADICTED: '课后总结「已掌握」与课内判错证据矛盾',
  WRAPUP_MASTERY_UNSUPPORTED: '课后总结「已掌握」缺少正面证据',
  WRAPUP_ADVICE_UNFOUNDED: '课后总结建议缺少课内问题依据',
  WRAPUP_RETENTION_UNSUPPORTED: '课后总结引用了无依据的保持率数值',
  BOARD_REFRESH_STALE_OVERLAP: '跳过板面刷新以避免画面与话术打架',
  ANCHOR_CANDIDATE_SKIPPED: '锚点候选因时间戳不匹配被跳过（仅留痕）',
  CHECKPOINT_SUPPRESSED: '检查点已按规则抑制（重复或题型降级）',
  CONTENT_DEDUP_DROPPED: '跨阶段近似标题任务已去重（仅留痕）',
  PATH_SEMANTIC_GUARD_OBSERVED: '路径语义护栏命中观测（仅留痕，未触发重试）',
  UNKNOWN: '未分类原因',
}

/**
 * 来源（source）→ 中文短名。键是后端 recordDegradation 实际写入的 source 全串；
 * 精确命中优先，其次按前缀表（见 SOURCE_PREFIX_LABELS）回落，仍未命中则原样显示 source。
 */
const SOURCE_LABELS: Record<string, string> = {
  'ai-teaching/teaching-turn-engine': '教学回合引擎',
  'ai-teaching/teaching-turn-checkpoint': '教学回合·检查点',
  'ai-teaching/teaching-turn': '教学回合',
  'ai-teaching/teaching-session-lifecycle': '教学会话生命周期',
  'ai-teaching/teaching-wrapup': '课后总结',
  'ai-teaching/anchor-probe': '锚点探测',
  'ai-teaching/board-refresh': '板面刷新',
  'ai-teaching/generate-opening': '开场生成',
  'ai-teaching/teaching-exit-ticket': '离场票据',
  'ai-teaching/checkpoint-answer-judge': '检查点答案判定',
  'ai-teaching/checkpoint-decision-judge': '检查点裁决',
  'skills/path-planning': '学习路径规划',
  'skills/path-task-design': '路径任务设计',
  'learning/stage-enrichment': '阶段内容补全',
  'learning/path-generation': '学习路径生成',
  'learning/path-generation.kc-mapping': '路径生成·知识点映射',
  'learning/path-generation.kc-mapping-retry': '路径生成·知识点映射重试',
  'learner/misconception-ledger': '误区台账',
  'learner/concept-consolidator': '概念巩固',
  'learner/LearnerExitService': '学习者离场服务',
  'learner/ReviewCompletedConsumer': '复习完成消费',
  'learner/dashboard-guidance-snapshot': '学习台引导快照',
  'learner/profile-state-review': '学习状态复核',
  'virtual-lab/learner-memory': '虚拟学习者记忆',
  'virtual-lab/blackbox-runner': '虚拟学习者黑盒执行',
  'virtual-lab/simulated-day': '虚拟学习者模拟日',
  'coordinators/path-coordinator': '路径协调器',
  'materials/subtask-material-completeness': '子任务材料完整性',
  'generation/stage-cross-stage-dedup': '阶段内容跨阶段去重',
  goal: '目标对话',
  'goal-conversation': '目标对话',
}

/** 未逐条登记的 source：按首段前缀给一个能读懂的中文短名（仍然不丢原串语义）。 */
const SOURCE_PREFIX_LABELS: Array<[string, string]> = [
  ['ai-teaching/', '教学'],
  ['skills/', '技能'],
  ['learning/', '学习'],
  ['learner/', '学习者'],
  ['virtual-lab/', '虚拟实验室'],
  ['coordinators/', '协调器'],
  ['materials/', '材料'],
  ['generation/', '内容生成'],
]

/** 降级类别 → 中文人话；未收录的枚举回落原码（不隐藏未知值，排查时还能认出来）。 */
export function degradationFaultLabel(code: string): string {
  return DEGRADATION_FAULT_LABELS[code] || code
}

/** 来源 source → 中文短名；未知来源回落原串（至少保留 `模块/子模块` 结构）。 */
export function degradationSourceLabel(source: string): string {
  const s = source.trim()
  if (!s) return ''
  if (SOURCE_LABELS[s]) return SOURCE_LABELS[s]
  for (const [prefix, label] of SOURCE_PREFIX_LABELS) {
    if (s.startsWith(prefix)) return `${label}·${s.slice(prefix.length)}`
  }
  return s
}

/**
 * 降级明细一行：`来源/类别 × 次数` → `人话 × 次数（来源：中文短名）`。
 * 不是该形态的行（例如读取失败的说明）原样返回，不吞字。
 */
export function localizeDegradationLine(line: string): string {
  const m = /^(.*)\/([A-Z_]+) × (\d+)$/.exec(line)
  if (!m) return line
  const [, rawSource, code, count] = m
  const label = degradationFaultLabel(code)
  const sourceLabel = degradationSourceLabel(rawSource)
  return sourceLabel ? `${label} × ${count}（来源：${sourceLabel}）` : `${label} × ${count}`
}

/** 把整条降级检查项的 detail 逐行本地化（供 HealthCenter.visibleDetail 调用）。 */
export function degradationLines(detail: string[]): string[] {
  return detail.map(localizeDegradationLine)
}
