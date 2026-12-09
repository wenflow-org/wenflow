/**
 * 代码级前置仲裁器（2026-12-09 起是**纯投影**，规则住在 `turn-move.ts`）。
 *
 * 历史：这里曾自己维护一套 if/else（硬闸三条 + 主指令七级优先级），而 `turn-move.ts` 又
 * 把同一批信号算了一遍做影子——两套规则并存，改一处不会带动另一处，影子数据里看到的「分歧」
 * 有一部分其实是规则集不一致。现在收敛成：`resolveTurnMove` 是唯一判定源，本文件只做
 * 输入映射与结果投影，对外签名保持不变（调用方无需改）。
 *
 * 为什么还留着这个文件：`enforceMasteryPromotionLock`（知识点的 mastered 晋升锁）属于
 * 落点执行而非仲裁；以及外部（含测试）按这个路径引用常量与仲裁入口。
 */
import type { TeachingPrecheck, TeachingTurnKnowledgePoint } from '../../skills/teaching-turn/types';
import { resolveTurnMove } from './turn-move';
import type { TurnPrimaryDirective, TurnPrecheckHardGates } from './turn-move';

export type {
  TurnDirectiveSource,
  TurnPrimaryDirective,
  TurnPrecheckHardGates,
} from './turn-move';
export { SCHEMA_CHANGE_DIRECTIVE, ACTIVE_HYPOTHETICAL_DIRECTIVE } from './turn-move';

export interface TurnPrecheckArbitrationInput {
  precheck?: TeachingPrecheck | null;
  baseEmitCheckpoint: boolean;
  hasTaskMaterial: boolean;
  baseMaterialVisibilityIssue: boolean;
  checkpointVerdict?: { passed: boolean; detail?: string | null; correctAnswer?: string | null } | null;
  exitTicketVerdict?: { passed: boolean; detail?: string | null; correctAnswer?: string | null } | null;
  lessonPhaseDirective?: string | null;
  /** 上一回合异步判定命中、且状态仍有效：本课处于假设推演态（板书仍是基准）。 */
  activeHypothetical?: boolean;
}

export interface TurnPrecheckArbitrationResult {
  hardGates: TurnPrecheckHardGates;
  primaryDirective: TurnPrimaryDirective | null;
}

const MASTERY_LOCK_PROGRESS_CAP = 75;

/**
 * 投影：把 TurnMove 的一次判定压成「三个硬闸 + 一条主指令」。
 *
 * 只喂判定真正需要的信号；move 专用的连续读数（frustratedStreak / confusedStreak 等）不在这里
 * 派生——需要完整判定的调用方（teaching-turn-shared）直接调 `resolveTurnMove`。
 */
export function arbitrateTurnPrecheck(
  input: TurnPrecheckArbitrationInput
): TurnPrecheckArbitrationResult {
  const decision = resolveTurnMove({
    precheck: input.precheck,
    emitCheckpoint: input.baseEmitCheckpoint,
    hasTaskMaterial: input.hasTaskMaterial,
    baseMaterialVisibilityIssue: input.baseMaterialVisibilityIssue,
    hasCheckpointVerdict: Boolean(input.checkpointVerdict || input.exitTicketVerdict),
    lessonPhaseDirective: input.lessonPhaseDirective,
    activeHypothetical: input.activeHypothetical === true,
  });
  return { hardGates: decision.hardGates, primaryDirective: decision.primaryDirective };
}

function pointIdentityKey(point: { kcId?: string; name?: string }): string {
  const kcId = typeof point.kcId === 'string' ? point.kcId.trim() : '';
  if (kcId) return `kc:${kcId}`;
  return `name:${String(point.name || '').trim().toLowerCase()}`;
}

/**
 * 当本轮仅出现口头掌握宣称（masteryClaim=true）时，代码锁死新增 mastered 晋升；
 * 本轮前已经处于 mastered 的点保持不变。
 */
export function enforceMasteryPromotionLock(
  existingPoints: ReadonlyArray<Pick<TeachingTurnKnowledgePoint, 'kcId' | 'name' | 'status'>>,
  candidatePoints: TeachingTurnKnowledgePoint[],
  locked: boolean
): TeachingTurnKnowledgePoint[] {
  if (!locked || candidatePoints.length === 0) return candidatePoints;

  const alreadyMastered = new Set<string>();
  for (const point of existingPoints) {
    if (point.status === 'mastered') {
      alreadyMastered.add(pointIdentityKey(point));
    }
  }

  return candidatePoints.map((point) => {
    if (point.status !== 'mastered') return point;
    if (alreadyMastered.has(pointIdentityKey(point))) return point;
    return {
      ...point,
      status: 'learning',
      progress: Math.min(Number(point.progress) || 0, MASTERY_LOCK_PROGRESS_CAP),
    };
  });
}