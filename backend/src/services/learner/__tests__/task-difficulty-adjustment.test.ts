/**
 * 任务级难度自动调整：档位由代码给（LLM 只出观测），且必须可审计、可回归。
 */
import {
  CHALLENGE_CAP_LIMITS,
  D_FLOOR_ABSOLUTE,
  decideTaskDifficulty,
  resolveBaselineLevel,
  resolveDifficultyFloor,
} from '../TaskDifficultyAdjustmentService';

const metrics = (lss: number, ktl: number, lf: number) => ({ lss, ktl, lf, lsb: ktl - lf });

/** 基线：普通任务（cognitiveLoad=medium → 5）、课内/全局都正常 */
const normalInput = () => ({
  baselineLevel: 5,
  globalMetrics: metrics(2, 3, 1),
  lessonMetrics: metrics(2, 3, 1),
  learningControlState: { paceMode: 'steady', conceptLoad: 'medium', challengeLevelCap: 'medium' } as const,
  fatigueRisk: 'low',
  recommendedPacing: 'moderate',
  knowledgeSignals: { fragileCount: 0, strugglingCount: 0, prerequisiteGapCount: 0 },
});

describe('resolveBaselineLevel（任务基线是确定的，不随表述漂移）', () => {
  it('认知档位优先：low/medium/high → 3/5/7', () => {
    expect(resolveBaselineLevel({ cognitiveLoad: 'low' })).toBe(3);
    expect(resolveBaselineLevel({ cognitiveLoad: 'medium' })).toBe(5);
    expect(resolveBaselineLevel({ cognitiveLoad: 'high' })).toBe(7);
  });

  it('没有认知档位时回落到认知层级，都没有则取中位 5', () => {
    expect(resolveBaselineLevel({ cognitiveLevel: 'apply' })).toBe(5);
    expect(resolveBaselineLevel({ cognitiveLevel: 'create' })).toBe(8);
    expect(resolveBaselineLevel({})).toBe(5);
  });
});

