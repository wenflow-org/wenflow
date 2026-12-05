/**
 * SseParser 性质测试（fast-check）
 *
 * 模块声明：「仅在完整行边界做 UTF-8 解码，避免多字节字符被 chunk 边界截断」。
 * 这里把这句声明写成性质：任意一批事件（事件名、多行 data、含多字节字符），
 * 序列化成字节流后在任意位置切分喂入，解析出的事件与原始事件完全一致，且与切块方式无关。
 */
import fc from 'fast-check';
import { SseParser, type SseEvent } from '../sse-parser';

// 从给定字符集里取字符拼成的字符串
const textOf = (chars: string, constraints: { minLength?: number; maxLength?: number }) =>
  fc.string({ unit: fc.constantFrom(...chars), ...constraints });

// 事件名与 data 行都不能含换行（SSE 以行为单位）；字符集刻意混入多字节字符与冒号
const lineText = textOf('abcXYZ019 :-_{}[]"\'\\你好，世界。日本語', { maxLength: 24 });
const eventName = textOf('abcXYZ019-_', { minLength: 1, maxLength: 12 });
const eventArb = fc.tuple(eventName, fc.array(lineText, { minLength: 1, maxLength: 4 }));

const serialize = (events: Array<[string, string[]]>, eol: '\n' | '\r\n'): Buffer =>
  Buffer.from(events.map(([name, dataLines]) => [`event: ${name}`, ...dataLines.map((line) => `data: ${line}`), ''].join(eol)).join(eol), 'utf8');

const parseInChunks = (stream: Buffer, cutPoints: number[]): SseEvent[] => {
  const parser = new SseParser();
  const events: SseEvent[] = [];
  const bounds = [0, ...cutPoints.filter((point) => point > 0 && point < stream.length).sort((a, b) => a - b), stream.length];
  for (let i = 1; i < bounds.length; i += 1) {
    events.push(...parser.push(stream.subarray(bounds[i - 1], bounds[i])));
  }
  events.push(...parser.finish());
  return events;
};

describe('SseParser · 性质', () => {
  it('任意切块方式下，解析出的事件都与原始事件一致', () => {
    fc.assert(
      fc.property(
        fc.array(eventArb, { maxLength: 8 }),
        fc.constantFrom<Eol>('\n', '\r\n'),
        fc.nat({ max: 32 }),
        (events, eol, cutSeed) => {
          const stream = serialize(events, eol);
          // 由种子导出一组互不相同的切分位置（覆盖「正好切在多字节字符中间」的情形）
          const cutPoints = Array.from({ length: cutSeed % 8 }, (_, index) => (cutSeed * 7919 + index * 104729) % Math.max(stream.length, 1));
          const expected: SseEvent[] = events.map(([name, dataLines]) => ({ event: name, data: dataLines.join('\n') }));
          expect(parseInChunks(stream, cutPoints)).toEqual(expected);
          // 逐字节喂入是最细的切块，也必须一致
          const byteByByte = new SseParser();
          const collected: SseEvent[] = [];
          for (const byte of stream) collected.push(...byteByByte.push(Buffer.from([byte])));
          collected.push(...byteByByte.finish());
          expect(collected).toEqual(expected);
        },
      ),
      { numRuns: 300 },
    );
  });
});

type Eol = '\n' | '\r\n';
