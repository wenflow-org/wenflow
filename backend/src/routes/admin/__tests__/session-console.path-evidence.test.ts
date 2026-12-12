/**
 * session-console 证据取数（2026-12-12 走查）：
 * 一条「还没生成学习路径」的目标对话，点「课堂记录」抽屉时出现心理学 / 线性代数 /
 * 财务报表等**其他会话**的证据。根因是 findPathEvidence 在 pathId 为空时写成
 * `where: { pathId: undefined }`——Prisma 视为「不过滤」，等于全库扫描。
 * 这里锁住：无路径 = 空数组，有路径 = 精确过滤。
 */

const findMany = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { learner_evidence: { findMany } },
}));

import { findPathEvidence } from '../../../services/admin/session-console.repo';

describe('findPathEvidence：无路径不返回全库证据', () => {
  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([{ id: 'e1' }]);
  });

  it('pathId 为 null / undefined / 空串时返回空数组，且不查库', async () => {
    await expect(findPathEvidence(null)).resolves.toEqual([]);
    await expect(findPathEvidence(undefined)).resolves.toEqual([]);
    await expect(findPathEvidence('')).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('有 pathId 时按该路径精确过滤', async () => {
    await expect(findPathEvidence('path_1')).resolves.toEqual([{ id: 'e1' }]);
    expect(findMany).toHaveBeenCalledWith({
      where: { pathId: 'path_1' },
      orderBy: { occurredAt: 'asc' },
    });
  });
});