describe('decideTaskDifficulty：独立成功率带（§7 P1-1，2026-09-17）', () => {
  it('低于带 + 样本足够 → 降一档，理由码 success_rate_below_band', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      successBand: { action: 'downgrade', rate: 0.5, sample: 10 },
    });
    expect(decision.delta).toBe(-1);
    expect(decision.direction).toBe('decrease');
    expect(decision.reasons).toContain('success_rate_below_band');
    expect(decision.evidence.successBandRate).toBe(0.5);
    expect(decision.evidence.successBandSample).toBe(10);
  });

  it('高于带 → **即使存在知识类理由也升档**（带是主指标；旧口径"无任何理由"是只有刹车没有油门）', () => {
    const legacy = decideTaskDifficulty({
      ...normalInput(),
      learningControlState: { paceMode: 'steady', conceptLoad: 'medium', challengeLevelCap: 'high' } as const,
      knowledgeSignals: { fragileCount: 2, strugglingCount: 1, prerequisiteGapCount: 0 },
    });
    // #59/#60 第 6 条：普通 fragile/struggling 不再一票否决升档（只留痕）
    expect(legacy.direction).toBe('increase');

    const withBand = decideTaskDifficulty({
      ...normalInput(),
      learningControlState: { paceMode: 'steady', conceptLoad: 'medium', challengeLevelCap: 'high' } as const,
      knowledgeSignals: { fragileCount: 2, strugglingCount: 1, prerequisiteGapCount: 0 },
      successBand: { action: 'upgrade', rate: 0.97, sample: 12 },
    });
    expect(withBand.delta).toBe(1);
    expect(withBand.direction).toBe('increase');
    expect(withBand.reasons).toContain('success_rate_above_band');
    expect(withBand.reasons).toContain('fragile_concepts'); // 理由仍留痕（模型据此给支架），只是不再一票否决
  });

  it('带内 / 样本不足（hold）→ 带本身不触发调整（不降档、不带理由码）', () => {
    const inside = decideTaskDifficulty({ ...normalInput(), successBand: { action: 'hold', rate: 0.85, sample: 20 } });
    expect(inside.direction).toBe('keep');
    expect(inside.reasons).toEqual([]);

    const tooFew = decideTaskDifficulty({ ...normalInput(), successBand: { action: 'hold', rate: 1.0, sample: 2 } });
    expect(tooFew.direction).toBe('keep');
  });

  /**
   * 升档只认独立传感器（2026-11-30，外部评审风险 #1「升档支路自证回路」）。
   * 背景：hold 过去会继续落入 canIncrease，而 canIncrease 的两个条件（cap=high、lss<=4）都派生自
   * wrapup 模型对课堂的自评——样本不足的新学习者只有这一条升档路径，油门等于由自评派生。
   */
  describe('带了判定时升档只认带（自评不升档）', () => {
    /** 自评口径下"有余力"的输入：cap=high 且课内低负荷——不带带裁决时走兼容路径会升档 */
    const eligibleInput = () => ({
      ...normalInput(),
      lessonMetrics: metrics(3, 6, 2),
      learningControlState: { paceMode: 'push', conceptLoad: 'high', challengeLevelCap: 'high' } as const,
    });

    it('基线自检：不提供带裁决（undefined / null）→ 兼容路径仍升档（离线脚本、不接传感器的调用方）', () => {
      expect(decideTaskDifficulty({ ...eligibleInput() }).direction).toBe('increase');
      expect(decideTaskDifficulty({ ...eligibleInput(), successBand: null }).direction).toBe('increase');
      expect(decideTaskDifficulty({ ...eligibleInput(), successBand: undefined }).direction).toBe('increase');
    });

    it('样本不足（hold，sample 2/6）→ 即使自评"有余力"也不升档（先测量再控制）', () => {
      const decision = decideTaskDifficulty({ ...eligibleInput(), successBand: { action: 'hold', rate: 1.0, sample: 2 } });
      expect(decision.delta).toBe(0);
      expect(decision.direction).toBe('keep');
      expect(decision.reasons).not.toContain('ready_to_accelerate');
      // 证据快照如实留痕：是带说了"不动"，不是没有余力信号
      expect(decision.evidence.successBandAction).toBe('hold');
      expect(decision.evidence.successBandSample).toBe(2);
    });

    it('带内（hold，0.85）→ 同样不走自评升档：带内是死区，避免「自评升档 → 成功率跌出带 → 降档」的极限环', () => {
      const decision = decideTaskDifficulty({ ...eligibleInput(), successBand: { action: 'hold', rate: 0.85, sample: 20 } });
      expect(decision.direction).toBe('keep');
      expect(decision.reasons).not.toContain('ready_to_accelerate');
    });

    it('带读取失败口径（sample 0 的 hold）→ 不升档（fail-closed；生产调用方不再用 null 表示读失败）', () => {
      const decision = decideTaskDifficulty({
        ...eligibleInput(),
        successBand: { action: 'hold', rate: null, sample: 0 },
      });
      expect(decision.direction).toBe('keep');
    });

    it('带了判定时，唯一的升档来源仍是带高于上沿（upgrade）', () => {
      const decision = decideTaskDifficulty({ ...eligibleInput(), successBand: { action: 'upgrade', rate: 0.97, sample: 12 } });
      expect(decision.delta).toBe(1);
      expect(decision.reasons).toContain('success_rate_above_band');
    });
  });

  it('升档仍受 challengeLevelCap 封顶（cap=medium 时升档被 ceiling 吃掉）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      successBand: { action: 'upgrade', rate: 0.97, sample: 12 },
    });
    expect(decision.cap).toBe(CHALLENGE_CAP_LIMITS.medium);
    expect(decision.adjusted).toBeLessThanOrEqual(CHALLENGE_CAP_LIMITS.medium);
    expect(decision.reasons).toContain('success_rate_above_band');
  });
});

