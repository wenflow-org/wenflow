import {
  arbitrateTurnPrecheck,
  enforceMasteryPromotionLock,
} from '../teaching-precheck-arbiter';
import type { TeachingPrecheck } from '../../../skills/teaching-turn/types';

function makePrecheck(overrides: Partial<TeachingPrecheck> = {}): TeachingPrecheck {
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
    ...overrides,
  };
}

describe('teaching-precheck-arbiter', () => {
  describe('硬闸控制位（hardGates）', () => {
    it('skipAssessmentRequest=true 时代码直接压低 emitCheckpoint=false', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({ skipAssessmentRequest: true, skipAssessmentConfidence: 0.96 }),
        baseEmitCheckpoint: true,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
      });
      expect(result.hardGates.emitCheckpoint).toBe(false);
    });

    it('masteryClaim=true 时锁定 mastered 晋升，但不压制 emitCheckpoint', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({ masteryClaim: true, masteryConfidence: 0.95 }),
        baseEmitCheckpoint: true,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
      });
      expect(result.hardGates.lockMasteryPromotion).toBe(true);
      expect(result.hardGates.emitCheckpoint).toBe(true);
    });

    it('visualIssue=true 且有任务材料时置位 materialVisibilityIssue=true；无材料时不置位', () => {
      const withMaterial = arbitrateTurnPrecheck({
        precheck: makePrecheck({ visualIssue: true, visualConfidence: 0.95 }),
        baseEmitCheckpoint: false,
        hasTaskMaterial: true,
        baseMaterialVisibilityIssue: false,
      });
      expect(withMaterial.hardGates.materialVisibilityIssue).toBe(true);

      const withoutMaterial = arbitrateTurnPrecheck({
        precheck: makePrecheck({ visualIssue: true, visualConfidence: 0.95 }),
        baseEmitCheckpoint: false,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
      });
      expect(withoutMaterial.hardGates.materialVisibilityIssue).toBe(false);
    });

    it('precheck=null 时不改变既有控制位', () => {
      const result = arbitrateTurnPrecheck({
        precheck: null,
        baseEmitCheckpoint: true,
        hasTaskMaterial: true,
        baseMaterialVisibilityIssue: false,
      });
      expect(result.hardGates).toEqual({
        emitCheckpoint: true,
        materialVisibilityIssue: false,
        lockMasteryPromotion: false,
      });
      expect(result.primaryDirective).toBeNull();
    });
  });

  describe('唯一对话姿态主指令（primaryDirective 优先级链）', () => {
    it('checkpointVerdict / exitTicketVerdict 优先级最高，压过其余所有信号', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({
          emotionalDistress: true,
          answerSeeking: true,
          perfunctory: true,
        }),
        baseEmitCheckpoint: false,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
        checkpointVerdict: { passed: false, detail: '缺少要点' },
        lessonPhaseDirective: '按阶段讲第1段',
      });
      expect(result.primaryDirective?.source).toBe('verdict');
    });

    it('emotionalDistress 压过 answerSeeking / perfunctory / lessonPhase', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({
          emotionalDistress: true,
          answerSeeking: true,
          perfunctory: true,
        }),
        baseEmitCheckpoint: false,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
        lessonPhaseDirective: '按阶段讲第1段',
      });
      expect(result.primaryDirective?.source).toBe('emotionalDistress');
    });

    it('answerSeeking 压过 perfunctory / lessonPhase', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({
          answerSeeking: true,
          perfunctory: true,
        }),
        baseEmitCheckpoint: false,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
        lessonPhaseDirective: '按阶段讲第1段',
      });
      expect(result.primaryDirective?.source).toBe('answerSeeking');
    });

    it('perfunctory 压过 lessonPhase', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({ perfunctory: true }),
        baseEmitCheckpoint: false,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
        lessonPhaseDirective: '按阶段讲第1段',
      });
      expect(result.primaryDirective?.source).toBe('perfunctory');
    });

    it('无更高优先级信号时透传 lessonPhase.directive', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck(),
        baseEmitCheckpoint: false,
        hasTaskMaterial: false,
        baseMaterialVisibilityIssue: false,
        lessonPhaseDirective: '  点名部件并抛二选一预测  ',
      });
      expect(result.primaryDirective).toEqual({
        source: 'lessonPhase',
        directive: '点名部件并抛二选一预测',
      });
    });
  });

  describe('schemaChange 主指令（2026-12-04 spike）', () => {
    it('schemaChangeRequest=true 时下发「假设版/板书不动」指令', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({ schemaChangeRequest: true, schemaChangeConfidence: 0.95 }),
        baseEmitCheckpoint: true,
        hasTaskMaterial: true,
        baseMaterialVisibilityIssue: false,
      });
      expect(result.primaryDirective?.source).toBe('schemaChange');
      expect(result.primaryDirective?.directive).toContain('假设版');
      expect(result.primaryDirective?.directive).toContain('板书');
    });

    it('代码裁决优先于 schemaChange（作答结论不能被结构护栏挤掉）', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({ schemaChangeRequest: true, schemaChangeConfidence: 0.95 }),
        baseEmitCheckpoint: true,
        hasTaskMaterial: true,
        baseMaterialVisibilityIssue: false,
        checkpointVerdict: { passed: false },
      });
      expect(result.primaryDirective?.source).toBe('verdict');
    });

    it('schemaChange 优先于 lessonPhase（阶段指令不能盖掉口径护栏）', () => {
      const result = arbitrateTurnPrecheck({
        precheck: makePrecheck({ schemaChangeRequest: true, schemaChangeConfidence: 0.95 }),
        baseEmitCheckpoint: false,
        hasTaskMaterial: true,
        baseMaterialVisibilityIssue: false,
        lessonPhaseDirective: '本段只讲第 2 步。',
      });
      expect(result.primaryDirective?.source).toBe('schemaChange');
    });
  });

  describe('enforceMasteryPromotionLock', () => {
    it('locked=true 时拦截新增 mastered，保留本轮前已 mastered 的点', () => {
      const existing = [
        { kcId: 'kc-1', name: '概念A', status: 'mastered' as const },
        { kcId: 'kc-2', name: '概念B', status: 'learning' as const },
        { name: '概念C', status: 'learning' as const },
      ];
      const candidates = [
        { kcId: 'kc-1', name: '概念A', status: 'mastered' as const, progress: 100 },
        { kcId: 'kc-2', name: '概念B', status: 'mastered' as const, progress: 95 },
        { name: '概念C', status: 'mastered' as const, progress: 88 },
        { name: '概念D', status: 'learning' as const, progress: 50 },
      ];
      const lockedResult = enforceMasteryPromotionLock(existing, candidates, true);
      expect(lockedResult).toEqual([
        { kcId: 'kc-1', name: '概念A', status: 'mastered', progress: 100 },
        { kcId: 'kc-2', name: '概念B', status: 'learning', progress: 75 },
        { name: '概念C', status: 'learning', progress: 75 },
        { name: '概念D', status: 'learning', progress: 50 },
      ]);
    });

    it('locked=false 时原样返回', () => {
      const candidates = [{ name: '概念B', status: 'mastered' as const, progress: 100 }];
      expect(enforceMasteryPromotionLock([], candidates, false)).toBe(candidates);
    });
  });
});
