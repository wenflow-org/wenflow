/**
 * 回归：rerank 闸门必须以管理端 `infraModels.rerank` 为运行时真源。
 *
 * 历史缺陷：闸门直接读 RERANK_API_URL/KEY，管理端保存后运行时仍走旧 env（静默漂移）。
 */
jest.mock('../../embedding/infra-config.service', () => ({
  getInfraModelConfigSync: () => ({
    embedding: { endpoint: '', apiKey: '', model: '', batchSize: null },
    rerank: {
      endpoint: 'https://infra.example/v1/rerank',
      apiKey: 'infra-key',
      model: 'infra-rerank-model',
    },
    required: true,
    source: 'db',
  }),
}));

import type { MaterialRecord } from '../material-store';
import { applyMaterialRerankGate } from '../material-rerank.service';

function record(id: string): MaterialRecord {
  return {
    id,
    userId: 'u1',
    name: `${id}.md`,
    ext: '.md',
    format: 'md',
    size: 10,
    charCount: 10,
    structure: { pageCount: null, slideCount: 0, sheetCount: 0, headingCount: 0, tableCount: 0, listCount: 0, paragraphCount: 1, chunkCount: 1 },
    anchors: [],
    warnings: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    origin: 'upload',
  };
}

describe('material-rerank infra config', () => {
  const originalUrl = process.env.RERANK_API_URL;
  const originalKey = process.env.RERANK_API_KEY;
  const originalModel = process.env.RERANK_MODEL;

  beforeEach(() => {
    process.env.RERANK_API_URL = 'https://stale-env.example/rerank';
    process.env.RERANK_API_KEY = 'stale-env-key';
    process.env.RERANK_MODEL = 'stale-env-model';
  });

  afterEach(() => {
    if (originalUrl === undefined) delete process.env.RERANK_API_URL; else process.env.RERANK_API_URL = originalUrl;
    if (originalKey === undefined) delete process.env.RERANK_API_KEY; else process.env.RERANK_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.RERANK_MODEL; else process.env.RERANK_MODEL = originalModel;
  });

  it('优先使用 infraModels 的地址、密钥与模型，而不是环境变量', async () => {
    const fetchImpl = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        results: [{ index: 0, relevance_score: 0.9 }, { index: 1, relevance_score: 0.8 }],
      }),
    })) as unknown as typeof fetch;

    await applyMaterialRerankGate({
      query: '循环',
      records: [record('a'), record('b')],
      fetchImpl,
    });

    const [url, init] = (fetchImpl as jest.Mock).mock.calls[0];
    expect(url).toBe('https://infra.example/v1/rerank');
    expect(init.headers.Authorization).toBe('Bearer infra-key');
    expect(JSON.parse(init.body).model).toBe('infra-rerank-model');
  });
});
