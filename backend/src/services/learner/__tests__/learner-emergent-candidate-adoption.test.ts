/**
 * A10（学习者决定版）多 case：可展示候选状态、学习者显式采纳、replan 输入只带学习者已采纳。
 */
const mockListBoard = jest.fn();
const mockListGraph = jest.fn();
const mockBuildGraphView = jest.fn();
const mockListVerified = jest.fn();
const mockRecordReview = jest.fn();
jest.mock('../emergent-kc-promotion', () => ({
  listEmergentCandidateBoard: (...a: unknown[]) => mockListBoard(...a),
  listVerifiedCandidateKcs: (...a: unknown[]) => mockListVerified(...a),
  recordEmergentCandidateReview: (...a: unknown[]) => mockRecordReview(...a),
}));
jest.mock('../concept-graph.service', () => ({ conceptGraphService: { buildGraphView: (...a: unknown[]) => mockBuildGraphView(...a) } }));
jest.mock('../emergent-candidate-graph.service', () => ({
  listEmergentCandidateGraph: (...a: unknown[]) => mockListGraph(...a),
}));
jest.mock('../../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
import {
  acceptLearnerEmergentCandidates,
  isLearnerAcceptedReview,
  listLearnerAcceptedCandidateKcs,
  listLearnerAdoptableCandidates,
} from '../learner-emergent-candidate-adoption.service';

function boardItem(candidateId: string, review?: Record<string, unknown> | null) {
  return { candidateId, review: review ?? null };
}
function graphItem(candidateId: string, overrides: Record<string, unknown> = {}) {
  return {
    candidateId, label: '候选 ' + candidateId, claim: '主张 ' + candidateId, kind: 'new_knowledge_point',
    quote: '这是一段足够长的学习者原话 ' + candidateId, sessionId: 's1', taskId: 't1',
    anchorKc: '锚点', anchorNodeId: null, anchorNodeLabel: null, ...overrides,
  };
}
beforeEach(() => { jest.clearAllMocks(); mockListBoard.mockResolvedValue({ items: [], counts: {} }); mockListGraph.mockResolvedValue([]); mockBuildGraphView.mockResolvedValue({ nodes: [{ id: 'k1', label: '主干 KC' }] }); mockRecordReview.mockResolvedValue({}); mockListVerified.mockResolvedValue([]); });

describe('listLearnerAdoptableCandidates（多 case）', () => {
  it('未审校→pending；学习者已验证→accepted；教师已验证→pending；拒绝/暂缓/缺图/缺 quote 不展示', async () => {
    mockListBoard.mockResolvedValue({ items: [
      boardItem('c1'),
      boardItem('c2', { decision: 'verified', reviewerRole: 'learner', reviewerId: 'u1' }),
      boardItem('c3', { decision: 'verified', reviewerRole: 'teacher', reviewerId: 't1' }),
      boardItem('c4', { decision: 'rejected', reviewerRole: 'teacher' }),
      boardItem('c5', { decision: 'deferred', reviewerRole: 'teacher' }),
      boardItem('c6'),
      boardItem('c7'),
    ] });
    mockListGraph.mockResolvedValue([
      graphItem('c1', { anchorNodeId: 'k1', anchorNodeLabel: '主干 KC' }), graphItem('c2'), graphItem('c3'),
      graphItem('c4'), graphItem('c5'), graphItem('c7', { quote: '' }),
    ]);
    const items = await listLearnerAdoptableCandidates('u1', 'p1');
    expect(items.map((i) => [i.candidateId, i.state])).toEqual([['c1', 'pending'], ['c2', 'accepted'], ['c3', 'pending']]);
    expect(items[0].anchorNodeLabel).toBe('主干 KC');
    expect(mockListGraph).toHaveBeenCalledWith('u1', { pathId: 'p1', anchorNodes: [{ id: 'k1', label: '主干 KC' }], limit: 30 });
    expect(mockBuildGraphView).toHaveBeenCalledWith('u1', { pathId: 'p1' });
  });
  it('空 path/user 或空候选列表安全返回空数组', async () => {
    expect(await listLearnerAdoptableCandidates('', 'p1')).toEqual([]);
    expect(await listLearnerAdoptableCandidates('u1', '')).toEqual([]);
    expect(await listLearnerAdoptableCandidates('u1', 'p1')).toEqual([]);
  });
});

describe('acceptLearnerEmergentCandidates（多 case）', () => {
  it('只记录未拒绝候选；已由学习者采纳幂等；重复 id 去重；未知/拒绝进 skipped', async () => {
    mockListBoard.mockResolvedValue({ items: [
      boardItem('c1'),
      boardItem('c2', { decision: 'verified', reviewerRole: 'learner', reviewerId: 'u1' }),
      boardItem('c3', { decision: 'rejected', reviewerRole: 'teacher' }),
    ] });
    const out = await acceptLearnerEmergentCandidates({ userId: 'u1', pathId: 'p1', candidateIds: ['c1', 'c1', 'c2', 'c3', 'missing'] });
    expect(out.accepted).toEqual(['c1', 'c2']);
    expect(out.skipped).toEqual([{ candidateId: 'c3', reason: 'review-rejected' }, { candidateId: 'missing', reason: 'candidate-not-found' }]);
    expect(mockRecordReview).toHaveBeenCalledTimes(1);
    expect(mockRecordReview).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u1', pathId: 'p1', candidateId: 'c1', decision: 'verified', reviewerId: 'u1', reviewerRole: 'learner', eventId: 'kcrev:learner:p1:c1',
    }));
  });
  it('记录失败 → accept-failed，不把该条算 accepted', async () => {
    mockListBoard.mockResolvedValue({ items: [boardItem('c1'), boardItem('c2')] });
    mockRecordReview.mockImplementation(async (input: { candidateId: string }) => { if (input.candidateId === 'c1') throw new Error('DB_DOWN'); return {}; });
    const out = await acceptLearnerEmergentCandidates({ userId: 'u1', pathId: 'p1', candidateIds: ['c1', 'c2'] });
    expect(out.accepted).toEqual(['c2']);
    expect(out.skipped).toEqual([{ candidateId: 'c1', reason: 'accept-failed' }]);
  });
  it('缺 context 不写库', async () => {
    const out = await acceptLearnerEmergentCandidates({ userId: '', pathId: 'p1', candidateIds: ['c1'] });
    expect(out.accepted).toEqual([]);
    expect(mockRecordReview).not.toHaveBeenCalled();
  });
});

