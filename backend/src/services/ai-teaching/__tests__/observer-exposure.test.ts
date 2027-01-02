import { applyAnswerExposureCap } from '../transfer-evidence/exposure';
import {
  buildExposureLogFromT2Judge,
  matchT2JudgeForLearnerTurn,
} from '../transfer-evidence/observer-exposure';
import type { NormalizedTransferEvidence } from '../transfer-evidence/types';
import type { TurnObservationRecord } from '../teaching-observer.service';

const baseEvidence = {
  kcId: 'kc-1',
  conceptId: 'c-1',
  kcName: '测试要点',
  criterionId: 'cr-1',
  criterionText: '能说明原因',
  messageId: 10,
  quote: { messageId: 10, text: '测试原话', start: 0, end: 4, sha256: 'abc' },
  level: 'transfer',
  independence: 'spontaneous',
  correct: true,
  wrongConcept: false,
  confidence: 0.9,
  truthCardVersion: 'v1',
  truthCardSourceStatus: 'verified',
  status: 'active',
} as unknown as NormalizedTransferEvidence;

describe('observer-exposure (T2 替代旧词法 LCS)', () => {
  it('teacherRevealedAnswer=true → cap=told，剥夺独立与覆盖资格', () => {
    const log = buildExposureLogFromT2Judge({
      judge: {
        understanding: 0.4,
        loadBand: 'flow',
        roteParaphrase: true,
        causalReasoning: false,
        teacherRevealedAnswer: true,
        note: '上一轮老师已给出完整结论',
      },
      textLength: 40,
      quoteLength: 12,
      checkedTeacherMessageCount: 3,
    });
    expect(log.decisionSource).toBe('t2-observer');
    expect(log.cap).toBe('told');
    expect(log.semantic?.model).toBe('skill:teaching-observer');
    const capped = applyAnswerExposureCap(baseEvidence, log);
    expect(capped.independent).toBe(false);
    expect(capped.coveredEligible).toBe(false);
  });

  it('roteParaphrase=true 且无因果推理 → cap=cued，保留覆盖但降级独立性', () => {
    const log = buildExposureLogFromT2Judge({
      judge: {
        understanding: 0.3,
        loadBand: 'flow',
        roteParaphrase: true,
        causalReasoning: false,
        teacherRevealedAnswer: false,
      },
      textLength: 30,
      checkedTeacherMessageCount: 2,
    });
    expect(log.cap).toBe('cued');
    const capped = applyAnswerExposureCap(baseEvidence, log);
    expect(capped.independent).toBe(false);
    expect(capped.coveredEligible).toBe(true);
  });

  it('独立因果推理且老师未泄题 → cap=none，保留 spontaneous / independent', () => {
    const log = buildExposureLogFromT2Judge({
      judge: {
        understanding: 0.85,
        loadBand: 'flow',
        roteParaphrase: false,
        causalReasoning: true,
        teacherRevealedAnswer: false,
      },
      textLength: 50,
      checkedTeacherMessageCount: 2,
    });
    expect(log.cap).toBe('none');
    const capped = applyAnswerExposureCap(baseEvidence, log);
    expect(capped.independent).toBe(true);
    expect(capped.gateEligible).toBe(true);
  });

  it('matchT2JudgeForLearnerTurn 按学习者回合序号匹配，缺失时返回 null', () => {
    const obs = [
      { revision: 2, observation: { independentJudge: { understanding: null, loadBand: 'unknown', roteParaphrase: false, causalReasoning: false } } },
      { revision: 3, observation: { independentJudge: { understanding: 0.8, loadBand: 'flow', roteParaphrase: false, causalReasoning: true } } },
    ] as unknown as TurnObservationRecord[];
    expect(matchT2JudgeForLearnerTurn({ learnerMessageIndex: 1, observations: obs })?.understanding).toBe(0.8);
    expect(matchT2JudgeForLearnerTurn({ learnerMessageIndex: 5, observations: obs })).toBeNull();
    expect(matchT2JudgeForLearnerTurn({ learnerMessageIndex: -1, observations: obs })).toBeNull();
  });
});
