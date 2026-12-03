/**
 * 用户 KC 升格判定策略单测（2026-12-03）。
 * 只测纯策略层：代码预过滤 + 两个二值信号，不碰 DB / 决策 provider。
 */
import {
  deterministicCovered,
  resolveKcPromotionMode,
  resolvePromotionAction,
} from '../KcPromotionService';

describe('resolvePromotionAction', () => {
  it('addressed 直接 skip，不进模型', () => {
    expect(resolvePromotionAction({ status: 'addressed', occurrenceCount: 5, confidence: 75, realGap: 0.9, covered: 0.1 }).action)
      .toBe('skip');
  });

  it('单次出现或低置信度先 hold，不进模型', () => {
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 1, confidence: 100, realGap: 0.9, covered: 0.1 }).action)
      .toBe('hold');
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 5, confidence: 25, realGap: 0.9, covered: 0.1 }).action)
      .toBe('hold');
  });

  it('决策信号缺失 → hold（fail-closed）', () => {
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 3, confidence: 75, realGap: null, covered: null }))
      .toMatchObject({ action: 'hold', reason: 'decision-unavailable' });
  });

  it('真实断层且主干未覆盖 → promote', () => {
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 6, confidence: 75, realGap: 0.69, covered: 0.28 }).action)
      .toBe('promote');
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 2, confidence: 75, realGap: 0.81, covered: 0.65 }).action)
      .toBe('promote');
  });

  it('主干已覆盖 → attach', () => {
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 4, confidence: 100, realGap: 0.79, covered: 0.88 }).action)
      .toBe('attach');
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 3, confidence: 75, realGap: 0.63, covered: 0.96 }).action)
      .toBe('attach');
  });

  it('realGap 不足 0.6 → hold，即使 covered 很高', () => {
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 3, confidence: 75, realGap: 0.57, covered: 0.75 }).action)
      .toBe('hold');
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 3, confidence: 75, realGap: 0.09, covered: 0.68 }).action)
      .toBe('hold');
  });

  it('阈值边界：realGap=0.6 可进；covered=0.7 算覆盖', () => {
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 3, confidence: 75, realGap: 0.6, covered: 0.69 }).action)
      .toBe('promote');
    expect(resolvePromotionAction({ status: 'confirmed', occurrenceCount: 3, confidence: 75, realGap: 0.6, covered: 0.7 }).action)
      .toBe('attach');
  });

  it('决策不可用时的确定性兜底：covered 决定 attach/promote', () => {
    expect(resolvePromotionAction({
      status: 'confirmed', occurrenceCount: 3, confidence: 75,
      realGap: 1, covered: 0, mode: 'deterministic-fallback',
    }).action).toBe('promote');
    expect(resolvePromotionAction({
      status: 'confirmed', occurrenceCount: 3, confidence: 75,
      realGap: 1, covered: 1, mode: 'deterministic-fallback',
    }).action).toBe('attach');
  });
});

describe('deterministicCovered', () => {
  const backbone = [
    { id: 'cpt_aas', label: '用AAS判定三角形全等' },
    { id: 'cpt_chord', label: '对齐和弦变化与歌词进入点' },
  ];

  it('候选 conceptId 命中主干集合 → covered', () => {
    expect(deterministicCovered({ conceptId: 'cpt_aas', conceptKey: '标注全等判定依据', canonicalLabel: 'AAS边须为夹边' }, backbone))
      .toEqual({ covered: true, parentConceptId: 'cpt_aas' });
  });

  it('conceptKey 与主干名词面包含 → covered', () => {
    expect(deterministicCovered({ conceptId: null, conceptKey: '对齐和弦变化', canonicalLabel: null }, backbone))
      .toEqual({ covered: true, parentConceptId: 'cpt_chord' });
  });

  it('无匹配 → not covered', () => {
    expect(deterministicCovered({ conceptId: null, conceptKey: '完全无关的概念', canonicalLabel: null }, backbone))
      .toEqual({ covered: false, parentConceptId: null });
  });
});

describe('resolveKcPromotionMode', () => {
  const originalMode = process.env.KC_PROMOTION_MODE;
  const originalAllowReal = process.env.KC_PROMOTION_ALLOW_REAL;

  afterEach(() => {
    if (originalMode === undefined) delete process.env.KC_PROMOTION_MODE;
    else process.env.KC_PROMOTION_MODE = originalMode;
    if (originalAllowReal === undefined) delete process.env.KC_PROMOTION_ALLOW_REAL;
    else process.env.KC_PROMOTION_ALLOW_REAL = originalAllowReal;
  });

  it('默认：虚拟学习者 apply，真实学习者 decision-only', () => {
    delete process.env.KC_PROMOTION_MODE;
    delete process.env.KC_PROMOTION_ALLOW_REAL;
    expect(resolveKcPromotionMode(true)).toBe('apply');
    expect(resolveKcPromotionMode(false)).toBe('decision-only');
  });

  it('显式 decision-only 优先于虚拟默认', () => {
    process.env.KC_PROMOTION_MODE = 'decision-only';
    expect(resolveKcPromotionMode(true)).toBe('decision-only');
  });

  it('KC_PROMOTION_ALLOW_REAL=1 放开真实学习者', () => {
    delete process.env.KC_PROMOTION_MODE;
    process.env.KC_PROMOTION_ALLOW_REAL = '1';
    expect(resolveKcPromotionMode(false)).toBe('apply');
  });
});