describe('decideTaskDifficulty（调整档位与依据）', () => {
  it('状态正常 → 保持基线，无依据码', () => {
    const decision = decideTaskDifficulty(normalInput());
    expect(decision.direction).toBe('keep');
    expect(decision.adjusted).toBe(5);
    expect(decision.reasons).toEqual([]);
  });

  it('本路径最近高压（lss 命中 high 档 8.2）→ 降一档', () => {
    const decision = decideTaskDifficulty({ ...normalInput(), lessonMetrics: metrics(8.2, 3.7, 2.4) });
    expect(decision.direction).toBe('decrease');
    expect(decision.adjusted).toBe(4);
    expect(decision.reasons).toContain('lesson_stress_high');
  });

  it('良性吃力（mid 档数值 7.2）不降档——mid 的中点不是高压（2026-11-23 复核）', () => {
    const decision = decideTaskDifficulty({ ...normalInput(), lessonMetrics: metrics(7.2, 3.7, 2.4) });
    expect(decision.direction).toBe('keep');
    expect(decision.reasons).not.toContain('lesson_stress_high');
  });

  it('没有本路径历史时不借用别的路径的单课压力（LSS 是会话级量）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: null,
      globalMetrics: metrics(8.2, 3.7, 2.4), // 全局 lss 高（别的路径的难课），但全局疲劳不高
    });
    expect(decision.direction).toBe('keep');
    expect(decision.reasons).not.toContain('lesson_stress_high');
    expect(decision.evidence.lessonScopeIsPath).toBe(false);
  });

  it('路径失衡（form<0 且基座成熟）→ 降一档', () => {
    // 相对量判据（ACWR/form）：ktl=8 已过 minKtlForRatio 门 → form=8-10=-2<0 判失衡。
    // 旧口径 `lf>=6` 在 PMC 日负荷下失效（量随课量放大），故 fixture 用成熟基座表达失衡。
    const decision = decideTaskDifficulty({ ...normalInput(), lessonMetrics: metrics(2, 8, 10) });
    expect(decision.direction).toBe('decrease');
    expect(decision.reasons).toContain('path_load_unbalanced');
  });

  it('总负担高（疲劳）→ 降一档（学习者级信号，不分路径）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      fatigueRisk: 'high',
      globalMetrics: metrics(3, 5, 7),
    });
    expect(decision.direction).toBe('decrease');
    expect(decision.reasons).toContain('fatigue_high');
  });

  it('知识证据（脆弱/挣扎/前置缺口）**不再降档**：只挡升档，档位保持基线（政策，§3.10）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      knowledgeSignals: { fragileCount: 1, strugglingCount: 1, prerequisiteGapCount: 2 },
    });
    expect(decision.delta).toBe(0);
    expect(decision.adjusted).toBe(5);
    expect(decision.direction).toBe('keep');
    // 理由仍然全部留痕（模型据此给支架）
    expect(decision.reasons).toEqual(['fragile_concepts', 'struggling_concepts', 'prerequisite_gaps']);
  });

  it('负荷类理由才降档；知识类不叠加降档深度（1 负荷 + 1 知识 → 只 -1）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(8.2, 3.7, 2.4), // 课内压力大
      knowledgeSignals: { fragileCount: 3, strugglingCount: 0, prerequisiteGapCount: 0 },
    });
    expect(decision.delta).toBe(-1);
    expect(decision.adjusted).toBe(4);
    expect(decision.reasons).toEqual(['lesson_stress_high', 'fragile_concepts']);
  });

  it('challengeLevelCap=low → 封顶 4（封顶不额外计一档，理由是"被上限截断"）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      baselineLevel: 7,
      learningControlState: { paceMode: 'recover', conceptLoad: 'low', challengeLevelCap: 'low' },
    });
    expect(decision.cap).toBe(CHALLENGE_CAP_LIMITS.low);
    expect(decision.adjusted).toBe(4);
    // 上限是"封顶"：用独立布尔位标识，不混进"降档证据"，否则会被当成一条可缓解的理由
    expect(decision.capApplied).toBe(true);
    expect(decision.reasons).toEqual([]);
  });

  it('同一份证据不被算两次：本路径压力大 + 上限 low → 只降一档', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(8.2, 3.7, 2.4),
      learningControlState: { paceMode: 'recover', conceptLoad: 'low', challengeLevelCap: 'low' },
    });
    expect(decision.delta).toBe(-1);
    expect(decision.adjusted).toBe(4);
    expect(decision.reasons).toEqual(['lesson_stress_high']);
  });

  it('没有本路径历史时，路径级证据（失衡/单课压力）都不参与判定，只走全局层', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: null,
      globalMetrics: metrics(2, 3, 4), // 全局 lsb = -1 → 全局层失衡
    });
    expect(decision.reasons).toEqual(['global_imbalance']);
    expect(decision.reasons).not.toContain('path_load_unbalanced');
    expect(decision.reasons).not.toContain('lesson_stress_high');
  });

  it('有余力（cap high + 课内低负荷）→ 升一档，且只升一档', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(3, 6, 2),
      learningControlState: { paceMode: 'push', conceptLoad: 'high', challengeLevelCap: 'high' },
    });
    expect(decision.direction).toBe('increase');
    expect(decision.delta).toBe(1);
    expect(decision.reasons).toEqual(['ready_to_accelerate']);
  });

  it('升档门槛不再重复消费同一份证据：cap high 即视为有余力（不再额外要求 paceMode/ktl/lf）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(4, 5, 2.5), // ktl=5 刚好、lf=2.5；旧门槛要求 ktl≥5 && lf≤3 && paceMode='push'
      learningControlState: { paceMode: 'steady', conceptLoad: 'high', challengeLevelCap: 'high' },
    });
    expect(decision.delta).toBe(1);
    expect(decision.reasons).toEqual(['ready_to_accelerate']);
  });

  it('升档 + 知识类理由：fragile/struggling 只留支架，不吃掉 ready_to_accelerate（2026-11-23）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(3, 6, 2),
      learningControlState: { paceMode: 'push', conceptLoad: 'high', challengeLevelCap: 'high' },
      knowledgeSignals: { fragileCount: 2, strugglingCount: 1, prerequisiteGapCount: 0 },
    });
    expect(decision.delta).toBe(1);
    // 知识类理由不否决升档，也就不能把「有余力」的标签挤掉——否则 push 的
    // 「减少示范与提示」提示词在 fragile 恒大于 0 的真实载荷里永远不触发。
    expect(decision.reasons).toEqual(['fragile_concepts', 'struggling_concepts', 'ready_to_accelerate']);
  });

  it('上一节课紧绷（lss>4）→ 即使上限允许也不升档', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(4.5, 6, 2),
      learningControlState: { paceMode: 'push', conceptLoad: 'high', challengeLevelCap: 'high' },
    });
    expect(decision.direction).toBe('keep');
    expect(decision.delta).toBe(0);
  });

  it('高严重度知识理由仍然不升档（普通 fragile 已改为止损留痕，见 #59/#60 严重度门）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(3, 6, 2),
      learningControlState: { paceMode: 'push', conceptLoad: 'high', challengeLevelCap: 'high' },
      knowledgeSignals: { fragileCount: 1, strugglingCount: 0, severeStrugglingCount: 1, prerequisiteGapCount: 0 },
    });
    expect(decision.direction).toBe('keep');
    expect(decision.delta).toBe(0);
    expect(decision.reasons).toEqual(['fragile_concepts', 'severe_struggling_concepts']);
  });

  it('台账"可度量理由"= 判定器负荷类理由剔除软传感器 frustration_streak（单一事实源）', async () => {
    const ledger = await import('../TaskDifficultyAdjustmentLedger');
    expect([...ledger.METRIC_BASED_REASONS].sort()).toEqual(
      [...(await import('../TaskDifficultyAdjustmentService')).LOAD_BASED_DECREASE_REASONS]
        .filter((reason) => reason !== 'frustration_streak')
        .sort(),
    );
    expect(ledger.METRIC_BASED_REASONS).not.toContain('frustration_streak');
  });

  it('难度永远落在 [1, cap] 内，且不越过 0-10 刻度', () => {
    const floor = decideTaskDifficulty({
      ...normalInput(),
      baselineLevel: 1,
      fatigueRisk: 'high',
      knowledgeSignals: { fragileCount: 3, strugglingCount: 3, prerequisiteGapCount: 3 },
    });
    expect(floor.adjusted).toBe(1);
    expect(floor.delta).toBe(0); // 已在下限，调整后不变
    const ceiling = decideTaskDifficulty({
      ...normalInput(),
      baselineLevel: 10,
      learningControlState: { paceMode: 'push', conceptLoad: 'high', challengeLevelCap: 'high' },
      lessonMetrics: metrics(3, 6, 2),
    });
    expect(ceiling.adjusted).toBeLessThanOrEqual(10);
  });

  it('证据快照完整（可审计）', () => {
    const decision = decideTaskDifficulty({ ...normalInput(), lessonMetrics: metrics(8.2, 3.7, 2.4) });
    expect(decision.evidence).toMatchObject({
      lessonLss: 8.2,
      lessonScopeIsPath: true,
      challengeLevelCap: 'medium',
      globalPacing: 'moderate',
    });
  });
});

