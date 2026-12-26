jest.mock('../../embedding', () => ({
  __esModule: true,
  cosineSimilarity: jest.fn((a: number[], b: number[]) => a[0] * b[0] + (a[1] || 0) * (b[1] || 0)),
  embedTexts: jest.fn(),
  rerankDocuments: jest.fn(),
}));

jest.mock('../material-vector-store', () => ({
  __esModule: true,
  readVectorIndex: jest.fn(() => null),
}));

jest.mock('../material-semantic.service', () => {
  const emb = jest.requireMock('../../embedding');
  return {
    __esModule: true,
    isMaterialSemanticEnabled: jest.fn(() => true),
    cosineSimilarity: (...args: unknown[]) => emb.cosineSimilarity(...args),
    embedTexts: (...args: unknown[]) => emb.embedTexts(...args),
    rerankDocuments: (...args: unknown[]) => emb.rerankDocuments(...args),
  };
});

import { embedTexts, rerankDocuments } from '../../embedding';
import { readVectorIndex } from '../material-vector-store';
import type { MaterialRecord } from '../material-store';
import { rankMaterialsForQuery } from '../material-doc-retrieval.service';

const embedMock = embedTexts as jest.Mock;
const rerankMock = rerankDocuments as jest.Mock;
const readVecMock = readVectorIndex as jest.Mock;

function makeRecord(id: string, name: string, overview = ''): MaterialRecord {
  return {
    id,
    userId: 'topic-pack-48',
    name,
    ext: '.md',
    format: 'markdown',
    size: 500,
    charCount: 1500,
    structure: { pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 2, tableCount: 0, listCount: 0, paragraphCount: 4, chunkCount: 2 },
    anchors: [{ heading: name.replace(/\.md$/, ''), location: '1', preview: overview || name }],
    warnings: [],
    createdAt: '2026-12-26T00:00:00Z',
    brief: overview
      ? { docType: 'SOP', subject: '客户成功', audience: null, overview, naturalDivisions: [], coreConcepts: [], toc: [] }
      : undefined,
  };
}

describe('rankMaterialsForQuery（48 份大规模专题包文档级 RAG）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    readVecMock.mockReturnValue(null);
    rerankMock.mockRejectedValue(new Error('skip rerank'));
  });

  it('48 份冷资料（无向量时）靠词面锚点在毫秒级精准选出 Top-6，绝不触发在线向量构建', async () => {
    const records = [
      ...Array.from({ length: 45 }, (_, i) => makeRecord(`other-${i}`, `季度回访与续约跟进_${i}.md`, '常规客户满意度回访')),
      makeRecord('hit-login', '密码过期与账号锁定排查 SOP.md', '处理用户登录失败与账号锁定'),
      makeRecord('hit-perm', '数据看不到与权限范围校验 SOP.md', '排查看板数据缺失与权限配置'),
      makeRecord('hit-sla', '工单优先级与升级 SLA 标准.md', '判定何时升级二级技术工单'),
    ];
    const hits = await rankMaterialsForQuery({
      records,
      query: '客户登录失败、数据看不到，需要判断是否按 SLA 升级工单',
      topK: 6,
      rerank: false,
    });
    expect(hits).toHaveLength(6);
    const top3Ids = hits.slice(0, 3).map((h) => h.record.id);
    expect(top3Ids).toEqual(expect.arrayContaining(['hit-login', 'hit-perm', 'hit-sla']));
    expect(embedMock).not.toHaveBeenCalled();
  });

  it('有缓存向量侧车时按 0.7*Top1 + 0.3*Top2 块聚合打分，即使标题词面无重叠也能召回', async () => {
    const records = Array.from({ length: 20 }, (_, i) => makeRecord(`doc-${i}`, `文档_${i}.md`));
    readVecMock.mockImplementation((_owner: string, id: string) => ({
      version: 2,
      model: 'bge-m3',
      dimensions: 2,
      builtAt: '2026-12-26T00:00:00Z',
      sourceHash: 'h',
      chunks: id === 'doc-17'
        ? [
            { id: 'c1', title: '锁定排查', text: '密码过期导致 401 锁定', charCount: 20, index: 0, vector: [0.98, 0.02] },
            { id: 'c2', title: '重置', text: '重置密码流程', charCount: 10, index: 1, vector: [0.90, 0.10] },
          ]
        : [
            { id: 'c1', title: '无关', text: '常规介绍', charCount: 10, index: 0, vector: [0.05, 0.95] },
          ],
    }));
    embedMock.mockResolvedValue({ vectors: [{ index: 0, embedding: [1, 0] }] });

    const hits = await rankMaterialsForQuery({
      records,
      query: '客户登不进系统怎么办',
      topK: 4,
      rerank: false,
    });
    expect(hits).toHaveLength(4);
    expect(hits[0].record.id).toBe('doc-17');
    expect(hits[0].semanticScore).toBeGreaterThan(0.9);
  });
});
