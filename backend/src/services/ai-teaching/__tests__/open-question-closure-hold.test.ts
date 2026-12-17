import { CLOSE_TURN_CAP, completionHoldReason } from '../lesson-phase';

describe('收束卡结构 hold：只认老师明确还在等回答', () => {
  it('老师本轮仍在等回答（close、未到 cap）→ awaiting-learner', () => {
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'close', phaseTurns: 1 })).toBe('awaiting-learner');
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'close', phaseTurns: CLOSE_TURN_CAP - 1 })).toBe('awaiting-learner');
  });

  it('没有待答 → 不 hold', () => {
    expect(completionHoldReason({ phase: 'close', phaseTurns: 1 })).toBeNull();
    expect(completionHoldReason({ awaitingLearnerResponse: false, phase: 'close', phaseTurns: 1 })).toBeNull();
  });

  it('到 CLOSE_TURN_CAP 仍可压这一轮；到 cap+1 后放行，保留 liveness 兜底', () => {
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'close', phaseTurns: CLOSE_TURN_CAP })).toBe('awaiting-learner');
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'close', phaseTurns: CLOSE_TURN_CAP + 1 })).toBeNull();
  });

  it('终检刚通过或学员明确要结束时，不被 hold 拦住', () => {
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'close', phaseTurns: 1, exitTicketJustPassed: true })).toBeNull();
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'close', phaseTurns: 1, endIntent: true })).toBeNull();
  });

  it('只作用于 close 阶段', () => {
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'build', phaseTurns: 1 })).toBeNull();
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: 'transfer', phaseTurns: 1 })).toBeNull();
    expect(completionHoldReason({ awaitingLearnerResponse: true, phase: null, phaseTurns: 1 })).toBeNull();
  });
});
