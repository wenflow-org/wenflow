/**
 * 目标规划『已了解的情况』字段口径（C 端左栏 + 管理台右栏共用）。
 *
 * 2026-12-17 从 views/learner/useGoalLive.ts 抽出：管理台复盘目标对话时，右侧要能对照
 * C 端看到的同一份 7 项学情画像（已确认 / 由导师先按默认安排 / 当时未收集），
 * 不能另写一套字段读取与三态判定，否则两端计数会漂移。
 *
 * 字段读取顺序、默认/未收集判定与 2026-11-18 / 2026-12-11 的 C 端口径逐字一致。
 */
import type { GoalUnderstanding } from '@wenflow/contracts';

export type GoalFieldStatus = 'done' | 'default' | 'todo';
export type GoalEntryState = '' | 'focused' | 'exploratory';

export interface GoalUnderstandingField {
  key: string;
  label: string;
  value: string;
  status: GoalFieldStatus;
}

export interface GoalUnderstandingSummary {
  fields: GoalUnderstandingField[];
  doneFields: GoalUnderstandingField[];
  defaultFields: GoalUnderstandingField[];
  todoFields: GoalUnderstandingField[];
  filledCount: number;
  defaultCount: number;
  missingCount: number;
  totalFields: number;
  stageIndex: number;
  todoHeadLabel: string;
  entryState: GoalEntryState;
}

/** 模型偶发把未知字段原样写成 "unknown"——展示层归一为空，回退「待补充」。 */
const INVALID_PATTERN = /^(?:待确认|待收集|未知|尚未(?:确定|提供)?|不确定|暂无|没有发现|未提供|unknown|n\/?a)[\s。.!！?？]*$/i;

/** 占位值必须整值是占位符才过滤，不误伤正文里的普通词（C 端 / 管理台共用）。 */
export function pickText(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const t = c.trim();
      if (t && !INVALID_PATTERN.test(t)) return t;
    }
  }
  return '';
}

export function normalizeFieldValue(raw: unknown): string {
  const s = String(raw ?? '').trim();
  return s.toLowerCase() === 'unknown' ? '' : s;
}

/* 用户输入/模型返回都是松结构；只声明会继续下钻的四个对象键，其余按 unknown 交给 text() 归一。 */
type AnyRecord = {
  [key: string]: unknown;
  current_baseline?: AnyRecord;
  background?: AnyRecord;
  available_resources?: AnyRecord;
  success_criteria?: AnyRecord;
  time_dimensions?: AnyRecord;
};
type FieldReader = (u: AnyRecord, c: AnyRecord) => unknown;
export interface GoalFieldDef { key: string; label: string; read: FieldReader }

const text = (...xs: unknown[]): string => pickText(...xs);

export const GOAL_FIELD_DEFS: GoalFieldDef[] = [
  // 「想解决的问题」给用户看的必须是用户自己的诉求，不是内部 real_problem 诊断（2026-11-18 走查）。
  { key: 'real_problem', label: '想解决的问题', read: (u, c) => text(u.surface_goal, c.surface_goal, u.real_problem, u.pain_points, c.real_problem, c.problem) },
  { key: 'motivation', label: '学习动机', read: (u, c) => text(u.motivation, c.motivation) },
  // 背景经验优先展示具体做过什么/证据；水平自评信息量低，仅在无证据时作为兜底。
  // 2026-12-20：不再回退 current_baseline.evidence——那是用户原话/基线证据，常含目标与动机，
  // 回退会把「想看懂概率报告不被误导」这类动机原话当成背景经验展示（真实 C 端反馈）。
  { key: 'background_experience', label: '背景经验', read: (u, c) => text(u.background_experience, u.background?.current_level, u.current_baseline?.level, c.level) },
  { key: 'pain_points', label: '过往卡点', read: (u, c) => text(Array.isArray(u.pain_points) ? u.pain_points.join('、') : u.pain_points, c.obstacle) },
  { key: 'time_horizon', label: '期望周期', read: (u, c) => text(u.success_criteria?.time_window, u.background?.expected_time, u.available_resources?.time_horizon, c.expected_time) },
  // 可用时间：sessionsLengthSource=default 是平台为排课静默落的 25 分钟，不是用户说过的可用时间——
  // 不展示任何具体时长（走「待补充」）；显式时长优先读主契约路径，legacy background 兜底。
  { key: 'time_per_session', label: '可用时间', read: (u, c) => {
    if (u.time_dimensions?.sessionsLengthSource === 'default') return '';
    return text(u.available_resources?.time_per_session, u.available_resources?.time_budget, u.background?.available_time, c.timePerDay);
  } },
  { key: 'success_criteria', label: '成功标准', read: (u) => text(u.success_criteria?.observable_result, u.success_criteria?.acceptance_check) }
];

/**
 * 学情画像三态（2026-11-17 真机 gc_1794926822072_rpp3pu7）：
 * 只有用户明确给出（或从用户回答可靠推出）的才是 done；系统默认/推断标 default，
 * 既不算进「已确认」进度，也不隐藏——用户能看到「当前按什么默认在规划」。
 */
