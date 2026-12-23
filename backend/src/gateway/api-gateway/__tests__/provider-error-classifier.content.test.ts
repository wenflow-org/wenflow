/**
 * T6-03：OpenAI 兼容响应体多样形态（content-part 数组 / 仅 reasoning / 空 content）的归一与错误归类。
 */
import { extractAssistantContentText, parseChatResponseBody } from '../provider-error-classifier';
import { createStreamAccumulator } from '../stream-watchdog';

const URL = 'https://example.com/v1/chat/completions';

describe('parseChatResponseBody：content 形态容错（T6-03）', () => {
  it('content-part 数组 → 拼接文本并归一为 string', () => {
    const response = parseChatResponseBody(JSON.stringify({
      id: 'r1',
      model: 'm',
      choices: [{
        index: 0,
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: '你好' },
            { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
            { text: '，世界' }
          ]
        },
        finish_reason: 'stop'
      }]
    }), URL, 'application/json', 200);
    expect(response.choices[0].message.content).toBe('你好，世界');
  });

  it('数组 + finish_reason=length 仍判 TRUNCATED_OUTPUT', () => {
    expect(() => parseChatResponseBody(JSON.stringify({
      choices: [{ message: { content: [{ type: 'text', text: '半句' }] }, finish_reason: 'length' }]
    }), URL, 'application/json', 200)).toThrow(expect.objectContaining({ code: 'TRUNCATED_OUTPUT', retryable: true }));
  });

  it('content:null + reasoning 且非 length → 可重试 REASONING_ONLY_EMPTY_OUTPUT（不再是非重试协议错）', () => {
    for (const reasoningField of [
      { reasoning_content: '思考中…' },
      { reasoning: '思考中…' },
      { reasoning_details: [{ type: 'reasoning.text', text: '思考…' }] }
    ]) {
      expect(() => parseChatResponseBody(JSON.stringify({
        choices: [{ message: { content: null, ...reasoningField }, finish_reason: 'stop' }]
      }), URL, 'application/json', 200)).toThrow(expect.objectContaining({
        code: 'REASONING_ONLY_EMPTY_OUTPUT', retryable: true, category: 'protocol'
      }));
    }
  });

  it('content:null + reasoning + length 仍走 TRUNCATED_EMPTY_OUTPUT', () => {
    expect(() => parseChatResponseBody(JSON.stringify({
      choices: [{ message: { content: null, reasoning_content: '思考中…' }, finish_reason: 'length' }]
    }), URL, 'application/json', 200)).toThrow(expect.objectContaining({ code: 'TRUNCATED_EMPTY_OUTPUT', retryable: true }));
  });

  it('既无 content 也无 reasoning → 仍是非重试 INVALID_RESPONSE_SCHEMA', () => {
    expect(() => parseChatResponseBody(JSON.stringify({
      choices: [{ message: { content: null }, finish_reason: 'stop' }]
    }), URL, 'application/json', 200)).toThrow(expect.objectContaining({ code: 'INVALID_RESPONSE_SCHEMA', retryable: false }));
  });

  it('extractAssistantContentText 只接受文本部件', () => {
    expect(extractAssistantContentText('abc')).toBe('abc');
    expect(extractAssistantContentText(null)).toBe('');
    expect(extractAssistantContentText([{ type: 'text', text: 'a' }, { type: 'tool_use', text: 'b' }, 'c'])).toBe('ac');
  });
});

describe('流式 SSE 累加器：content-part 数组 delta（T6-03）', () => {
  it('数组 delta 拼接为正文并回调 onDelta', () => {
    const deltas: string[] = [];
    const accumulator = createStreamAccumulator({ startAt: Date.now(), onDelta: (d) => deltas.push(d) });
    accumulator.configureBuffering(true);
    accumulator.push(Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: [{ type: 'text', text: '你' }, { type: 'text', text: '好' }] } }] })}\n\n`));
    accumulator.push(Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`));
    accumulator.finish();
    expect(deltas).toEqual(['你好']);
    const snapshot = accumulator.snapshot();
    expect(snapshot.content).toBe('你好');
    expect(snapshot.finishReason).toBe('stop');
  });
});