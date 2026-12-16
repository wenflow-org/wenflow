/**
 * gateMaterialDocument 经统一判定层（Judge Gateway）的接线单测（注入 decideImpl，不触网）。
 */
import { gateMaterialDocument } from '../material-quality-gate';

describe('gateMaterialDocument via Judge Gateway', () => {
  const saved = {
    force: process.env.MATERIAL_QUALITY_GATE_FORCE,
    apiUrl: process.env.AI_API_URL,
    model: process.env.AI_MODEL,
    disabled: process.env.DECISION_DISABLED,
  };

  beforeEach(() => {
    process.env.MATERIAL_QUALITY_GATE_FORCE = '1';
    process.env.AI_API_URL = 'http://127.0.0.1:1/v1';
    process.env.AI_MODEL = 'test-chat-model';
    delete process.env.DECISION_DISABLED;
  });

  afterEach(() => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('MATERIAL_QUALITY_GATE_FORCE', saved.force);
    restore('AI_API_URL', saved.apiUrl);
    restore('AI_MODEL', saved.model);
    restore('DECISION_DISABLED', saved.disabled);
  });

  it('注入 decideImpl：请求经 judge 构造，解析结果带 provider/model', async () => {
    const decideImpl = jest.fn(async (request: { questions: Record<string, unknown> }) => {
      expect(request.questions).toHaveProperty('usable');
      expect(request.questions).toHaveProperty('defect');
      return {
        model: 'stub-model',
        provider: 'stub',
        answers: {
          usable: { type: 'noul', noul: 0.9 },
          defect: { type: 'choice', choice: 'ok' },
          genre: { type: 'choice', choice: 'notes' },
          topic_match: { type: 'noul', noul: 0.9 },
          has_prose: { type: 'noul', noul: 0.9 },
        },
      };
    });
    const verdict = await gateMaterialDocument(
      { topic: 'HTTP 缓存', title: '缓存笔记', url: 'https://example.com', text: '这是一段足够长的正文内容。' },
      { decideImpl: decideImpl as never }
    );
    expect(decideImpl).toHaveBeenCalledTimes(1);
    expect(verdict?.action).toBe('accept');
    expect(verdict?.provider).toBe('stub');
    expect(verdict?.topicCoverage).toBeNull();
  });

  it('判定失败（注入抛错）→ fail-open 返回 null', async () => {
    const verdict = await gateMaterialDocument(
      { topic: 'HTTP 缓存', title: '缓存笔记', url: 'https://example.com', text: '正文' },
      { decideImpl: (async () => { throw new Error('timeout'); }) as never }
    );
    expect(verdict).toBeNull();
  });
});
