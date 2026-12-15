import { estimateTextTokens, teachingContextCompressionService } from '../TeachingContextCompressionService';
import type { TeachingSessionMessage } from '../TeachingSessionRepository';

function makeMessage(role: 'user' | 'assistant', content: string, i: number): TeachingSessionMessage & { textLength: number; id: string } {
  return { role, content, timestamp: new Date().toISOString(), textLength: content.length, id: `m${i}` };
}

describe('TeachingContextCompressionService（百万上下文 80% 触发 + 可见对话修复）', () => {
  it('短会话不压缩（原样返回）', () => {
    const messages = [0, 1, 2].map((i) => makeMessage(i % 2 === 0 ? 'user' : 'assistant', '你好', i));
    const result = teachingContextCompressionService.compress(messages);
    expect(result.compressed).toBe(false);
    expect(result.triggerTokens).toBe(800_000);
    expect(result.messages).toHaveLength(3);
  });

  it('超过 1M × 80%（800k token）阈值且消息数足够时压缩（保留最近 12 条 + system recap）', () => {
    const longText = '这是一个用于拉长 token 估算的测试消息内容。'.repeat(1500); // 30,000 中文 chars ≈ 21.6k tokens
    const messages = Array.from({ length: 40 }, (_, i) =>
      makeMessage(i % 2 === 0 ? 'user' : 'assistant', longText, i)
    );
    const result = teachingContextCompressionService.compress(messages);
    expect(result.compressed).toBe(true);
    expect(result.triggerTokens).toBe(800_000);
    expect(result.recap).toBeTruthy();
    // 压缩产物 = [system recap, ...recent 12]
    expect(result.messages[0].role).toBe('system');
    expect(result.messages.filter((m) => m.role !== 'system')).toHaveLength(12);
    expect(result.estimatedTokens).toBeGreaterThanOrEqual(800_000);
  });

  it('压缩后可见对话段（visibleDialogueContext 消费侧）只含最近 12 条、无 system recap', () => {
    const longText = 'x'.repeat(80_000); // 80k ASCII chars ≈ 21.6k tokens/条 × 40 ≈ 864k tokens
    const messages = Array.from({ length: 40 }, (_, i) =>
      makeMessage(i % 2 === 0 ? 'user' : 'assistant', longText, i)
    );
    const result = teachingContextCompressionService.compress(messages);
    expect(result.compressed).toBe(true);
    const visible = result.messages.filter((m) => m.role !== 'system');
    expect(visible).toHaveLength(12);
    expect(visible[0].role).not.toBe('system');
    // recap 文本单独携带（scenario.contextCompression），不混入可见对话
    expect(result.recap).toContain('此前课堂已进行');
  });
});

describe('教师上下文不携带旧白板正文（SSOT 污染防线）', () => {
  it('figures（含旧板 html/spec）在进入教师消息快照时被剥离', () => {
    const messages = [
      {
        ...makeMessage('assistant', '第一版白板', 0),
        figures: [{ board: true, boardRevision: 1, kind: 'visual-canvas', spec: { html: '<div>错误结论</div>' } }],
      },
      makeMessage('user', '嗯', 1),
    ];
    const result = teachingContextCompressionService.compress(messages as TeachingSessionMessage[]);
    expect(result.messages).toHaveLength(2);
    const first = result.messages[0] as typeof result.messages[number] & { figures?: unknown };
    expect(first.figures).toBeUndefined();
    expect(JSON.stringify(result.messages)).not.toContain('错误结论');
  });
});

describe('estimateTextTokens 中英文加权估算', () => {
  it('中文按 ~0.72 tok/字、ASCII 按 ~0.27 tok/字估算，不再低估中文长对话', () => {
    const zh = '这是一个中文教学句子。'.repeat(100); // 1100 chars -> ~792 tokens
    const en = 'hello world '.repeat(100); // 1200 chars -> ~324 tokens
    expect(estimateTextTokens(zh)).toBeGreaterThanOrEqual(750);
    expect(estimateTextTokens(zh)).toBeLessThanOrEqual(820);
    expect(estimateTextTokens(en)).toBeGreaterThanOrEqual(300);
    expect(estimateTextTokens(en)).toBeLessThanOrEqual(350);
  });

  it('常规中长中文会话（~30k tokens）在百万上下文 80% 口径下不会过早触发压缩', () => {
    const zhChunk = '老师我还是不太明白这个矩阵变换的秩和自由变量到底怎么对应起来的？'.repeat(40); // ~1280 chars (~922 tok)
    const messages = Array.from({ length: 34 }, (_, i) =>
      makeMessage(i % 2 === 0 ? 'user' : 'assistant', zhChunk, i)
    );
    const result = teachingContextCompressionService.compress(messages);
    expect(result.compressed).toBe(false);
    expect(result.triggerTokens).toBe(800_000);
    expect(result.estimatedTokens).toBeGreaterThan(28_000);
    expect(result.estimatedTokens).toBeLessThan(800_000);
  });
});
