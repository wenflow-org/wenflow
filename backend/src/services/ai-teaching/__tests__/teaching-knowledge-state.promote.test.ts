import { capUnverifiedCoreMastery, promoteCheckpointMastery, promoteIndependentKcsMastery } from '../teaching-knowledge-state';

const points = () => ([
  { name: '取数范围与字段口径', status: 'pending' as const, progress: 0, kcId: 'kc-1' },
  { name: '筛选条件与业务边界', status: 'learning' as const, progress: 40, kcId: 'kc-2' },
]);

describe('promoteIndependentKcsMastery（对话独立证据 → 看板）', () => {
  it('合同 independentKcs 命中的点回写 mastered/100（大小写/空白不挑剔），others 不动', () => {
    const out = promoteIndependentKcsMastery(points(), [' 取数范围与字段口径 ', '不存在']);
    expect(out[0]).toMatchObject({ name: '取数范围与字段口径', status: 'mastered', progress: 100, kcId: 'kc-1' });
    expect(out[1]).toMatchObject({ status: 'learning', progress: 40 });
  });

  it('空 independentKcs 不改变任何点', () => {
    expect(promoteIndependentKcsMastery(points(), [])).toEqual(points());
  });

  it('2026-12-24 R22：requireDepthCheck 且该 KC 无 depthChecked 证据 → 最高 learning/79，不写 mastered/100；收束/其它点不动', () => {
    const input = points();
    const out = promoteIndependentKcsMastery(input, ['取数范围与字段口径'], {
      requireDepthCheck: true,
      depthCheckedKcs: [],
    });
    expect(out[0]).toMatchObject({ status: 'learning', progress: 79, kcId: 'kc-1' });
    expect(out[1]).toBe(input[1]);
    expect(out.some((p) => (p.status as string) === 'mastered')).toBe(false);
  });

  it('2026-12-24 R22：同 KC 补齐 depthChecked:true 证据 → 晋升 mastered/100；异名 KC 的深度证据不代放行', () => {
    const withDepth = promoteIndependentKcsMastery(points(), ['取数范围与字段口径'], {
      requireDepthCheck: true,
      depthCheckedKcs: ['取数范围与字段口径'],
    });
    expect(withDepth[0]).toMatchObject({ status: 'mastered', progress: 100 });
    const otherKcOnly = promoteIndependentKcsMastery(points(), ['取数范围与字段口径'], {
      requireDepthCheck: true,
      depthCheckedKcs: ['筛选条件与业务边界'],
    });
    expect(otherKcOnly[0]).toMatchObject({ status: 'learning', progress: 79 });
    // 非深度闸课（未要求）维持旧口径
    const noGate = promoteIndependentKcsMastery(points(), ['取数范围与字段口径'], { requireDepthCheck: false, depthCheckedKcs: [] });
    expect(noGate[0]).toMatchObject({ status: 'mastered', progress: 100 });
  });

  it('2026-12-24 R22：已虚高 mastered/100 的点在缺深度证据时回落 learning 且进度封顶 79', () => {
    const inflated = [{ name: '取数范围与字段口径', status: 'mastered' as const, progress: 100, kcId: 'kc-1' }];
    const out = promoteIndependentKcsMastery(inflated, ['取数范围与字段口径'], {
      requireDepthCheck: true,
      depthCheckedKcs: [],
    });
    expect(out[0]).toMatchObject({ status: 'learning', progress: 79 });
  });
});