export function resolveFieldStatus(
  key: string,
  value: string,
  u: GoalUnderstanding | Record<string, unknown>,
  currentStage: string
): GoalFieldStatus {
  if (!value) return 'todo';
  const uu = u as AnyRecord;
  switch (key) {
    case 'real_problem':
      // 面板优先展示 surface_goal（用户原话）；有原话就是用户已给出的问题，标 done。
      if (String(uu.surface_goal || '').trim()) return 'done';
      return uu.entry_state === 'focused' || String(uu.scenario || '').trim() ? 'done' : 'default';
    case 'background_experience': {
      // 2026-12-22 R14：后端从 clarification.baseline.known 派生的 background_experience 是用户
      // 真实经历（如「看过苏格拉底、柏拉图和尼采的短视频」），而派生的 current_baseline.level
      // 恒为 unknown（等级标签已退役）——不能再只看 level，否则真实背景会被误归「由导师为你安排」。
      if (pickText(uu.background_experience)) return 'done';
      const level = pickText(uu.current_baseline?.level, uu.background?.current_level);
      return level ? 'done' : 'default';
    }
    case 'time_per_session':
      // sessionsLengthSource=default 是平台静默落档的 25 分钟，不是用户给的时间：
      // 不可当成「已确认」，也不展示成「由导师先按默认填」的具体时长，统一归入「待补充」。
      return uu.time_dimensions?.sessionsLengthSource === 'default' ? 'todo' : 'done';
    case 'success_criteria':
      // 成功标准由系统提案，用户确认方案（ready/completed）后才算确认
      return currentStage === 'ready' || currentStage === 'completed' ? 'done' : 'default';
    default:
      return 'done';
  }
}

export function buildGoalUnderstandingFields(understanding: unknown, collected: unknown, stage: string): GoalUnderstandingField[] {
  const u = (understanding && typeof understanding === 'object' ? understanding : {}) as AnyRecord;
  const c = (collected && typeof collected === 'object' ? collected : {}) as AnyRecord;
  return GOAL_FIELD_DEFS.map((def) => {
    const value = normalizeFieldValue(def.read(u, c));
    return { key: def.key, label: def.label, value, status: resolveFieldStatus(def.key, value, u, stage) };
  });
}

export function goalStageIndexOf(stage: string, isCompleted: boolean): number {
  if (stage === 'completed' || stage === 'ready' || isCompleted) return 3;
  if (stage === 'proposing') return 2;
  return 1;
}

/** 三态分组 + 计数 + 阶段状态字；管理台只读展示直接用，C 端 useGoalLive 取 fields 同源。 */
export function summarizeGoalUnderstanding(
  understanding: unknown,
  collected: unknown,
  stage: string,
  opts: { isCompleted?: boolean } = {}
): GoalUnderstandingSummary {
  const u = (understanding && typeof understanding === 'object' ? understanding : {}) as AnyRecord;
  const fields = buildGoalUnderstandingFields(u, collected, stage);
  const doneFields = fields.filter((f) => f.status === 'done');
  const defaultFields = fields.filter((f) => f.status === 'default');
  const todoFields = fields.filter((f) => f.status === 'todo');
  const isCompleted = opts.isCompleted === true;
  const stageIndex = goalStageIndexOf(stage, isCompleted);
  const todoHeadLabel = stage === 'completed' || isCompleted ? '当时未收集' : stageIndex >= 2 ? '可选补充' : '待补充';
  const entryState: GoalEntryState = u.entry_state === 'exploratory' ? 'exploratory' : u.entry_state === 'focused' ? 'focused' : '';
  return {
    fields, doneFields, defaultFields, todoFields,
    filledCount: doneFields.length, defaultCount: defaultFields.length, missingCount: todoFields.length,
    totalFields: fields.length, stageIndex, todoHeadLabel, entryState,
  };
}

/** 阶段状态字：与 C 端 useGoalStageNav 的 2026-12-11 / 2026-11-17 两轮判据逐字一致。 */
export function resolveGoalStageLabel(
  summary: Pick<GoalUnderstandingSummary, 'missingCount' | 'defaultCount' | 'stageIndex'>,
  stage: string,
  opts: { generating?: boolean; isCompleted?: boolean; hasPath?: boolean } = {}
): string {
  if (opts.generating) return '生成中…';
  if (stage === 'completed' || opts.isCompleted) return opts.hasPath ? '路径已创建' : '本次未生成路径';
  if (summary.stageIndex === 3) return '可生成路径';
  if (summary.stageIndex === 2) return '方案确认中';
  if (summary.missingCount > 0 && summary.defaultCount > 0) return `还差 ${summary.missingCount} 项 · ${summary.defaultCount} 项默认`;
  if (summary.missingCount > 0) return `还差 ${summary.missingCount} 项关键信息`;
  if (summary.defaultCount > 0) return `${summary.defaultCount} 项默认待校准`;
  return '关键信息已收齐';
}
