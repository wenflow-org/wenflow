/**
 * ema 性质测试（fast-check）
 *
 * EMA 基线与 Z-Score 是掌握度/负荷异常的判据来源。它出错不会抛异常，只会让「异常」判错——
 * 比如方差算出负数导致 Z-Score 恒为 0（永不报警），或 alpha=1 时仍然做平滑（不跟随新值）。
 * 这里断言对任意输入都成立的性质：
 *  - 新 EMA 落在「旧 EMA 与新值」之间（凸组合），alpha=1 时严格等于新值；
 *  - 方差始终非负，updateCount 单调 +1；
 *  - 批量更新 == 逐条更新（顺序敏感，不可交换）；
 *  - 历史为空时按注释拒绝，非空时首值即初始 EMA；
 *  - Z-Score 在 value==ema 时为 0；数据量不足或方差过小时为 0（不是 Infinity/NaN）。
 *
 * 2026-12-05 新增：此前该模块零测试覆盖。
 *
 * ⚠ 接线前提（当前 ema.ts 无任何业务调用方，自 initial commit 起如此）：
 * 本文件把「完整行为」钉住了，包括两条**已知缺陷**——见文末「已知缺陷」。若将来把 ema 接进
 * 掌握度/负荷判据，必须先修掉它们，否则异常检测会持续误报。这里不擅自改源码：没有调用方时
 * 改动无法验证，也无从判断原意（例如「非有限输入该拒还是该忽略」）。
 */
import fc from 'fast-check';
import {
  batchUpdateEMA,
  calculateZScore,
  computeEMAFromHistory,
  initEMABaseline,
  isAnomaly,
  updateEMA,
  type EMABaseline,
} from '../ema';

/* 注意：fc.double 默认会产出 NaN（noNaN 默认 false），所以每个 double 都必须显式写 noNaN。 */
const finite = fc.double({ min: -1e6, max: 1e6, noNaN: true });
const alphaInRange = fc.double({ min: 1e-6, max: 1, noNaN: true });
const baseline = fc.record({
  ema: finite,
  emVar: fc.double({ min: 0, max: 1e12, noNaN: true }),
  updateCount: fc.nat({ max: 1000 }),
});

/** 只用于「凸组合」「单调」这类逐项算术断言：排除次正规数（< 2.2e-308）与强抵消量级，
 *  否则断言会被 IEEE 754 的下溢/抵消误差打断，那属于数值分析而非本模块的契约。 */
const saneBaseline = fc.record({
  ema: fc.double({ min: -1e6, max: 1e6, noNaN: true }),
  emVar: fc.double({ min: 1e-300, max: 1e12, noNaN: true }),
  updateCount: fc.nat({ max: 1000 }),
});

/** 凸组合判定：`alpha*v + (1-alpha)*old` 在 IEEE 754 下可能落到区间外 1 个 ULP，
 *  反例实测 `lo=-999999.9999999998` → 结果 `-999999.9999999999`。按相对误差留余量，
 *  不能用相对容差（两者的相对差是 1e-16，但绝对值 1e-10 仍会被判越界）。 */
const between = (value: number, a: number, b: number) => {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  // 允许 4 个 ULP 级别的误差：区间宽度 * 1e-15 与量级 * 1e-15 取大者
  const slack = Math.max(Math.abs(lo), Math.abs(hi), hi - lo) * 1e-14;
  return value >= lo - slack && value <= hi + slack;
};

