import type { TeachingPrecheck, TeachingTurnKnowledgePoint } from '../../skills/teaching-turn/types';

export type TurnDirectiveSource =
  | 'verdict'
  | 'schemaChange'
  | 'emotionalDistress'
  | 'answerSeeking'
  | 'perfunctory'
  | 'lessonPhase';

export interface TurnPrimaryDirective {
  source: TurnDirectiveSource;
  directive: string;
}

export interface TurnPrecheckHardGates {
  emitCheckpoint: boolean;
  materialVisibilityIssue: boolean;
  lockMasteryPromotion: boolean;
}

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

export const SCHEMA_CHANGE_DIRECTIVE =
  '学生本轮要求改变本课已定的结构（列义/列序/行的先后/步骤先后）：不要把变更说成已经生效。'
  + '板书是基准；先明确一句「这是假设版，板书不动」，再用一句话点出假设版的关键差别，然后回到板上主线，'
  + '不要因为假设推演丢掉本段进度。'
  + '不得用「板子只是底稿/参照」「按对话里那版」把两套口径说成并存。';

export const ACTIVE_HYPOTHETICAL_DIRECTIVE =
  '本课正处于假设推演态：板书仍是基准，调整版只能当作假设讲，不要说成已生效；'
  + '引用顺序时按板上标签走（「板上第1步…」），假设版另用「假设版」措辞。';

export interface TurnPrecheckArbitrationResult {
  hardGates: TurnPrecheckHardGates;
  primaryDirective: TurnPrimaryDirective | null;
}

const MASTERY_LOCK_PROGRESS_CAP = 75;

/**
 * 代码级前置优先级仲裁器：
 * 1) 硬闸直接改控制位（不靠写小作文求大模型）：
 *    - skipAssessmentRequest → 压 emitCheckpoint = false；
 *    - visualIssue（有材料时）→ 置 materialVisibilityIssue = true 解除图文互锁；
 *    - masteryClaim → 锁死不晋升 mastered（不压制 emitCheckpoint）。
 * 2) 对话姿态只留 1 条最高优先级主指令：
 *    checkpointVerdict / exitTicketVerdict > emotionalDistress > answerSeeking > perfunctory > lessonPhase.directive。
 */
export function arbitrateTurnPrecheck(
  input: TurnPrecheckArbitrationInput
): TurnPrecheckArbitrationResult {
  const precheck = input.precheck ?? null;

  const hardGates: TurnPrecheckHardGates = {
    emitCheckpoint: precheck?.skipAssessmentRequest === true ? false : input.baseEmitCheckpoint,
    materialVisibilityIssue: input.baseMaterialVisibilityIssue
      || (input.hasTaskMaterial && precheck?.visualIssue === true),
    lockMasteryPromotion: precheck?.masteryClaim === true,
  };

  let primaryDirective: TurnPrimaryDirective | null = null;
  if (input.exitTicketVerdict || input.checkpointVerdict) {
    primaryDirective = {
      source: 'verdict',
      directive: '先按系统代码裁决如实给出本轮作答结论（通过/未通过及缺漏要点），再继续后续引导。',
    };
  } else if (precheck?.schemaChangeRequest === true) {
    // 单点下发（2026-12-04 spike）：只在仲裁器里给这一条，提示词里不再写同义规则，
    // 避免两处文案互相稀释，也避免长提示词把它压成第 N 条平级建议。
    primaryDirective = {
      source: 'schemaChange',
      directive: SCHEMA_CHANGE_DIRECTIVE,
    };
  } else if (input.activeHypothetical === true) {
    // 跨轮延续：学员本轮没再提「改」，但上一回合的假设态仍有效。
    primaryDirective = {
      source: 'schemaChange',
      directive: ACTIVE_HYPOTHETICAL_DIRECTIVE,
    };
  } else if (precheck?.emotionalDistress === true) {
    primaryDirective = {
      source: 'emotionalDistress',
      directive: '本轮优先情绪急救：先正面回应他具体卡住的那句话（不要泛泛说“这很正常/谁都会这样”），降低当前步长并给一个必能完成的小动作，本轮不推进新知识点。',
    };
  } else if (precheck?.answerSeeking === true) {
    primaryDirective = {
      source: 'answerSeeking',
      directive: '学生本轮直接索要答案：拒给最终答案与答案键，改给一条定位卡点的最小线索或半步支架，把最后一步留给学生完成。',
    };
  } else if (precheck?.perfunctory === true) {
    primaryDirective = {
      source: 'perfunctory',
      directive: '学生本轮为敷衍短答：不要顺着直接推进新内容，先给一句轻承接并抛一个低门槛二选一或微确认动作拉回主动思考。',
    };
  } else if (typeof input.lessonPhaseDirective === 'string' && input.lessonPhaseDirective.trim().length > 0) {
    primaryDirective = {
      source: 'lessonPhase',
      directive: input.lessonPhaseDirective.trim(),
    };
  }

  return { hardGates, primaryDirective };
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
