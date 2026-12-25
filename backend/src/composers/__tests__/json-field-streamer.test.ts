import { JsonStringFieldStreamer, isJsonFieldStreamEnabled } from '../json-field-streamer';

describe('JsonStringFieldStreamer', () => {
  it('streams top-level reply field incrementally across 1-char chunks', () => {
    const raw = '{"reply":"第一行\\n第二行\\"引号\\"和\\\\斜杠\\t制表\\u4e2d\\u6587","analysis":{"understanding":0.8}}';
    const streamer = new JsonStringFieldStreamer('reply');
    const chunks: string[] = [];

    for (const ch of raw) {
      streamer.feed(ch, (delta) => chunks.push(delta));
    }

    expect(streamer.isDone()).toBe(true);
    expect(streamer.hasEmitted()).toBe(true);
    expect(chunks.join('')).toBe('第一行\n第二行"引号"和\\斜杠\t制表中文');
  });

  it('ignores nested reply keys and markdown code fences', () => {
    const raw = '```json\n{"meta":{"reply":"nested-should-ignore"},"items":[{"reply":"also-nested"}],"reply":"顶层正文"}\n```';
    const streamer = new JsonStringFieldStreamer('reply');
    let text = '';

    streamer.feed(raw.slice(0, 40), (d) => { text += d; });
    expect(text).toBe('');
    streamer.feed(raw.slice(40), (d) => { text += d; });

    expect(text).toBe('顶层正文');
    expect(streamer.isDone()).toBe(true);
  });

  it('ignores non-string target values (null / object) without crashing', () => {
    const raw = '{"reply":null,"analysis":{}}';
    const streamer = new JsonStringFieldStreamer('reply');
    let text = '';
    streamer.feed(raw, (d) => { text += d; });
    expect(text).toBe('');
    expect(streamer.hasEmitted()).toBe(false);
    expect(streamer.isDone()).toBe(false);
  });

  it('supports reset() across logical retries', () => {
    const streamer = new JsonStringFieldStreamer('reply');
    let first = '';
    streamer.feed('{"reply":"旧草稿', (d) => { first += d; });
    expect(first).toBe('旧草稿');

    streamer.reset();
    expect(streamer.hasEmitted()).toBe(false);
    expect(streamer.isDone()).toBe(false);

    let second = '';
    streamer.feed('{"reply":"新正文","control":{}}', (d) => { second += d; });
    expect(second).toBe('新正文');
    expect(streamer.isDone()).toBe(true);
  });

  it('honors JSON_FIELD_STREAM_DISABLED kill switch', () => {
    expect(isJsonFieldStreamEnabled('0')).toBe(true);
    expect(isJsonFieldStreamEnabled('1')).toBe(false);
    expect(isJsonFieldStreamEnabled('true')).toBe(false);
  });
});
