import { buildTeachingClosureProposal } from '../teaching-closure-proposal';
import type { LessonReport } from '../lesson-contract';

function report(overrides: Partial<LessonReport> = {}): LessonReport {
  return {
    met: true,
    coveredKcs: ['区分前提与结论', '识别支撑关系'],
    missingKcs: [],
    independentKcs: ['区分前提与结论'],
    independentCount: 1,
    requiredIndependent: 2,
    reasons: [],
    generatedAt: '2026-12-10T00:00:00.000Z',
    teachingTurns: 8,
    evidence: [],
    branch: { active: null, patchesUsed: 0, offTopicTurns: 0, examplesUsed: 0 },
    parkingLot: [],
    ...overrides,
  } as LessonReport;
}

describe('buildTeachingClosureProposal（收束确认卡）', () => {
  it('写清覆盖内容与独立证据，给出接受/拒绝两端', () => {
    const proposal = buildTeachingClosureProposal({ revision: 12, lessonReport: report() });
    expect(proposal.kind).toBe('lesson-complete');
    expect(proposal.title).toBe('这一节可以结了');
    expect(proposal.revision).toBe(12);
    expect(proposal.acceptLabel).toBe('完成并结算');
    expect(proposal.declineLabel).toBe('再练一会儿');
    expect(proposal.lines.join('\n')).toContain('区分前提与结论');
    expect(proposal.lines.join('\n')).toContain('1/2');
  });

  it('独立证据超过最低要求时只报个数，不写成 2/1', () => {
    const proposal = buildTeachingClosureProposal({
      revision: 6,
      lessonReport: report({ independentCount: 2, requiredIndependent: 1 }),
    });
    const line = proposal.lines.find((item) => item.includes('独立答对')) || '';
    expect(line).toContain('2 个核心点');
    expect(line).not.toContain('2/1');
  });

  it('课末终检通过会写进面板', () => {
    const proposal = buildTeachingClosureProposal({
      revision: 3,
      lessonReport: report(),
      exitTicket: { asked: true, passed: true },
    });
    expect(proposal.lines.some((line) => line.includes('终检已通过'))).toBe(true);
  });

  it('报告缺失时用看板已掌握项兜底，至少保留一句“可以再练”的出口', () => {
    const proposal = buildTeachingClosureProposal({
      revision: 1,
      lessonReport: null,
      coveredKcs: ['核心概念 A'],
    });
    expect(proposal.lines[0]).toContain('核心概念 A');
    expect(proposal.lines[proposal.lines.length - 1]).toContain('再练');
  });

  it('revision 归一化为非负整数（前端按它去重）', () => {
    expect(buildTeachingClosureProposal({ revision: -3 }).revision).toBe(0);
    expect(buildTeachingClosureProposal({ revision: 2.9 }).revision).toBe(2);
  });
});