/**
 * 情感闭环（§4.5）：连续受挫 → 降档/减速的信号化。
 * 纪律：`emotionalState`/`frustratedStreak` 是 **LLM 软传感器**，
 * **只允许降档/减速**，绝不能成为升档依据。
 */
describe('decideTaskDifficulty：连续受挫只降档/减速（§4.5）', () => {
  const upgradeReady = () => ({
    ...normalInput(),
    learningControlState: { paceMode: 'push', conceptLoad: 'low', challengeLevelCap: 'high' } as const,
    successBand: { action: 'upgrade' as const, rate: 1, sample: 10 },
  });

  it('基线自检：无受挫时该输入确实会升档（否则下面的对比没意义）', () => {
    expect(decideTaskDifficulty(upgradeReady()).direction).toBe('increase');
  });

  it('连续受挫 ≥2 轮 → 降档，理由计入（软传感器只做减速）', () => {
    const d = decideTaskDifficulty({ ...normalInput(), recentFrustrationStreak: 2 });
    expect(d.direction).toBe('decrease');
    expect(d.reasons).toContain('frustration_streak');
    expect(d.adjusted).toBeLessThan(d.baseline);
  });

  it('只受挫 1 轮 → 不动（与 PF 逃生舱同阈值 2）', () => {
    const d = decideTaskDifficulty({ ...normalInput(), recentFrustrationStreak: 1 });
    expect(d.direction).toBe('keep');
    expect(d.reasons).not.toContain('frustration_streak');
  });

  it('受挫中遇到"带说太容易" → 暂缓升档（既不升、也不额外降）', () => {
    const baseline = decideTaskDifficulty(upgradeReady());
    const frustrated = decideTaskDifficulty({ ...upgradeReady(), recentFrustrationStreak: 2 });
    expect(frustrated.direction).toBe('keep');
    expect(frustrated.adjusted).toBe(baseline.baseline);
    expect(frustrated.adjusted).toBeLessThan(baseline.adjusted);
  });

  it('缺省/非法值一律按 0（读不到 ≠ 受挫）', () => {
    expect(decideTaskDifficulty(normalInput()).direction).toBe('keep');
    expect(decideTaskDifficulty({ ...normalInput(), recentFrustrationStreak: null }).direction).toBe('keep');
    expect(decideTaskDifficulty({ ...normalInput(), recentFrustrationStreak: Number.NaN }).direction).toBe('keep');
    expect(decideTaskDifficulty({ ...normalInput(), recentFrustrationStreak: -3 }).direction).toBe('keep');
  });
});

