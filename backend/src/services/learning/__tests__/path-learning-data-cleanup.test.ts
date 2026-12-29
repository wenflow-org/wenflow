/**
 * P1-10 回归：删除路径时 review:completed / review:warmup 是用户级复习历史，
 * 只解除 pathId 归属、不得随路径删除（review-plan / 质量指标仍按 userId 读取）。
 */
import {
  cleanupPathLearningData,
  PATH_SCOPED_PROJECTION_SCOPES,
  REVIEW_HISTORY_EVIDENCE_TYPES,
} from '../path-learning-data-cleanup';

type EvidenceRow = { id: string; pathId: string | null; evidenceType: string };
type Where = { pathId?: string; evidenceType?: { in?: readonly string[]; notIn?: readonly string[] } };

function makeTx(initialEvidence: EvidenceRow[]) {
  const evidence = initialEvidence.map((row) => ({ ...row }));
  const matchesType = (row: EvidenceRow, where: Where): boolean => {
    if (where.evidenceType?.in && !where.evidenceType.in.includes(row.evidenceType)) return false;
    if (where.evidenceType?.notIn && where.evidenceType.notIn.includes(row.evidenceType)) return false;
    return true;
  };
  const tx = {
    memory_traces: { updateMany: jest.fn(async () => ({ count: 3 })) },
    concept_edges: { deleteMany: jest.fn(async () => ({ count: 4 })) },
    learner_projections: { deleteMany: jest.fn(async () => ({ count: 2 })) },
    learner_evidence: {
      updateMany: jest.fn(async ({ where, data }: { where: Where; data: { pathId: null } }) => {
        const hits = evidence.filter((row) => row.pathId === where.pathId && matchesType(row, where));
        for (const row of hits) row.pathId = data.pathId;
        return { count: hits.length };
      }),
      deleteMany: jest.fn(async ({ where }: { where: Where }) => {
        const hits = evidence.filter((row) => row.pathId === where.pathId && matchesType(row, where));
        for (const row of hits) evidence.splice(evidence.indexOf(row), 1);
        return { count: hits.length };
      }),
    },
  };
  return { tx, evidence };
}

describe('cleanupPathLearningData：复习历史保留（P1-10）', () => {
  it('review:completed / review:warmup 仅置空 pathId 保留，其余 path 证据照常删除', async () => {
    const { tx, evidence } = makeTx([
      { id: 'review-completed', pathId: 'lp-1', evidenceType: 'review:completed' },
      { id: 'review-warmup', pathId: 'lp-1', evidenceType: 'review:warmup' },
      { id: 'lesson-completed', pathId: 'lp-1', evidenceType: 'lesson:completed' },
      { id: 'other-path-review', pathId: 'lp-2', evidenceType: 'review:completed' },
    ]);

    const result = await cleanupPathLearningData(
      tx as unknown as Parameters<typeof cleanupPathLearningData>[0],
      'lp-1',
    );

    expect(tx.learner_evidence.updateMany).toHaveBeenCalledWith({
      where: { pathId: 'lp-1', evidenceType: { in: [...REVIEW_HISTORY_EVIDENCE_TYPES] } },
      data: { pathId: null },
    });
    expect(tx.learner_evidence.deleteMany).toHaveBeenCalledWith({
      where: { pathId: 'lp-1', evidenceType: { notIn: [...REVIEW_HISTORY_EVIDENCE_TYPES] } },
    });

    expect(tx.learner_projections.deleteMany).toHaveBeenCalledWith({
      where: { pathId: 'lp-1', scope: { in: [...PATH_SCOPED_PROJECTION_SCOPES] } },
    });
    expect(PATH_SCOPED_PROJECTION_SCOPES).toEqual(
      expect.arrayContaining(['path', 'teaching', 'beliefs', 'review', 'transfer-evidence-job']),
    );
    expect(tx.learner_projections.deleteMany).toHaveBeenCalledWith({
      where: { pathId: 'lp-1', scope: 'retention-probe' },
    });
    expect(result.retentionProbesDeleted).toBe(2);

    expect(result.evidenceDetached).toBe(2);
    expect(result.evidenceDeleted).toBe(1);
    expect(evidence).toHaveLength(3);
    expect(evidence.find((row) => row.id === 'review-completed')).toMatchObject({ pathId: null });
    expect(evidence.find((row) => row.id === 'review-warmup')).toMatchObject({ pathId: null });
    expect(evidence.find((row) => row.id === 'lesson-completed')).toBeUndefined();
    expect(evidence.find((row) => row.id === 'other-path-review')).toMatchObject({ pathId: 'lp-2' });
  });
});
