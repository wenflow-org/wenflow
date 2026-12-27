/**
 * Goal 对话的输出一致性护栏（2026-11-26）。
 *
 * 背景：大模型的**具体表述**天然不稳定——同一份结构化方案，回复里可能自称「五站」却
 * 随手数出 1+2+2+1=6 个部分；成功标准里写「五段主线」，弹窗大纲却是 5 个阶段；未采集
 * 时间时又把平台默认值写成「未明确，按每次 25 分钟默认」灌进画像。这些不是提示词能逐条
 * 修干净的（换措辞/换模型都会复发），所以把**结构当唯一真值**，在出参口做确定性收敛：
 *
 *  1. 阶段总数：以 `confirmedProposal.key_stages` 为准，改写模型自报的「共 N 个阶段 / N 站」；
 *  2. 成功标准：把「N 段主线 / N 个阶段 / N 站」改成真实阶段数（「N 段原文选段」不动）；
 *  3. 快选：确认类（含「就按五站走」）一律剔除；文本完全重复的合并；
 *  4. 时间假设：`sessionsLengthSource === 'default'` 时，删掉模型写进画像的「未明确/默认」
 *     时间文案——默认值只供排课内部使用，不冒充用户提供的信息。
 *
 * 只改**可核对的数量与假设**，不重写正文观点；无法核对的内容原样保留。
 */
import { logger } from '../../utils/logger';
import {
  runTransformHooksSync,
  type SyncTransformHook,
} from '../../core/lifecycle-hooks';

export interface GoalQuickReply {
  text: string;
  icon?: string;
}

interface GoalOutputInput {
  reply: string;
  quickReplies: GoalQuickReply[];
  understanding: Record<string, unknown>;
  confirmedProposal: Record<string, unknown> | null | undefined;
  stage: string;
}

export interface GoalOutputReconcileNotes {
  stageCount: number | null;
  replyCountsRewritten: number;
  criteriaCountsRewritten: number;
  quickRepliesDropped: number;
  defaultTimeRemoved: boolean;
}

const CN_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};
const CN_NUMERALS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const NUM = '(?:[0-9０-９]+|[一二三四五六七八九十两]+)';

function parseCount(raw: string): number | null {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (/^[0-9０-９]+$/.test(text)) {
    const n = Number(text.replace(/[０-９]/g, (ch) => String('０１２３４５６７８９'.indexOf(ch))));
    return Number.isFinite(n) ? n : null;
  }
  if (text === '十') return 10;
  if (text.length === 2 && text.startsWith('十')) return 10 + (CN_DIGITS[text[1]] ?? 0);
  if (text.length === 2 && text.endsWith('十')) return (CN_DIGITS[text[0]] ?? 0) * 10;
  if (text.length === 1) return CN_DIGITS[text] ?? null;
  return null;
}

function formatCount(n: number): string {
  return n >= 0 && n <= 10 ? CN_NUMERALS[n] : String(n);
}

/** 保持模型原句的数字风格：Arabic 进 Arabic 出，中文进中文出。 */
function formatLike(original: string, n: number): string {
  return /^[0-9０-９]+$/.test(original) ? String(n) : formatCount(n);
}

/**
 * 阶段总数：以结构化 key_stages 为准（至少 1 段即可核对——单点概念可以只有一站）。
 * 0 段 = 没有可核对的结构，返回 null 不做改写。
 */
export function resolveProposalStageCount(proposal: Record<string, unknown> | null | undefined): number | null {
  const rawStages = proposal?.key_stages;
  const stages = Array.isArray(rawStages) ? rawStages : [];
  const count = stages.filter((item: unknown) => typeof item === 'string' && item.trim().length > 0).length;
  return count >= 1 ? count : null;
}

/**
 * 改写正文里「自报总数」的句子：
 *   共 5 个阶段 / 一共五站 / 这么一来是五站 / 全课 4 段
 * 不动「第 3 站」「拆成两站」「前四站」这类**部分/序数**表达——那些是内容结构，
 * 改了反而会把「分成两块」改成「分成四块」。
 */
export function reconcileReplyStageCount(reply: string, stageCount: number | null): { text: string; changed: number } {
  if (!stageCount) return { text: reply, changed: 0 };
  let changed = 0;
  const totalPattern = new RegExp(
    `(共|一共|总共|合计|全课|整体|这么一来是|这么一来就是)(\\s*)(${NUM})(\\s*)(个)?(阶段|站|段(?!原文|选段|阅读))`,
    'g',
  );
  const text = String(reply || '').replace(totalPattern, (match, prefix, sp1, num, sp2, ge, unit) => {
    const n = parseCount(num);
    if (n === null || n === stageCount) return match;
    changed += 1;
    return `${prefix}${sp1}${formatLike(num, stageCount)}${sp2}${ge ?? ''}${unit}`;
  });
  return { text, changed };
}

