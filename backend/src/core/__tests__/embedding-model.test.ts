import {
  DEFAULT_EMBEDDING_MODEL,
  resolveEmbeddingModelId,
  setRuntimeEmbeddingModelId,
} from '../embedding-model';

describe('core/embedding-model', () => {
  afterEach(() => {
    setRuntimeEmbeddingModelId(null);
  });

  it('未设运行时快照与环境变量时回落 DEFAULT_EMBEDDING_MODEL', () => {
    expect(resolveEmbeddingModelId({})).toBe(DEFAULT_EMBEDDING_MODEL);
  });

  it('读取 EMBEDDING_MODEL 环境变量覆盖默认值（自动 trim）', () => {
    expect(resolveEmbeddingModelId({ EMBEDDING_MODEL: '  text-embedding-3-large  ' })).toBe(
      'text-embedding-3-large',
    );
  });

  it('运行时快照优先于环境变量，传 null 后恢复回落', () => {
    setRuntimeEmbeddingModelId('  bge-large-zh-v1.5  ');
    expect(resolveEmbeddingModelId({ EMBEDDING_MODEL: 'env-model' })).toBe('bge-large-zh-v1.5');

    setRuntimeEmbeddingModelId(null);
    expect(resolveEmbeddingModelId({ EMBEDDING_MODEL: 'env-model' })).toBe('env-model');

    setRuntimeEmbeddingModelId('   ');
    expect(resolveEmbeddingModelId({})).toBe(DEFAULT_EMBEDDING_MODEL);
  });
});
