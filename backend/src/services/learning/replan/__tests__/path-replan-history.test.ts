import { appendReplanAfterSnapshot, readReplanAfterSnapshots } from '../path-replan-history';

const snap = (id: string) => ({
  id, pathId: 'lp_x', createdAt: '2026-12-19T00:00:00.000Z', reason: 'r', triggerSource: 'api', mode: 'overwrite',
  fromStageNumber: 1, stageNumbers: [1], priorTaskIds: [], pathEstimatedHours: 1, milestones: [], runId: 'run-1', stageNumber: 1, capturedAt: '2026-12-19T00:00:00.000Z',
});

describe('replan after-snapshots (append-only)', () => {
  it('read ignores malformed values and returns appended snapshots', () => {
    expect(readReplanAfterSnapshots({ replanAfterSnapshots: 'oops' })).toEqual([]);
    expect(readReplanAfterSnapshots({ replanAfterSnapshots: [null, {}, snap('s1')] })).toHaveLength(1);
  });

  it('append prepends newest snapshot and does not mutate the argument', () => {
    const base = { replanAfterSnapshots: [snap('s1')], other: 1 };
    const next = appendReplanAfterSnapshot(base, snap('s2'));
    expect(next.replanAfterSnapshots).toHaveLength(2);
    expect(readReplanAfterSnapshots(next).map((s) => s.id)).toEqual(['s2', 's1']);
    expect(base.replanAfterSnapshots).toHaveLength(1);
  });
});
