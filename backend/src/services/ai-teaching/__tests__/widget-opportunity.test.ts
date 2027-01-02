import { resolveWidgetOpportunity } from '../teaching-turn-engine.invocation';
import { isLegacyHtmlBoardEnabled } from '../teaching-board-design.service';

describe('resolveWidgetOpportunity', () => {
  const base = {
    routingV2Enabled: true,
    emitCheckpoint: false,
    pendingCheckpoint: false,
    hasCheckpointVerdict: false,
    previousTeachingAssistantCount: 1,
    phase: 'build',
    phaseProfile: 'compact',
    turnDirectiveSource: 'lessonPhase',
    roteParaphrase: false,
    hasTaskMaterial: true,
    taskType: 'diagnose',
    recentMessages: [] as Array<{ role?: string; figures?: unknown[] }>,
  };

  it('首轮、orient、close、情绪急救、检查点及冷却窗口内一律返回 null', () => {
    expect(resolveWidgetOpportunity({ ...base, previousTeachingAssistantCount: 0 })).toBeNull();
    expect(resolveWidgetOpportunity({ ...base, phase: 'orient' })).toBeNull();
    expect(resolveWidgetOpportunity({ ...base, phase: 'close' })).toBeNull();
    expect(resolveWidgetOpportunity({ ...base, turnDirectiveSource: 'emotionalDistress' })).toBeNull();
    expect(resolveWidgetOpportunity({ ...base, emitCheckpoint: true })).toBeNull();
    expect(resolveWidgetOpportunity({ ...base, pendingCheckpoint: true })).toBeNull();
    expect(resolveWidgetOpportunity({ ...base, hasCheckpointVerdict: true })).toBeNull();
    expect(resolveWidgetOpportunity({
      ...base,
      recentMessages: [
        { role: 'assistant', figures: [{ board: false, spec: { interactiveBoard: { kind: 'criteria-matrix' } } }] },
        { role: 'user' },
        { role: 'assistant', figures: [] },
      ],
    })).toBeNull();
  });

  it('challenge / roteParaphrase / dialogue 优先建议 viewpoint-clash', () => {
    expect(resolveWidgetOpportunity({ ...base, turnDirectiveSource: 'challenge' })?.preferredKind).toBe('viewpoint-clash');
    expect(resolveWidgetOpportunity({ ...base, roteParaphrase: true })?.preferredKind).toBe('viewpoint-clash');
    expect(resolveWidgetOpportunity({ ...base, phaseProfile: 'dialogue', hasTaskMaterial: false })?.preferredKind).toBe('viewpoint-clash');
  });

  it('有材料且任务为 diagnose/deconstruct/acquire 时建议 criteria-matrix', () => {
    expect(resolveWidgetOpportunity({ ...base, taskType: 'diagnose' })?.preferredKind).toBe('criteria-matrix');
    expect(resolveWidgetOpportunity({ ...base, taskType: 'deconstruct' })?.preferredKind).toBe('criteria-matrix');
    expect(resolveWidgetOpportunity({ ...base, taskType: 'acquire' })?.preferredKind).toBe('criteria-matrix');
    expect(resolveWidgetOpportunity({ ...base, hasTaskMaterial: false, taskType: 'diagnose' })).toBeNull();
  });

  it('routingV2Enabled=false 时返回 null', () => {
    expect(resolveWidgetOpportunity({ ...base, routingV2Enabled: false })).toBeNull();
  });
});

describe('isLegacyHtmlBoardEnabled', () => {
  it('默认关闭手写 Legacy HTML 白板，显式传 1/true/on/yes 开启', () => {
    expect(isLegacyHtmlBoardEnabled(undefined)).toBe(false);
    expect(isLegacyHtmlBoardEnabled('')).toBe(false);
    expect(isLegacyHtmlBoardEnabled('0')).toBe(false);
    expect(isLegacyHtmlBoardEnabled('false')).toBe(false);
    expect(isLegacyHtmlBoardEnabled('1')).toBe(true);
    expect(isLegacyHtmlBoardEnabled('true')).toBe(true);
    expect(isLegacyHtmlBoardEnabled('on')).toBe(true);
    expect(isLegacyHtmlBoardEnabled('yes')).toBe(true);
  });
});
