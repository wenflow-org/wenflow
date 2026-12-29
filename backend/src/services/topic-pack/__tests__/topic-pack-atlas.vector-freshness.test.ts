/**
 * 专题离线索引队列的向量新鲜度判定（D5-02）。
 * 回归点：期望模型必须取「当前 embedding 模型」，不能用侧车自带的 existingVec.model 自比恒真。
 */
jest.mock('../../../core/embedding-model', () => ({
  __esModule: true,
  DEFAULT_EMBEDDING_MODEL: 'BAAI/bge-m3',
  resolveEmbeddingModelId: jest.fn(() => 'bge-m3'),
}));

import { resolveEmbeddingModelId } from '../../../core/embedding-model';
import { hashMaterialMarkdown } from '../../materials/material-vector-store';
import { isTopicPackVectorIndexFresh } from '../topic-pack-atlas.service';

const resolveModelMock = resolveEmbeddingModelId as jest.Mock;

function vectorIndex(model: string, markdown: string) {
  return {
    version: 2,
    model,
    dimensions: 2,
    builtAt: '2026-12-26T00:00:00Z',
    sourceHash: hashMaterialMarkdown(markdown),
    chunks: [],
  };
}

describe('专题离线索引向量新鲜度（D5-02）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resolveModelMock.mockReturnValue('bge-m3');
  });

  it('侧车模型与当前 embedding 模型一致且正文未变：新鲜（无需重建）', () => {
    expect(isTopicPackVectorIndexFresh(vectorIndex('bge-m3', '正文'), '正文')).toBe(true);
  });

  it('换模型后旧模型侧车判为不新鲜（不再用 existingVec.model 自比）', () => {
    resolveModelMock.mockReturnValue('bge-large-zh-v1.5');
    expect(isTopicPackVectorIndexFresh(vectorIndex('bge-m3', '正文'), '正文')).toBe(false);
  });

  it('正文变更后侧车判为不新鲜', () => {
    expect(isTopicPackVectorIndexFresh(vectorIndex('bge-m3', '旧正文'), '新正文')).toBe(false);
  });

  it('无侧车判为不新鲜', () => {
    expect(isTopicPackVectorIndexFresh(null, '正文')).toBe(false);
  });
});