/** 成功标准里的「N 段主线 / N 个阶段 / N 站」→ 真实阶段数；「N 段原文选段」保持不动。 */
export function reconcileSuccessCriteriaCount(
  understanding: Record<string, unknown>,
  stageCount: number | null,
): { understanding: Record<string, unknown>; changed: number } {
  if (!stageCount || !understanding?.success_criteria) return { understanding, changed: 0 };
  let changed = 0;
  const rewrite = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    return value.replace(
      new RegExp(`(${NUM})(\\s*)(个)?(阶段|站|段)(\\s*)(主线|主干|主要脉络)`, 'g'),
      (match, num, sp1, ge, unit, sp2, tail) => {
        const n = parseCount(num);
        if (n === null || n === stageCount) return match;
        changed += 1;
        return `${formatLike(num, stageCount)}${sp1}${ge ?? ''}${unit}${sp2}${tail}`;
      },
    );
  };
  const sc = understanding.success_criteria as Record<string, unknown>;
  const next = {
    ...understanding,
    success_criteria: {
      ...sc,
      observable_result: rewrite(sc.observable_result),
      acceptance_check: rewrite(sc.acceptance_check),
    },
  };
  return { understanding: next, changed };
}

/**
 * 确认类快选单一真理源（合并原 goal-conversation.parser 与 output-consistency 双份正则）：
 * 既覆盖「就按这个/此方案/你建议的」「方向对/没错/可以」，也覆盖「就按五站走」等带数量的放行语。
 */
export const PROPOSAL_CONFIRM_CHIP_PATTERN =
  /(就按|直接按|按)(这个|这版|这样|此方案|这个方案|你的|你说的|你建议的)|^(就按|直接按|按).{0,18}(走|排|来|办|开始)$|^(确认|确定|同意|可以|行|好的?|没问题|就这(?:么|样)|生成|开始吧)|方向(对|没错|可以)|(?:^|[，,、\s])确认(?:[，,、\s]|$)/;

/** 该快选是否在表达「确认/放行方案」 */
export function isProposalConfirmChip(text: string): boolean {
  return PROPOSAL_CONFIRM_CHIP_PATTERN.test(String(text ?? '').trim());
}

function normalizeChipText(text: string): string {
  return String(text || '').replace(/[\s，,。.、；;：:！!？?]/g, '').toLowerCase();
}

/**
 * proposing 阶段快选：确认项归界面确认条；文本重复的合并。
 * 只在 proposing 生效——其它阶段的快选是正常动作。
 */
export function reconcileProposingQuickReplies(
  quickReplies: GoalQuickReply[],
  stage: string,
): { quickReplies: GoalQuickReply[]; dropped: number } {
  if (stage !== 'proposing') return { quickReplies, dropped: 0 };
  const seen = new Set<string>();
  const kept: GoalQuickReply[] = [];
  for (const item of quickReplies) {
    const text = String(item?.text || '').trim();
    if (!text) continue;
    if (isProposalConfirmChip(text)) continue;
    const key = normalizeChipText(text);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ ...item, text });
  }
  return { quickReplies: kept, dropped: quickReplies.length - kept.length };
}

/**
 * 时间假设：用户没给时长（source=default）时，模型写进画像的「未明确，按每次 N 分钟默认」
 * 不是用户信息，删掉；内部 `sessionsLengthMin` 保留给排课。
 */
export function stripDefaultTimeClaim(understanding: Record<string, unknown>): { understanding: Record<string, unknown>; removed: boolean } {
  const timeDimensions = understanding?.time_dimensions as Record<string, unknown> | null | undefined;
  const source = timeDimensions?.sessionsLengthSource;
  if (source !== 'default') return { understanding, removed: false };
  // 只删「明显是平台默认值」的文案，不能按 source=default 无条件删：time_per_session 仍是
  // orchestration/goal.yaml 路由给 Path 的字段，删空会把排课默认时长也一起断掉。
  const looksDefault = (value: unknown) =>
    typeof value === 'string'
    && (/(默认|未明确|未提及|暂按|平台先按)/.test(value) || /^(?:每次\s*)?25\s*分钟$/.test(value.trim()));
  let removed = false;
  const next: Record<string, unknown> = { ...understanding };
  if (understanding?.available_resources && typeof understanding.available_resources === 'object') {
    const res = { ...(understanding.available_resources as Record<string, unknown>) };
    if (looksDefault(res.time_per_session)) {
      delete res.time_per_session;
      removed = true;
    }
    if (looksDefault(res.time_budget)) {
      delete res.time_budget;
      removed = true;
    }
    next.available_resources = res;
  }
  if (understanding?.background && typeof understanding.background === 'object') {
    const bg = { ...(understanding.background as Record<string, unknown>) };
    if (looksDefault(bg.available_time)) {
      delete bg.available_time;
      removed = true;
    }
    next.background = bg;
  }
  return { understanding: next, removed };
}

