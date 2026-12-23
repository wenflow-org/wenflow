/**
 * A10 学习者决定：aiTeachingAPI 上 adoptable / learner-accept 两个方法的契约 & fail-open。
 * 契约：GET /api/ai-teaching/emergent-candidates/adoptable?pathId= → { success, data:{ items } }
 *       POST /api/ai-teaching/emergent-candidates/learner-accept { pathId, candidateIds } → { success, data:{ accepted } }
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../utils/api', () => ({ default: { get: apiMock.get, post: apiMock.post }, AI_REQUEST_TIMEOUT: 1000 }));
vi.mock('../../utils/sse', () => ({ streamSsePost: vi.fn() }));
vi.mock('../teachingFinalizeReliable', () => ({ runFinalizeSessionReliably: vi.fn() }));

import { aiTeachingAPI, acceptEmergentCandidates, listAdoptableEmergentCandidates } from '../aiTeaching';

const rawItem = {
  candidateId: ' cand-1 ',
  label: ' 边际成本 ',
  claim: '多生产一单位增加的成本',
  kind: 'new_knowledge_point',
  quote: '老师，边际成本是不是只算材料费？',
  sessionId: 'sess-1',
  taskId: 'task-1',
  anchorKc: '成本曲线',
  anchorNodeId: 'node-cost',
  anchorNodeLabel: '成本曲线',
  state: 'pending',
};

describe('aiTeachingAPI A10 adoptable / learner-accept 契约', () => {
  beforeEach(() => {
    apiMock.get.mockReset();
    apiMock.post.mockReset();
  });

  it('listAdoptableEmergentCandidates：GET adoptable 带 pathId，解包 data.items 并规范化空白/字段缺省', async () => {
    apiMock.get.mockResolvedValue({
      success: true,
      data: {
        items: [
          rawItem,
          { ...rawItem, candidateId: 'cand-2', label: '价格歧视', state: 'accepted', anchorNodeId: null, anchorNodeLabel: null, anchorKc: null },
          { ...rawItem, candidateId: 'cand-3', label: '待定状态', state: 'weird' },
          { candidateId: '', label: '无 id' },
          { candidateId: 'no-label' },
          null,
        ],
        count: 3,
      },
    });

    const items = await aiTeachingAPI.listAdoptableEmergentCandidates(' path-1 ');

    expect(apiMock.get).toHaveBeenCalledWith('/ai-teaching/emergent-candidates/adoptable', { params: { pathId: 'path-1' } });
    expect(items.map((item) => item.candidateId)).toEqual(['cand-1', 'cand-2', 'cand-3']);
    expect(items[0]).toMatchObject({ label: '边际成本', state: 'pending', anchorNodeId: 'node-cost', anchorNodeLabel: '成本曲线' });
    expect(items[1]).toMatchObject({ state: 'accepted', anchorKc: null, anchorNodeId: null, anchorNodeLabel: null });
    expect(items[2].state).toBe('pending'); // 未知 state 一律按待选，不能当已采纳
  });

  it('listAdoptableEmergentCandidates：无 pathId 不发请求；请求失败返回 []（fail-open，不抛错）', async () => {
    expect(await aiTeachingAPI.listAdoptableEmergentCandidates('   ')).toEqual([]);
    expect(apiMock.get).not.toHaveBeenCalled();

    apiMock.get.mockRejectedValueOnce({ message: 'network down' });
    await expect(aiTeachingAPI.listAdoptableEmergentCandidates('path-1')).resolves.toEqual([]);
  });

  it('listAdoptableEmergentCandidates：兼容 data.items 直接解包（无外层 envelope）与坏响应', async () => {
    apiMock.get.mockResolvedValueOnce({ items: [rawItem] });
    const direct = await aiTeachingAPI.listAdoptableEmergentCandidates('path-1');
    expect(direct.map((item) => item.candidateId)).toEqual(['cand-1']);

    apiMock.get.mockResolvedValueOnce({ success: true, data: null });
    expect(await aiTeachingAPI.listAdoptableEmergentCandidates('path-1')).toEqual([]);
  });

  it('acceptEmergentCandidates：POST body 去空白去重；返回后端实际 accepted', async () => {
    apiMock.post.mockResolvedValue({
      success: true,
      data: { accepted: ['cand-1'], skipped: [{ candidateId: 'cand-2', reason: 'review-rejected' }] },
    });

    const result = await aiTeachingAPI.acceptEmergentCandidates(' path-1 ', [' cand-1 ', 'cand-2', 'cand-1', '']);

    expect(apiMock.post).toHaveBeenCalledWith(
      '/ai-teaching/emergent-candidates/learner-accept',
      { pathId: 'path-1', candidateIds: ['cand-1', 'cand-2'] },
    );
    expect(result.accepted).toEqual(['cand-1']);
    expect(result.skipped).toEqual([{ candidateId: 'cand-2', reason: 'review-rejected' }]);
  });

  it('acceptEmergentCandidates：空 pathId / 空 candidateIds 不发请求；后端错误向上抛（由调用方 fail-open）', async () => {
    expect(await aiTeachingAPI.acceptEmergentCandidates('', ['cand-1'])).toEqual({ accepted: [] });
    expect(await aiTeachingAPI.acceptEmergentCandidates('path-1', [])).toEqual({ accepted: [] });
    expect(apiMock.post).not.toHaveBeenCalled();

    apiMock.post.mockRejectedValueOnce({ message: 'boom' });
    await expect(aiTeachingAPI.acceptEmergentCandidates('path-1', ['cand-1'])).rejects.toMatchObject({ message: 'boom' });
  });

  it('模块级命名导出与 aiTeachingAPI 同名方法等价', async () => {
    apiMock.get.mockResolvedValue({ success: true, data: { items: [rawItem] } });
    apiMock.post.mockResolvedValue({ success: true, data: { accepted: ['cand-1'] } });
    expect((await listAdoptableEmergentCandidates('path-1'))[0].label).toBe('边际成本');
    expect((await acceptEmergentCandidates('path-1', ['cand-1'])).accepted).toEqual(['cand-1']);
    expect(apiMock.get).toHaveBeenCalledWith('/ai-teaching/emergent-candidates/adoptable', { params: { pathId: 'path-1' } });
    expect(apiMock.post).toHaveBeenCalledWith('/ai-teaching/emergent-candidates/learner-accept', { pathId: 'path-1', candidateIds: ['cand-1'] });
  });
});