/**
 * 最小挑战保底（D_floor，2026-09-18 · Q13）：
 * 降档最多低于基线 1 档、且绝对值不低于 3；只约束降档，不影响升档与封顶。
 */
describe('decideTaskDifficulty：最小挑战保底 D_floor', () => {
  it('resolveDifficultyFloor：低基线不被抬升，高基线最多降 1 档、且不低于 3', () => {
    expect(resolveDifficultyFloor(1)).toBe(1);
    expect(resolveDifficultyFloor(2)).toBe(2);
    expect(resolveDifficultyFloor(3)).toBe(D_FLOOR_ABSOLUTE);
    expect(resolveDifficultyFloor(4)).toBe(3);
    expect(resolveDifficultyFloor(5)).toBe(4);
    expect(resolveDifficultyFloor(7)).toBe(6);
    expect(resolveDifficultyFloor(10)).toBe(9);
  });

  it('两条降档理由也最多 -1（2026-10-24：-2 死代码移除，降档上限内建在判定里）', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(7.5, 4, 6.5), // lesson_stress_high + path_load_unbalanced
      globalMetrics: metrics(2, 3, 6.5),   // fatigue_high（global lf>=6）
    });
    // 多条降档理由不叠加：delta 直接 -1，desired 已等于地板，无需地板再抬
    expect(decision.floor).toBe(4);
    expect(decision.floorApplied).toBe(false);
    expect(decision.delta).toBe(-1);
    expect(decision.adjusted).toBe(4);
    expect(decision.direction).toBe('decrease');
  });

  it('低基线（3）遇降档理由 → 绝对地板 3，不再下探', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      baselineLevel: 3,
      globalMetrics: metrics(2, 3, 7), // fatigue_high
    });
    expect(decision.floor).toBe(D_FLOOR_ABSOLUTE);
    expect(decision.adjusted).toBe(D_FLOOR_ABSOLUTE);
    expect(decision.delta).toBe(0);
    expect(decision.floorApplied).toBe(true);
  });

  it('地板不影响升档', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      lessonMetrics: metrics(3, 6, 2),
      learningControlState: { paceMode: 'push', conceptLoad: 'high', challengeLevelCap: 'high' },
    });
    expect(decision.delta).toBe(1);
    expect(decision.floorApplied).toBe(false);
  });

  it('地板不干扰封顶：cap=low 仍把基线 7 压到 4，且不误报地板生效', () => {
    const decision = decideTaskDifficulty({
      ...normalInput(),
      baselineLevel: 7,
      learningControlState: { paceMode: 'recover', conceptLoad: 'low', challengeLevelCap: 'low' },
    });
    expect(decision.floor).toBe(6);
    expect(decision.capApplied).toBe(true);
    expect(decision.floorApplied).toBe(false);
    expect(decision.adjusted).toBe(CHALLENGE_CAP_LIMITS.low);
  });
});

