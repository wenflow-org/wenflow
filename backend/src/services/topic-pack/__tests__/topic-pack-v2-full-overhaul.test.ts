/**
 * Topic Pack v2 全量改造回归测试（2026-12-26）：
 * 1) 课内专题包跨资料按需 RAG（shouldTriggerTopicPackTurnRag + recallTopicPackExcerptsForTurn）
 *    及非专题/简单应答零开销短路；
 * 2) 阶段/重排共享解析器（resolveStageMaterialsForMilestone）二次文档级 RAG；
 * 3) KC 映射瞬态错误单次自动退避重试（isTransientKcMapperError + executeKcMapperWithRetry）。
 */
export {};

const mockIsSemanticEnabled = jest.fn();
const mockRecallChunks = jest.fn();
const mockListMaterials = jest.fn();
const mockReadVectorIndex = jest.fn();
const mockRankMaterials = jest.fn();
const mockBuildPacksAsync = jest.fn();

jest.mock('../../materials/material-semantic.service', () => ({
  isMaterialSemanticEnabled: () => mockIsSemanticEnabled(),
  recallMaterialChunks: (...args: unknown[]) => mockRecallChunks(...args),
  readVectorIndex: (...args: unknown[]) => mockReadVectorIndex(...args),
}));

jest.mock('../../materials/material-store', () => ({
  listMaterials: (...args: unknown[]) => mockListMaterials(...args),
  readMaterial: jest.fn(() => null),
  readRecord: jest.fn(() => null),
}));

jest.mock('../../materials/material-vector-store', () => ({
  readVectorIndex: (...args: unknown[]) => mockReadVectorIndex(...args),
}));

jest.mock('../../materials/material-doc-retrieval.service', () => ({
  rankMaterialsForQuery: (...args: unknown[]) => mockRankMaterials(...args),
}));

jest.mock('../../materials/material-pack.builder', () => ({
  buildUploadedMaterialPacksAsync: (...args: unknown[]) => mockBuildPacksAsync(...args),
}));

import {
  shouldTriggerTopicPackTurnRag,
  recallTopicPackExcerptsForTurn,
} from '../../ai-teaching/teaching-context-materials';
import { resolveStageMaterialsForMilestone } from '../../materials/stage-materials-resolver';
import {
  isTransientKcMapperError,
  executeKcMapperWithRetry,
} from '../../learning/generation/kc-annotation';

describe('Topic Pack v2：课内按需跨包 RAG 与零开销隔离', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsSemanticEnabled.mockReturnValue(true);
  });

  it('简单应答不触发课内检索，实质性提问才触发', () => {
    expect(shouldTriggerTopicPackTurnRag('好的')).toBe(false);
    expect(shouldTriggerTopicPackTurnRag('选 B')).toBe(false);
    expect(shouldTriggerTopicPackTurnRag('明白了，继续吧')).toBe(false);
    expect(shouldTriggerTopicPackTurnRag('工单升级 SLA 响应时间怎么算？')).toBe(true);
    expect(shouldTriggerTopicPackTurnRag('账号锁定和权限不足的排查流程有什么区别')).toBe(true);
  });

  it('非专题路径（topicPackId 为 null/undefined）零查询直接返回 null', async () => {
    const res = await recallTopicPackExcerptsForTurn({
      topicPackId: null,
      query: '工单升级 SLA 响应时间怎么算？',
    });
    expect(res).toBeNull();
    expect(mockListMaterials).not.toHaveBeenCalled();
    expect(mockRecallChunks).not.toHaveBeenCalled();
  });

  it('专题路径只检索已有离线向量缓存且未在当前课注入的资料，并按相关性阈值过滤', async () => {
    mockListMaterials.mockReturnValue([
      { id: 'm-active', name: '登录排查 SOP.pdf', origin: 'upload' },
      { id: 'm-unindexed', name: '未建向量.pdf', origin: 'upload' },
      { id: 'm-sla', name: '工单 SLA 标准.pdf', origin: 'upload' },
    ]);
    mockReadVectorIndex.mockImplementation((_owner: string, id: string) => (
      id === 'm-sla' ? { chunks: [{ chunkId: 'c1', text: 'P1 工单需在 15 分钟内响应', embedding: [1] }] } : null
    ));
    mockRecallChunks.mockResolvedValue([
      {
        materialId: 'm-sla',
        materialName: '工单 SLA 标准.pdf',
        chunkId: 'c1',
        title: 'P1 响应时限',
        text: 'P1 级别故障工单必须在 15 分钟内首次响应并同步升级值班群。',
        score: 0.72,
        rerankScore: 0.81,
      },
    ]);

    const res = await recallTopicPackExcerptsForTurn({
      topicPackId: 'pack-48',
      query: 'P1 工单升级 SLA 响应标准是什么？',
      excludeMaterialIds: ['m-active'],
    });

    expect(mockRecallChunks).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'topic-pack-48',
      materialIds: ['m-sla'],
      rerank: true,
    }));
    expect(res).not.toBeNull();
    expect(res!.materialIds).toEqual(['m-sla']);
    expect(res!.source).toContain('工单 SLA 标准.pdf');
    expect(res!.excerpt).toContain('15 分钟内首次响应');
  });
});