describe('capUnverifiedCoreMastery（2026-12-25 真课走查：模型自评 mastered 不能绕过 R22 合同核验）', () => {
  const modelDeclared = () => ([
    { name: '分支指针标定两线终点与提交归属', status: 'mastered' as const, progress: 90, kcId: 'kc-1b', evidenceSource: 'llm' as const },
    { name: '提交图纵向位置不能跨线比新旧', status: 'learning' as const, progress: 55, kcId: 'kc-1c' },
  ]);
  it('合同独立证据为空（如模型把提示后的 pass 记成 hinted）→ 已写 mastered/90 的点封顶回 learning/79', () => {
    const out = capUnverifiedCoreMastery(modelDeclared(), ['分支指针标定两线终点与提交归属', '提交图纵向位置不能跨线比新旧'], []);
    expect(out[0]).toMatchObject({ status: 'learning', progress: 79 });
    expect(out[1]).toMatchObject({ status: 'learning', progress: 55 });
    expect(out.some((p) => (p.status as string) === 'mastered')).toBe(false);
  });

  it('只有同时进入 verified 的核心 KC 保持模型自评；未达 80 的点与核心外点不动', () => {
    const input = modelDeclared();
    const verified = capUnverifiedCoreMastery(input, ['分支指针标定两线终点与提交归属', '提交图纵向位置不能跨线比新旧'], [' 分支指针标定两线终点与提交归属 ']);
    expect(verified[0]).toMatchObject({ status: 'mastered', progress: 90 });
    expect(verified[1]).toMatchObject({ status: 'learning', progress: 55 });
    expect(verified[0]).toBe(input[0]);
    const outsider = [{ name: '课外概念', status: 'mastered' as const, progress: 100 }];
    expect(capUnverifiedCoreMastery(outsider, ['分支指针标定两线终点与提交归属'], [])[0]).toBe(outsider[0]);
  });

  it('R22 串联：verified 独立+深度证据经 promote 正常晋升 mastered/100；未 verified 即使独立也先 79 再受深度闸约束', () => {
    const afterVerified = promoteIndependentKcsMastery(modelDeclared(), ['分支指针标定两线终点与提交归属'], {
      requireDepthCheck: true, depthCheckedKcs: ['分支指针标定两线终点与提交归属'],
    });
    expect(afterVerified[0]).toMatchObject({ status: 'mastered', progress: 100 });
    const capped = capUnverifiedCoreMastery(modelDeclared(), ['分支指针标定两线终点与提交归属'], []);
    const afterGate = promoteIndependentKcsMastery(capped, ['分支指针标定两线终点与提交归属'], {
      requireDepthCheck: true, depthCheckedKcs: [],
    });
    expect(afterGate[0]).toMatchObject({ status: 'learning', progress: 79 });
  });
});
describe('promoteCheckpointMastery', () => {
  it('检查点概念独立通过后回写 mastered/100，并保留其它字段', () => {
    const out = promoteCheckpointMastery(points(), ' 取数范围与字段口径 ', 'code');
    expect(out[0]).toMatchObject({ name: '取数范围与字段口径', status: 'mastered', progress: 100, kcId: 'kc-1' });
    expect(out[1]).toMatchObject({ status: 'learning', progress: 40 });
  });

  it('模型派生判分没有独立证据，不晋升', () => {
    const out = promoteCheckpointMastery(points(), '取数范围与字段口径', 'model-reference');
    expect(out[0]).toMatchObject({ status: 'pending', progress: 0 });
  });

  it('未命中概念名时保持原状态', () => {
    const out = promoteCheckpointMastery(points(), '不存在的概念', 'model-rubric');
    expect(out.map((p) => p.status)).toEqual(['pending', 'learning']);
  });

  it('2026-12-26：重答通过（attempts>1）或复述（answerAlreadyGiven）不晋升 mastered，封顶 learning/79', () => {
    const retryOut = promoteCheckpointMastery(points(), '取数范围与字段口径', 'code', {
      attempts: 2,
      answerAlreadyGiven: false,
      hasIndependentEvidence: false,
    });
    expect(retryOut[0]).toMatchObject({ status: 'learning', progress: 79, kcId: 'kc-1' });

    // 即使模型当轮把该点自报成 mastered/95，非独立重答也封顶回 learning/79
    const inflated = [{ name: '取数范围与字段口径', status: 'mastered' as const, progress: 95, kcId: 'kc-1' }];
    const cappedRetry = promoteCheckpointMastery(inflated, '取数范围与字段口径', 'code', {
      attempts: 2,
      hasIndependentEvidence: false,
    });
    expect(cappedRetry[0]).toMatchObject({ status: 'learning', progress: 79 });

    // 复述首答也不晋升 mastered
    const recallOut = promoteCheckpointMastery(points(), '取数范围与字段口径', 'code', {
      attempts: 1,
      answerAlreadyGiven: true,
      hasIndependentEvidence: false,
    });
    expect(recallOut[0]).toMatchObject({ status: 'learning', progress: 79 });

    // 若该 KC 已有其它独立证据，非独立重答不回退已掌握态
    const preserved = promoteCheckpointMastery(inflated, '取数范围与字段口径', 'code', {
      attempts: 2,
      hasIndependentEvidence: true,
    });
    expect(preserved[0]).toMatchObject({ status: 'mastered', progress: 95 });
  });
});