interface GoalReconcileState {
  reply: string;
  quickReplies: GoalQuickReply[];
  understanding: Record<string, unknown>;
  notes: GoalOutputReconcileNotes;
}

interface GoalReconcileHookContext {
  stage: string;
  stageCount: number | null;
}

export type GoalOutputConsistencyHook = SyncTransformHook<GoalReconcileHookContext, GoalReconcileState>;

export const GOAL_OUTPUT_CONSISTENCY_HOOKS: readonly GoalOutputConsistencyHook[] = [
  {
    id: 'goal.reply-stage-count',
    stage: 'goal',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 10,
    failMode: 'open',
    run: (ctx, state) => {
      const reply = reconcileReplyStageCount(state.reply, ctx.stageCount);
      if (reply.changed <= 0) return { action: 'pass' };
      return {
        action: 'rewrite',
        reason: `replyCountsRewritten=${reply.changed}`,
        value: {
          ...state,
          reply: reply.text,
          notes: { ...state.notes, replyCountsRewritten: reply.changed },
        },
      };
    },
  },
  {
    id: 'goal.success-criteria-count',
    stage: 'goal',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 20,
    failMode: 'open',
    run: (ctx, state) => {
      const criteria = reconcileSuccessCriteriaCount(state.understanding, ctx.stageCount);
      if (criteria.changed <= 0) return { action: 'pass' };
      return {
        action: 'rewrite',
        reason: `criteriaCountsRewritten=${criteria.changed}`,
        value: {
          ...state,
          understanding: criteria.understanding,
          notes: { ...state.notes, criteriaCountsRewritten: criteria.changed },
        },
      };
    },
  },
  {
    id: 'goal.proposing-quick-replies',
    stage: 'goal',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 30,
    failMode: 'open',
    run: (ctx, state) => {
      const chips = reconcileProposingQuickReplies(state.quickReplies, ctx.stage);
      if (chips.dropped <= 0) return { action: 'pass' };
      return {
        action: 'rewrite',
        reason: `quickRepliesDropped=${chips.dropped}`,
        value: {
          ...state,
          quickReplies: chips.quickReplies,
          notes: { ...state.notes, quickRepliesDropped: chips.dropped },
        },
      };
    },
  },
  {
    id: 'goal.strip-default-time-claim',
    stage: 'goal',
    phase: 'afterModel',
    role: 'rewrite',
    priority: 40,
    failMode: 'open',
    run: (_ctx, state) => {
      const time = stripDefaultTimeClaim(state.understanding);
      if (!time.removed) return { action: 'pass' };
      return {
        action: 'rewrite',
        reason: 'defaultTimeRemoved',
        value: {
          ...state,
          understanding: time.understanding,
          notes: { ...state.notes, defaultTimeRemoved: true },
        },
      };
    },
  },
];

export function reconcileGoalConversationOutput(input: GoalOutputInput): {
  reply: string;
  quickReplies: GoalQuickReply[];
  understanding: Record<string, unknown>;
  notes: GoalOutputReconcileNotes;
} {
  const stageCount = resolveProposalStageCount(input.confirmedProposal);
  const initialState: GoalReconcileState = {
    reply: input.reply,
    quickReplies: input.quickReplies,
    understanding: input.understanding,
    notes: {
      stageCount,
      replyCountsRewritten: 0,
      criteriaCountsRewritten: 0,
      quickRepliesDropped: 0,
      defaultTimeRemoved: false,
    },
  };
  const { value } = runTransformHooksSync(
    GOAL_OUTPUT_CONSISTENCY_HOOKS,
    { stage: input.stage, stageCount },
    initialState,
    {
      onError: (hook, error) => {
        logger.warn('[skill:goal-conversation] 输出一致性 Hook 执行失败（按放行处理）', {
          hookId: hook.id,
          error: error instanceof Error ? error.message : String(error),
        });
      },
    },
  );
  const { notes } = value;
  if (notes.replyCountsRewritten || notes.criteriaCountsRewritten || notes.quickRepliesDropped || notes.defaultTimeRemoved) {
    logger.info('[skill:goal-conversation] 输出一致性收敛', notes);
  }
  return {
    reply: value.reply,
    quickReplies: value.quickReplies,
    understanding: value.understanding,
    notes,
  };
}