describe('updateEMA · 性质', () => {
  it('新 EMA 是旧 EMA 与新值的凸组合（落在两者之间）', () => {
    fc.assert(
      fc.property(baseline, finite, alphaInRange, (base, value, alpha) => {
        const next = updateEMA(base, value, alpha);
        expect(between(next.ema, base.ema, value)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('alpha=1 时完全跟随新值，alpha 越小越靠近旧值', () => {
    fc.assert(
      fc.property(baseline, finite, (base, value) => {
        // 注意不能用 toBe：Alpha=1 时公式是 `1*value + 0*oldEma`，若 value 是 -0，
        // 后一项的 -0 与前一项相加会把 -0 规范化成 +0（IEEE 754 对符号零的规则）。
        // 数值上完全相等，只是 Object.is 会区分符号零。
        expect(updateEMA(base, value, 1).ema).toBeCloseTo(value, 10);
        expect(updateEMA(base, value, 1).ema === value || value === 0).toBe(true);

        const smallStep = updateEMA(base, value, 0.01);
        const bigStep = updateEMA(base, value, 0.9);
        expect(Math.abs(smallStep.ema - base.ema)).toBeLessThanOrEqual(Math.abs(bigStep.ema - base.ema) + 1e-9);
      }),
      { numRuns: 300 },
    );
  });

  it('方差始终非负，updateCount 恰好 +1', () => {
    fc.assert(
      fc.property(baseline, finite, alphaInRange, (base, value, alpha) => {
        const next = updateEMA(base, value, alpha);
        expect(next.emVar).toBeGreaterThanOrEqual(0);
        expect(Number.isNaN(next.emVar)).toBe(false);
        expect(next.updateCount).toBe((base.updateCount ?? 0) + 1);
      }),
      { numRuns: 500 },
    );
  });

  it('观测值恒等于基线时 EMA 不动（方差受浮点抵消误差影响，不保证单调）', () => {
    fc.assert(
      fc.property(saneBaseline, alphaInRange, (base, alpha) => {
        const next = updateEMA(base, base.ema, alpha);
        expect(next.ema).toBeCloseTo(base.ema, 9);

        // 方差**不**保证单调，这是公式的固有行为，不是缺陷：
        // deviation = value - newEma 在 value≈base.ema 时是两个相近数相减，抵消误差可达全精度损失；
        // 实测反例 {ema: 5.9e-34, alpha: 1e-6} 下 deviation² 比真实值大数个数量级，
        // 于是 alpha*dev² 反超 (1-alpha)*old。EMA 方差只保证「按公式逐项算」，
        // 不保证「观测稳定则方差下降」。所以这里只断言它仍是非负有限数。
        expect(next.emVar).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(next.emVar)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it('alpha 越界（<=0 或 >1）按注释拒绝', () => {
    fc.assert(
      fc.property(
        baseline,
        finite,
        fc.oneof(fc.double({ min: -1e6, max: 0, noNaN: true }), fc.double({ min: 1.0000001, max: 1e6, noNaN: true })),
        (base, value, alpha) => {
          expect(() => updateEMA(base, value, alpha)).toThrow('alpha 必须在 (0, 1] 范围内');
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe('batchUpdateEMA / computeEMAFromHistory · 性质', () => {
  it('批量更新 == 逐条更新（顺序敏感的折叠）', () => {
    fc.assert(
      fc.property(baseline, fc.array(finite, { maxLength: 8 }), alphaInRange, (base, values, alpha) => {
        let sequential = base;
        for (const value of values) sequential = updateEMA(sequential, value, alpha);

        const batched = batchUpdateEMA(base, values, alpha);
        expect(batched.ema).toBeCloseTo(sequential.ema, 6);
        expect(batched.emVar).toBeCloseTo(sequential.emVar, 6);
        expect(batched.updateCount).toBe(sequential.updateCount);
      }),
      { numRuns: 300 },
    );
  });

  it('空历史按注释拒绝；非空时首值即初始 EMA、计数等于样本数', () => {
    expect(() => computeEMAFromHistory([])).toThrow('历史数据不能为空');

    fc.assert(
      fc.property(fc.array(finite, { minLength: 1, maxLength: 10 }), alphaInRange, (values, alpha) => {
        const result = computeEMAFromHistory(values, alpha);
        // 首值是 initEMABaseline(values[0])，所以 EMA 首先等于它，随后被后续值拉走：
        // 单样本时严格等于首值；多样本时落在全体观测值的 [min, max] 内。
        expect(result.updateCount).toBe(values.length);
        const lo = Math.min(...values);
        const hi = Math.max(...values);
        expect(result.ema).toBeGreaterThanOrEqual(lo - 1e-6);
        expect(result.ema).toBeLessThanOrEqual(hi + 1e-6);
        if (values.length === 1) expect(result.ema).toBe(values[0]);
      }),
      { numRuns: 300 },
    );
  });

  it('initEMABaseline: 默认方差取 |v|*0.1 与 1 的较大者；显式 initialVar 优先', () => {
    fc.assert(
      fc.property(finite, (value) => {
        const base = initEMABaseline(value);
        expect(base.ema).toBe(value);
        expect(base.emVar).toBe(Math.max(1, Math.abs(value) * 0.1));
        expect(base.updateCount).toBe(1);

        expect(initEMABaseline(value, { initialVar: 42 }).emVar).toBe(42);
      }),
      { numRuns: 300 },
    );
  });
});

describe('calculateZScore / isAnomaly · 性质', () => {
  const mature: EMABaseline = { ema: 50, emVar: 4, updateCount: 10 };

  it('value 等于均值时 Z-Score 为 0；偏离越远 |Z| 越大', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: 0, max: 1e6, noNaN: true }),
        (ema, gap) => {
          const base: EMABaseline = { ema, emVar: 4, updateCount: 10 };
          expect(calculateZScore(ema, base)).toBe(0);

          const near = calculateZScore(ema + gap, base);
          const far = calculateZScore(ema + gap * 2, base);
          expect(Math.abs(far)).toBeGreaterThanOrEqual(Math.abs(near) - 1e-9);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('数据量不足 / 方差过小时返回 0（不是 Infinity 或 NaN）', () => {
    fc.assert(
      fc.property(finite, fc.integer({ min: 0, max: 4 }), finite, (value, count, ema) => {
        const base: EMABaseline = { ema, emVar: 4, updateCount: count };
        expect(calculateZScore(value, base)).toBe(0);
      }),
      { numRuns: 200 },
    );

    fc.assert(
      fc.property(
        finite,
        fc.double({ min: 0, max: 0.0009, noNaN: true }),
        fc.integer({ min: 5, max: 100 }),
        (value, variance, count) => {
          const base: EMABaseline = { ema: 0, emVar: variance, updateCount: count };
          expect(calculateZScore(value, base)).toBe(0);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('Z-Score 恒为有限数（不会因极端输入变 NaN/Infinity）', () => {
    fc.assert(
      fc.property(finite, finite, fc.double({ min: 5, max: 100, noNaN: true }), fc.double({ min: 0.001, max: 1e12, noNaN: true }), (value, ema, count, variance) => {
        const z = calculateZScore(value, { ema, emVar: variance, updateCount: count });
        expect(Number.isFinite(z)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('isAnomaly 与 |Z-Score| >= threshold 同一口径', () => {
    fc.assert(
      fc.property(finite, fc.double({ min: 0.001, max: 1e12, noNaN: true }), fc.double({ min: 0, max: 10, noNaN: true }), (gap, variance, threshold) => {
        const z = calculateZScore(mature.ema + gap, { ...mature, emVar: variance });
        expect(isAnomaly(mature.ema + gap, { ...mature, emVar: variance }, threshold)).toBe(
          Math.abs(z) >= threshold,
        );
      }),
      { numRuns: 400 },
    );
  });
});

/**
 * 已知缺陷（2026-12-05 性质测试发现，**未修**——ema.ts 无业务调用方，改动无法验证）。
 * 两条都用「现状」断言钉住：将来有人接线并修好时，这里会红，提醒同步更新这份契约。
 */
describe('ema · 已知缺陷（接线前必修）', () => {
  it('非有限基线（Infinity EMA）让 Z-Score 变 -Infinity → isAnomaly 恒为 true（持续误报）', () => {
    const poisoned: EMABaseline = { ema: Infinity, emVar: 4, updateCount: 10 };
    // 期望应当是「无法判定 → 0」或拒绝，实际是 -Infinity
    expect(calculateZScore(5, poisoned)).toBe(-Infinity);
    expect(isAnomaly(5, poisoned)).toBe(true);
    // 反方向同样恒真：任何值都被判为异常
    expect(isAnomaly(-1e9, poisoned)).toBe(true);
  });

  it('非有限观测值污染基线：Infinity / NaN 会永久留在 EMA 与方差里', () => {
    // 单样本 Infinity 直接把基线钉成 Infinity（JSON 序列化后是 null，落库即脏数据）
    const infinite = computeEMAFromHistory([Infinity]);
    expect(Number.isFinite(infinite.ema)).toBe(false);
    expect(Number.isFinite(infinite.emVar)).toBe(false);

    // NaN 一旦进入就不可逆：后续所有正常观测都无法把它拉回来
    const nan = computeEMAFromHistory([1, NaN, 3]);
    expect(Number.isNaN(nan.ema)).toBe(true);
    const recovered = updateEMA(nan, 100, 0.9);
    expect(Number.isNaN(recovered.ema)).toBe(true);
  });
});