describe('decideTaskDifficulty · 知识理由的严重度门（#59/#60 第 6 条）', () => {
  const capable = () => ({
    ...normalInput(),
    learningControlState: { paceMode: 'steady', conceptLoad: 'medium', challengeLevelCap: 'high' } as const,
  });

  it('只有普通 fragile/struggling、无负荷理由 → 允许升档（旧口径被焊死）', () => {
    const decision = decideTaskDifficulty({
      ...capable(),
      knowledgeSignals: { fragileCount: 3, strugglingCount: 1, prerequisiteGapCount: 0 },
    });
    expect(decision.delta).toBe(1);
    expect(decision.direction).toBe('increase');
    // 理由仍全部留痕给模型做支架
    expect(decision.reasons).toEqual(expect.arrayContaining(['fragile_concepts', 'struggling_concepts']));
  });

  it('高危卡点（severeStruggling>0）→ 仍然挡升档', () => {
    const decision = decideTaskDifficulty({
      ...capable(),
      knowledgeSignals: { fragileCount: 0, strugglingCount: 0, severeStrugglingCount: 1, prerequisiteGapCount: 0 },
    });
    expect(decision.direction).toBe('keep');
  });

  it('真实前置缺口 → 仍然挡升档', () => {
    const decision = decideTaskDifficulty({
      ...capable(),
      knowledgeSignals: { fragileCount: 0, strugglingCount: 0, prerequisiteGapCount: 1 },
    });
    expect(decision.direction).toBe('keep');
  });

  it('负荷类理由仍然一票否决（知识类放宽不波及刹车）', () => {
    const decision = decideTaskDifficulty({
      ...capable(),
      lessonMetrics: metrics(8.2, 3, 1),
      knowledgeSignals: { fragileCount: 0, strugglingCount: 0, prerequisiteGapCount: 0 },
    });
    expect(decision.direction).toBe('decrease');
    expect(decision.reasons).toContain('lesson_stress_high');
  });
});
