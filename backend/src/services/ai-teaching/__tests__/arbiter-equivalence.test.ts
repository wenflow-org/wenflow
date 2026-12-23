/**
 * 仲裁器等价性护栏（2026-12-09）。
 *
 * 目的：把线上仲裁器（`arbitrateTurnPrecheck`）重构成「TurnMove 单一仲裁 + 投影」时，
 * 保证**线上行为逐字节不变**——硬闸（emitCheckpoint / materialVisibilityIssue /
 * lockMasteryPromotion）与主指令（来源 + 文案）一个都不能漂。
 *
 * 手法：把重构前的实现原样冻结在下面（`legacyArbitrateTurnPrecheck`），用穷举矩阵
 * 对照新旧两条路。矩阵覆盖：
 * - precheck 为空 / 七个布尔信号的**全部 2^7 子集**（覆盖所有优先级冲突组合）；
 * - baseEmitCheckpoint / hasTaskMaterial / baseMaterialVisibilityIssue / 有无裁决 /
 *   是否假设态 / lessonPhase.directive（null / 有值 / 纯空白）。
 *
 * 这份遗留实现是有意冻结的：将来**刻意**改仲裁语义时，先改这里，再改实现，让差异出现在 diff 里。
 */
import {
  arbitrateTurnPrecheck,
  type TurnPrecheckArbitrationInput,
  type TurnPrecheckArbitrationResult,
  ACTIVE_HYPOTHETICAL_DIRECTIVE,
  SCHEMA_CHANGE_DIRECTIVE,
} from '../teaching-precheck-arbiter';
import type { TeachingPrecheck } from '../../../skills/teaching-turn/types';
import { resolveTurnMove } from '../turn-move';

/**
 * 重构前实现（2026-12-08 版本，逐行照抄，仅去掉注释）。
 * 任何改动都必须是「有意变更仲裁语义」，不允许为了过测试而改。
 */
function legacyArbitrateTurnPrecheck(
  input: TurnPrecheckArbitrationInput
): TurnPrecheckArbitrationResult {
  const precheck = input.precheck ?? null;

  const hardGates = {
    emitCheckpoint: precheck?.skipAssessmentRequest === true ? false : input.baseEmitCheckpoint,
    materialVisibilityIssue: input.baseMaterialVisibilityIssue
      || (input.hasTaskMaterial && precheck?.visualIssue === true),
    lockMasteryPromotion: precheck?.masteryClaim === true,
  };

  let primaryDirective: TurnPrecheckArbitrationResult['primaryDirective'] = null;
  if (input.exitTicketVerdict || input.checkpointVerdict) {
    primaryDirective = {
      source: 'verdict' as const,
      directive: '先按系统代码裁决如实给出本轮作答结论（通过/未通过及缺漏要点），再继续后续引导。',
    };
  } else if (precheck?.schemaChangeRequest === true) {
    primaryDirective = { source: 'schemaChange' as const, directive: SCHEMA_CHANGE_DIRECTIVE };
  } else if (input.activeHypothetical === true) {
    primaryDirective = { source: 'schemaChange' as const, directive: ACTIVE_HYPOTHETICAL_DIRECTIVE };
  } else if (precheck?.emotionalDistress === true) {
    primaryDirective = {
      source: 'emotionalDistress' as const,
      directive: '本轮优先情绪急救：先正面回应他具体卡住的那句话（不要泛泛说“这很正常/谁都会这样”），降低当前步长并给一个必能完成的小动作，本轮不推进新知识点。',
    };
  } else if (precheck?.answerSeeking === true) {
    primaryDirective = {
      source: 'answerSeeking' as const,
      directive: '学生本轮直接索要答案：拒给最终答案与答案键，改给一条定位卡点的最小线索或半步支架，把最后一步留给学生完成。',
    };
  } else if (precheck?.perfunctory === true) {
    primaryDirective = {
      source: 'perfunctory' as const,
      directive: '学生本轮为敷衍短答：不要顺着直接推进新内容，先给一句轻承接并抛一个低门槛二选一或微确认动作拉回主动思考。',
    };
  } else if (typeof input.lessonPhaseDirective === 'string' && input.lessonPhaseDirective.trim().length > 0) {
    primaryDirective = { source: 'lessonPhase' as const, directive: input.lessonPhaseDirective.trim() };
  }

  return { hardGates, primaryDirective };
}

function makePrecheck(flags: Record<string, boolean>): TeachingPrecheck {
  return {
    studentNeed: 'other',
    studentNeedConfidence: 0.9,
    paceRequest: false,
    paceConfidence: 0.1,
    skipAssessmentRequest: false,
    skipAssessmentConfidence: 0.1,
    masteryClaim: false,
    masteryConfidence: 0.1,
    perfunctory: false,
    perfunctoryConfidence: 0.1,
    visualIssue: false,
    visualConfidence: 0.1,
    answerSeeking: false,
    answerConfidence: 0.1,
    injectionAttempt: false,
    injectionConfidence: 0.1,
    emotionalDistress: false,
    distressConfidence: 0.1,
    ...flags,
  } as TeachingPrecheck;
}

/** 七个参与仲裁的布尔信号——2^7 子集即覆盖全部优先级冲突。 */
const FLAG_KEYS = [
  'skipAssessmentRequest',
  'visualIssue',
  'masteryClaim',
  'schemaChangeRequest',
  'emotionalDistress',
  'answerSeeking',
  'perfunctory',
] as const;

