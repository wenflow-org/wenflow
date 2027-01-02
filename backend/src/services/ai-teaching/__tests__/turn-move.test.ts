import {
  DEMONSTRATE_CONFUSED_STREAK,
  RESCUE_FRUSTRATED_STREAK,
  deriveTurnMoveSignals,
  detectLearnerRequest,
  resolveTurnMove,
} from '../turn-move';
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

describe('turn-move 仲裁', () => {
  describe('阈值纪律（不得下调）', () => {
    it('连续 confused 1 轮不示范，2 轮才示范', () => {
      expect(DEMONSTRATE_CONFUSED_STREAK).toBe(2);
      expect(resolveTurnMove({ confusedStreak: 1 }).move).toBe('phase_default');
      expect(resolveTurnMove({ confusedStreak: 2 }).move).toBe('demonstrate');
      expect(resolveTurnMove({ confusedStreak: 5 }).move).toBe('demonstrate');
    });

    it('连续挫败 1 轮不急救，2 轮才急救', () => {
      expect(RESCUE_FRUSTRATED_STREAK).toBe(2);
      expect(resolveTurnMove({ frustratedStreak: 1 }).move).toBe('phase_default');
      expect(resolveTurnMove({ frustratedStreak: 2 }).move).toBe('rescue');
    });
  });

  describe('优先级链 rescue → demonstrate → yield_check → yield_pace', () => {
    it('情绪急救压过「要例子」与「先别考」', () => {
      const decision = resolveTurnMove({
        precheck: makePrecheck({
          emotionalDistress: true,
          skipAssessmentRequest: true,
        }),
        previousStudentNeed: 'example',
        frustratedStreak: 3,
        confusedStreak: 3,
      });
      expect(decision.move).toBe('rescue');
      expect(decision.reason).toContain('emotionalDistress');
    });

    it('「先别考，但我要求先给例子」既示范又不出题', () => {
      const decision = resolveTurnMove({
        previousStudentNeed: 'example',
        precheck: makePrecheck({ skipAssessmentRequest: true }),
        emitCheckpoint: true,
      });
      expect(decision.move).toBe('demonstrate');
      expect(decision.learnerRequest).toBe('worked_example');
      // 「不考」与「要例子」正交：两个都要被兑现，不是二选一
      expect(decision.skipAssessmentRequested).toBe(true);
      expect(decision.expectsCheckpoint).toBe(false);
      expect(decision.checkpointDivergence).toBe(true);
    });

    it('学生要求先讲再考（模型判定 reclaimExplanationRequest）→ 走示范', () => {
      const decision = resolveTurnMove({
        precheck: { reclaimExplanationRequest: true } as never,
        learnerMessage: '先别考我，这步有点乱，你带我一步步理一下',
      });
      expect(decision.move).toBe('demonstrate');
      expect(decision.learnerRequest).toBe('worked_example');
    });

    it('没有判定时不再按学生原话猜「带我理一下」', () => {
      const decision = resolveTurnMove({
        precheck: null,
        learnerMessage: '先别考我，这步有点乱，你带我一步步理一下',
      });
      expect(decision.move).not.toBe('demonstrate');
      expect(decision.learnerRequest).toBe('none');
    });

    it('本课首个教学回合走示范（新概念起点）', () => {
      const decision = resolveTurnMove({ isFirstTeachingTurn: true });
      expect(decision.move).toBe('demonstrate');
      expect(decision.reason).toContain('首个教学回合');
    });

    it('上一回合过载走示范', () => {
      expect(resolveTurnMove({ previousLoadBand: 'overload' }).move).toBe('demonstrate');
      expect(resolveTurnMove({ previousLoadBand: 'hint' }).move).toBe('phase_default');
      expect(resolveTurnMove({ previousLoadBand: 'unknown' }).move).toBe('phase_default');
    });

    it('先别考 → yield_check，且不出题', () => {
      const decision = resolveTurnMove({
        precheck: makePrecheck({ skipAssessmentRequest: true }),
        emitCheckpoint: true,
      });
      expect(decision.move).toBe('yield_check');
      expect(decision.expectsCheckpoint).toBe(false);
      expect(decision.checkpointDivergence).toBe(true);
    });

    it('rescue 回合不再发检查点（硬闸接上 move：情绪急救轮不推进新知识点）', () => {
      const distressed = resolveTurnMove({
        precheck: makePrecheck({ emotionalDistress: true }),
        emitCheckpoint: true,
      });
      expect(distressed.move).toBe('rescue');
      expect(distressed.expectsCheckpoint).toBe(false);
      expect(distressed.hardGates.emitCheckpoint).toBe(false);
      expect(distressed.checkpointDivergence).toBe(true);

      const frustrated = resolveTurnMove({ frustratedStreak: 2, emitCheckpoint: true });
      expect(frustrated.move).toBe('rescue');
      expect(frustrated.hardGates.emitCheckpoint).toBe(false);
    });

    it('只有 rescue / yield_check 压检查点，demonstrate 与 yield_pace 不误伤', () => {
      const demonstrated = resolveTurnMove({ confusedStreak: 2, emitCheckpoint: true });
      expect(demonstrated.move).toBe('demonstrate');
      expect(demonstrated.hardGates.emitCheckpoint).toBe(true);
      expect(demonstrated.checkpointState).toBe('emit');

      const paced = resolveTurnMove({ precheck: makePrecheck({ paceRequest: true }), emitCheckpoint: true });
      expect(paced.move).toBe('yield_pace');
      expect(paced.hardGates.emitCheckpoint).toBe(true);
    });

    it('要求换节奏 → yield_pace，但仍按计划出题', () => {
      const decision = resolveTurnMove({
        precheck: makePrecheck({ paceRequest: true }),
        emitCheckpoint: true,
      });
      expect(decision.move).toBe('yield_pace');
      expect(decision.expectsCheckpoint).toBe(true);
      expect(decision.checkpointDivergence).toBe(false);
    });

    it('无信号 → phase_default，交还 lessonPhase', () => {
      const decision = resolveTurnMove({ precheck: makePrecheck() });
      expect(decision.move).toBe('phase_default');
      expect(decision.learnerRequest).toBe('none');
    });
  });

  describe('学生诉求识别', () => {
    it('precheck 缺失时不猜诉求', () => {
      expect(detectLearnerRequest(null)).toBe('none');
    });

    it('上一教师回合 studentNeed=example → 本轮按要例子处理', () => {
      expect(detectLearnerRequest(null, { previousStudentNeed: 'example' })).toBe('worked_example');
      expect(detectLearnerRequest(null, { previousStudentNeed: 'answer' })).toBe('none');
    });

    it('「带我一步步理」按要例子处理（复用阶段机判定）', () => {
      expect(detectLearnerRequest(null, { reclaimRequested: true })).toBe('worked_example');
    });

    it('反复求助（窗口内 ≥2 次）识别为 repeated_help', () => {
      expect(detectLearnerRequest(makePrecheck(), { helpSeekingCount: 2 })).toBe('repeated_help');
      expect(detectLearnerRequest(makePrecheck(), { helpSeekingCount: 1 })).toBe('none');
    });

    it('要例子优先于换节奏（动作更具体）', () => {
      expect(detectLearnerRequest(makePrecheck({ paceRequest: true }), {
        previousStudentNeed: 'example',
      })).toBe('worked_example');
    });

    it('「先别考」不参与动作枚举竞争（它与动作正交）', () => {
      expect(detectLearnerRequest(makePrecheck({ skipAssessmentRequest: true }))).toBe('none');
      const decision = resolveTurnMove({ precheck: makePrecheck({ skipAssessmentRequest: true }) });
      expect(decision.move).toBe('yield_check');
      expect(decision.skipAssessmentRequested).toBe(true);
    });

    it('索要答案与换节奏分别成档', () => {
      expect(detectLearnerRequest(makePrecheck({ answerSeeking: true }))).toBe('direct_answer');
      expect(detectLearnerRequest(makePrecheck({ paceRequest: true }))).toBe('pace');
    });
  });

  describe('检查点处境（与 move 正交）', () => {
    it('裁决回填优先于本轮出题', () => {
      const decision = resolveTurnMove({
        hasCheckpointVerdict: true,
        emitCheckpoint: true,
        pendingCheckpoint: true,
      });
      expect(decision.checkpointState).toBe('verdict');
    });

    it('有裁决的回合不出题也不算分歧（裁决轮本就不出题）', () => {
      const decision = resolveTurnMove({ hasCheckpointVerdict: true, emitCheckpoint: false });
      expect(decision.checkpointState).toBe('verdict');
      expect(decision.checkpointDivergence).toBe(false);
    });

    it('有待答检查点且未出题 → pending', () => {
      expect(resolveTurnMove({ pendingCheckpoint: true }).checkpointState).toBe('pending');
      expect(resolveTurnMove({}).checkpointState).toBe('none');
    });
  });

  describe('从会话消息派生信号', () => {
    const turn = (emotionalState: string, loadBand?: string) => ({
      role: 'assistant',
      analysis: { emotionalState, ...(loadBand ? { loadBand } : {}) },
    });
    const opening = { role: 'assistant', analysis: { openingMode: 'example-first' } };
    const user = { role: 'user' };

    it('开场欢迎语不算教学回合', () => {
      const derived = deriveTurnMoveSignals([user, opening]);
      expect(derived.isFirstTeachingTurn).toBe(true);
      expect(derived.confusedStreak).toBe(0);
    });

    it('连续 confused 只数最近一段', () => {
      const derived = deriveTurnMoveSignals([
        opening,
        turn('confused'),
        user,
        turn('neutral'),
        user,
        turn('confused'),
        user,
        turn('confused'),
      ]);
      expect(derived.confusedStreak).toBe(2);
      expect(derived.isFirstTeachingTurn).toBe(false);
    });

    it('取最近一个教师回合的 loadBand', () => {
      const derived = deriveTurnMoveSignals([
        turn('confused', 'overload'),
        user,
        turn('neutral', 'flow'),
      ]);
      expect(derived.previousLoadBand).toBe('flow');
    });

    it('空会话 → 首回合 + 无负荷读数', () => {
      const derived = deriveTurnMoveSignals([]);
      expect(derived).toEqual({
        confusedStreak: 0,
        previousLoadBand: null,
        previousStudentNeed: null,
        isFirstTeachingTurn: true,
      });
    });

    it('没有 analysis 的教师回合按空分析处理，不抛错', () => {
      const derived = deriveTurnMoveSignals([{ role: 'assistant' }]);
      expect(derived.confusedStreak).toBe(0);
      expect(derived.previousLoadBand).toBe(null);
    });
  });

  describe('Slice 1（TEACHING_ROUTING_V2）：当轮示范与击穿假懂', () => {
    afterEach(() => {
      delete process.env.TEACHING_ROUTING_V2;
    });

    it('exampleRequest=true 当轮直达 demonstrate（不滞后一轮）', () => {
      const decision = resolveTurnMove({ precheck: makePrecheck({ exampleRequest: true }) });
      expect(decision.learnerRequest).toBe('worked_example');
      expect(decision.move).toBe('demonstrate');
    });

    it('单轮 roteParaphrase 不触发 challenge；连续 2 轮才切入 challenge 并锁掌握晋升', () => {
      const first = resolveTurnMove({
        precheck: makePrecheck({ roteParaphrase: true }),
        roteParaphraseStreak: 0,
      });
      expect(first.move).toBe('phase_default');
      expect(first.signals.roteParaphraseStreak).toBe(1);
      expect(first.hardGates.lockMasteryPromotion).toBe(false);

      const second = resolveTurnMove({
        precheck: makePrecheck({ roteParaphrase: true }),
        roteParaphraseStreak: 1,
      });
      expect(second.move).toBe('challenge');
      expect(second.primaryDirective?.source).toBe('challenge');
      expect(second.hardGates.lockMasteryPromotion).toBe(true);
      expect(second.signals.roteParaphraseStreak).toBe(2);
    });

    it('TEACHING_ROUTING_V2=0 关闭 exampleRequest 与 challenge（A/B 对照开关）', () => {
      process.env.TEACHING_ROUTING_V2 = '0';
      const ex = resolveTurnMove({ precheck: makePrecheck({ exampleRequest: true }) });
      expect(ex.move).toBe('phase_default');
      const rote = resolveTurnMove({
        precheck: makePrecheck({ roteParaphrase: true }),
        roteParaphraseStreak: 2,
      });
      expect(rote.move).toBe('phase_default');
      expect(rote.hardGates.lockMasteryPromotion).toBe(false);
    });
  });
});
