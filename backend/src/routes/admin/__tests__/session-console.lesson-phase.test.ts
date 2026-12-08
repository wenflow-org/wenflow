import { lessonPhaseView } from '../session-console.builders';

describe('session-console lessonPhaseView', () => {
  it('空值、非法 JSON 或缺失 lessonPhase 时返回 null', () => {
    expect(lessonPhaseView(null)).toBeNull();
    expect(lessonPhaseView('')).toBeNull();
    expect(lessonPhaseView('{not-json')).toBeNull();
    expect(lessonPhaseView(JSON.stringify({ other: 1 }))).toBeNull();
  });

  it('合法 teachingState.lessonPhase 透出阶段、弹性降级、退场/回收与推进轨迹', () => {
    const raw = JSON.stringify({
      lessonPhase: {
        version: 1,
        profile: 'compact',
        phase: 'build',
        phaseTurns: 1,
        totalTurns: 4,
        segment: 2,
        segments: [
          { index: 1, title: '段 1' },
          { index: 2, title: '段 2' },
        ],
        overloadDowngraded: true,
        scaffoldFaded: false,
        scaffoldReclaimed: true,
        challengesUpheld: 1,
        passedPhases: ['orient'],
        advanceCounts: { scaffold_faded: 1, scaffold_reclaimed: 1 },
        lastAdvance: {
          from: 'transfer',
          fromSegment: 2,
          to: 'build',
          toSegment: 2,
          reason: 'scaffold_reclaimed',
          totalTurns: 3,
        },
        advances: [
          {
            from: 'orient',
            fromSegment: 1,
            to: 'transfer',
            toSegment: 2,
            reason: 'scaffold_faded',
            totalTurns: 0,
          },
          {
            from: 'transfer',
            fromSegment: 2,
            to: 'build',
            toSegment: 2,
            reason: 'scaffold_reclaimed',
            totalTurns: 3,
          },
        ],
      },
    });

    expect(lessonPhaseView(raw)).toEqual({
      phase: 'build',
      label: '分段建构',
      profile: 'compact',
      segment: 2,
      segmentCount: 2,
      totalTurns: 4,
      overloadDowngraded: true,
      scaffoldFaded: false,
      scaffoldReclaimed: true,
      challengesUpheld: 1,
      passedPhases: ['orient'],
      advanceCounts: { scaffold_faded: 1, scaffold_reclaimed: 1 },
      lastAdvance: {
        from: 'transfer',
        fromSegment: 2,
        to: 'build',
        toSegment: 2,
        reason: 'scaffold_reclaimed',
        totalTurns: 3,
      },
      advances: [
        {
          from: 'orient',
          fromSegment: 1,
          to: 'transfer',
          toSegment: 2,
          reason: 'scaffold_faded',
          totalTurns: 0,
        },
        {
          from: 'transfer',
          fromSegment: 2,
          to: 'build',
          toSegment: 2,
          reason: 'scaffold_reclaimed',
          totalTurns: 3,
        },
      ],
    });
  });
});