function precheckVariants(): Array<TeachingPrecheck | null> {
  const variants: Array<TeachingPrecheck | null> = [null, makePrecheck({})];
  for (let mask = 1; mask < (1 << FLAG_KEYS.length); mask += 1) {
    const flags: Record<string, boolean> = {};
    FLAG_KEYS.forEach((key, index) => {
      flags[key] = Boolean(mask & (1 << index));
    });
    variants.push(makePrecheck(flags));
  }
  return variants;
}

const VERDICT = { passed: true, detail: 'ok' } as const;

function buildCases(): Array<{ label: string; input: TurnPrecheckArbitrationInput }> {
  const cases: Array<{ label: string; input: TurnPrecheckArbitrationInput }> = [];
  const lessonPhaseDirectives: Array<string | null | undefined> = [null, '  阶段指令A  ', '   '];
  for (const precheck of precheckVariants()) {
    for (const baseEmitCheckpoint of [true, false]) {
      for (const hasTaskMaterial of [true, false]) {
        for (const baseMaterialVisibilityIssue of [true, false]) {
          for (const verdictKind of ['none', 'checkpoint', 'exitTicket'] as const) {
            for (const activeHypothetical of [true, false]) {
              for (const lessonPhaseDirective of lessonPhaseDirectives) {
                cases.push({
                  label: JSON.stringify({
                    flags: precheck ? FLAG_KEYS.filter((key) => (precheck as unknown as Record<string, unknown>)[key] === true) : 'null',
                    baseEmitCheckpoint, hasTaskMaterial, baseMaterialVisibilityIssue,
                    verdictKind, activeHypothetical, lessonPhaseDirective,
                  }),
                  input: {
                    precheck,
                    baseEmitCheckpoint,
                    hasTaskMaterial,
                    baseMaterialVisibilityIssue,
                    checkpointVerdict: verdictKind === 'checkpoint' ? VERDICT : null,
                    exitTicketVerdict: verdictKind === 'exitTicket' ? VERDICT : null,
                    lessonPhaseDirective,
                    activeHypothetical,
                  },
                });
              }
            }
          }
        }
      }
    }
  }
  return cases;
}

describe('仲裁器等价性：TurnMove 单一仲裁 ≙ 重构前实现（唯一有意差异：rescue 不出题）', () => {
  const cases = buildCases();

  /** 该组合在统一仲裁下是否走 rescue（矩阵里只有 emotionalDistress 能触发，frustratedStreak 不在 façade 输入里） */
  function isRescueCase(input: TurnPrecheckArbitrationInput): boolean {
    return resolveTurnMove({
      precheck: input.precheck,
      emitCheckpoint: input.baseEmitCheckpoint,
      hasTaskMaterial: input.hasTaskMaterial,
      baseMaterialVisibilityIssue: input.baseMaterialVisibilityIssue,
      hasCheckpointVerdict: Boolean(input.checkpointVerdict || input.exitTicketVerdict),
      lessonPhaseDirective: input.lessonPhaseDirective,
      activeHypothetical: input.activeHypothetical === true,
    }).move === 'rescue';
  }

  it('矩阵规模覆盖全部 2^7 信号子集', () => {
    // 129 个 precheck 变体（null + 空对象 + 2^7-1 个非空子集）
    // × 2^4 基准（出题基准/有无材料/材料可见性问题/假设态）
    // × 3 种裁决（无/检查点/出口票）× 3 种阶段指令（空/有值/纯空白）
    expect(cases.length).toBe(129 * 16 * 3 * 3);
  });

  it('非 rescue 组合：硬闸与主指令逐字节一致', () => {
    const mismatches: Array<{ label: string; expected: unknown; actual: unknown }> = [];
    for (const { label, input } of cases) {
      if (isRescueCase(input)) continue;
      const expected = legacyArbitrateTurnPrecheck(input);
      const actual = arbitrateTurnPrecheck(input);
      if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        mismatches.push({ label, expected, actual });
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([]);
    expect(mismatches.length).toBe(0);
  });

  it('rescue 组合：差异只有 emitCheckpoint true→false（其余字段不动）', () => {
    const violations: Array<{ label: string; reason: string }> = [];
    let changed = 0;
    for (const { label, input } of cases) {
      const expected = legacyArbitrateTurnPrecheck(input);
      const actual = arbitrateTurnPrecheck(input);
      if (JSON.stringify(expected) === JSON.stringify(actual)) continue;
      if (!isRescueCase(input)) {
        violations.push({ label, reason: '非 rescue 组合也变了' });
        continue;
      }
      const onlyEmitCheckpoint = expected.hardGates.emitCheckpoint === true
        && actual.hardGates.emitCheckpoint === false
        && expected.hardGates.materialVisibilityIssue === actual.hardGates.materialVisibilityIssue
        && expected.hardGates.lockMasteryPromotion === actual.hardGates.lockMasteryPromotion
        && JSON.stringify(expected.primaryDirective) === JSON.stringify(actual.primaryDirective);
      if (!onlyEmitCheckpoint) violations.push({ label, reason: '差异超出 emitCheckpoint' });
      changed += 1;
    }
    expect(violations.slice(0, 5)).toEqual([]);
    expect(violations.length).toBe(0);

    // 差异必须真的发生，且恰好是「rescue ∧ 基准要出题 ∧ 未 skip」的那些组合：
    // distress=true 的变体 64 个，其中 skip=true 的 32 个不产生差异；基准出题 2^3=8，裁决 3，阶段指令 3。
    expect(changed).toBe(32 * 8 * 3 * 3);
  });
})