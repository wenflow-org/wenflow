/**
 * json-extractor 性质测试（fast-check）
 *
 * 模块头注释里列的故障类，这里不断言某个样例，而是断言对任意输入都成立的性质：
 *  - 一段合法的对象 JSON 前后夹着任意正文（或代码围栏），都能原样取回这个对象；
 *  - 整个对象被二次序列化成字符串（2026-10-22 夜间跑批故障），能自动拆开；
 *  - 字符串值里未转义的直引号（2026-09-25 真课实测，88% 中招）能修复且原文一字不差；
 *  - 提取结果的 extractedJson 与 parsed 始终一致。
 *
 * 性质不成立时 fast-check 会给出最小反例——先判断是性质写宽了还是代码真有问题，不要直接改断言。
 */
import fc, { JsonValue } from 'fast-check';
import { extractJsonObject } from '../json-extractor';

// 从给定字符集里取字符拼成的字符串
const textOf = (chars: string, constraints: { minLength?: number; maxLength?: number }) =>
  fc.string({ unit: fc.constantFrom(...chars), ...constraints });

// JSON 前面的正文：不含 { [ " ` \。否则它会参与 JSON 结构或触发代码围栏分支，
// 那已经不是「一段 JSON 前面的正文」，取回的对象自然可以是别的值。
const proseBefore = textOf('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:!?()（）【】「」你好，。！；：？', { maxLength: 40 });
// JSON 后面的正文：只要不含反引号（不触发围栏分支），括号、引号、换行都可以有。
const proseAfter = fc.string({ unit: 'binary-ascii', maxLength: 40 }).filter((text) => !text.includes('`'));

const isJsonObject = (value: JsonValue): value is { [key: string]: JsonValue } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
// -0 经 JSON.stringify 就是 0：任何「序列化再解析」都拿不回负零，这不是提取器的问题，比较时按序列化口径
const jsonObject = fc.jsonValue().filter(isJsonObject);

const sameJson = (actual: unknown, expected: unknown): void => {
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
};

describe('extractJsonObject · 性质', () => {
  it('对象 JSON 前后夹任意正文，取回的就是这个对象', () => {
    fc.assert(
      fc.property(jsonObject, proseBefore, proseAfter, (obj, before, after) => {
        const { parsed } = extractJsonObject(`${before}${JSON.stringify(obj)}${after}`);
        sameJson(parsed, obj);
      }),
      { numRuns: 500 },
    );
  });

  it('对象 JSON 包在 ```json 代码围栏里，取回的就是这个对象', () => {
    fc.assert(
      fc.property(jsonObject, proseBefore, proseAfter, (obj, before, after) => {
        const { parsed } = extractJsonObject(`${before}\n\`\`\`json\n${JSON.stringify(obj)}\n\`\`\`\n${after}`);
        sameJson(parsed, obj);
      }),
      { numRuns: 300 },
    );
  });

  it('整个对象被二次序列化成字符串，能自动拆开', () => {
    fc.assert(
      fc.property(jsonObject, (obj) => {
        const { parsed } = extractJsonObject(JSON.stringify(JSON.stringify(obj)));
        sameJson(parsed, obj);
      }),
      { numRuns: 300 },
    );
  });

  it('字符串值里未转义的直引号能修复，且原文一字不差', () => {
    // 三段正文都用汉字：保证紧跟在内部引号后面的不是结构字符（, } ] :），那些会被当成收尾引号。
    // 第三段之后紧跟 JSON 的收尾 `"`，那里的内部引号是它前面的那个——所以期望值只有 b、c 两处被保留为直引号。
    const han = textOf('的一是不了人我在有他这为之大来以个中上们', { maxLength: 12 }).filter((text) => text.length > 0);
    fc.assert(
      fc.property(han, han, han, (a, b, c) => {
        const raw = `{"reply":"${a}"${b}"${c}"}`;
        const { parsed } = extractJsonObject(raw);
        // raw 里 a 后面的引号紧跟汉字 → 是内部引号，补转义；b 后同理；c 后的引号紧跟 `}` → 是收尾引号。
        expect(parsed).toEqual({ reply: `${a}"${b}"${c}` });
      }),
      { numRuns: 300 },
    );
  });

  it('提取结果自洽：extractedJson 是合法 JSON 时，解析它得到的就是 parsed', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const { extractedJson, parsed } = extractJsonObject(raw);
        if (extractedJson === null || parsed === null) return;
        let reparsed: unknown;
        try {
          reparsed = JSON.parse(extractedJson);
        } catch {
          return;
        }
        expect(reparsed).toEqual(parsed);
      }),
      { numRuns: 1000 },
    );
  });
});