describe('listLearnerAcceptedCandidateKcs（多 case）', () => {
  it('只带学习者本人 verified 的候选；教师 verified/未审校不带', async () => {
    mockListBoard.mockResolvedValue({ items: [
      boardItem('c1', { decision: 'verified', reviewerRole: 'learner' }),
      boardItem('c2', { decision: 'verified', reviewerRole: 'teacher' }),
      boardItem('c3'),
    ] });
    mockListVerified.mockResolvedValue([{ candidateId: 'c1' }, { candidateId: 'c2' }, { candidateId: 'c3' }]);
    expect(await listLearnerAcceptedCandidateKcs('u1', 'p1')).toEqual([{ candidateId: 'c1' }]);
    expect(mockListVerified).toHaveBeenCalledWith('u1', { pathId: 'p1' });
  });
  it('没有学习者已采纳候选 → 不读取 candidateKcs（空数组）', async () => {
    mockListBoard.mockResolvedValue({ items: [boardItem('c1', { decision: 'verified', reviewerRole: 'teacher' })] });
    expect(await listLearnerAcceptedCandidateKcs('u1', 'p1')).toEqual([]);
    expect(mockListVerified).not.toHaveBeenCalled();
  });
  it('isLearnerAcceptedReview 只信 decision+reviewerRole，不按 reviewerId 猜', () => {
    expect(isLearnerAcceptedReview({ decision: 'verified', reviewerRole: 'learner' })).toBe(true);
    expect(isLearnerAcceptedReview({ decision: 'verified', reviewerRole: 'teacher' })).toBe(false);
    expect(isLearnerAcceptedReview({ decision: 'deferred', reviewerRole: 'learner' })).toBe(false);
    expect(isLearnerAcceptedReview(null)).toBe(false);
  });
});
