/**
 * safe-json 性质测试（fast-check）
 *
 * safeJsonParse 在全仓是「读落库 JSON 列」的统一入口。性质：
 *  - JSON 文本 round-trip：真值经 JSON 序列化再读回，与序列化结果一致；
 *  - 非法 / 空输入恒返回 fallback。
 *
 * 两条口径说明（都不是缺陷，写在这里免得后人当 bug 修）：
 *  - round-trip 按 JSON 序列化结果比较：`-0` 经 JSON.stringify 就是 `0`，任何 JSON 往返都会丢掉负零；
 *  - 「现状记录」：解析结果为假值（0 / false / "" / null）时返回 fallback 而不是原值，
 *    实现是 `parsed || fallback`。调用方若可能把 0 / false / "" 存成 JSON 文本，读到的就不是原值。
 */
import fc from 'fast-check';
import { safeJsonParse } from '../safe-json';

const FALLBACK = Symbol('fallback');

describe('safeJsonParse · 性质', () => {
  it('真值 round-trip：序列化再读回，序列化结果与原值一致', () => {
    fc.assert(
      fc.property(fc.jsonValue().filter((value) => Boolean(value)), (value) => {
        const serialized = JSON.stringify(value);
        expect(JSON.stringify(safeJsonParse(serialized, FALLBACK))).toBe(serialized);
      }),
      { numRuns: 500 },
    );
  });

  it('空输入恒返回 fallback', () => {
    fc.assert(
      fc.property(fc.constantFrom(null, undefined, ''), (empty) => {
        expect(safeJsonParse(empty, FALLBACK)).toBe(FALLBACK);
      }),
      { numRuns: 50 },
    );
  });

  it('解析结果为假值时返回的是 fallback（现状记录，不是期望行为）', () => {
    expect(safeJsonParse('0', FALLBACK)).toBe(FALLBACK);
    expect(safeJsonParse('false', FALLBACK)).toBe(FALLBACK);
    expect(safeJsonParse('""', FALLBACK)).toBe(FALLBACK);
    expect(safeJsonParse('null', FALLBACK)).toBe(FALLBACK);
  });
});
