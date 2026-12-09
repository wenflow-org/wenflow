/**
 * 学习支持字段的「声明—消费链」守卫。
 *
 * 背景（2026-12-09 外审 + 数据实证）：`understanding.learning_signal` 与
 * `understanding.goal_orientation` 在 2026-12-06 随澄清契约退役时**只删了 core 声明**，
 * 五层读取链一直留着：
 *   goal-path-visible-summary → path.coordinator / materials → profile-aggregator
 *   → TeachingContextBuilder → teaching-turn prompt
 * 结果是 129 轮（learning_signal）/ 114 轮（goal_orientation）携带 → 退役后 0/100 轮，
 * 教学开场的偏好与 path 的「掌握型/表现型」挑战度规则静默失效，没有任何报错。
 *
 * 这个测试钉住两端：core 必须声明它们（否则生产端为空），可见摘要必须接住它们
 * （否则消费端为空）。任何一侧被删都会红灯。
 */
import { loadCoreFile } from '../../../services/prompt-lab/core-file-loader';
import { buildGoalPathVisibleSummary } from '../../../services/learning/goal-path-visible-summary';
import { normalizeClarificationContract } from '../../../services/learning/goal-clarification-contract';
import { deriveStageConfidence } from '../goal-conversation.parser';

function coreFields() {
  return loadCoreFile('goal-conversation')!.core!.fields;
}

function understandingFields() {
  const understanding = coreFields().find((field) => field.name === 'understanding');
  expect(understanding).toBeDefined();
  return understanding!.properties ?? [];
}

describe('goal core 必须声明学习支持字段', () => {
  it.each([
    ['learning_signal', 30],
    ['goal_orientation', 40],
  ])('%s 声明为可选字符串且写明了长度上限', (name, limit) => {
    const field = understandingFields().find((item) => item.name === name);
    expect(field).toBeDefined();
    // 可选：历史日志里没有这个键，声明成必填会让老数据重放全判失败
    expect(field!.type).toBe('string?');
    expect(field!.desc ?? '').toContain(String(limit));
    // 被动捕获口径：不得变成主动追问项
    expect(`${field!.desc ?? ''}`).toMatch(/不为此提问|无证据留空/);
  });
});

describe('可见摘要必须接住这两个字段（消费端不空）', () => {
  it('learning_signal / goal_orientation 原样进入 visibleSummary', () => {
    const summary = buildGoalPathVisibleSummary({
      understanding: {
        learning_signal: '先给完整示范再练',
        goal_orientation: '偏掌握型：要能自己判断，不要现成模板',
      },
    });
    expect(summary.learningSignal).toBe('先给完整示范再练');
    expect(summary.goalOrientation).toBe('偏掌握型：要能自己判断，不要现成模板');
  });

  it('缺字段时为 null（老会话/老日志不报错）', () => {
    const summary = buildGoalPathVisibleSummary({ understanding: {} });
    expect(summary.learningSignal).toBeNull();
    expect(summary.goalOrientation).toBeNull();
  });
});

describe('confidence 已退出模型输出（v22：平台按 stage 派生）', () => {
  it('state 只声明 stage，不再声明 confidence / done', () => {
    const state = coreFields().find((field) => field.name === 'state');
    const names = (state?.properties ?? []).map((item) => item.name);
    expect(names).toContain('stage');
    expect(names).not.toContain('confidence');
    expect(names).not.toContain('done');
  });

  it('派生值落在各 stage 档位区间内', () => {
    // 与 parser 的 STAGE_CONFIDENCE_BANDS 同源：只锁「在区间内」和「单调递增」，
    // 具体代表值可以在档内调整而不触发红灯
    const understanding = deriveStageConfidence('understanding');
    const proposing = deriveStageConfidence('proposing');
    const ready = deriveStageConfidence('ready');
    expect(understanding).toBeGreaterThanOrEqual(0.15);
    expect(understanding).toBeLessThanOrEqual(0.92);
    expect(proposing).toBeGreaterThanOrEqual(0.75);
    expect(proposing).toBeLessThanOrEqual(0.94);
    expect(ready).toBeGreaterThanOrEqual(0.95);
    expect(ready).toBeLessThanOrEqual(0.98);
    expect(understanding).toBeLessThan(proposing);
    expect(proposing).toBeLessThan(ready);
  });

  it('completed 不在档位表内 → 回落 understanding 档（与历史兜底口径一致）', () => {
    expect(deriveStageConfidence('completed')).toBe(deriveStageConfidence('understanding'));
  });
});

describe('unknowns[].id 已退出声明（平台按序生成）', () => {
  it('core 声明里不再有 id', () => {
    const clarification = coreFields().find((field) => field.name === 'clarification');
    const unknowns = (clarification?.properties ?? []).find((field) => field.name === 'unknowns');
    const names = (unknowns?.properties ?? []).map((item) => item.name);
    expect(names).toContain('question');
    expect(names).toContain('planImpact');
    // 模型自编 id 没有任何消费方：contract 归一按数组序补 u1/u2，且随后会按 planImpact 重排
    expect(names).not.toContain('id');
  });

  it('缺 id 时 contract 仍按序补 u1/u2', () => {
    const contract = normalizeClarificationContract({
      unknowns: [
        { question: '先解决哪个？', planImpact: 'first-station', discriminates: ['A'] },
        { question: '覆盖到哪里？', planImpact: 'scope', discriminates: ['B'] },
      ],
    });
    expect(contract.unknowns.map((item) => item.id)).toEqual(['u1', 'u2']);
  });
});