describe('Topic Pack v2：阶段与重排共享二次 RAG 解析器', () => {
  const prevSemanticOrder = process.env.STAGE_MATERIAL_SEMANTIC_ORDER;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.STAGE_MATERIAL_SEMANTIC_ORDER = '0';
  });

  afterAll(() => {
    if (prevSemanticOrder === undefined) delete process.env.STAGE_MATERIAL_SEMANTIC_ORDER;
    else process.env.STAGE_MATERIAL_SEMANTIC_ORDER = prevSemanticOrder;
  });

  it('非专题路径直接跳过专题池扫描，零额外检索', async () => {
    const result = await resolveStageMaterialsForMilestone({
      normalizedInput: {
        resources: {
          materials: [
            {
              title: '个人笔记.md',
              pack: {
                materialId: 'u-1',
                title: '个人笔记.md',
                tldr: '个人摘要',
                sections: [{ id: 's-1', title: '第一章', summary: '内容', quotes: ['原话'] }],
              },
            },
          ],
        },
      },
      milestone: { id: 'ms-1', stageNumber: 1, title: '基础', goal: '掌握概念' },
      stageCount: 2,
    });
    expect(mockListMaterials).not.toHaveBeenCalled();
    expect(mockRankMaterials).not.toHaveBeenCalled();
    expect(result).toHaveLength(1);
    expect(result![0].materialId).toBe('u-1');
    expect(result![0].title).toBe('个人笔记.md');
  });

  it('大规模专题包（池 3 > 已打包 1）触发阶段二次 RAG 并按需打包缺失文档', async () => {
    mockListMaterials.mockReturnValue([
      { id: 'm-1', name: '登录 SOP.pdf', origin: 'upload' },
      { id: 'm-2', name: '权限排查.pdf', origin: 'upload' },
      { id: 'm-3', name: 'SLA 升级模板.pdf', origin: 'upload' },
    ]);
    mockRankMaterials.mockResolvedValue([
      { record: { id: 'm-3', name: 'SLA 升级模板.pdf', origin: 'upload' }, score: 0.9 },
      { record: { id: 'm-1', name: '登录 SOP.pdf', origin: 'upload' }, score: 0.6 },
    ]);
    mockBuildPacksAsync.mockResolvedValue([
      {
        title: 'SLA 升级模板.pdf',
        pack: {
          materialId: 'm-3',
          title: 'SLA 升级模板.pdf',
          tldr: '升级工单模板',
          sections: [{ id: 's-1', title: '必填字段', summary: '记录客户号', quotes: ['必填客户号'] }],
        },
      },
    ]);

    const result = await resolveStageMaterialsForMilestone({
      normalizedInput: {
        topicPackId: 'pack-48',
        resources: {
          materials: [
            {
              title: '登录 SOP.pdf',
              pack: {
                materialId: 'm-1',
                title: '登录 SOP.pdf',
                tldr: '登录排查',
                sections: [{ id: 's-1', title: '密码锁定', summary: '重置密码', quotes: ['连续 5 次锁定'] }],
              },
            },
          ],
        },
      },
      milestone: { id: 'ms-2', stageNumber: 2, title: '升级工单填写', goal: '掌握 SLA 升级模板' },
      stageCount: 3,
      logPrefix: '[path-replan]',
    });

    expect(mockRankMaterials).toHaveBeenCalledTimes(1);
    expect(mockBuildPacksAsync).toHaveBeenCalledWith(
      'topic-pack-48',
      expect.objectContaining({ records: [expect.objectContaining({ id: 'm-3' })] })
    );
    expect(result?.map((m) => m.materialId)).toEqual(['m-3', 'm-1']);
    expect(result?.map((m) => m.title)).toEqual(['SLA 升级模板.pdf', '登录 SOP.pdf']);
  });
});

describe('Topic Pack v2：KC 映射瞬态故障退避重试', () => {
  it('准确区分瞬态上游故障与非瞬态业务错误', () => {
    expect(isTransientKcMapperError(new Error('Upstream request timeout after 90s'))).toBe(true);
    expect(isTransientKcMapperError(new Error('HTTP 429 rate_limit exceeded'))).toBe(true);
    expect(isTransientKcMapperError('503 Service Temporarily Unavailable')).toBe(true);
    expect(isTransientKcMapperError(new Error('Invalid schema: missing conceptKcs'))).toBe(false);
  });

  it('瞬态异常或瞬态 success:false 重试一次后成功；非瞬态错误不重试', async () => {
    const flakyThrow = jest.fn()
      .mockRejectedValueOnce(new Error('429 rate_limit'))
      .mockResolvedValueOnce({ success: true, output: { conceptKcs: [] } });
    const res1 = await executeKcMapperWithRetry(flakyThrow, { pathId: 'p-1', retryDelayMs: 0 });
    expect(flakyThrow).toHaveBeenCalledTimes(2);
    expect(res1.success).toBe(true);

    const flakySoft = jest.fn()
      .mockResolvedValueOnce({ success: false, error: 'request timed out' })
      .mockResolvedValueOnce({ success: true, output: { conceptKcs: [] } });
    const res2 = await executeKcMapperWithRetry(flakySoft, { pathId: 'p-2', retryDelayMs: 0 });
    expect(flakySoft).toHaveBeenCalledTimes(2);
    expect(res2.success).toBe(true);

    const nonTransient = jest.fn().mockRejectedValueOnce(new Error('JSON schema mismatch'));
    await expect(executeKcMapperWithRetry(nonTransient, { pathId: 'p-3', retryDelayMs: 0 }))
      .rejects.toThrow('JSON schema mismatch');
    expect(nonTransient).toHaveBeenCalledTimes(1);
  });
});
