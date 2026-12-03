import {
  adjudicateGoalTriageByDecisionModel,
  applyDecisionTriageOverlay,
} from '../goal-clarification-gate';

describe('goal-clarification-gate decision triage', () => {
  it('解析 blockingNeed / stoppingScope / readyToPropose，异常返回 null', async () => {
    const verdict = await adjudicateGoalTriageByDecisionModel(
      { userMessage: '我最近焦虑得完全学不下去', proposedStage: 'understanding' },
      {
        decideImpl: jest.fn().mockResolvedValue({
          answers: {
            blockingNeed: { choice: 'emotional', confidence: 0.91 },
            stoppingScope: { choice: 'class', confidence: 0.8 },
            readyToPropose: { type: 'noul', noul: 0.1 },
          },
        }),
      },
    );
    expect(verdict).toEqual({
      blockingNeed: 'emotional',
      blockingConfidence: 0.91,
      stoppingScope: 'class',
      readyToProposeProb: 0.1,
    });

    const err = await adjudicateGoalTriageByDecisionModel(
      { userMessage: 'hi' },
      { decideImpl: jest.fn().mockRejectedValue(new Error('timeout')) },
    );
    expect(err).toBeNull();
  });

  it('高置信度（>=0.85）叠层：写入 blockingNeed 并将过早 propose 降级为 ask', () => {
    const base = {
      userVisible: '给你方案',
      internal: {
        core: { stage: 'proposing' },
        ext: {
          goalConversation: {
            nextAction: 'propose',
            clarification: { blockingNeed: 'none' },
          },
        },
      },
    };
    const overlaid = applyDecisionTriageOverlay(base as any, {
      blockingNeed: 'emotional',
      blockingConfidence: 0.9,
      stoppingScope: 'class',
      readyToProposeProb: 0.1,
    });
    expect((overlaid.internal!.ext!.goalConversation as any).clarification.blockingNeed).toBe('emotional');
    expect((overlaid.internal!.ext!.goalConversation as any).nextAction).toBe('ask');

    // 中低置信度或 null 不改动
    const untouched = applyDecisionTriageOverlay(base as any, null);
    expect(untouched).toBe(base);
  });
});
